//! Which finished agent messages I haven't seen yet. A message becomes unread when an agent
//! finishes it, not when it starts, so a reply that ends after I left its room still counts.

use goni_core::UnreadMessage;

use crate::{Result, Store};

impl Store {
    /// The agent messages I haven't seen, oldest first.
    pub fn list_unread(&self) -> Result<Vec<UnreadMessage>> {
        let mut stmt =
            self.conn.prepare_cached("SELECT id, room_id, thread_id FROM messages WHERE unread = 1 ORDER BY id")?;
        let rows = stmt
            .query_map([], |r| Ok(UnreadMessage { message_id: r.get(0)?, room_id: r.get(1)?, thread_id: r.get(2)? }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Marks messages as seen. Ones that are gone or already seen are skipped.
    pub fn mark_read(&self, message_ids: &[String]) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        {
            let mut stmt = tx.prepare_cached("UPDATE messages SET unread = 0 WHERE id = ?1 AND unread = 1")?;
            for id in message_ids {
                stmt.execute([id])?;
            }
        }
        Ok(tx.commit()?)
    }
}

#[cfg(test)]
mod tests {
    use goni_core::{Author, MessageStatus};

    use crate::Store;

    #[test]
    fn finished_agent_messages_are_unread_until_seen() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        let ids = || store.list_unread().unwrap().into_iter().map(|u| u.message_id).collect::<Vec<_>>();

        let mine = store.post_message(&room.id, &Author::Me, "hi", None).unwrap();
        let reply = store.start_agent_message(&room.id, "a", None).unwrap();
        assert!(ids().is_empty(), "my messages and unfinished replies don't count");

        store.finish_agent_message(&reply.id, MessageStatus::Complete, None).unwrap();
        let failed = store.start_agent_message(&room.id, "a", Some(&mine.id)).unwrap();
        store.finish_agent_message(&failed.id, MessageStatus::Failed, Some("Oops")).unwrap();
        let stopped = store.start_agent_message(&room.id, "a", None).unwrap();
        store.finish_agent_message(&stopped.id, MessageStatus::Cancelled, None).unwrap();
        let posted = store.post_handoff(&room.id, "a", "done", 1, None, None).unwrap();
        assert_eq!(ids(), [reply.id.clone(), failed.id.clone(), posted.id.clone()], "a reply I stopped isn't news");
        assert_eq!(store.list_unread().unwrap()[1].thread_id.as_deref(), Some(mine.id.as_str()));

        store.mark_read(&[reply.id, posted.id, "gone".into()]).unwrap();
        assert_eq!(ids(), [failed.id]);
        // Deleting the message that started the thread takes its replies along.
        store.delete_message(&mine.id).unwrap();
        assert!(ids().is_empty());
    }
}
