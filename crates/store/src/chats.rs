//! A multi-threaded agent's chats. Each is a thread in its direct messages: the message that
//! started it, plus a title kept here. One-conversation agents have none.

use goni_core::{Author, Chat, Message};
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::{Result, Store, StoreError};

/// What the messages from before an agent became multi-threaded are kept under.
const EARLIER_TITLE: &str = "Earlier messages";

const CHAT_COLUMNS: &str = "c.id, m.room_id, c.title, m.created_at,
    COALESCE((SELECT MAX(t.created_at) FROM messages t WHERE t.thread_id = c.id), m.created_at),
    c.pinned_at";

fn chat_from_row(row: &Row<'_>) -> rusqlite::Result<Chat> {
    Ok(Chat {
        id: row.get(0)?,
        room_id: row.get(1)?,
        title: row.get(2)?,
        created_at: row.get(3)?,
        last_activity_at: row.get(4)?,
        pinned_at: row.get(5)?,
    })
}

/// Records that a message starts a chat.
pub(crate) fn insert(conn: &Connection, message_id: &str, title: &str) -> rusqlite::Result<()> {
    conn.execute("INSERT INTO chats (id, title) VALUES (?1, ?2)", params![message_id, title])?;
    Ok(())
}

/// Keeps what an agent's direct messages hold outside its chats as one chat, with its threads
/// folded in by time. For an agent that just became multi-threaded.
pub(crate) fn adopt_timeline(conn: &Connection, agent_id: &str) -> rusqlite::Result<()> {
    let loose = "SELECT m.id FROM messages m JOIN rooms r ON r.id = m.room_id
                 WHERE r.dm_agent_id = ?1 AND m.thread_id IS NULL AND m.id NOT IN (SELECT id FROM chats)
                 ORDER BY m.id";
    let ids: Vec<String> =
        conn.prepare(loose)?.query_map([agent_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let Some(root) = ids.first() else { return Ok(()) };
    for id in &ids {
        conn.execute("UPDATE messages SET thread_id = ?1 WHERE thread_id = ?2 AND ?1 != ?2", params![root, id])?;
        conn.execute("UPDATE artifacts SET thread_id = ?1 WHERE thread_id = ?2", params![root, id])?;
        conn.execute("UPDATE messages SET thread_id = ?1 WHERE id = ?2 AND ?1 != ?2", params![root, id])?;
    }
    conn.execute(
        "UPDATE artifacts SET thread_id = ?1 WHERE thread_id IS NULL AND message_id IN
            (SELECT id FROM messages WHERE id = ?1 OR thread_id = ?1)",
        [root],
    )?;
    insert(conn, root, EARLIER_TITLE)
}

impl Store {
    /// Whether this is the direct messages of a multi-threaded agent: then every message outside
    /// a thread starts a chat.
    pub fn has_chats(&self, room_id: &str) -> Result<bool> {
        let threaded: Option<bool> = self
            .conn
            .query_row(
                "SELECT a.threaded FROM rooms r JOIN agents a ON a.id = r.dm_agent_id WHERE r.id = ?1",
                [room_id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(threaded.unwrap_or(false))
    }

    /// The chats in an agent's direct messages: pinned ones (latest pinned first), then the rest,
    /// most recently active first.
    pub fn list_chats(&self, room_id: &str) -> Result<Vec<Chat>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {CHAT_COLUMNS} FROM chats c JOIN messages m ON m.id = c.id
             WHERE m.room_id = ?1 ORDER BY c.pinned_at IS NULL, c.pinned_at DESC, 5 DESC, c.id DESC"
        ))?;
        let rows = stmt.query_map([room_id], chat_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn rename_chat(&self, id: &str, title: &str) -> Result<Chat> {
        let title = goni_core::chat_title(title)?;
        if self.conn.execute("UPDATE chats SET title = ?2 WHERE id = ?1", params![id, title])? == 0 {
            return Err(StoreError::NotFound("Chat"));
        }
        self.get_chat(id)
    }

    /// Pins a chat to the top of its list, or unpins it.
    pub fn set_chat_pinned(&self, id: &str, pinned: bool) -> Result<Chat> {
        // Pinning again keeps the first time.
        self.conn.execute(
            "UPDATE chats SET pinned_at = CASE WHEN ?2 THEN COALESCE(pinned_at, ?3) END WHERE id = ?1",
            params![id, pinned, crate::now_ms()],
        )?;
        self.get_chat(id)
    }

    fn get_chat(&self, id: &str) -> Result<Chat> {
        self.conn
            .query_row(
                &format!("SELECT {CHAT_COLUMNS} FROM chats c JOIN messages m ON m.id = c.id WHERE c.id = ?1"),
                [id],
                chat_from_row,
            )
            .optional()?
            .ok_or(StoreError::NotFound("Chat"))
    }

    /// Starts a chat for a scheduled job: its first message is the job's task, marked with the job.
    pub fn start_job_chat(&self, room_id: &str, schedule_id: &str, title: &str, task: &str) -> Result<Message> {
        // A task may be longer than a message; the agent gets all of it from the job.
        let shown = task.chars().take(goni_core::MESSAGE_BODY_MAX).collect::<String>();
        let message = self.post_message(room_id, &Author::Me, &shown, None)?;
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE messages SET schedule_id = ?2, schedule_title = ?3 WHERE id = ?1",
            params![message.id, schedule_id, title],
        )?;
        tx.execute("UPDATE chats SET title = ?2 WHERE id = ?1", params![message.id, title])?;
        tx.commit()?;
        self.get_message(&message.id)
    }
}

#[cfg(test)]
mod tests {
    use goni_core::{MessageStatus, Provider, Repeat, When};

    use super::*;
    use crate::AgentInput;

    fn setup(threaded: bool) -> (Store, AgentInput, String, String) {
        let store = Store::open_in_memory().unwrap();
        let account = store.create_account(Provider::Claude, "Max", "/tmp/x", false).unwrap();
        let mut input = AgentInput::new("claude", &account.id, "", "/tmp");
        input.threaded = threaded;
        let agent = store.create_agent(&input).unwrap();
        assert_eq!(agent.threaded, threaded);
        let dm = store.open_dm(&agent.id).unwrap();
        (store, input, agent.id, dm.id)
    }

    fn reply(store: &Store, dm: &str, agent: &str, thread: Option<&str>, text: &str) -> String {
        let m = store.start_agent_message(dm, agent, thread).unwrap();
        store.save_agent_progress(&m.id, text, &[]).unwrap();
        store.finish_agent_message(&m.id, MessageStatus::Complete, None).unwrap();
        m.id
    }

    #[test]
    fn each_message_outside_a_thread_starts_a_chat() {
        let (store, _, agent, dm) = setup(true);
        let a = store.post_message(&dm, &Author::Me, "## Plan my trip\nto Rome", None).unwrap();
        let b = store.post_message(&dm, &Author::Me, "Fix the bug", None).unwrap();
        reply(&store, &dm, &agent, Some(&a.id), "Sure");
        store.post_message(&dm, &Author::Me, "And Naples", Some(&a.id)).unwrap();
        let titles: Vec<_> = store.list_chats(&dm).unwrap().into_iter().map(|c| (c.id, c.title)).collect();
        assert_eq!(titles.len(), 2);
        assert!(titles.contains(&(a.id.clone(), "Plan my trip".into())));
        assert!(titles.contains(&(b.id.clone(), "Fix the bug".into())));
        // A chat sees only its own messages.
        let seen = store.context_for_agent(&dm, &agent, Some(&b.id), 50).unwrap();
        assert_eq!(seen.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), ["Fix the bug"]);

        assert_eq!(store.rename_chat(&a.id, " Italy ").unwrap().title, "Italy");
        assert!(store.rename_chat(&a.id, "  ").is_err());
        // A pinned chat goes first, whatever happens in the others.
        assert!(store.set_chat_pinned(&a.id, true).unwrap().pinned_at.is_some());
        let newest = store.post_message(&dm, &Author::Me, "Newest", None).unwrap();
        assert_eq!(store.list_chats(&dm).unwrap()[0].id, a.id);
        assert_eq!(store.set_chat_pinned(&a.id, false).unwrap().pinned_at, None);
        assert_eq!(store.list_chats(&dm).unwrap()[0].id, newest.id);
        assert!(store.set_chat_pinned("nope", true).is_err());
        store.delete_message(&newest.id).unwrap();
        store.delete_message(&a.id).unwrap();
        assert_eq!(store.list_chats(&dm).unwrap().len(), 1);
    }

    #[test]
    fn one_conversation_agents_and_rooms_have_no_chats() {
        let (store, _, _, dm) = setup(false);
        store.post_message(&dm, &Author::Me, "Hi", None).unwrap();
        let room = store.create_room("dev", "").unwrap();
        store.post_message(&room.id, &Author::Me, "Hi", None).unwrap();
        assert!(store.list_chats(&dm).unwrap().is_empty());
        assert!(store.list_chats(&room.id).unwrap().is_empty());
        assert!(!store.has_chats(&room.id).unwrap());
    }

    #[test]
    fn becoming_multi_threaded_keeps_the_old_conversation_as_one_chat() {
        let (store, mut input, agent, dm) = setup(false);
        let first = store.post_message(&dm, &Author::Me, "One", None).unwrap();
        let second = reply(&store, &dm, &agent, None, "Two");
        store.post_message(&dm, &Author::Me, "Three", Some(&second)).unwrap();
        reply(&store, &dm, &agent, None, "Four");

        input.threaded = true;
        store.update_agent(&agent, &input).unwrap();
        let chats = store.list_chats(&dm).unwrap();
        assert_eq!(chats.len(), 1);
        assert_eq!((chats[0].id.as_str(), chats[0].title.as_str()), (first.id.as_str(), "Earlier messages"));
        let bodies: Vec<_> = store.list_thread(&first.id, 100).unwrap().into_iter().map(|m| m.body).collect();
        assert_eq!(bodies, ["One", "Two", "Three", "Four"]);

        // Off and on again: existing chats stay, and only what came in between is gathered.
        store.post_message(&dm, &Author::Me, "A chat", None).unwrap();
        input.threaded = false;
        store.update_agent(&agent, &input).unwrap();
        assert_eq!(store.list_messages(&dm, None, 50).unwrap().len(), 2);
        store.post_message(&dm, &Author::Me, "In between", None).unwrap();
        input.threaded = true;
        store.update_agent(&agent, &input).unwrap();
        assert_eq!(store.list_chats(&dm).unwrap().len(), 3);
        // Saving it again changes nothing.
        store.update_agent(&agent, &input).unwrap();
        assert_eq!(store.list_chats(&dm).unwrap().len(), 3);
    }

    #[test]
    fn a_scheduled_job_starts_its_own_chat() {
        let (store, _, agent, dm) = setup(true);
        let job = store
            .create_schedule(&crate::ScheduleInput {
                agent_id: agent,
                room_id: None,
                title: "Morning news".into(),
                task: "Sum up the news".into(),
                when: When { repeat: Repeat::Daily, time: "08:00".into(), date: None, weekday: None },
                enabled: true,
            })
            .unwrap();
        let long = "x".repeat(goni_core::MESSAGE_BODY_MAX + 5);
        let root = store.start_job_chat(&dm, &job.id, &job.title, &long).unwrap();
        assert_eq!(root.schedule_title.as_deref(), Some("Morning news"));
        assert_eq!(store.list_chats(&dm).unwrap()[0].title, "Morning news");
        // Not listed as something I wrote.
        assert!(store.list_activity(&Default::default()).unwrap().is_empty());
    }
}
