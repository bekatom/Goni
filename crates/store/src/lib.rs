//! Goni's local SQLite store: rooms and messages, with full-text search.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use goni_core::{Author, Message, Room, TimestampMs, ValidationError};
use rusqlite::{Connection, OptionalExtension, Row, params};

mod migrations;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error(transparent)]
    Invalid(#[from] ValidationError),
    #[error("{0} not found")]
    NotFound(&'static str),
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
}

pub type Result<T> = std::result::Result<T, StoreError>;

pub struct Store {
    conn: Connection,
}

fn now_ms() -> TimestampMs {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX)).unwrap_or(0)
}

fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

const ROOM_COLUMNS: &str = "r.id, r.name, r.topic, r.created_at,
    COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.room_id = r.id), r.created_at)";

fn room_from_row(row: &Row<'_>) -> rusqlite::Result<Room> {
    Ok(Room {
        id: row.get(0)?,
        name: row.get(1)?,
        topic: row.get(2)?,
        created_at: row.get(3)?,
        last_activity_at: row.get(4)?,
    })
}

fn message_from_row(row: &Row<'_>) -> rusqlite::Result<Message> {
    let kind: String = row.get(2)?;
    let author_id: Option<String> = row.get(3)?;
    let author = match (kind.as_str(), author_id) {
        ("agent", Some(id)) => Author::Agent { id },
        _ => Author::Me,
    };
    Ok(Message { id: row.get(0)?, room_id: row.get(1)?, author, body: row.get(4)?, created_at: row.get(5)? })
}

impl Store {
    /// Opens (or creates) the database file and brings its schema up to date.
    pub fn open(path: &Path) -> Result<Self> {
        Self::init(Connection::open(path)?)
    }

    /// An in-memory store, for tests.
    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        migrations::run(&mut conn)?;
        Ok(Self { conn })
    }

    pub fn create_room(&self, name: &str, topic: &str) -> Result<Room> {
        let name = goni_core::room_name(name)?;
        let topic = goni_core::room_topic(topic)?;
        let id = new_id();
        let now = now_ms();
        self.conn.execute(
            "INSERT INTO rooms (id, name, topic, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![id, name, topic, now],
        )?;
        Ok(Room { id, name, topic, created_at: now, last_activity_at: now })
    }

    pub fn get_room(&self, id: &str) -> Result<Room> {
        self.conn
            .query_row(&format!("SELECT {ROOM_COLUMNS} FROM rooms r WHERE r.id = ?1"), [id], room_from_row)
            .optional()?
            .ok_or(StoreError::NotFound("Room"))
    }

    /// Rooms, most recently active first.
    pub fn list_rooms(&self) -> Result<Vec<Room>> {
        let mut stmt =
            self.conn.prepare_cached(&format!("SELECT {ROOM_COLUMNS} FROM rooms r ORDER BY 5 DESC, r.id DESC"))?;
        let rows = stmt.query_map([], room_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn update_room(&self, id: &str, name: &str, topic: &str) -> Result<Room> {
        let name = goni_core::room_name(name)?;
        let topic = goni_core::room_topic(topic)?;
        let changed =
            self.conn.execute("UPDATE rooms SET name = ?2, topic = ?3 WHERE id = ?1", params![id, name, topic])?;
        if changed == 0 {
            return Err(StoreError::NotFound("Room"));
        }
        self.get_room(id)
    }

    /// Deletes a room and all its messages.
    pub fn delete_room(&self, id: &str) -> Result<()> {
        let changed = self.conn.execute("DELETE FROM rooms WHERE id = ?1", [id])?;
        if changed == 0 {
            return Err(StoreError::NotFound("Room"));
        }
        Ok(())
    }

    pub fn post_message(&self, room_id: &str, author: &Author, body: &str) -> Result<Message> {
        let body = goni_core::message_body(body)?;
        let exists: bool =
            self.conn.query_row("SELECT EXISTS(SELECT 1 FROM rooms WHERE id = ?1)", [room_id], |r| r.get(0))?;
        if !exists {
            return Err(StoreError::NotFound("Room"));
        }
        let (kind, author_id) = match author {
            Author::Me => ("me", None),
            Author::Agent { id } => ("agent", Some(id.as_str())),
        };
        let id = new_id();
        let now = now_ms();
        self.conn.execute(
            "INSERT INTO messages (id, room_id, author_kind, author_id, body, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, room_id, kind, author_id, body, now],
        )?;
        Ok(Message { id, room_id: room_id.to_owned(), author: author.clone(), body, created_at: now })
    }

    /// Up to `limit` messages of a room older than the message `before` (or the newest ones),
    /// returned oldest first, ready to display.
    pub fn list_messages(&self, room_id: &str, before: Option<&str>, limit: u32) -> Result<Vec<Message>> {
        let limit = limit.clamp(1, 500);
        let mut stmt = self.conn.prepare_cached(
            "SELECT id, room_id, author_kind, author_id, body, created_at FROM messages
             WHERE room_id = ?1 AND (?2 IS NULL OR id < ?2)
             ORDER BY id DESC LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![room_id, before, limit], message_from_row)?;
        let mut messages: Vec<Message> = rows.collect::<rusqlite::Result<_>>()?;
        messages.reverse();
        Ok(messages)
    }

    /// Full-text search over all message bodies, best matches first.
    /// Each word of `query` is matched as a prefix; FTS syntax in it is not interpreted.
    pub fn search_messages(&self, query: &str, limit: u32) -> Result<Vec<Message>> {
        let fts_query = query
            .split_whitespace()
            .map(|word| format!("\"{}\"*", word.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(" ");
        if fts_query.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare_cached(
            "SELECT m.id, m.room_id, m.author_kind, m.author_id, m.body, m.created_at
             FROM messages_fts f JOIN messages m ON m.rowid = f.rowid
             WHERE messages_fts MATCH ?1 ORDER BY rank LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![fts_query, limit.clamp(1, 200)], message_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rooms_round_trip() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room(" general ", "Daily work").unwrap();
        assert_eq!(room.name, "general");
        assert_eq!(store.list_rooms().unwrap(), vec![room.clone()]);

        let renamed = store.update_room(&room.id, "ზოგადი", "").unwrap();
        assert_eq!(renamed.name, "ზოგადი");

        store.delete_room(&room.id).unwrap();
        assert!(store.list_rooms().unwrap().is_empty());
        assert!(matches!(store.delete_room(&room.id), Err(StoreError::NotFound(_))));
    }

    #[test]
    fn invalid_names_are_rejected() {
        let store = Store::open_in_memory().unwrap();
        assert!(matches!(store.create_room("  ", ""), Err(StoreError::Invalid(_))));
    }

    #[test]
    fn messages_page_oldest_first() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        let ids: Vec<String> =
            (0..5).map(|i| store.post_message(&room.id, &Author::Me, &format!("m{i}")).unwrap().id).collect();

        let latest = store.list_messages(&room.id, None, 2).unwrap();
        assert_eq!(latest.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), ["m3", "m4"]);

        let older = store.list_messages(&room.id, Some(&ids[3]), 10).unwrap();
        assert_eq!(older.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), ["m0", "m1", "m2"]);
    }

    #[test]
    fn posting_to_a_missing_room_fails() {
        let store = Store::open_in_memory().unwrap();
        assert!(matches!(store.post_message("nope", &Author::Me, "hi"), Err(StoreError::NotFound(_))));
    }

    #[test]
    fn deleting_a_room_deletes_its_messages_and_index() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        store.post_message(&room.id, &Author::Me, "postgres migration plan").unwrap();
        store.delete_room(&room.id).unwrap();
        assert!(store.search_messages("postgres", 10).unwrap().is_empty());
    }

    #[test]
    fn search_matches_prefixes_and_ignores_fts_syntax() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        store.post_message(&room.id, &Author::Me, "We should migrate to Postgres").unwrap();
        store.post_message(&room.id, &Author::Agent { id: "a1".into() }, "Unrelated note").unwrap();

        let hits = store.search_messages("postg migr", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].author, Author::Me);
        assert!(store.search_messages("\" OR NEAR(", 10).unwrap().is_empty());
        assert!(store.search_messages("   ", 10).unwrap().is_empty());
    }

    #[test]
    fn agent_author_round_trips() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        store.post_message(&room.id, &Author::Agent { id: "claude-1".into() }, "hello").unwrap();
        let messages = store.list_messages(&room.id, None, 10).unwrap();
        assert_eq!(messages[0].author, Author::Agent { id: "claude-1".into() });
    }

    #[test]
    fn reopening_a_file_keeps_data() {
        let dir = std::env::temp_dir().join(format!("goni-store-test-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("goni.db");
        let room_id = Store::open(&path).unwrap().create_room("general", "").unwrap().id;
        let store = Store::open(&path).unwrap();
        assert_eq!(store.get_room(&room_id).unwrap().name, "general");
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
