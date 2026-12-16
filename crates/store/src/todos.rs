//! Todo lists agents show under their replies, with the folder each was checked in.

use goni_core::{TodoItem, TodoList};
use rusqlite::{OptionalExtension, params};

use crate::{Result, Store, StoreError, new_id, now_ms};

/// A todo list with what Goni needs to change its files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredTodoList {
    pub list: TodoList,
    pub message_id: String,
    pub agent_id: String,
    /// The folder the items' files are relative to: the agent's working folder when it showed them.
    pub root: String,
}

impl Store {
    pub fn create_todo_list(
        &self,
        message_id: &str,
        agent_id: &str,
        root: &str,
        title: Option<&str>,
        items: &[TodoItem],
    ) -> Result<TodoList> {
        let id = new_id();
        let json = serde_json::to_string(items).map_err(|e| StoreError::Conflict(e.to_string()))?;
        self.conn.execute(
            "INSERT INTO todo_lists (id, message_id, agent_id, root, title, items, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, message_id, agent_id, root, title, json, now_ms()],
        )?;
        Ok(TodoList { id, title: title.map(str::to_owned), items: items.to_vec() })
    }

    pub fn get_todo_list(&self, id: &str) -> Result<StoredTodoList> {
        self.conn
            .query_row(
                "SELECT id, title, items, message_id, agent_id, root FROM todo_lists WHERE id = ?1",
                [id],
                |row| {
                    let items: String = row.get(2)?;
                    Ok(StoredTodoList {
                        list: TodoList {
                            id: row.get(0)?,
                            title: row.get(1)?,
                            // A malformed list only loses its items, never the message.
                            items: serde_json::from_str(&items).unwrap_or_default(),
                        },
                        message_id: row.get(3)?,
                        agent_id: row.get(4)?,
                        root: row.get(5)?,
                    })
                },
            )
            .optional()?
            .ok_or(StoreError::NotFound("Todo list"))
    }

    pub fn save_todo_items(&self, id: &str, items: &[TodoItem]) -> Result<()> {
        let json = serde_json::to_string(items).map_err(|e| StoreError::Conflict(e.to_string()))?;
        let changed = self.conn.execute("UPDATE todo_lists SET items = ?2 WHERE id = ?1", params![id, json])?;
        if changed == 0 { Err(StoreError::NotFound("Todo list")) } else { Ok(()) }
    }
}

#[cfg(test)]
mod tests {
    use goni_core::{TodoItem, TodoList};

    use crate::Store;
    use crate::tests::account_and_agent;

    #[test]
    fn a_reply_carries_its_todo_lists() {
        let store = Store::open_in_memory().unwrap();
        let (_, agent) = account_and_agent(&store);
        let room = store.create_room("general", "").unwrap();
        let reply = store.start_agent_message(&room.id, &agent.id, None).unwrap();
        let item = |text: &str, done| TodoItem { file: "Inbox.md".into(), line: 3, text: text.into(), done };
        let list = store
            .create_todo_list(&reply.id, &agent.id, "/notes", Some("Today"), &[item("Call the bank", false)])
            .unwrap();
        assert_eq!(store.get_message(&reply.id).unwrap().todos, vec![list.clone()]);

        store.save_todo_items(&list.id, &[item("Call the bank", true)]).unwrap();
        let stored = store.get_todo_list(&list.id).unwrap();
        assert_eq!((stored.root.as_str(), stored.message_id.as_str()), ("/notes", reply.id.as_str()));
        assert_eq!(
            store.get_message(&reply.id).unwrap().todos,
            vec![TodoList { items: vec![item("Call the bank", true)], ..list.clone() }]
        );
        // Other messages have none.
        let mine = store.post_message(&room.id, &goni_core::Author::Me, "hi", None).unwrap();
        assert!(store.get_message(&mine.id).unwrap().todos.is_empty());
        assert!(store.get_todo_list("nope").is_err());
    }
}
