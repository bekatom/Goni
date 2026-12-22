//! Artifacts and their versions. The content lives only in `artifact_versions`; an artifact's
//! row says which version is current.

use std::collections::BTreeMap;

use goni_core::{
    Artifact, ArtifactChanges, ArtifactContent, ArtifactInput, ArtifactKind, ArtifactVersion, Author, artifact_content,
    artifact_description, artifact_filename, artifact_language, artifact_metadata, artifact_title,
};
use rusqlite::{OptionalExtension, Row, params};

use crate::{Result, Store, StoreError, new_id, now_ms};

const COLUMNS: &str = "a.id, a.kind, a.format, a.title, a.description, a.language, a.filename, a.room_id, \
     a.thread_id, a.message_id, a.created_by_kind, a.created_by_id, a.updated_by_kind, a.updated_by_id, \
     a.current_version, (SELECT LENGTH(CAST(v.content AS BLOB)) FROM artifact_versions v \
     WHERE v.artifact_id = a.id AND v.version = a.current_version), a.created_at, a.updated_at, a.archived_at, \
     a.metadata";

const VERSION_COLUMNS: &str = "v.artifact_id, v.version, v.title, v.author_kind, v.author_id, v.message_id, \
     v.restored_from, LENGTH(CAST(v.content AS BLOB)), v.created_at";

/// Most artifacts a room's list returns.
const LIST_MAX: u32 = 1000;
/// Most artifacts the list of every room returns.
const LIST_ALL_MAX: u32 = 5000;

fn author(kind: &str, id: Option<String>) -> Author {
    match (kind, id) {
        ("agent", Some(id)) => Author::Agent { id },
        _ => Author::Me,
    }
}

fn author_parts(author: &Author) -> (&'static str, Option<&str>) {
    match author {
        Author::Me => ("me", None),
        Author::Agent { id } => ("agent", Some(id.as_str())),
    }
}

fn size(row: &Row<'_>, index: usize) -> rusqlite::Result<u64> {
    Ok(u64::try_from(row.get::<_, Option<i64>>(index)?.unwrap_or(0)).unwrap_or(0))
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<Artifact> {
    let kind: String = row.get(1)?;
    let metadata: String = row.get(19)?;
    Ok(Artifact {
        id: row.get(0)?,
        kind: ArtifactKind::parse(&kind).unwrap_or(ArtifactKind::Document),
        format: row.get(2)?,
        title: row.get(3)?,
        description: row.get(4)?,
        language: row.get(5)?,
        filename: row.get(6)?,
        room_id: row.get(7)?,
        thread_id: row.get(8)?,
        message_id: row.get(9)?,
        created_by: author(&row.get::<_, String>(10)?, row.get(11)?),
        updated_by: author(&row.get::<_, String>(12)?, row.get(13)?),
        current_version: row.get(14)?,
        size: size(row, 15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
        archived_at: row.get(18)?,
        // A malformed column only loses the metadata, never the artifact.
        metadata: serde_json::from_str(&metadata).unwrap_or_default(),
    })
}

fn version_from_row(row: &Row<'_>) -> rusqlite::Result<ArtifactVersion> {
    Ok(ArtifactVersion {
        artifact_id: row.get(0)?,
        version: row.get(1)?,
        title: row.get(2)?,
        author: author(&row.get::<_, String>(3)?, row.get(4)?),
        message_id: row.get(5)?,
        restored_from: row.get(6)?,
        size: size(row, 7)?,
        created_at: row.get(8)?,
    })
}

/// Where a new artifact is made: its room, thread and (for an agent's reply) message.
#[derive(Debug, Clone, Default)]
pub struct ArtifactPlace<'a> {
    pub room_id: &'a str,
    pub thread_id: Option<&'a str>,
    pub message_id: Option<&'a str>,
}

impl Store {
    pub fn create_artifact(
        &self,
        place: &ArtifactPlace<'_>,
        by: &Author,
        input: &ArtifactInput,
        metadata: BTreeMap<String, String>,
    ) -> Result<Artifact> {
        let room = self.get_room(place.room_id)?;
        if room.archived_at.is_some() {
            return Err(StoreError::Conflict("This room is archived. Unarchive it to add artifacts.".into()));
        }
        let title = artifact_title(&input.title)?;
        let description = artifact_description(&input.description)?;
        let language = artifact_language(input.language.as_deref().unwrap_or(""))?;
        let filename = artifact_filename(input.filename.as_deref().unwrap_or(""))?;
        let content = artifact_content(input.kind, &input.content)?;
        let metadata = serde_json::to_string(&artifact_metadata(metadata)?).unwrap_or_else(|_| "{}".into());
        let id = new_id();
        let now = now_ms();
        let (by_kind, by_id) = author_parts(by);
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO artifacts (id, room_id, thread_id, message_id, kind, format, title, description, language,
                filename, created_by_kind, created_by_id, updated_by_kind, updated_by_id, current_version, metadata,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?11, ?12, 1, ?13, ?14, ?14)",
            params![
                id,
                place.room_id,
                place.thread_id,
                place.message_id,
                input.kind.as_str(),
                input.kind.format(),
                title,
                description,
                language,
                filename,
                by_kind,
                by_id,
                metadata,
                now
            ],
        )?;
        tx.execute(
            "INSERT INTO artifact_versions (artifact_id, version, title, content, author_kind, author_id, message_id,
                created_at)
             VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, title, content, by_kind, by_id, place.message_id, now],
        )?;
        tx.commit()?;
        self.get_artifact(&id)
    }

    pub fn get_artifact(&self, id: &str) -> Result<Artifact> {
        self.conn
            .query_row(&format!("SELECT {COLUMNS} FROM artifacts a WHERE a.id = ?1"), [id], from_row)
            .optional()?
            .ok_or(StoreError::NotFound("Artifact"))
    }

    /// A room's artifacts, most recently changed first; archived ones only when asked.
    pub fn list_artifacts(&self, room_id: &str, include_archived: bool) -> Result<Vec<Artifact>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {COLUMNS} FROM artifacts a
             WHERE a.room_id = ?1 AND (?2 OR a.archived_at IS NULL)
             ORDER BY a.updated_at DESC, a.id DESC LIMIT ?3"
        ))?;
        let rows = stmt.query_map(params![room_id, include_archived, LIST_MAX], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Artifacts in every room (archived rooms too), most recently changed first.
    pub fn list_all_artifacts(&self, include_archived: bool) -> Result<Vec<Artifact>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {COLUMNS} FROM artifacts a
             WHERE (?1 OR a.archived_at IS NULL)
             ORDER BY a.updated_at DESC, a.id DESC LIMIT ?2"
        ))?;
        let rows = stmt.query_map(params![include_archived, LIST_ALL_MAX], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The artifact with the content of `version` (the current one when `None`).
    pub fn artifact_content(&self, id: &str, version: Option<u32>) -> Result<ArtifactContent> {
        let artifact = self.get_artifact(id)?;
        let version = version.unwrap_or(artifact.current_version);
        let content: String = self
            .conn
            .query_row(
                "SELECT content FROM artifact_versions WHERE artifact_id = ?1 AND version = ?2",
                params![id, version],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(StoreError::NotFound("Version"))?;
        Ok(ArtifactContent { artifact, version, content })
    }

    /// Every version, newest first, without content.
    pub fn list_artifact_versions(&self, id: &str) -> Result<Vec<ArtifactVersion>> {
        self.get_artifact(id)?;
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {VERSION_COLUMNS} FROM artifact_versions v WHERE v.artifact_id = ?1 ORDER BY v.version DESC"
        ))?;
        let rows = stmt.query_map([id], version_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Changes an artifact that is still at `base_version`. New content becomes a new version;
    /// a new title, description, language or filename alone changes the artifact in place.
    /// Returns the artifact and whether a version was added.
    pub fn update_artifact(
        &self,
        id: &str,
        base_version: u32,
        by: &Author,
        changes: &ArtifactChanges,
        message_id: Option<&str>,
    ) -> Result<(Artifact, bool)> {
        let current = self.artifact_content(id, None)?;
        let artifact = &current.artifact;
        self.check_writable(artifact, base_version)?;
        let title = match &changes.title {
            Some(title) => artifact_title(title)?,
            None => artifact.title.clone(),
        };
        let description = match &changes.description {
            Some(d) => artifact_description(d)?,
            None => artifact.description.clone(),
        };
        let language = match &changes.language {
            Some(l) => artifact_language(l)?,
            None => artifact.language.clone(),
        };
        let filename = match &changes.filename {
            Some(f) => artifact_filename(f)?,
            None => artifact.filename.clone(),
        };
        let content = match &changes.content {
            Some(content) => Some(artifact_content(artifact.kind, content)?).filter(|c| *c != current.content),
            None => None,
        };
        let changed_fields = title != artifact.title
            || description != artifact.description
            || language != artifact.language
            || filename != artifact.filename;
        if content.is_none() && !changed_fields {
            return Ok((current.artifact, false));
        }
        let version = if content.is_some() { artifact.current_version + 1 } else { artifact.current_version };
        let (by_kind, by_id) = author_parts(by);
        let now = now_ms();
        let tx = self.conn.unchecked_transaction()?;
        if let Some(content) = &content {
            tx.execute(
                "INSERT INTO artifact_versions (artifact_id, version, title, content, author_kind, author_id,
                    message_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![id, version, title, content, by_kind, by_id, message_id, now],
            )?;
        }
        // The version check again inside the write, so two writers can never both win.
        let updated = tx.execute(
            "UPDATE artifacts SET title = ?2, description = ?3, language = ?4, filename = ?5, current_version = ?6,
                updated_by_kind = ?7, updated_by_id = ?8, updated_at = ?9
             WHERE id = ?1 AND current_version = ?10",
            params![id, title, description, language, filename, version, by_kind, by_id, now, base_version],
        )?;
        if updated == 0 {
            return Err(conflict(base_version));
        }
        tx.commit()?;
        Ok((self.get_artifact(id)?, content.is_some()))
    }

    /// Brings back an old version as a new one.
    pub fn restore_artifact_version(
        &self,
        id: &str,
        version: u32,
        base_version: u32,
        by: &Author,
        message_id: Option<&str>,
    ) -> Result<Artifact> {
        let old = self.artifact_content(id, Some(version))?;
        let artifact = &old.artifact;
        self.check_writable(artifact, base_version)?;
        if version >= artifact.current_version {
            return Err(StoreError::Conflict(format!("Version {version} is already the current one.")));
        }
        let next = artifact.current_version + 1;
        let (by_kind, by_id) = author_parts(by);
        let now = now_ms();
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO artifact_versions (artifact_id, version, title, content, author_kind, author_id, message_id,
                restored_from, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![id, next, artifact.title, old.content, by_kind, by_id, message_id, version, now],
        )?;
        let updated = tx.execute(
            "UPDATE artifacts SET current_version = ?2, updated_by_kind = ?3, updated_by_id = ?4, updated_at = ?5
             WHERE id = ?1 AND current_version = ?6",
            params![id, next, by_kind, by_id, now, base_version],
        )?;
        if updated == 0 {
            return Err(conflict(base_version));
        }
        tx.commit()?;
        self.get_artifact(id)
    }

    /// A copy of the current version as a new artifact in the same room, made by `by`.
    pub fn duplicate_artifact(&self, id: &str, by: &Author) -> Result<Artifact> {
        let current = self.artifact_content(id, None)?;
        let a = current.artifact;
        let suffix = " (copy)";
        let base: String = a.title.chars().take(goni_core::ARTIFACT_TITLE_MAX - suffix.len()).collect();
        let input = ArtifactInput {
            kind: a.kind,
            title: format!("{base}{suffix}"),
            description: a.description,
            language: a.language,
            filename: a.filename,
            content: current.content,
        };
        let place = ArtifactPlace { room_id: &a.room_id, thread_id: a.thread_id.as_deref(), message_id: None };
        self.create_artifact(&place, by, &input, a.metadata)
    }

    /// Archives an artifact (hidden from the library and from agents' lists) or brings it back.
    pub fn set_artifact_archived(&self, id: &str, archived: bool) -> Result<Artifact> {
        let changed = self.conn.execute(
            "UPDATE artifacts SET archived_at = CASE WHEN ?2 THEN COALESCE(archived_at, ?3) END WHERE id = ?1",
            params![id, archived, now_ms()],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound("Artifact"));
        }
        self.get_artifact(id)
    }

    /// Deletes an artifact with every version of it; the messages it was made in stay. Not while an
    /// agent is still writing a reply that made or changed it.
    pub fn delete_artifact(&self, id: &str) -> Result<()> {
        let writing: bool = self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM artifact_versions v JOIN messages m ON m.id = v.message_id
                WHERE v.artifact_id = ?1 AND m.status = 'streaming')",
            [id],
            |r| r.get(0),
        )?;
        if writing {
            return Err(StoreError::Conflict("An agent is still working on this artifact. Stop it first.".into()));
        }
        if self.conn.execute("DELETE FROM artifacts WHERE id = ?1", [id])? == 0 {
            return Err(StoreError::NotFound("Artifact"));
        }
        Ok(())
    }

    /// The agent's reply being written in a conversation, which artifacts it makes belong to.
    pub fn streaming_reply(&self, room_id: &str, thread_id: Option<&str>, agent_id: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT id FROM messages
                 WHERE room_id = ?1 AND thread_id IS ?2 AND author_kind = 'agent' AND author_id = ?3
                   AND status = 'streaming'
                 ORDER BY id DESC LIMIT 1",
                params![room_id, thread_id, agent_id],
                |r| r.get(0),
            )
            .optional()?)
    }

    fn check_writable(&self, artifact: &Artifact, base_version: u32) -> Result<()> {
        if artifact.archived_at.is_some() {
            return Err(StoreError::Conflict("This artifact is archived. Unarchive it to change it.".into()));
        }
        if self.get_room(&artifact.room_id)?.archived_at.is_some() {
            return Err(StoreError::Conflict("This room is archived. Unarchive it to change its artifacts.".into()));
        }
        if base_version != artifact.current_version {
            return Err(conflict(base_version));
        }
        Ok(())
    }
}

fn conflict(base_version: u32) -> StoreError {
    StoreError::Conflict(format!(
        "This artifact changed since version {base_version}. Read the current version and apply your change to it."
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(content: &str) -> ArtifactInput {
        ArtifactInput {
            kind: ArtifactKind::Document,
            title: "Q4 plan".into(),
            description: "What we ship".into(),
            language: None,
            filename: None,
            content: content.into(),
        }
    }

    #[test]
    fn artifacts_keep_every_version_and_refuse_stale_updates() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        let place = ArtifactPlace { room_id: &room.id, ..Default::default() };
        let agent = Author::Agent { id: "a1".into() };
        let created = store.create_artifact(&place, &agent, &doc("# Plan\n"), BTreeMap::new()).unwrap();
        assert_eq!(created.current_version, 1);
        assert_eq!(created.format, "markdown");
        assert_eq!(created.size, 7);
        assert_eq!(created.created_by, agent);

        let changes = ArtifactChanges { content: Some("# Plan v2\n".into()), ..Default::default() };
        let (updated, versioned) = store.update_artifact(&created.id, 1, &Author::Me, &changes, None).unwrap();
        assert!(versioned);
        assert_eq!(updated.current_version, 2);
        assert_eq!(updated.updated_by, Author::Me);
        // Someone else's change since version 1 is never overwritten.
        let stale = ArtifactChanges { content: Some("# Mine\n".into()), ..Default::default() };
        assert!(matches!(store.update_artifact(&created.id, 1, &agent, &stale, None), Err(StoreError::Conflict(_))));
        // A rename alone adds no version; the same content again changes nothing.
        let rename = ArtifactChanges { title: Some("Q4 roadmap".into()), ..Default::default() };
        let (renamed, versioned) = store.update_artifact(&created.id, 2, &Author::Me, &rename, None).unwrap();
        assert!(!versioned);
        assert_eq!((renamed.title.as_str(), renamed.current_version), ("Q4 roadmap", 2));
        let same = ArtifactChanges { content: Some("# Plan v2\n".into()), ..Default::default() };
        assert!(!store.update_artifact(&created.id, 2, &Author::Me, &same, None).unwrap().1);

        let restored = store.restore_artifact_version(&created.id, 1, 2, &Author::Me, None).unwrap();
        assert_eq!(restored.current_version, 3);
        assert_eq!(store.artifact_content(&created.id, None).unwrap().content, "# Plan\n");
        assert_eq!(store.artifact_content(&created.id, Some(2)).unwrap().content, "# Plan v2\n");
        let versions = store.list_artifact_versions(&created.id).unwrap();
        assert_eq!(versions.iter().map(|v| v.version).collect::<Vec<_>>(), [3, 2, 1]);
        assert_eq!(versions[0].restored_from, Some(1));
        assert_eq!(versions[2].author, agent);
        assert!(store.restore_artifact_version(&created.id, 3, 3, &Author::Me, None).is_err());
    }

    #[test]
    fn artifacts_are_listed_per_room_duplicated_and_archived() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        let other = store.create_room("other", "").unwrap();
        let place = ArtifactPlace { room_id: &room.id, ..Default::default() };
        let first = store.create_artifact(&place, &Author::Me, &doc("one"), BTreeMap::new()).unwrap();
        let other_place = ArtifactPlace { room_id: &other.id, ..Default::default() };
        store.create_artifact(&other_place, &Author::Me, &doc("elsewhere"), BTreeMap::new()).unwrap();
        let copy = store.duplicate_artifact(&first.id, &Author::Me).unwrap();
        assert_eq!(copy.title, "Q4 plan (copy)");
        assert_eq!(store.list_artifacts(&room.id, false).unwrap().len(), 2);

        store.set_artifact_archived(&first.id, true).unwrap();
        assert_eq!(store.list_artifacts(&room.id, false).unwrap().len(), 1);
        assert_eq!(store.list_artifacts(&room.id, true).unwrap().len(), 2);
        // Across rooms, newest change first.
        let all = store.list_all_artifacts(true).unwrap();
        assert_eq!(all.len(), 3);
        assert!(all.iter().any(|a| a.room_id == other.id));
        assert!(all.windows(2).all(|w| w[0].updated_at >= w[1].updated_at));
        assert_eq!(store.list_all_artifacts(false).unwrap().len(), 2);
        let changes = ArtifactChanges { content: Some("two".into()), ..Default::default() };
        assert!(store.update_artifact(&first.id, 1, &Author::Me, &changes, None).is_err());

        // Bad input, and archived rooms, are refused.
        assert!(store.create_artifact(&place, &Author::Me, &doc("  "), BTreeMap::new()).is_err());
        store.set_archived(&room.id, true).unwrap();
        assert!(store.create_artifact(&place, &Author::Me, &doc("x"), BTreeMap::new()).is_err());
        // Deleting the room deletes its artifacts.
        store.delete_room(&room.id).unwrap();
        assert!(store.get_artifact(&copy.id).is_err());
    }

    #[test]
    fn deleting_an_artifact_takes_its_versions_and_card() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        let reply = store.start_agent_message(&room.id, "a1", None).unwrap();
        let place = ArtifactPlace { room_id: &room.id, message_id: Some(&reply.id), ..Default::default() };
        let by = Author::Agent { id: "a1".into() };
        let made = store.create_artifact(&place, &by, &doc("one"), BTreeMap::new()).unwrap();
        let kept = store.create_artifact(&place, &by, &doc("two"), BTreeMap::new()).unwrap();
        // Not while the agent is still writing the reply it belongs to.
        assert!(matches!(store.delete_artifact(&made.id), Err(StoreError::Conflict(_))));
        store.finish_agent_message(&reply.id, goni_core::MessageStatus::Complete, None).unwrap();
        store.delete_artifact(&made.id).unwrap();
        assert!(store.get_artifact(&made.id).is_err());
        assert!(matches!(store.delete_artifact(&made.id), Err(StoreError::NotFound(_))));
        let versions: i64 = store.conn.query_row("SELECT COUNT(*) FROM artifact_versions", [], |r| r.get(0)).unwrap();
        assert_eq!(versions, 1);
        let cards: Vec<_> = store.get_message(&reply.id).unwrap().artifacts.into_iter().map(|a| a.id).collect();
        assert_eq!(cards, [kept.id]);
    }

    #[test]
    fn replies_show_the_artifacts_made_in_them() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        let reply = store.start_agent_message(&room.id, "a1", None).unwrap();
        assert_eq!(store.streaming_reply(&room.id, None, "a1").unwrap(), Some(reply.id.clone()));
        assert_eq!(store.streaming_reply(&room.id, None, "a2").unwrap(), None);
        let place = ArtifactPlace { room_id: &room.id, thread_id: None, message_id: Some(&reply.id) };
        let agent = Author::Agent { id: "a1".into() };
        let created = store.create_artifact(&place, &agent, &doc("one"), BTreeMap::new()).unwrap();
        let message = store.get_message(&reply.id).unwrap();
        assert_eq!(message.artifacts.len(), 1);
        assert_eq!((message.artifacts[0].id.as_str(), message.artifacts[0].version), (created.id.as_str(), 1));

        // One card per artifact, at the latest version the reply made.
        let more = ArtifactChanges { content: Some("one and a half".into()), ..Default::default() };
        store.update_artifact(&created.id, 1, &agent, &more, Some(&reply.id)).unwrap();
        let message = store.get_message(&reply.id).unwrap();
        assert_eq!(message.artifacts.len(), 1);
        assert_eq!(message.artifacts[0].version, 2);

        let next = store.start_agent_message(&room.id, "a1", None).unwrap();
        let changes = ArtifactChanges { content: Some("two".into()), ..Default::default() };
        store.update_artifact(&created.id, 2, &agent, &changes, Some(&next.id)).unwrap();
        let message = store.get_message(&next.id).unwrap();
        assert_eq!(message.artifacts[0].version, 3);
        // Deleting a reply keeps the artifact.
        store.delete_message(&reply.id).unwrap();
        assert_eq!(store.get_artifact(&created.id).unwrap().message_id, None);
    }
}
