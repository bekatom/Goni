//! Shared memory: memories, suggestions, and what goes into an agent's prompt.

use goni_core::{Memory, MemoryAction, MemoryScope, MemoryStatus, fts_query, memory_tags, memory_text};
use rusqlite::{OptionalExtension, Row, params};

use crate::{Result, Store, StoreError, new_id, now_ms};

const COLUMNS: &str = "m.id, m.text, m.scope_kind, m.scope_id, m.tags, m.source_agent_id, m.source_message_id, \
                       m.pinned, m.status, m.action, m.target_id, m.created_at, m.updated_at";

/// Most rows one list returns.
const LIST_MAX: u32 = 500;

fn from_row(row: &Row<'_>) -> rusqlite::Result<Memory> {
    let kind: String = row.get(2)?;
    let tags: String = row.get(4)?;
    let status: String = row.get(8)?;
    let action: String = row.get(9)?;
    Ok(Memory {
        id: row.get(0)?,
        text: row.get(1)?,
        scope: MemoryScope::from_parts(&kind, row.get(3)?),
        tags: serde_json::from_str(&tags).unwrap_or_default(),
        source_agent_id: row.get(5)?,
        source_message_id: row.get(6)?,
        pinned: row.get(7)?,
        status: MemoryStatus::parse(&status),
        action: MemoryAction::parse(&action),
        target_id: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

fn tags_json(tags: &[String]) -> String {
    serde_json::to_string(tags).unwrap_or_else(|_| "[]".to_owned())
}

/// A new memory, from me or an agent.
#[derive(Debug, Clone, Default)]
pub struct MemoryInput {
    pub text: String,
    pub scope: Option<MemoryScope>,
    pub tags: Vec<String>,
    pub source_agent_id: Option<String>,
    pub source_message_id: Option<String>,
    pub pinned: bool,
}

/// Which memories to list.
#[derive(Debug, Clone, Default)]
pub struct MemoryFilter {
    pub status: Option<MemoryStatus>,
    /// Search text (prefix match on each word); blank for all.
    pub query: Option<String>,
    pub limit: u32,
}

impl Store {
    fn check_scope(&self, scope: &MemoryScope) -> Result<()> {
        let (table, what) = match scope {
            MemoryScope::Global => return Ok(()),
            MemoryScope::Room { .. } => ("rooms", "Room"),
            MemoryScope::Agent { .. } => ("agents", "Agent"),
        };
        let exists: bool = self.conn.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id = ?1)"),
            [scope.id().unwrap_or_default()],
            |r| r.get(0),
        )?;
        if exists { Ok(()) } else { Err(StoreError::NotFound(what)) }
    }

    pub fn add_memory(&self, input: &MemoryInput, status: MemoryStatus) -> Result<Memory> {
        let text = memory_text(&input.text)?;
        let tags = memory_tags(&input.tags)?;
        let scope = input.scope.clone().unwrap_or(MemoryScope::Global);
        self.check_scope(&scope)?;
        let (id, now) = (new_id(), now_ms());
        self.conn.execute(
            "INSERT INTO memories (id, text, scope_kind, scope_id, tags, source_agent_id, source_message_id, pinned,
                                   status, action, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'add', ?10, ?10)",
            params![
                id,
                text,
                scope.kind(),
                scope.id(),
                tags_json(&tags),
                input.source_agent_id,
                input.source_message_id,
                input.pinned,
                status.as_str(),
                now
            ],
        )?;
        self.get_memory(&id)
    }

    /// An agent's suggestion to change (`Update`, with the new text and tags) or delete
    /// (`Forget`) an approved memory. I approve or reject it like any suggestion.
    pub fn suggest_change(
        &self,
        target_id: &str,
        action: MemoryAction,
        text: Option<&str>,
        tags: Option<&[String]>,
        source_agent_id: &str,
        source_message_id: Option<&str>,
    ) -> Result<Memory> {
        let target = self.get_memory(target_id)?;
        let text = match (action, text) {
            (MemoryAction::Update, Some(text)) => memory_text(text)?,
            (MemoryAction::Update, None) => return Err(StoreError::Conflict("An update needs the new text".into())),
            // A forget suggestion shows what would go.
            _ => target.text.clone(),
        };
        let tags = match tags {
            Some(tags) => memory_tags(tags)?,
            None => target.tags.clone(),
        };
        let (id, now) = (new_id(), now_ms());
        self.conn.execute(
            "INSERT INTO memories (id, text, scope_kind, scope_id, tags, source_agent_id, source_message_id,
                                   status, action, target_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'suggested', ?8, ?9, ?10, ?10)",
            params![
                id,
                text,
                target.scope.kind(),
                target.scope.id(),
                tags_json(&tags),
                source_agent_id,
                source_message_id,
                action.as_str(),
                target_id,
                now
            ],
        )?;
        self.get_memory(&id)
    }

    pub fn get_memory(&self, id: &str) -> Result<Memory> {
        self.conn
            .query_row(&format!("SELECT {COLUMNS} FROM memories m WHERE m.id = ?1"), [id], from_row)
            .optional()?
            .ok_or(StoreError::NotFound("Memory"))
    }

    /// Pinned first, then most recently changed; or best matches first when searching.
    pub fn list_memories(&self, filter: &MemoryFilter) -> Result<Vec<Memory>> {
        let limit = if filter.limit == 0 { LIST_MAX } else { filter.limit.min(LIST_MAX) };
        let status = filter.status.map(MemoryStatus::as_str);
        let query = filter.query.as_deref().and_then(|q| fts_query(q, true));
        let rows = match query {
            Some(query) => {
                let mut stmt = self.conn.prepare_cached(&format!(
                    "SELECT {COLUMNS} FROM memories_fts f JOIN memories m ON m.rowid = f.rowid
                     WHERE memories_fts MATCH ?1 AND (?2 IS NULL OR m.status = ?2)
                     ORDER BY bm25(memories_fts), m.updated_at DESC LIMIT ?3"
                ))?;
                stmt.query_map(params![query, status, limit], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?
            }
            None if filter.query.as_deref().is_some_and(|q| !q.trim().is_empty()) => Vec::new(),
            None => {
                let mut stmt = self.conn.prepare_cached(&format!(
                    "SELECT {COLUMNS} FROM memories m WHERE (?1 IS NULL OR m.status = ?1)
                     ORDER BY m.pinned DESC, m.updated_at DESC, m.id DESC LIMIT ?2"
                ))?;
                stmt.query_map(params![status, limit], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?
            }
        };
        Ok(rows)
    }

    pub fn count_suggestions(&self) -> Result<u32> {
        Ok(self.conn.query_row("SELECT COUNT(*) FROM memories WHERE status = 'suggested'", [], |r| r.get(0))?)
    }

    /// My edit of a memory or suggestion.
    pub fn edit_memory(&self, id: &str, text: &str, tags: &[String], scope: &MemoryScope) -> Result<Memory> {
        let text = memory_text(text)?;
        let tags = memory_tags(tags)?;
        self.check_scope(scope)?;
        let changed = self.conn.execute(
            "UPDATE memories SET text = ?2, tags = ?3, scope_kind = ?4, scope_id = ?5, updated_at = ?6 WHERE id = ?1",
            params![id, text, tags_json(&tags), scope.kind(), scope.id(), now_ms()],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound("Memory"));
        }
        self.get_memory(id)
    }

    /// Changes the text and tags of a memory (an agent's update, approved or auto-approved).
    pub fn rewrite_memory(&self, id: &str, text: &str, tags: Option<&[String]>) -> Result<Memory> {
        let current = self.get_memory(id)?;
        let tags = match tags {
            Some(tags) => tags.to_vec(),
            None => current.tags.clone(),
        };
        self.edit_memory(id, text, &tags, &current.scope)
    }

    pub fn set_memory_pinned(&self, id: &str, pinned: bool) -> Result<Memory> {
        let changed = self
            .conn
            .execute("UPDATE memories SET pinned = ?2, updated_at = ?3 WHERE id = ?1", params![id, pinned, now_ms()])?;
        if changed == 0 {
            return Err(StoreError::NotFound("Memory"));
        }
        self.get_memory(id)
    }

    /// Deletes a memory, and any suggestions to change it.
    pub fn delete_memory(&self, id: &str) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        let changed = self.conn.execute("DELETE FROM memories WHERE id = ?1", [id])?;
        self.conn.execute("DELETE FROM memories WHERE target_id = ?1 AND status = 'suggested'", [id])?;
        tx.commit()?;
        if changed == 0 {
            return Err(StoreError::NotFound("Memory"));
        }
        Ok(())
    }

    /// Accepts a suggestion: a new memory becomes approved, an update rewrites its target, a
    /// forget deletes it. Returns the memory that now holds the text, if any.
    pub fn approve_memory(&self, id: &str) -> Result<Option<Memory>> {
        let suggestion = self.get_memory(id)?;
        if suggestion.status == MemoryStatus::Approved {
            return Ok(Some(suggestion));
        }
        let tx = self.conn.unchecked_transaction()?;
        let result = match (suggestion.action, suggestion.target_id.as_deref()) {
            (MemoryAction::Add, _) | (_, None) => {
                self.conn.execute(
                    "UPDATE memories SET status = 'approved', action = 'add', target_id = NULL, updated_at = ?2
                     WHERE id = ?1",
                    params![id, now_ms()],
                )?;
                Some(self.get_memory(id)?)
            }
            (MemoryAction::Update, Some(target)) => {
                let updated = self.rewrite_memory(target, &suggestion.text, Some(&suggestion.tags))?;
                self.conn.execute("DELETE FROM memories WHERE id = ?1", [id])?;
                Some(updated)
            }
            (MemoryAction::Forget, Some(target)) => {
                self.conn.execute("DELETE FROM memories WHERE id = ?1 OR id = ?2", [id, target])?;
                self.conn.execute("DELETE FROM memories WHERE target_id = ?1 AND status = 'suggested'", [target])?;
                None
            }
        };
        tx.commit()?;
        Ok(result)
    }

    /// Approved memories `agent_id` sees in `room_id` that match `query` (all of them, newest
    /// first, when it is blank).
    pub fn search_memories_for(&self, agent_id: &str, room_id: &str, query: &str, limit: u32) -> Result<Vec<Memory>> {
        let limit = limit.clamp(1, 100);
        let visible = "m.status = 'approved' AND (m.scope_kind = 'global'
                       OR (m.scope_kind = 'room' AND m.scope_id = ?2)
                       OR (m.scope_kind = 'agent' AND m.scope_id = ?3))";
        match fts_query(query, false).or_else(|| fts_query(query, true)) {
            Some(fts) => {
                let mut stmt = self.conn.prepare_cached(&format!(
                    "SELECT {COLUMNS} FROM memories_fts f JOIN memories m ON m.rowid = f.rowid
                     WHERE memories_fts MATCH ?1 AND {visible}
                     ORDER BY bm25(memories_fts) LIMIT ?4"
                ))?;
                Ok(stmt
                    .query_map(params![fts, room_id, agent_id, limit], from_row)?
                    .collect::<rusqlite::Result<_>>()?)
            }
            None => {
                let mut stmt = self.conn.prepare_cached(&format!(
                    "SELECT {COLUMNS} FROM memories m WHERE ?1 IS NULL AND {visible}
                     ORDER BY m.pinned DESC, m.updated_at DESC LIMIT ?4"
                ))?;
                Ok(stmt
                    .query_map(params![Option::<String>::None, room_id, agent_id, limit], from_row)?
                    .collect::<rusqlite::Result<_>>()?)
            }
        }
    }

    /// For an agent's prompt: its pinned memories, and those most relevant to `about`.
    pub fn memories_for_context(
        &self,
        agent_id: &str,
        room_id: &str,
        about: &str,
        limit: u32,
    ) -> Result<(Vec<Memory>, Vec<Memory>)> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {COLUMNS} FROM memories m
             WHERE m.status = 'approved' AND m.pinned = 1 AND (m.scope_kind = 'global'
                   OR (m.scope_kind = 'room' AND m.scope_id = ?1)
                   OR (m.scope_kind = 'agent' AND m.scope_id = ?2))
             ORDER BY m.updated_at DESC LIMIT 50"
        ))?;
        let pinned = stmt.query_map(params![room_id, agent_id], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        let relevant = if fts_query(about, false).is_some() {
            self.search_memories_for(agent_id, room_id, about, limit)?
        } else {
            Vec::new()
        };
        Ok((pinned, relevant))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Store {
        Store::open_in_memory().unwrap()
    }

    fn input(text: &str) -> MemoryInput {
        MemoryInput { text: text.into(), ..Default::default() }
    }

    #[test]
    fn adds_lists_and_searches() {
        let s = store();
        s.add_memory(&input("Beka prefers TypeScript strict mode"), MemoryStatus::Approved).unwrap();
        let pinned =
            s.add_memory(&MemoryInput { pinned: true, ..input("Lives in Tbilisi") }, MemoryStatus::Approved).unwrap();
        s.add_memory(&input("Suggested: likes tea"), MemoryStatus::Suggested).unwrap();

        let all = s.list_memories(&MemoryFilter::default()).unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].id, pinned.id, "pinned first");
        let approved =
            s.list_memories(&MemoryFilter { status: Some(MemoryStatus::Approved), ..Default::default() }).unwrap();
        assert_eq!(approved.len(), 2);
        let found = s.list_memories(&MemoryFilter { query: Some("typesc".into()), ..Default::default() }).unwrap();
        assert_eq!(found.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(), ["Beka prefers TypeScript strict mode"]);
        assert!(s.list_memories(&MemoryFilter { query: Some("?!".into()), ..Default::default() }).unwrap().is_empty());
        assert_eq!(s.count_suggestions().unwrap(), 1);
        assert!(s.add_memory(&input(" "), MemoryStatus::Approved).is_err());
    }

    #[test]
    fn approving_suggestions_adds_updates_and_forgets() {
        let s = store();
        let fact = s.add_memory(&input("Uses VS Code"), MemoryStatus::Approved).unwrap();
        let new = s.add_memory(&input("Uses a Mac"), MemoryStatus::Suggested).unwrap();
        assert_eq!(s.approve_memory(&new.id).unwrap().map(|m| m.status), Some(MemoryStatus::Approved));

        let update =
            s.suggest_change(&fact.id, MemoryAction::Update, Some("Uses Zed"), None, "a1", Some("m1")).unwrap();
        assert_eq!((update.status, update.target_id.as_deref()), (MemoryStatus::Suggested, Some(fact.id.as_str())));
        assert_eq!(s.get_memory(&fact.id).unwrap().text, "Uses VS Code", "nothing changes before I approve");
        let updated = s.approve_memory(&update.id).unwrap().unwrap();
        assert_eq!((updated.id.as_str(), updated.text.as_str()), (fact.id.as_str(), "Uses Zed"));
        assert!(s.get_memory(&update.id).is_err(), "the suggestion is used up");

        let forget = s.suggest_change(&fact.id, MemoryAction::Forget, None, None, "a1", None).unwrap();
        assert_eq!(forget.text, "Uses Zed");
        assert_eq!(s.approve_memory(&forget.id).unwrap(), None);
        assert!(s.get_memory(&fact.id).is_err());
        assert_eq!(s.count_suggestions().unwrap(), 0);
    }

    #[test]
    fn deleting_a_memory_drops_suggestions_about_it() {
        let s = store();
        let fact = s.add_memory(&input("Uses VS Code"), MemoryStatus::Approved).unwrap();
        s.suggest_change(&fact.id, MemoryAction::Forget, None, None, "a1", None).unwrap();
        s.delete_memory(&fact.id).unwrap();
        assert_eq!(s.count_suggestions().unwrap(), 0);
    }

    #[test]
    fn scoped_memories_reach_only_their_agent_or_room_and_go_with_them() {
        let s = store();
        let room = s.create_room("general", "").unwrap();
        let other = s.create_room("other", "").unwrap();
        let account = s.create_account(goni_core::Provider::Claude, "Max", "/tmp/x", false).unwrap();
        let agent = s.create_agent(&crate::AgentInput::new("claude", &account.id, "", "~/Goni")).unwrap();
        let scoped = |scope: MemoryScope, text: &str| {
            s.add_memory(&MemoryInput { scope: Some(scope), ..input(text) }, MemoryStatus::Approved).unwrap()
        };
        scoped(MemoryScope::Global, "deploy with fly");
        scoped(MemoryScope::Room { id: room.id.clone() }, "deploy this room on friday");
        scoped(MemoryScope::Room { id: other.id.clone() }, "deploy other room never");
        scoped(MemoryScope::Agent { id: agent.id.clone() }, "deploy carefully, claude");

        let seen = s.search_memories_for(&agent.id, &room.id, "how do we deploy", 10).unwrap();
        assert_eq!(seen.len(), 3);
        assert!(seen.iter().all(|m| !m.text.contains("never")));
        assert!(
            s.add_memory(
                &MemoryInput { scope: Some(MemoryScope::Room { id: "nope".into() }), ..input("x y z") },
                MemoryStatus::Approved
            )
            .is_err()
        );

        s.delete_room(&room.id).unwrap();
        s.delete_agent(&agent.id).unwrap();
        assert_eq!(s.list_memories(&MemoryFilter::default()).unwrap().len(), 2);
    }

    #[test]
    fn context_has_pinned_and_relevant_memories() {
        let s = store();
        s.add_memory(&MemoryInput { pinned: true, ..input("Answer in English") }, MemoryStatus::Approved).unwrap();
        s.add_memory(&input("The Goni repo uses pnpm"), MemoryStatus::Approved).unwrap();
        s.add_memory(&input("Unrelated cooking tip"), MemoryStatus::Approved).unwrap();
        s.add_memory(&input("pnpm suggestion not yet approved"), MemoryStatus::Suggested).unwrap();
        let (pinned, relevant) = s.memories_for_context("a", "r", "Which package manager, pnpm or npm?", 5).unwrap();
        assert_eq!(pinned.len(), 1);
        assert_eq!(relevant.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(), ["The Goni repo uses pnpm"]);
    }

    #[test]
    fn edits_pins_and_deletes() {
        let s = store();
        let m = s.add_memory(&input("old"), MemoryStatus::Approved).unwrap();
        let edited = s.edit_memory(&m.id, "new text", &["Work".into()], &MemoryScope::Global).unwrap();
        assert_eq!((edited.text.as_str(), edited.tags.clone()), ("new text", vec!["work".to_owned()]));
        assert!(s.list_memories(&MemoryFilter { query: Some("new".into()), ..Default::default() }).unwrap().len() == 1);
        assert!(s.set_memory_pinned(&m.id, true).unwrap().pinned);
        s.delete_memory(&m.id).unwrap();
        assert!(matches!(s.delete_memory(&m.id), Err(StoreError::NotFound("Memory"))));
    }
}
