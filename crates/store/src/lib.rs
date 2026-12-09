//! Goni's local SQLite store: rooms and messages, with full-text search.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use goni_core::{
    Account, Agent, Author, Message, MessageStatus, Provider, Room, SearchHit, Settings, TimestampMs, ToolStep,
    ValidationError,
};
use rusqlite::{Connection, OptionalExtension, Row, params};

mod memory;
mod migrations;

pub use memory::{MemoryFilter, MemoryInput};

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error(transparent)]
    Invalid(#[from] ValidationError),
    #[error("{0} not found")]
    NotFound(&'static str),
    #[error("{0}")]
    Conflict(String),
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
}

pub type Result<T> = std::result::Result<T, StoreError>;

/// What I fill in when creating or editing an agent.
#[derive(Debug, Clone, Default)]
pub struct AgentInput {
    pub name: String,
    pub account_id: String,
    pub instructions: String,
    pub working_dir: String,
    /// Blank for the account's default model.
    pub model: String,
    /// Blank for none.
    pub fallback_account_id: String,
}

impl AgentInput {
    pub fn new(name: &str, account_id: &str, instructions: &str, working_dir: &str) -> Self {
        Self {
            name: name.to_owned(),
            account_id: account_id.to_owned(),
            instructions: instructions.to_owned(),
            working_dir: working_dir.to_owned(),
            model: String::new(),
            fallback_account_id: String::new(),
        }
    }
}

pub struct Store {
    conn: Connection,
}

pub fn now_ms() -> TimestampMs {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX)).unwrap_or(0)
}

fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

const ROOM_COLUMNS: &str = "r.id, r.name, r.topic, r.created_at,
    COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.room_id = r.id), r.created_at), r.dm_agent_id";

fn room_from_row(row: &Row<'_>) -> rusqlite::Result<Room> {
    Ok(Room {
        id: row.get(0)?,
        name: row.get(1)?,
        topic: row.get(2)?,
        created_at: row.get(3)?,
        last_activity_at: row.get(4)?,
        dm_agent_id: row.get(5)?,
    })
}

const MESSAGE_COLUMNS: &str = "m.id, m.room_id, m.author_kind, m.author_id, m.body, m.created_at, m.status,
    m.steps, m.error, m.hops, m.thread_id,
    (SELECT COUNT(*) FROM messages t WHERE t.thread_id = m.id),
    (SELECT MAX(t.created_at) FROM messages t WHERE t.thread_id = m.id)";
/// Index of the first column after [`MESSAGE_COLUMNS`].
const AFTER_MESSAGE_COLUMNS: usize = 13;

/// SQL that keeps messages of one conversation: the room timeline when `?thread` is NULL,
/// otherwise the thread's first message and its replies. `{t}` is the table alias.
fn in_conversation(t: &str, thread_param: &str) -> String {
    format!(
        "(({thread_param} IS NULL AND {t}.thread_id IS NULL) OR {t}.id = {thread_param} OR {t}.thread_id = {thread_param})"
    )
}

/// Longest text an agent may write into one message.
const AGENT_BODY_MAX_BYTES: usize = 400_000;

fn message_from_row(row: &Row<'_>) -> rusqlite::Result<Message> {
    let kind: String = row.get(2)?;
    let author_id: Option<String> = row.get(3)?;
    let author = match (kind.as_str(), author_id) {
        ("agent", Some(id)) => Author::Agent { id },
        _ => Author::Me,
    };
    let status: String = row.get(6)?;
    let steps: String = row.get(7)?;
    let status = MessageStatus::parse(&status);
    let error: Option<String> = row.get(8)?;
    let error_action = match (&status, &error) {
        (MessageStatus::Failed, Some(error)) => Some(goni_core::error_action(error)),
        _ => None,
    };
    Ok(Message {
        id: row.get(0)?,
        room_id: row.get(1)?,
        author,
        body: row.get(4)?,
        created_at: row.get(5)?,
        status,
        // A malformed column only loses the step list, never the message.
        steps: serde_json::from_str(&steps).unwrap_or_default(),
        error,
        hops: row.get(9)?,
        error_action,
        thread_id: row.get(10)?,
        reply_count: row.get(11)?,
        last_reply_at: row.get(12)?,
    })
}

const ACCOUNT_COLUMNS: &str = "id, provider, label, config_dir, shared_config, created_at";

fn account_from_row(row: &Row<'_>) -> rusqlite::Result<Account> {
    let provider: String = row.get(1)?;
    Ok(Account {
        id: row.get(0)?,
        provider: Provider::parse(&provider).unwrap_or(Provider::Claude),
        label: row.get(2)?,
        config_dir: row.get(3)?,
        shared_config: row.get(4)?,
        created_at: row.get(5)?,
    })
}

const AGENT_COLUMNS: &str = "id, name, account_id, instructions, working_dir, created_at, model, fallback_account_id";

fn agent_from_row(row: &Row<'_>) -> rusqlite::Result<Agent> {
    Ok(Agent {
        id: row.get(0)?,
        name: row.get(1)?,
        account_id: row.get(2)?,
        instructions: row.get(3)?,
        working_dir: row.get(4)?,
        model: row.get(6)?,
        fallback_account_id: row.get(7)?,
        created_at: row.get(5)?,
    })
}

fn truncate_utf8(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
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
        Ok(Room { id, name, topic, created_at: now, last_activity_at: now, dm_agent_id: None })
    }

    /// The direct-message room with an agent, created the first time.
    pub fn open_dm(&self, agent_id: &str) -> Result<Room> {
        let agent = self.get_agent(agent_id)?;
        let existing: Option<String> =
            self.conn.query_row("SELECT id FROM rooms WHERE dm_agent_id = ?1", [agent_id], |r| r.get(0)).optional()?;
        if let Some(id) = existing {
            return self.get_room(&id);
        }
        let id = new_id();
        self.conn.execute(
            "INSERT INTO rooms (id, name, topic, created_at, dm_agent_id) VALUES (?1, ?2, '', ?3, ?4)",
            params![id, agent.name, now_ms(), agent_id],
        )?;
        self.get_room(&id)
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

    /// Checks that `thread_id` names a message in the room that can start a thread (a message
    /// in the room's timeline, not a reply itself).
    fn check_thread(&self, room_id: &str, thread_id: Option<&str>) -> Result<()> {
        let Some(thread_id) = thread_id else { return Ok(()) };
        let ok: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM messages WHERE id = ?1 AND room_id = ?2 AND thread_id IS NULL)",
            params![thread_id, room_id],
            |r| r.get(0),
        )?;
        if ok { Ok(()) } else { Err(StoreError::NotFound("Thread")) }
    }

    /// Posts a message to a room's timeline, or to a thread in it.
    pub fn post_message(&self, room_id: &str, author: &Author, body: &str, thread_id: Option<&str>) -> Result<Message> {
        let body = goni_core::message_body(body)?;
        let exists: bool =
            self.conn.query_row("SELECT EXISTS(SELECT 1 FROM rooms WHERE id = ?1)", [room_id], |r| r.get(0))?;
        if !exists {
            return Err(StoreError::NotFound("Room"));
        }
        self.check_thread(room_id, thread_id)?;
        let (kind, author_id) = match author {
            Author::Me => ("me", None),
            Author::Agent { id } => ("agent", Some(id.as_str())),
        };
        let id = new_id();
        let now = now_ms();
        self.conn.execute(
            "INSERT INTO messages (id, room_id, author_kind, author_id, body, created_at, thread_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, room_id, kind, author_id, body, now, thread_id],
        )?;
        self.get_message(&id)
    }

    /// A message an agent posts with the `room` tool, `hops` hand-offs deep. `note` explains why
    /// the agents it mentions were not started, if they were not.
    pub fn post_handoff(
        &self,
        room_id: &str,
        agent_id: &str,
        body: &str,
        hops: u32,
        note: Option<&str>,
        thread_id: Option<&str>,
    ) -> Result<Message> {
        let body = goni_core::message_body(body)?;
        self.check_thread(room_id, thread_id)?;
        let id = new_id();
        self.conn.execute(
            "INSERT INTO messages (id, room_id, author_kind, author_id, body, created_at, hops, error, thread_id)
             SELECT ?1, id, 'agent', ?3, ?4, ?5, ?6, ?7, ?8 FROM rooms WHERE id = ?2",
            params![id, room_id, agent_id, body, now_ms(), hops, note, thread_id],
        )?;
        self.get_message(&id).map_err(|_| StoreError::NotFound("Room"))
    }

    pub fn get_message(&self, id: &str) -> Result<Message> {
        self.conn
            .query_row(&format!("SELECT {MESSAGE_COLUMNS} FROM messages m WHERE m.id = ?1"), [id], message_from_row)
            .optional()?
            .ok_or(StoreError::NotFound("Message"))
    }

    /// Starts an empty, streaming message from an agent.
    pub fn start_agent_message(&self, room_id: &str, agent_id: &str, thread_id: Option<&str>) -> Result<Message> {
        self.check_thread(room_id, thread_id)?;
        let id = new_id();
        let now = now_ms();
        self.conn.execute(
            "INSERT INTO messages (id, room_id, author_kind, author_id, body, created_at, status, thread_id)
             VALUES (?1, ?2, 'agent', ?3, '', ?4, 'streaming', ?5)",
            params![id, room_id, agent_id, now, thread_id],
        )?;
        self.get_message(&id)
    }

    /// Saves what an agent has written so far.
    pub fn save_agent_progress(&self, id: &str, body: &str, steps: &[ToolStep]) -> Result<()> {
        let steps = serde_json::to_string(steps).unwrap_or_else(|_| "[]".to_owned());
        self.conn.execute(
            "UPDATE messages SET body = ?2, steps = ?3 WHERE id = ?1",
            params![id, truncate_utf8(body, AGENT_BODY_MAX_BYTES), steps],
        )?;
        Ok(())
    }

    /// Ends an agent message with its final status (and an error when it failed).
    pub fn finish_agent_message(&self, id: &str, status: MessageStatus, error: Option<&str>) -> Result<Message> {
        self.conn.execute(
            "UPDATE messages SET status = ?2, error = ?3 WHERE id = ?1",
            params![id, status.as_str(), error],
        )?;
        self.get_message(id)
    }

    /// Marks messages left streaming by a previous run of the app as cancelled.
    pub fn recover_interrupted(&self) -> Result<usize> {
        Ok(self.conn.execute(
            "UPDATE messages SET status = 'cancelled', error = 'Goni closed before the agent finished.'
             WHERE status = 'streaming'",
            [],
        )?)
    }

    /// What an agent has not seen yet in a conversation (a room's timeline, or one thread when
    /// `thread_id` is set): the messages after its own latest reply there, at most `limit` (the
    /// newest), oldest first. Streaming messages are left out. Its own hand-off posts do not
    /// count as replies: they come mid-turn, so messages before them may still be new to it. Nor
    /// do failed replies, so trying again sees the same messages.
    pub fn context_for_agent(
        &self,
        room_id: &str,
        agent_id: &str,
        thread_id: Option<&str>,
        limit: u32,
    ) -> Result<Vec<Message>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m
             WHERE m.room_id = ?1 AND m.status != 'streaming' AND {}
               AND m.id > COALESCE((SELECT MAX(id) FROM messages a
                                    WHERE a.room_id = ?1 AND a.author_kind = 'agent' AND a.author_id = ?2
                                      AND a.status NOT IN ('streaming', 'failed') AND a.hops = 0
                                      AND {}), '')
             ORDER BY m.id DESC LIMIT ?3",
            in_conversation("m", "?4"),
            in_conversation("a", "?4"),
        ))?;
        let rows = stmt.query_map(params![room_id, agent_id, limit.clamp(1, 200), thread_id], message_from_row)?;
        let mut messages: Vec<Message> = rows.collect::<rusqlite::Result<_>>()?;
        messages.reverse();
        Ok(messages)
    }

    /// The most recent messages of a conversation (a room's timeline, or one thread), oldest
    /// first, finished ones only.
    pub fn recent_messages(&self, room_id: &str, thread_id: Option<&str>, limit: u32) -> Result<Vec<Message>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m
             WHERE m.room_id = ?1 AND m.status != 'streaming' AND {}
             ORDER BY m.id DESC LIMIT ?2",
            in_conversation("m", "?3"),
        ))?;
        let rows = stmt.query_map(params![room_id, limit.clamp(1, 200), thread_id], message_from_row)?;
        let mut messages: Vec<Message> = rows.collect::<rusqlite::Result<_>>()?;
        messages.reverse();
        Ok(messages)
    }

    // -----------------------------------------------------------------------------------------
    // Settings

    fn setting(&self, key: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).optional()?)
    }

    fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            [key, value],
        )?;
        Ok(())
    }

    pub fn settings(&self) -> Result<Settings> {
        let mut settings = Settings::default();
        // A malformed value falls back to the default.
        let max = self.setting("max_handoffs")?.and_then(|v| v.parse::<u32>().ok());
        if let Some(n) = max.and_then(|n| goni_core::max_handoffs(n).ok()) {
            settings.max_handoffs = n;
        }
        if let Some(value) = self.setting("auto_approve_memories")? {
            settings.auto_approve_memories = value == "1";
        }
        Ok(settings)
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<Settings> {
        let max = goni_core::max_handoffs(settings.max_handoffs)?;
        let tx = self.conn.unchecked_transaction()?;
        self.set_setting("max_handoffs", &max.to_string())?;
        self.set_setting("auto_approve_memories", if settings.auto_approve_memories { "1" } else { "0" })?;
        tx.commit()?;
        self.settings()
    }

    // -----------------------------------------------------------------------------------------
    // Accounts

    pub fn create_account(
        &self,
        provider: Provider,
        label: &str,
        config_dir: &str,
        shared_config: bool,
    ) -> Result<Account> {
        let label = goni_core::account_label(label)?;
        let id = new_id();
        self.conn.execute(
            "INSERT INTO accounts (id, provider, label, config_dir, shared_config, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, provider.as_str(), label, config_dir, shared_config, now_ms()],
        )?;
        self.get_account(&id)
    }

    pub fn get_account(&self, id: &str) -> Result<Account> {
        self.conn
            .query_row(&format!("SELECT {ACCOUNT_COLUMNS} FROM accounts WHERE id = ?1"), [id], account_from_row)
            .optional()?
            .ok_or(StoreError::NotFound("Account"))
    }

    pub fn list_accounts(&self) -> Result<Vec<Account>> {
        let mut stmt =
            self.conn.prepare_cached(&format!("SELECT {ACCOUNT_COLUMNS} FROM accounts ORDER BY created_at"))?;
        let rows = stmt.query_map([], account_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn rename_account(&self, id: &str, label: &str) -> Result<Account> {
        let label = goni_core::account_label(label)?;
        if self.conn.execute("UPDATE accounts SET label = ?2 WHERE id = ?1", params![id, label])? == 0 {
            return Err(StoreError::NotFound("Account"));
        }
        self.get_account(id)
    }

    /// Deletes an account that no agent uses.
    pub fn delete_account(&self, id: &str) -> Result<()> {
        let users: Vec<String> = {
            let mut stmt = self.conn.prepare_cached("SELECT name FROM agents WHERE account_id = ?1 ORDER BY name")?;
            stmt.query_map([id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
        };
        if !users.is_empty() {
            let names = users.iter().map(|n| format!("@{n}")).collect::<Vec<_>>().join(", ");
            return Err(StoreError::Conflict(format!("This account is used by {names}. Move or delete them first.")));
        }
        if self.conn.execute("DELETE FROM accounts WHERE id = ?1", [id])? == 0 {
            return Err(StoreError::NotFound("Account"));
        }
        Ok(())
    }

    // -----------------------------------------------------------------------------------------
    // Agents

    fn check_agent_input(
        &self,
        input: &AgentInput,
        except_id: Option<&str>,
    ) -> Result<(String, String, Option<String>, Option<String>)> {
        let name = goni_core::agent_name(&input.name)?;
        let instructions = goni_core::agent_instructions(&input.instructions)?;
        let model = goni_core::agent_model(&input.model)?;
        if input.working_dir.trim().is_empty() {
            return Err(ValidationError::Empty { field: "Working folder" }.into());
        }
        let account = self.get_account(&input.account_id)?;
        let fallback = match input.fallback_account_id.trim() {
            "" => None,
            id if id == account.id => {
                return Err(StoreError::Conflict("The fallback account must be a different account.".into()));
            }
            id => {
                let fallback = self.get_account(id)?;
                if fallback.provider != account.provider {
                    return Err(StoreError::Conflict(
                        "The fallback account must be the same kind (Claude or ChatGPT) as the agent's account.".into(),
                    ));
                }
                Some(fallback.id)
            }
        };
        let taken: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM agents WHERE name = ?1 AND id != COALESCE(?2, ''))",
            params![name, except_id],
            |r| r.get(0),
        )?;
        if taken {
            return Err(StoreError::Conflict(format!("An agent called @{name} already exists.")));
        }
        Ok((name, instructions, model, fallback))
    }

    pub fn create_agent(&self, input: &AgentInput) -> Result<Agent> {
        let (name, instructions, model, fallback) = self.check_agent_input(input, None)?;
        let id = new_id();
        self.conn.execute(
            "INSERT INTO agents (id, name, account_id, instructions, working_dir, model, fallback_account_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, name, input.account_id, instructions, input.working_dir.trim(), model, fallback, now_ms()],
        )?;
        self.get_agent(&id)
    }

    pub fn update_agent(&self, id: &str, input: &AgentInput) -> Result<Agent> {
        let (name, instructions, model, fallback) = self.check_agent_input(input, Some(id))?;
        let changed = self.conn.execute(
            "UPDATE agents SET name = ?2, account_id = ?3, instructions = ?4, working_dir = ?5, model = ?6,
                               fallback_account_id = ?7
             WHERE id = ?1",
            params![id, name, input.account_id, instructions, input.working_dir.trim(), model, fallback],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound("Agent"));
        }
        self.get_agent(id)
    }

    pub fn get_agent(&self, id: &str) -> Result<Agent> {
        self.conn
            .query_row(&format!("SELECT {AGENT_COLUMNS} FROM agents WHERE id = ?1"), [id], agent_from_row)
            .optional()?
            .ok_or(StoreError::NotFound("Agent"))
    }

    pub fn list_agents(&self) -> Result<Vec<Agent>> {
        let mut stmt = self.conn.prepare_cached(&format!("SELECT {AGENT_COLUMNS} FROM agents ORDER BY name"))?;
        let rows = stmt.query_map([], agent_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Deletes an agent. Its messages stay in their rooms.
    pub fn delete_agent(&self, id: &str) -> Result<()> {
        if self.conn.execute("DELETE FROM agents WHERE id = ?1", [id])? == 0 {
            return Err(StoreError::NotFound("Agent"));
        }
        Ok(())
    }

    /// Up to `limit` messages of a room's timeline (thread replies left out) older than the
    /// message `before` (or the newest ones), returned oldest first, ready to display.
    pub fn list_messages(&self, room_id: &str, before: Option<&str>, limit: u32) -> Result<Vec<Message>> {
        let limit = limit.clamp(1, 500);
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m
             WHERE m.room_id = ?1 AND m.thread_id IS NULL AND (?2 IS NULL OR m.id < ?2)
             ORDER BY m.id DESC LIMIT ?3"
        ))?;
        let rows = stmt.query_map(params![room_id, before, limit], message_from_row)?;
        let mut messages: Vec<Message> = rows.collect::<rusqlite::Result<_>>()?;
        messages.reverse();
        Ok(messages)
    }

    /// A thread: the message that started it, then its replies (the newest `limit`), oldest first.
    pub fn list_thread(&self, thread_id: &str, limit: u32) -> Result<Vec<Message>> {
        let root = self.get_message(thread_id)?;
        if root.thread_id.is_some() {
            return Err(StoreError::NotFound("Thread"));
        }
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m WHERE m.thread_id = ?1 ORDER BY m.id DESC LIMIT ?2"
        ))?;
        let rows = stmt.query_map(params![thread_id, limit.clamp(1, 1000)], message_from_row)?;
        let mut replies: Vec<Message> = rows.collect::<rusqlite::Result<_>>()?;
        replies.reverse();
        Ok(std::iter::once(root).chain(replies).collect())
    }

    /// Deletes one message (a failed reply I am trying again).
    pub fn delete_message(&self, id: &str) -> Result<()> {
        if self.conn.execute("DELETE FROM messages WHERE id = ?1", [id])? == 0 {
            return Err(StoreError::NotFound("Message"));
        }
        Ok(())
    }

    /// Full-text search over all message bodies, best matches first. Each word of `query` is
    /// matched as a prefix; FTS syntax in it is not interpreted.
    /// Messages in every room that contain all the words of `query` (each as a prefix), best
    /// matches first, with a short excerpt around the match.
    pub fn search_messages(&self, query: &str, limit: u32) -> Result<Vec<SearchHit>> {
        let fts_query = query
            .split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .take(16)
            .map(|word| format!("\"{}\"*", word.to_lowercase()))
            .collect::<Vec<_>>()
            .join(" ");
        if fts_query.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {MESSAGE_COLUMNS}, snippet(messages_fts, 0, ?3, ?4, '…', 16)
             FROM messages_fts f JOIN messages m ON m.rowid = f.rowid
             WHERE messages_fts MATCH ?1 AND m.status != 'streaming' ORDER BY rank LIMIT ?2"
        ))?;
        let marks = (goni_core::SEARCH_MARK_START.to_string(), goni_core::SEARCH_MARK_END.to_string());
        let rows = stmt.query_map(params![fts_query, limit.clamp(1, 200), marks.0, marks.1], |row| {
            Ok(SearchHit { message: message_from_row(row)?, snippet: row.get(AFTER_MESSAGE_COLUMNS)? })
        })?;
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
            (0..5).map(|i| store.post_message(&room.id, &Author::Me, &format!("m{i}"), None).unwrap().id).collect();

        let latest = store.list_messages(&room.id, None, 2).unwrap();
        assert_eq!(latest.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), ["m3", "m4"]);

        let older = store.list_messages(&room.id, Some(&ids[3]), 10).unwrap();
        assert_eq!(older.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), ["m0", "m1", "m2"]);
    }

    #[test]
    fn posting_to_a_missing_room_fails() {
        let store = Store::open_in_memory().unwrap();
        assert!(matches!(store.post_message("nope", &Author::Me, "hi", None), Err(StoreError::NotFound(_))));
    }

    #[test]
    fn deleting_a_room_deletes_its_messages_and_index() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        store.post_message(&room.id, &Author::Me, "postgres migration plan", None).unwrap();
        store.delete_room(&room.id).unwrap();
        assert!(store.search_messages("postgres", 10).unwrap().is_empty());
    }

    #[test]
    fn search_matches_prefixes_and_ignores_fts_syntax() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        store.post_message(&room.id, &Author::Me, "We should migrate to Postgres", None).unwrap();
        store.post_message(&room.id, &Author::Agent { id: "a1".into() }, "Unrelated note", None).unwrap();

        let hits = store.search_messages("postg migr", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].message.author, Author::Me);
        assert_eq!(hits[0].snippet, "We should \u{E000}migrate\u{E001} to \u{E000}Postgres\u{E001}");
        assert!(store.search_messages("\" OR NEAR(", 10).unwrap().is_empty());
        assert!(store.search_messages("   ", 10).unwrap().is_empty());
    }

    #[test]
    fn failed_replies_carry_their_fix_and_do_not_hide_context() {
        let store = Store::open_in_memory().unwrap();
        let (_, agent) = account_and_agent(&store);
        let room = store.create_room("general", "").unwrap();
        store.post_message(&room.id, &Author::Me, "@claude hi", None).unwrap();
        let reply = store.start_agent_message(&room.id, &agent.id, None).unwrap();
        let failed = store
            .finish_agent_message(&reply.id, MessageStatus::Failed, Some("Claude AI usage limit reached|1767225600"))
            .unwrap();
        assert_eq!(failed.error_action, Some(goni_core::ErrorAction::UsageLimit));
        // Trying again sees my message, not an empty context.
        let context = store.context_for_agent(&room.id, &agent.id, None, 10).unwrap();
        assert_eq!(context.first().map(|m| m.body.as_str()), Some("@claude hi"));
    }

    #[test]
    fn fallback_accounts_must_be_another_account_of_the_same_kind() {
        let store = Store::open_in_memory().unwrap();
        let (account, agent) = account_and_agent(&store);
        let spare = store.create_account(Provider::Claude, "Spare", "/tmp/spare", false).unwrap();
        let gpt = store.create_account(Provider::Codex, "GPT", "/tmp/gpt", false).unwrap();
        let mut input = AgentInput::new("claude", &account.id, "", "~/Goni");
        input.fallback_account_id = spare.id.clone();
        assert_eq!(store.update_agent(&agent.id, &input).unwrap().fallback_account_id, Some(spare.id.clone()));
        input.fallback_account_id = gpt.id.clone();
        assert!(store.update_agent(&agent.id, &input).is_err());
        input.fallback_account_id = account.id.clone();
        assert!(store.update_agent(&agent.id, &input).is_err());
        // Deleting the fallback account clears it.
        store.delete_account(&spare.id).unwrap();
        assert_eq!(store.get_agent(&agent.id).unwrap().fallback_account_id, None);
    }

    #[test]
    fn threads_stay_out_of_the_timeline_and_scope_context() {
        let store = Store::open_in_memory().unwrap();
        let (_, agent) = account_and_agent(&store);
        let room = store.create_room("general", "").unwrap();
        let root = store.post_message(&room.id, &Author::Me, "Plan the launch", None).unwrap();
        store.post_message(&room.id, &Author::Me, "@claude draft the email", Some(&root.id)).unwrap();
        store.post_message(&room.id, &Author::Me, "Unrelated timeline note", None).unwrap();

        let timeline = store.list_messages(&room.id, None, 50).unwrap();
        assert_eq!(
            timeline.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(),
            ["Plan the launch", "Unrelated timeline note"]
        );
        assert_eq!(timeline[0].reply_count, 1);
        assert!(timeline[0].last_reply_at.is_some());

        let thread = store.list_thread(&root.id, 100).unwrap();
        assert_eq!(thread.len(), 2);
        assert_eq!(thread[1].thread_id.as_deref(), Some(root.id.as_str()));

        // In the thread the agent sees the thread only; in the room, the timeline only.
        let in_thread = store.context_for_agent(&room.id, &agent.id, Some(&root.id), 10).unwrap();
        assert_eq!(
            in_thread.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(),
            ["Plan the launch", "@claude draft the email"]
        );
        let reply = store.start_agent_message(&room.id, &agent.id, Some(&root.id)).unwrap();
        store.finish_agent_message(&reply.id, MessageStatus::Complete, None).unwrap();
        assert!(store.context_for_agent(&room.id, &agent.id, Some(&root.id), 10).unwrap().is_empty());
        assert_eq!(store.context_for_agent(&room.id, &agent.id, None, 10).unwrap().len(), 2);

        // Replies cannot nest, and a thread must be in the same room.
        let reply_id = thread[1].id.clone();
        assert!(store.post_message(&room.id, &Author::Me, "nested", Some(&reply_id)).is_err());
        let other = store.create_room("other", "").unwrap();
        assert!(store.post_message(&other.id, &Author::Me, "wrong room", Some(&root.id)).is_err());
        // Deleting the first message deletes its thread.
        store.delete_message(&root.id).unwrap();
        assert!(store.get_message(&reply_id).is_err());
    }

    #[test]
    fn each_agent_has_one_dm_room_that_goes_with_it() {
        let store = Store::open_in_memory().unwrap();
        let (_, agent) = account_and_agent(&store);
        let dm = store.open_dm(&agent.id).unwrap();
        assert_eq!(dm.dm_agent_id.as_deref(), Some(agent.id.as_str()));
        assert_eq!(store.open_dm(&agent.id).unwrap().id, dm.id);
        store.post_message(&dm.id, &Author::Me, "hi", None).unwrap();
        store.delete_agent(&agent.id).unwrap();
        assert!(store.get_room(&dm.id).is_err());
    }

    #[test]
    fn agent_author_round_trips() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        store.post_message(&room.id, &Author::Agent { id: "claude-1".into() }, "hello", None).unwrap();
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

    fn account_and_agent(store: &Store) -> (Account, Agent) {
        let account = store.create_account(Provider::Claude, "Claude Max — work", "/tmp/claude-a", false).unwrap();
        let agent = store.create_agent(&AgentInput::new("@Claude", &account.id, "Be brief.", "/tmp/work")).unwrap();
        (account, agent)
    }

    #[test]
    fn agents_have_unique_names_and_need_an_account() {
        let store = Store::open_in_memory().unwrap();
        let (account, agent) = account_and_agent(&store);
        assert_eq!(agent.name, "claude");
        assert!(matches!(
            store.create_agent(&AgentInput::new("claude", &account.id, "", "/tmp")),
            Err(StoreError::Conflict(_))
        ));
        assert!(matches!(
            store.create_agent(&AgentInput::new("other", "missing", "", "/tmp")),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            store.create_agent(&AgentInput::new("other", &account.id, "", "  ")),
            Err(StoreError::Invalid(_))
        ));
        // Renaming to its own name is fine.
        store.update_agent(&agent.id, &AgentInput::new("claude", &account.id, "", "/tmp")).unwrap();
        // A model is kept, and a blank one means the default.
        let mut input = AgentInput::new("claude", &account.id, "", "/tmp");
        input.model = " opus ".into();
        assert_eq!(store.update_agent(&agent.id, &input).unwrap().model.as_deref(), Some("opus"));
        input.model = String::new();
        assert_eq!(store.update_agent(&agent.id, &input).unwrap().model, None);
    }

    #[test]
    fn accounts_in_use_cannot_be_deleted() {
        let store = Store::open_in_memory().unwrap();
        let (account, agent) = account_and_agent(&store);
        let err = store.delete_account(&account.id).unwrap_err();
        assert!(err.to_string().contains("@claude"));
        store.delete_agent(&agent.id).unwrap();
        store.delete_account(&account.id).unwrap();
        assert!(store.list_accounts().unwrap().is_empty());
    }

    #[test]
    fn agent_messages_stream_then_finish() {
        let store = Store::open_in_memory().unwrap();
        let (_, agent) = account_and_agent(&store);
        let room = store.create_room("general", "").unwrap();
        let message = store.start_agent_message(&room.id, &agent.id, None).unwrap();
        assert_eq!(message.status, MessageStatus::Streaming);

        let steps = vec![ToolStep {
            id: "t1".into(),
            title: "Read README.md".into(),
            kind: "read".into(),
            status: goni_core::StepStatus::Completed,
        }];
        store.save_agent_progress(&message.id, "Hello", &steps).unwrap();
        let done = store.finish_agent_message(&message.id, MessageStatus::Complete, None).unwrap();
        assert_eq!((done.body.as_str(), done.status, done.steps), ("Hello", MessageStatus::Complete, steps));
    }

    #[test]
    fn interrupted_messages_are_recovered() {
        let store = Store::open_in_memory().unwrap();
        let (_, agent) = account_and_agent(&store);
        let room = store.create_room("general", "").unwrap();
        let message = store.start_agent_message(&room.id, &agent.id, None).unwrap();
        assert_eq!(store.recover_interrupted().unwrap(), 1);
        assert_eq!(store.get_message(&message.id).unwrap().status, MessageStatus::Cancelled);
    }

    #[test]
    fn context_is_what_the_agent_has_not_seen() {
        let store = Store::open_in_memory().unwrap();
        let (_, agent) = account_and_agent(&store);
        let room = store.create_room("general", "").unwrap();
        store.post_message(&room.id, &Author::Me, "first", None).unwrap();
        let reply = store.start_agent_message(&room.id, &agent.id, None).unwrap();
        store.finish_agent_message(&reply.id, MessageStatus::Complete, None).unwrap();
        store.post_message(&room.id, &Author::Me, "second", None).unwrap();
        store.post_message(&room.id, &Author::Me, "third", None).unwrap();
        // A reply in progress is not context.
        store.start_agent_message(&room.id, &agent.id, None).unwrap();

        let context = store.context_for_agent(&room.id, &agent.id, None, 10).unwrap();
        assert_eq!(context.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), ["second", "third"]);
        let limited = store.context_for_agent(&room.id, &agent.id, None, 1).unwrap();
        assert_eq!(limited.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), ["third"]);
    }

    #[test]
    fn hand_off_posts_keep_their_hops_and_are_not_replies() {
        let store = Store::open_in_memory().unwrap();
        let (_, agent) = account_and_agent(&store);
        let room = store.create_room("general", "").unwrap();
        let reply = store.start_agent_message(&room.id, &agent.id, None).unwrap();
        store.finish_agent_message(&reply.id, MessageStatus::Complete, None).unwrap();
        store.post_message(&room.id, &Author::Me, "while you were busy", None).unwrap();
        let post = store.post_handoff(&room.id, &agent.id, "@gpt over to you", 1, None, None).unwrap();
        assert_eq!((post.hops, post.author.clone()), (1, Author::Agent { id: agent.id.clone() }));
        let blocked = store.post_handoff(&room.id, &agent.id, "@gpt again", 7, Some("limit"), None).unwrap();
        assert_eq!(blocked.error.as_deref(), Some("limit"));

        // The posts are not its last reply, so my message before them is still new to it.
        let context = store.context_for_agent(&room.id, &agent.id, None, 10).unwrap();
        assert_eq!(context.first().map(|m| m.body.as_str()), Some("while you were busy"));
        assert_eq!(store.recent_messages(&room.id, None, 2).unwrap().len(), 2);
        assert!(matches!(
            store.post_handoff("nope", &agent.id, "hi", 1, None, None),
            Err(StoreError::NotFound("Room"))
        ));
    }

    #[test]
    fn settings_default_and_save() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.settings().unwrap().max_handoffs, goni_core::DEFAULT_MAX_HANDOFFS);
        assert!(!store.settings().unwrap().auto_approve_memories);
        let saved = store.save_settings(&Settings { max_handoffs: 3, auto_approve_memories: true }).unwrap();
        assert_eq!((saved.max_handoffs, saved.auto_approve_memories), (3, true));
        assert!(store.save_settings(&Settings { max_handoffs: 99, auto_approve_memories: false }).is_err());
        assert_eq!(store.settings().unwrap(), saved);
    }

    #[test]
    fn agent_text_is_capped_on_a_char_boundary() {
        let text = "გ".repeat(10);
        assert_eq!(truncate_utf8(&text, 10), "გგგ");
    }
}
