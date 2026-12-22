//! Phones I paired. The Mac's own key is in the Keychain; a phone's public key is no secret.

use goni_core::{Author, Message, TimestampMs};
use rusqlite::{OptionalExtension, Row, params};

use crate::{Result, Store, StoreError, new_id, now_ms};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PhoneRow {
    pub id: String,
    pub name: String,
    pub added_at: TimestampMs,
    pub last_seen_at: TimestampMs,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PhoneSettings {
    /// Phones may connect.
    pub on: bool,
    /// Keep this Mac awake for them while it is plugged in.
    pub keep_awake: bool,
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<PhoneRow> {
    Ok(PhoneRow { id: row.get(0)?, name: row.get(1)?, added_at: row.get(2)?, last_seen_at: row.get(3)? })
}

impl Store {
    pub fn phone_settings(&self) -> Result<PhoneSettings> {
        let is_on = |key| Ok::<_, StoreError>(self.setting(key)?.as_deref() == Some("1"));
        Ok(PhoneSettings { on: is_on("phones_on")?, keep_awake: is_on("phones_keep_awake")? })
    }

    pub fn save_phone_settings(&self, settings: PhoneSettings) -> Result<()> {
        self.set_setting("phones_on", if settings.on { "1" } else { "0" })?;
        self.set_setting("phones_keep_awake", if settings.keep_awake { "1" } else { "0" })
    }

    pub fn phones(&self) -> Result<Vec<PhoneRow>> {
        let mut stmt =
            self.conn.prepare_cached("SELECT id, name, added_at, last_seen_at FROM phones ORDER BY added_at, id")?;
        let rows = stmt.query_map([], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The id of the phone with this public key.
    pub fn phone_with_key(&self, key: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT id FROM phones WHERE public_key = ?1", [key], |r| r.get(0)).optional()?)
    }

    /// Adds a phone, or renames it if it pairs again.
    pub fn add_phone(&self, name: &str, key: &str) -> Result<String> {
        self.conn.execute(
            "INSERT INTO phones (id, name, public_key, added_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?4)
             ON CONFLICT (public_key) DO UPDATE SET name = excluded.name",
            params![new_id(), name, key, now_ms()],
        )?;
        self.phone_with_key(key)?.ok_or(StoreError::NotFound("Phone"))
    }

    pub fn phone_seen(&self, id: &str) -> Result<()> {
        self.conn.execute("UPDATE phones SET last_seen_at = ?2 WHERE id = ?1", params![id, now_ms()])?;
        Ok(())
    }

    pub fn remove_phone(&self, id: &str) -> Result<()> {
        self.conn.execute("DELETE FROM phones WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Posts my message from a phone. If the phone already sent it (it lost the connection before the
    /// answer came), returns that message and `false`.
    pub fn post_from_phone(
        &self,
        phone_id: &str,
        post_id: &str,
        room_id: &str,
        thread_id: Option<&str>,
        body: &str,
        attachment_ids: &[String],
    ) -> Result<(Message, bool)> {
        let earlier: Option<String> = self
            .conn
            .query_row(
                "SELECT message_id FROM phone_posts WHERE phone_id = ?1 AND post_id = ?2",
                [phone_id, post_id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = earlier {
            return Ok((self.get_message(&id)?, false));
        }
        let message = self.post_message_with(room_id, &Author::Me, body, thread_id, attachment_ids, None)?;
        self.conn.execute(
            "INSERT INTO phone_posts (phone_id, post_id, message_id) VALUES (?1, ?2, ?3)",
            [phone_id, post_id, &message.id],
        )?;
        Ok((message, true))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phones_are_kept_by_key_until_removed() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.phone_settings().unwrap(), PhoneSettings::default());
        let settings = PhoneSettings { on: true, keep_awake: true };
        store.save_phone_settings(settings).unwrap();
        assert_eq!(store.phone_settings().unwrap(), settings);

        let id = store.add_phone("iPhone", "aa").unwrap();
        assert_eq!(store.add_phone("My iPhone", "aa").unwrap(), id, "pairing again keeps it");
        let other = store.add_phone("Pixel", "bb").unwrap();
        assert_eq!(store.phones().unwrap().iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["My iPhone", "Pixel"]);
        store.phone_seen(&id).unwrap();
        store.remove_phone(&id).unwrap();
        assert_eq!(store.phone_with_key("aa").unwrap(), None);
        assert_eq!(store.phone_with_key("bb").unwrap(), Some(other));
    }

    #[test]
    fn a_phone_never_posts_twice() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("dev", "").unwrap();
        let (a, b) = (store.add_phone("a", "aa").unwrap(), store.add_phone("b", "bb").unwrap());
        let post = |phone: &str, id: &str| store.post_from_phone(phone, id, &room.id, None, "hi", &[]).unwrap();
        let (first, new) = post(&a, "1");
        assert!(new);
        let (again, new) = post(&a, "1");
        assert!(!new && again.id == first.id);
        assert!(post(&a, "2").1 && post(&b, "1").1, "other posts and phones are their own");
        assert_eq!(store.list_messages(&room.id, None, 10).unwrap().len(), 3);
        // Removing a phone or a room leaves nothing behind that stands in the way.
        store.remove_phone(&a).unwrap();
        store.delete_room(&room.id).unwrap();
    }
}
