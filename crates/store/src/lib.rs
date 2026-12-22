//! Goni's local SQLite store: rooms and messages, with full-text search.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use goni_core::{
    Account, Agent, AgentActivity, AgentTools, Attachment, Author, Message, MessageStatus, Provider, Repeat, Room,
    Schedule, SearchHit, SentFile, Settings, TimestampMs, ToolStep, ValidationError, When,
};
use rusqlite::{Connection, OptionalExtension, Row, params};

mod activity;
mod artifacts;
mod briefing;
mod chats;
mod connectors;
mod memory;
mod migrations;
mod phones;
mod todos;
mod unread;
mod usage;

pub use artifacts::ArtifactPlace;

pub use connectors::ConnectorRow;
pub use memory::{MemoryFilter, MemoryInput};
pub use phones::{PhoneRow, PhoneSettings};
pub use todos::StoredTodoList;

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
    /// Blank for the account's default effort.
    pub effort: String,
    /// Blank for none.
    pub fallback_account_id: String,
    /// One emoji, or blank for the default robot.
    pub avatar: String,
    /// One of Goni's avatar colours, or blank.
    pub color: String,
    pub tools: AgentTools,
    /// Separate chats in its direct messages.
    pub threaded: bool,
}

impl AgentInput {
    pub fn new(name: &str, account_id: &str, instructions: &str, working_dir: &str) -> Self {
        Self {
            name: name.to_owned(),
            account_id: account_id.to_owned(),
            instructions: instructions.to_owned(),
            working_dir: working_dir.to_owned(),
            model: String::new(),
            effort: String::new(),
            fallback_account_id: String::new(),
            avatar: String::new(),
            color: String::new(),
            tools: AgentTools::default(),
            threaded: false,
        }
    }
}

pub struct Store {
    conn: Connection,
}

pub fn now_ms() -> TimestampMs {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX)).unwrap_or(0)
}

/// A new id. UUIDv7, so ids sort by time.
pub fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

const ROOM_COLUMNS: &str = "r.id, r.name, r.topic, r.created_at,
    COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.room_id = r.id), r.created_at), r.dm_agent_id,
    (SELECT json_group_array(agent_id) FROM
        (SELECT rm.agent_id FROM room_members rm WHERE rm.room_id = r.id ORDER BY rm.added_at, rm.agent_id)),
    r.archived_at, r.instructions, r.working_dir,
    (SELECT rm.agent_id FROM room_members rm WHERE rm.room_id = r.id AND rm.agent_id = r.default_agent_id)";

fn room_from_row(row: &Row<'_>) -> rusqlite::Result<Room> {
    let members: String = row.get(6)?;
    Ok(Room {
        id: row.get(0)?,
        name: row.get(1)?,
        topic: row.get(2)?,
        created_at: row.get(3)?,
        last_activity_at: row.get(4)?,
        dm_agent_id: row.get(5)?,
        agent_ids: serde_json::from_str(&members).unwrap_or_default(),
        archived_at: row.get(7)?,
        instructions: row.get(8)?,
        working_dir: row.get(9)?,
        // Only while it is a member: leaving the room (or being deleted) ends it.
        default_agent_id: row.get(10)?,
    })
}

/// What I set on a room: its name, topic, instructions for agents and their working folder there.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RoomInput {
    pub name: String,
    pub topic: String,
    /// May be empty.
    pub instructions: String,
    /// Blank for each agent's own folder.
    pub working_dir: String,
    /// Blank for none. It answers only while it is a member of the room.
    pub default_agent_id: String,
}

impl RoomInput {
    pub fn new(name: &str, topic: &str) -> Self {
        Self { name: name.to_owned(), topic: topic.to_owned(), ..Self::default() }
    }
}

/// A room's fields, checked and ready to save.
struct CheckedRoom {
    name: String,
    topic: String,
    instructions: String,
    working_dir: Option<String>,
    default_agent_id: Option<String>,
}

fn check_room_input(input: &RoomInput) -> Result<CheckedRoom> {
    let default_agent_id = Some(input.default_agent_id.trim()).filter(|id| !id.is_empty()).map(str::to_owned);
    Ok(CheckedRoom {
        default_agent_id,
        name: goni_core::room_name(&input.name)?,
        topic: goni_core::room_topic(&input.topic)?,
        instructions: goni_core::room_instructions(&input.instructions)?,
        working_dir: goni_core::room_working_dir(&input.working_dir)?,
    })
}

const SCHEDULE_COLUMNS: &str = "id, agent_id, room_id, task, repeat, time, date, weekday, enabled, next_run_at,
    last_run_at, last_error, created_at, title";

fn schedule_from_row(row: &Row<'_>) -> rusqlite::Result<Schedule> {
    let repeat: String = row.get(4)?;
    let weekday: Option<i64> = row.get(7)?;
    Ok(Schedule {
        id: row.get(0)?,
        agent_id: row.get(1)?,
        room_id: row.get(2)?,
        task: row.get(3)?,
        when: When {
            repeat: Repeat::parse(&repeat).unwrap_or(Repeat::Once),
            time: row.get(5)?,
            date: row.get(6)?,
            weekday: weekday.and_then(|d| u8::try_from(d).ok()),
        },
        enabled: row.get(8)?,
        next_run_at: row.get(9)?,
        last_run_at: row.get(10)?,
        last_error: row.get(11)?,
        created_at: row.get(12)?,
        title: row.get(13)?,
    })
}

/// What I fill in when scheduling a job.
#[derive(Debug, Clone)]
pub struct ScheduleInput {
    pub agent_id: String,
    /// A room, or `None` for the agent's DM.
    pub room_id: Option<String>,
    pub title: String,
    pub task: String,
    pub when: When,
    pub enabled: bool,
}

const MESSAGE_COLUMNS: &str = "m.id, m.room_id, m.author_kind, m.author_id, m.body, m.created_at, m.status,
    m.steps, m.error, m.hops, m.thread_id,
    (SELECT COUNT(*) FROM messages t WHERE t.thread_id = m.id),
    (SELECT MAX(t.created_at) FROM messages t WHERE t.thread_id = m.id),
    (SELECT json_group_array(json_object('id', a.id, 'name', a.name, 'mime', a.mime, 'size', a.size))
     FROM (SELECT * FROM attachments WHERE message_id = m.id ORDER BY created_at, id) a),
    m.schedule_id, m.schedule_title, m.pinned_at,
    (SELECT json_group_array(json_object('id', x.id, 'type', x.kind, 'title', x.title, 'description', x.description,
        'version', x.version))
     FROM (SELECT a.id, a.kind, a.title, a.description, MAX(v.version) AS version, MIN(v.created_at) AS first
           FROM artifact_versions v JOIN artifacts a ON a.id = v.artifact_id
           WHERE v.message_id = m.id GROUP BY a.id ORDER BY first) x),
    m.effort,
    (SELECT json_group_array(json_object('id', l.id, 'title', l.title, 'items', json(l.items)))
     FROM (SELECT * FROM todo_lists WHERE message_id = m.id ORDER BY created_at, id) l)";
/// Index of the first column after [`MESSAGE_COLUMNS`].
const AFTER_MESSAGE_COLUMNS: usize = 20;

/// An agent's fields, checked and ready to save.
struct CheckedAgent {
    name: String,
    instructions: String,
    model: Option<String>,
    effort: Option<String>,
    fallback: Option<String>,
    avatar: Option<String>,
    color: Option<String>,
    /// JSON.
    tools: String,
}

/// A file attached to a message, with where it is on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachmentFile {
    pub attachment: Attachment,
    pub message_id: Option<String>,
    pub path: PathBuf,
}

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
        // A malformed list only loses the attachments, never the message.
        attachments: row
            .get::<_, Option<String>>(13)?
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        schedule_id: row.get(14)?,
        schedule_title: row.get(15)?,
        pinned_at: row.get(16)?,
        // A malformed list only loses the cards, never the message.
        artifacts: row
            .get::<_, Option<String>>(17)?
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        effort: row.get(18)?,
        // A malformed list only loses the todo lists, never the message.
        todos: row.get::<_, Option<String>>(19)?.and_then(|json| serde_json::from_str(&json).ok()).unwrap_or_default(),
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

const AGENT_COLUMNS: &str = "id, name, account_id, instructions, working_dir, created_at, model, fallback_account_id, avatar, color, tools, effort, threaded";

fn agent_from_row(row: &Row<'_>) -> rusqlite::Result<Agent> {
    Ok(Agent {
        id: row.get(0)?,
        name: row.get(1)?,
        account_id: row.get(2)?,
        instructions: row.get(3)?,
        working_dir: row.get(4)?,
        model: row.get(6)?,
        effort: row.get(11)?,
        fallback_account_id: row.get(7)?,
        avatar: row.get(8)?,
        color: row.get(9)?,
        tools: serde_json::from_str(&row.get::<_, String>(10)?).unwrap_or_default(),
        threaded: row.get(12)?,
        created_at: row.get(5)?,
    })
}

fn attachment_from_row(row: &Row<'_>) -> rusqlite::Result<AttachmentFile> {
    let size: i64 = row.get(3)?;
    Ok(AttachmentFile {
        attachment: Attachment {
            id: row.get(0)?,
            name: row.get(1)?,
            mime: row.get(2)?,
            size: u64::try_from(size).unwrap_or(0),
        },
        message_id: row.get(4)?,
        path: PathBuf::from(row.get::<_, String>(5)?),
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
        self.create_room_with(&RoomInput::new(name, topic), &[])
    }

    /// Creates a room with the agents I invite to it.
    pub fn create_room_with(&self, input: &RoomInput, agent_ids: &[String]) -> Result<Room> {
        let r = self.check_room(input)?;
        let id = new_id();
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO rooms (id, name, topic, created_at, instructions, working_dir, default_agent_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, r.name, r.topic, now_ms(), r.instructions, r.working_dir, r.default_agent_id],
        )?;
        self.insert_members(&id, agent_ids)?;
        tx.commit()?;
        self.get_room(&id)
    }

    /// A room's fields, checked, with its default agent one that exists. (It may join the room
    /// just after: the room dialog saves the members second.)
    fn check_room(&self, input: &RoomInput) -> Result<CheckedRoom> {
        let room = check_room_input(input)?;
        if let Some(agent_id) = &room.default_agent_id {
            self.get_agent(agent_id)?;
        }
        Ok(room)
    }

    fn insert_members(&self, room_id: &str, agent_ids: &[String]) -> Result<()> {
        let now = now_ms();
        for agent_id in agent_ids {
            self.get_agent(agent_id)?;
            self.conn.execute(
                "INSERT OR IGNORE INTO room_members (room_id, agent_id, added_at) VALUES (?1, ?2, ?3)",
                params![room_id, agent_id, now],
            )?;
        }
        Ok(())
    }

    /// Sets which agents are in a room. A DM always has just its own agent.
    pub fn set_room_agents(&self, room_id: &str, agent_ids: &[String]) -> Result<Room> {
        let room = self.get_room(room_id)?;
        if room.dm_agent_id.is_some() {
            return Err(StoreError::Conflict("A direct-message conversation has only its own agent.".into()));
        }
        let tx = self.conn.unchecked_transaction()?;
        let keep = serde_json::to_string(agent_ids).unwrap_or_else(|_| "[]".into());
        tx.execute(
            "DELETE FROM room_members WHERE room_id = ?1 AND agent_id NOT IN (SELECT value FROM json_each(?2))",
            params![room_id, keep],
        )?;
        // An agent that leaves stops being the default, and does not become it again by coming back.
        tx.execute(
            "UPDATE rooms SET default_agent_id = NULL
             WHERE id = ?1 AND default_agent_id NOT IN (SELECT value FROM json_each(?2))",
            params![room_id, keep],
        )?;
        self.insert_members(room_id, agent_ids)?;
        tx.commit()?;
        self.get_room(room_id)
    }

    /// Adds agents to a room, keeping those already there. A DM is left as it is.
    pub fn add_room_agents(&self, room_id: &str, agent_ids: &[String]) -> Result<Room> {
        let room = self.get_room(room_id)?;
        if room.dm_agent_id.is_none() {
            self.insert_members(room_id, agent_ids)?;
        }
        self.get_room(room_id)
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

    pub fn update_room(&self, id: &str, input: &RoomInput) -> Result<Room> {
        let r = self.check_room(input)?;
        let changed = self.conn.execute(
            "UPDATE rooms SET name = ?2, topic = ?3, instructions = ?4, working_dir = ?5, default_agent_id = ?6
             WHERE id = ?1",
            params![id, r.name, r.topic, r.instructions, r.working_dir, r.default_agent_id],
        )?;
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
    /// Archives a room (or brings it back). Direct messages cannot be archived.
    pub fn set_archived(&self, id: &str, archived: bool) -> Result<Room> {
        let room = self.get_room(id)?;
        if room.dm_agent_id.is_some() {
            return Err(StoreError::Conflict("Direct messages can't be archived.".into()));
        }
        // Archiving again keeps the first time.
        self.conn.execute(
            "UPDATE rooms SET archived_at = CASE WHEN ?2 THEN COALESCE(archived_at, ?3) END WHERE id = ?1",
            params![id, archived, now_ms()],
        )?;
        self.get_room(id)
    }

    /// Refuses new messages in an archived room.
    fn check_open(&self, room_id: &str) -> Result<()> {
        let archived: Option<Option<TimestampMs>> =
            self.conn.query_row("SELECT archived_at FROM rooms WHERE id = ?1", [room_id], |r| r.get(0)).optional()?;
        match archived {
            Some(Some(_)) => Err(StoreError::Conflict("This room is archived. Unarchive it to post here.".into())),
            _ => Ok(()),
        }
    }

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
        self.post_message_with(room_id, author, body, thread_id, &[], None)
    }

    /// [`post_message`](Self::post_message) with staged attachments, which then belong to the
    /// message, and the effort I ask the agent to reply with (blank or "default" for its own).
    /// A message with files may have no text.
    pub fn post_message_with(
        &self,
        room_id: &str,
        author: &Author,
        body: &str,
        thread_id: Option<&str>,
        attachment_ids: &[String],
        effort: Option<&str>,
    ) -> Result<Message> {
        let effort = goni_core::agent_effort(effort.unwrap_or_default())?;
        if attachment_ids.len() > goni_core::ATTACHMENTS_PER_MESSAGE {
            return Err(StoreError::Conflict(format!(
                "A message can have at most {} files.",
                goni_core::ATTACHMENTS_PER_MESSAGE
            )));
        }
        let body = if body.trim().is_empty() && !attachment_ids.is_empty() {
            String::new()
        } else {
            goni_core::message_body(body)?
        };
        let exists: bool =
            self.conn.query_row("SELECT EXISTS(SELECT 1 FROM rooms WHERE id = ?1)", [room_id], |r| r.get(0))?;
        if !exists {
            return Err(StoreError::NotFound("Room"));
        }
        self.check_open(room_id)?;
        self.check_thread(room_id, thread_id)?;
        let (kind, author_id) = match author {
            Author::Me => ("me", None),
            Author::Agent { id } => ("agent", Some(id.as_str())),
        };
        let id = new_id();
        let now = now_ms();
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO messages (id, room_id, author_kind, author_id, body, created_at, thread_id, effort)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, room_id, kind, author_id, body, now, thread_id, effort],
        )?;
        for attachment_id in attachment_ids {
            let linked = tx.execute(
                "UPDATE attachments SET message_id = ?1 WHERE id = ?2 AND message_id IS NULL",
                params![id, attachment_id],
            )?;
            if linked == 0 {
                return Err(StoreError::NotFound("Attachment"));
            }
        }
        if thread_id.is_none() && self.has_chats(room_id)? {
            let title = match goni_core::chat_title_from(&body) {
                Some(title) => title,
                // Only files: named after the first.
                None => tx
                    .query_row("SELECT name FROM attachments WHERE message_id = ?1 ORDER BY id LIMIT 1", [&id], |r| {
                        r.get::<_, String>(0)
                    })
                    .optional()?
                    .unwrap_or_else(|| "New chat".into()),
            };
            chats::insert(&tx, &id, &title)?;
        }
        tx.commit()?;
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
        self.check_open(room_id)?;
        self.check_thread(room_id, thread_id)?;
        let id = new_id();
        self.conn.execute(
            "INSERT INTO messages (id, room_id, author_kind, author_id, body, created_at, hops, error, thread_id, unread)
             SELECT ?1, id, 'agent', ?3, ?4, ?5, ?6, ?7, ?8, 1 FROM rooms WHERE id = ?2",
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
        self.start_agent_message_for(room_id, agent_id, thread_id, None)
    }

    /// Starts an agent's reply; for a scheduled job, `schedule` is the job's id and title.
    pub fn start_agent_message_for(
        &self,
        room_id: &str,
        agent_id: &str,
        thread_id: Option<&str>,
        schedule: Option<(&str, &str)>,
    ) -> Result<Message> {
        self.check_open(room_id)?;
        self.check_thread(room_id, thread_id)?;
        let id = new_id();
        let now = now_ms();
        let (schedule_id, schedule_title) = schedule.unzip();
        self.conn.execute(
            "INSERT INTO messages (id, room_id, author_kind, author_id, body, created_at, status, thread_id,
                schedule_id, schedule_title)
             VALUES (?1, ?2, 'agent', ?3, '', ?4, 'streaming', ?5, ?6, ?7)",
            params![id, room_id, agent_id, now, thread_id, schedule_id, schedule_title],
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
            "UPDATE messages SET status = ?2, error = ?3, unread = ?4 WHERE id = ?1",
            // A reply I stopped is no news to me.
            params![id, status.as_str(), error, matches!(status, MessageStatus::Complete | MessageStatus::Failed)],
        )?;
        self.get_message(id)
    }

    /// Failed agent replies since `since` for Mission Control, newest first, at most 100. Left out:
    /// ones I dismissed, ones in archived rooms, ones by deleted agents (they can't try again),
    /// and ones the same agent has since answered in the same conversation. Trying one again
    /// replaces it with a new reply.
    pub fn list_failed_replies(&self, since: TimestampMs) -> Result<Vec<Message>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m
             JOIN rooms r ON r.id = m.room_id
             JOIN agents ag ON ag.id = m.author_id
             WHERE m.status = 'failed' AND m.dismissed_at IS NULL AND m.author_kind = 'agent'
               AND m.created_at >= ?1 AND r.archived_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM messages later
                               WHERE later.author_kind = 'agent' AND later.author_id = m.author_id
                                 AND later.id > m.id AND later.status = 'complete'
                                 AND later.room_id = m.room_id AND later.thread_id IS m.thread_id)
             ORDER BY m.id DESC LIMIT 100"
        ))?;
        let rows = stmt.query_map([since], message_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Hides a failed agent reply from Mission Control. The message itself stays in its room.
    pub fn dismiss_failure(&self, id: &str) -> Result<()> {
        let changed = self.conn.execute(
            "UPDATE messages SET dismissed_at = COALESCE(dismissed_at, ?2)
             WHERE id = ?1 AND status = 'failed' AND author_kind = 'agent'",
            params![id, now_ms()],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound("Failed reply"));
        }
        Ok(())
    }

    /// Every agent's latest message (time, room, thread) and how many replies and posts it
    /// finished since `since`, in name order.
    pub fn agent_activity(&self, since: TimestampMs) -> Result<Vec<AgentActivity>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT a.id, l.created_at, l.room_id, l.thread_id,
                    (SELECT COUNT(*) FROM messages c
                     WHERE c.author_kind = 'agent' AND c.author_id = a.id
                       AND c.status = 'complete' AND c.created_at >= ?1)
             FROM agents a
             LEFT JOIN messages l ON l.id = (SELECT x.id FROM messages x
                                             WHERE x.author_kind = 'agent' AND x.author_id = a.id
                                             ORDER BY x.id DESC LIMIT 1)
             ORDER BY a.name",
        )?;
        let rows = stmt.query_map([since], |row| {
            Ok(AgentActivity {
                agent_id: row.get(0)?,
                last_active_at: row.get(1)?,
                last_room_id: row.get(2)?,
                last_thread_id: row.get(3)?,
                replies_today: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Marks messages left streaming by a previous run of the app as cancelled.
    pub fn recover_interrupted(&self) -> Result<usize> {
        Ok(self.conn.execute(
            "UPDATE messages SET status = 'cancelled', error = 'Goni closed before the agent finished.'
             WHERE status = 'streaming'",
            [],
        )?)
    }

    /// The finished messages of a conversation before the message `before` (or all of it), at most
    /// `limit` (the newest), oldest first: what an agent whose session is gone has to be told again.
    pub fn messages_before(
        &self,
        room_id: &str,
        thread_id: Option<&str>,
        before: Option<&str>,
        limit: u32,
    ) -> Result<Vec<Message>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m
             WHERE m.room_id = ?1 AND m.status NOT IN ('streaming', 'failed') AND {}
               AND (?2 IS NULL OR m.id < ?2)
             ORDER BY m.id DESC LIMIT ?3",
            in_conversation("m", "?4"),
        ))?;
        let rows = stmt.query_map(params![room_id, before, limit.clamp(1, 500), thread_id], message_from_row)?;
        let mut messages: Vec<Message> = rows.collect::<rusqlite::Result<_>>()?;
        messages.reverse();
        Ok(messages)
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

    /// When I last marked the briefing as read, or `None` when I never have.
    pub fn briefing_read_at(&self) -> Result<Option<TimestampMs>> {
        Ok(self.setting("briefing_read_at")?.and_then(|v| v.parse().ok()))
    }

    /// Marks the briefing as read up to `at`; an earlier time than the one kept changes nothing.
    pub fn mark_briefing_read(&self, at: TimestampMs) -> Result<TimestampMs> {
        let at = self.briefing_read_at()?.map_or(at, |kept| kept.max(at));
        self.set_setting("briefing_read_at", &at.to_string())?;
        Ok(at)
    }

    /// My avatar as a `data:` URL, or `None` when I have not set one.
    pub fn my_avatar(&self) -> Result<Option<String>> {
        // A value that no longer passes the check is treated as no avatar.
        Ok(self.setting("my_avatar")?.and_then(|v| goni_core::my_avatar(&v).ok()))
    }

    /// Sets my avatar from a `data:` URL, or removes it with `None`.
    pub fn set_my_avatar(&self, avatar: Option<&str>) -> Result<Option<String>> {
        match avatar {
            Some(url) => self.set_setting("my_avatar", &goni_core::my_avatar(url)?)?,
            None => {
                self.conn.execute("DELETE FROM settings WHERE key = 'my_avatar'", [])?;
            }
        }
        self.my_avatar()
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

    fn check_agent_input(&self, input: &AgentInput, except_id: Option<&str>) -> Result<CheckedAgent> {
        let name = goni_core::agent_name(&input.name)?;
        let instructions = goni_core::agent_instructions(&input.instructions)?;
        let model = goni_core::agent_model(&input.model)?;
        let effort = goni_core::agent_effort(&input.effort)?;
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
        Ok(CheckedAgent {
            name,
            instructions,
            model,
            effort,
            fallback,
            avatar: goni_core::agent_avatar(&input.avatar)?,
            color: goni_core::agent_color(&input.color)?,
            tools: serde_json::to_string(&input.tools).unwrap_or_else(|_| "{}".to_owned()),
        })
    }

    pub fn create_agent(&self, input: &AgentInput) -> Result<Agent> {
        let a = self.check_agent_input(input, None)?;
        let id = new_id();
        self.conn.execute(
            "INSERT INTO agents (id, name, account_id, instructions, working_dir, model, fallback_account_id,
                                 avatar, color, tools, created_at, effort, threaded)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                id,
                a.name,
                input.account_id,
                a.instructions,
                input.working_dir.trim(),
                a.model,
                a.fallback,
                a.avatar,
                a.color,
                a.tools,
                now_ms(),
                a.effort,
                input.threaded
            ],
        )?;
        self.get_agent(&id)
    }

    pub fn update_agent(&self, id: &str, input: &AgentInput) -> Result<Agent> {
        let a = self.check_agent_input(input, Some(id))?;
        let was_threaded = self.get_agent(id)?.threaded;
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE agents SET name = ?2, account_id = ?3, instructions = ?4, working_dir = ?5, model = ?6,
                               fallback_account_id = ?7, avatar = ?8, color = ?9, tools = ?10, effort = ?11,
                               threaded = ?12
             WHERE id = ?1",
            params![
                id,
                a.name,
                input.account_id,
                a.instructions,
                input.working_dir.trim(),
                a.model,
                a.fallback,
                a.avatar,
                a.color,
                a.tools,
                a.effort,
                input.threaded
            ],
        )?;
        if input.threaded && !was_threaded {
            chats::adopt_timeline(&tx, id)?;
        }
        tx.commit()?;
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

    // -----------------------------------------------------------------------------------------
    // Attachments

    /// Records a file I am about to attach, kept in `dir/<id>/<name>`, and returns where to
    /// write it. It belongs to no message until one is sent with it.
    pub fn stage_attachment(&self, name: &str, mime: &str, size: u64, dir: &Path) -> Result<AttachmentFile> {
        let name = goni_core::attachment_name(name)?;
        let mime = goni_core::mime_for(&name, mime);
        if usize::try_from(size).map_or(true, |s| s > goni_core::ATTACHMENT_MAX_BYTES) {
            return Err(StoreError::Conflict(format!(
                "{name} is larger than {} MB.",
                goni_core::ATTACHMENT_MAX_BYTES / (1024 * 1024)
            )));
        }
        let id = new_id();
        let path = dir.join(&id).join(&name);
        self.conn.execute(
            "INSERT INTO attachments (id, message_id, name, mime, size, path, created_at)
             VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6)",
            params![id, name, mime, i64::try_from(size).unwrap_or(i64::MAX), path.to_string_lossy(), now_ms()],
        )?;
        Ok(AttachmentFile { attachment: Attachment { id, name, mime, size }, message_id: None, path })
    }

    /// Keeps a picture an agent made for its reply. A reply in a temporary chat is not in the
    /// database, so its pictures stay unlinked and go when Goni next starts.
    pub fn add_reply_image(
        &self,
        message_id: &str,
        linked: bool,
        mime: &str,
        size: u64,
        dir: &Path,
    ) -> Result<AttachmentFile> {
        let ext = match mime {
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/webp" => "webp",
            _ => "png",
        };
        let count: i64 =
            self.conn
                .query_row("SELECT COUNT(*) FROM attachments WHERE message_id = ?1", [message_id], |r| r.get(0))?;
        if usize::try_from(count).unwrap_or(usize::MAX) >= goni_core::ATTACHMENTS_PER_MESSAGE {
            return Err(StoreError::Conflict("This reply has as many pictures as a message can hold.".into()));
        }
        let mut file = self.stage_attachment(&format!("image-{}.{ext}", count + 1), mime, size, dir)?;
        if linked {
            self.conn.execute(
                "UPDATE attachments SET message_id = ?1 WHERE id = ?2",
                params![message_id, file.attachment.id],
            )?;
            file.message_id = Some(message_id.to_owned());
        }
        Ok(file)
    }

    pub fn get_attachment(&self, id: &str) -> Result<AttachmentFile> {
        self.conn
            .query_row(
                "SELECT id, name, mime, size, message_id, path FROM attachments WHERE id = ?1",
                [id],
                attachment_from_row,
            )
            .optional()?
            .ok_or(StoreError::NotFound("Attachment"))
    }

    /// Forgets a file whatever it belongs to (a picture Goni could not save).
    pub fn delete_attachment(&self, id: &str) -> Result<()> {
        self.conn.execute("DELETE FROM attachments WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Forgets a staged file that was not sent. Returns where it was, to delete it.
    pub fn discard_attachment(&self, id: &str) -> Result<Option<PathBuf>> {
        let file = self.get_attachment(id)?;
        if file.message_id.is_some() {
            return Ok(None);
        }
        self.conn.execute("DELETE FROM attachments WHERE id = ?1", [id])?;
        Ok(Some(file.path))
    }

    /// Forgets a file that was sent, taking it off its message (which stays). Returns where it was,
    /// to delete it. Not while an agent is still writing the message.
    pub fn delete_sent_file(&self, id: &str) -> Result<PathBuf> {
        let file = self.get_attachment(id)?;
        let Some(message_id) = &file.message_id else {
            return Err(StoreError::Conflict("This file has not been sent yet.".into()));
        };
        if self.get_message(message_id)?.status == MessageStatus::Streaming {
            return Err(StoreError::Conflict(
                "An agent is still writing the reply with this file. Stop it first.".into(),
            ));
        }
        self.delete_attachment(id)?;
        Ok(file.path)
    }

    /// The files of these messages, in the order they were attached.
    pub fn attachments_of(&self, message_ids: &[&str]) -> Result<Vec<AttachmentFile>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT id, name, mime, size, message_id, path FROM attachments WHERE message_id = ?1
             ORDER BY created_at, id",
        )?;
        let mut files = Vec::new();
        for message_id in message_ids {
            for file in stmt.query_map([message_id], attachment_from_row)? {
                files.push(file?);
            }
        }
        Ok(files)
    }

    /// Every file sent with a message, newest first (at most `limit`), with where it is on disk.
    /// `on_disk` is left false for the caller to check.
    pub fn list_sent_files(&self, limit: u32) -> Result<Vec<(SentFile, PathBuf)>> {
        let mut stmt = self.conn.prepare(
            "SELECT a.id, a.name, a.mime, a.size, a.message_id, a.path, m.room_id, m.thread_id, m.created_at
             FROM attachments a JOIN messages m ON m.id = a.message_id
             ORDER BY m.created_at DESC, m.id DESC, a.created_at, a.id LIMIT ?1",
        )?;
        let rows = stmt.query_map([limit.clamp(1, 10_000)], |row| {
            let file = attachment_from_row(row)?;
            let sent = SentFile {
                attachment: file.attachment,
                message_id: file.message_id.unwrap_or_default(),
                room_id: row.get(6)?,
                thread_id: row.get(7)?,
                sent_at: row.get(8)?,
                on_disk: false,
            };
            Ok((sent, file.path))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Forgets staged files older than `before` that were never sent, and returns the ids of
    /// every attachment still kept (their folders stay; any other folder can go).
    pub fn prune_attachments(&self, before: TimestampMs) -> Result<Vec<String>> {
        self.conn.execute("DELETE FROM attachments WHERE message_id IS NULL AND created_at < ?1", [before])?;
        let mut stmt = self.conn.prepare("SELECT id FROM attachments")?;
        let ids = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        Ok(ids)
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
    /// Pins a message to its room, or unpins it. Returns it as it is now.
    pub fn set_pinned(&self, id: &str, pinned: bool) -> Result<Message> {
        let changed = if pinned {
            self.conn.execute(
                "UPDATE messages SET pinned_at = COALESCE(pinned_at, ?2) WHERE id = ?1",
                params![id, now_ms()],
            )?
        } else {
            self.conn.execute("UPDATE messages SET pinned_at = NULL WHERE id = ?1", [id])?
        };
        if changed == 0 {
            return Err(StoreError::NotFound("Message"));
        }
        self.get_message(id)
    }

    /// A room's pinned messages, threads included, latest pinned first.
    pub fn list_pinned(&self, room_id: &str) -> Result<Vec<Message>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m
             WHERE m.room_id = ?1 AND m.pinned_at IS NOT NULL ORDER BY m.pinned_at DESC, m.id DESC"
        ))?;
        let rows = stmt.query_map([room_id], message_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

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
    fn check_schedule(&self, input: &ScheduleInput) -> Result<(String, String, When)> {
        let title = goni_core::schedule_title(&input.title)?;
        let task = goni_core::schedule_task(&input.task)?;
        let when = goni_core::schedule_when(&input.when)?;
        self.get_agent(&input.agent_id)?;
        if let Some(room_id) = &input.room_id
            && self.get_room(room_id)?.dm_agent_id.is_some()
        {
            return Err(StoreError::Conflict("Choose a room, or the agent's direct messages.".into()));
        }
        Ok((title, task, when))
    }

    /// When an enabled job runs next, after `now`; a one-off whose time has passed is refused.
    fn next_for(when: &When, enabled: bool, now: TimestampMs) -> Result<Option<TimestampMs>> {
        if !enabled {
            return Ok(None);
        }
        match goni_core::next_run_ms(when, now) {
            Some(next) => Ok(Some(next)),
            None => Err(StoreError::Invalid(ValidationError::Format { field: "Time", reason: "has already passed" })),
        }
    }

    /// Schedules a job. The agent joins the job's room, so it can work there.
    pub fn create_schedule(&self, input: &ScheduleInput) -> Result<Schedule> {
        let (title, task, when) = self.check_schedule(input)?;
        let now = now_ms();
        let next = Self::next_for(&when, input.enabled, now)?;
        let id = new_id();
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO schedules (id, agent_id, room_id, task, repeat, time, date, weekday, enabled, next_run_at,
                created_at, title) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                id,
                input.agent_id,
                input.room_id,
                task,
                when.repeat.as_str(),
                when.time,
                when.date,
                when.weekday,
                input.enabled,
                next,
                now,
                title
            ],
        )?;
        if let Some(room_id) = &input.room_id {
            self.insert_members(room_id, std::slice::from_ref(&input.agent_id))?;
        }
        tx.commit()?;
        self.get_schedule(&id)
    }

    pub fn update_schedule(&self, id: &str, input: &ScheduleInput) -> Result<Schedule> {
        self.get_schedule(id)?;
        let (title, task, when) = self.check_schedule(input)?;
        let next = Self::next_for(&when, input.enabled, now_ms())?;
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE schedules SET agent_id = ?2, room_id = ?3, task = ?4, repeat = ?5, time = ?6, date = ?7,
                weekday = ?8, enabled = ?9, next_run_at = ?10, last_error = NULL, title = ?11 WHERE id = ?1",
            params![
                id,
                input.agent_id,
                input.room_id,
                task,
                when.repeat.as_str(),
                when.time,
                when.date,
                when.weekday,
                input.enabled,
                next,
                title
            ],
        )?;
        if let Some(room_id) = &input.room_id {
            self.insert_members(room_id, std::slice::from_ref(&input.agent_id))?;
        }
        tx.commit()?;
        self.get_schedule(id)
    }

    pub fn get_schedule(&self, id: &str) -> Result<Schedule> {
        self.conn
            .query_row(&format!("SELECT {SCHEDULE_COLUMNS} FROM schedules WHERE id = ?1"), [id], schedule_from_row)
            .optional()?
            .ok_or(StoreError::NotFound("Scheduled job"))
    }

    /// Jobs, the next to run first; those that will not run again last.
    pub fn list_schedules(&self) -> Result<Vec<Schedule>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {SCHEDULE_COLUMNS} FROM schedules ORDER BY next_run_at IS NULL, next_run_at, created_at DESC"
        ))?;
        let rows = stmt.query_map([], schedule_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn delete_schedule(&self, id: &str) -> Result<()> {
        if self.conn.execute("DELETE FROM schedules WHERE id = ?1", [id])? == 0 {
            return Err(StoreError::NotFound("Scheduled job"));
        }
        Ok(())
    }

    /// Enabled jobs whose time has come.
    pub fn due_schedules(&self, now: TimestampMs) -> Result<Vec<Schedule>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {SCHEDULE_COLUMNS} FROM schedules WHERE enabled = 1 AND next_run_at <= ?1 ORDER BY next_run_at"
        ))?;
        let rows = stmt.query_map([now], schedule_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Records a run (or why it could not start) and sets the next one: a one-off job is done.
    pub fn finish_schedule_run(&self, id: &str, ran_at: TimestampMs, error: Option<&str>) -> Result<Schedule> {
        let schedule = self.get_schedule(id)?;
        let next = goni_core::next_run_ms(&schedule.when, ran_at.max(now_ms()));
        self.conn.execute(
            "UPDATE schedules SET last_run_at = ?2, last_error = ?3, next_run_at = ?4,
                enabled = CASE WHEN ?4 IS NULL THEN 0 ELSE enabled END WHERE id = ?1",
            params![id, ran_at, error, next],
        )?;
        self.get_schedule(id)
    }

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
pub(crate) mod tests {
    use std::collections::BTreeMap;

    use goni_core::{ActivityItem, BriefingItem};

    use super::*;

    #[test]
    fn rooms_round_trip() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room(" general ", "Daily work").unwrap();
        assert_eq!(room.name, "general");
        assert_eq!(store.list_rooms().unwrap(), vec![room.clone()]);

        let renamed = store.update_room(&room.id, &RoomInput::new("ზოგადი", "")).unwrap();
        assert_eq!(renamed.name, "ზოგადი");
        assert_eq!((renamed.instructions.as_str(), renamed.working_dir.as_deref()), ("", None));

        // Instructions for its agents and their folder there; blank folder for each agent's own.
        let mut input = RoomInput::new("ზოგადი", "");
        input.instructions = "  Reply in Georgian.  ".into();
        input.working_dir = " ~/Code/goni ".into();
        let set = store.update_room(&room.id, &input).unwrap();
        assert_eq!(
            (set.instructions.as_str(), set.working_dir.as_deref()),
            ("Reply in Georgian.", Some("~/Code/goni"))
        );
        input.working_dir = "  ".into();
        assert_eq!(store.update_room(&room.id, &input).unwrap().working_dir, None);
        input.instructions = "x".repeat(goni_core::ROOM_INSTRUCTIONS_MAX + 1);
        assert!(store.update_room(&room.id, &input).is_err());
        input.instructions = "ა".repeat(goni_core::ROOM_INSTRUCTIONS_MAX);
        assert!(store.update_room(&room.id, &input).is_ok());
        input.working_dir = "~/a\nb".into();
        assert!(store.update_room(&room.id, &input).is_err());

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
    fn pinned_messages_are_listed_latest_first_and_unpin() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        let first = store.post_message(&room.id, &Author::Me, "first", None).unwrap();
        let second = store.post_message(&room.id, &Author::Me, "second", None).unwrap();
        let reply = store.post_message(&room.id, &Author::Me, "in a thread", Some(&first.id)).unwrap();
        assert_eq!(first.pinned_at, None);

        let pinned = store.set_pinned(&first.id, true).unwrap();
        let at = pinned.pinned_at.unwrap();
        // Pinning again keeps the first time.
        assert_eq!(store.set_pinned(&first.id, true).unwrap().pinned_at, Some(at));
        std::thread::sleep(std::time::Duration::from_millis(2));
        store.set_pinned(&reply.id, true).unwrap();
        let ids: Vec<_> = store.list_pinned(&room.id).unwrap().into_iter().map(|m| m.id).collect();
        assert_eq!(ids, vec![reply.id.clone(), first.id.clone()]);

        assert_eq!(store.set_pinned(&first.id, false).unwrap().pinned_at, None);
        assert_eq!(store.list_pinned(&room.id).unwrap().len(), 1);
        assert!(store.get_message(&second.id).unwrap().pinned_at.is_none());
        assert!(matches!(store.set_pinned("nope", true), Err(StoreError::NotFound(_))));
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
    fn rooms_have_the_agents_i_invite() {
        let store = Store::open_in_memory().unwrap();
        let (account, claude) = account_and_agent(&store);
        let reviewer = store.create_agent(&AgentInput::new("reviewer", &account.id, "", "/tmp/w")).unwrap();
        let room = store.create_room_with(&RoomInput::new("dev", ""), std::slice::from_ref(&claude.id)).unwrap();
        assert_eq!(room.agent_ids, vec![claude.id.clone()]);
        assert!(room.has_agent(&claude.id) && !room.has_agent(&reviewer.id));
        assert!(store.create_room_with(&RoomInput::new("bad", ""), &["nope".into()]).is_err());
        assert_eq!(store.list_rooms().unwrap().len(), 1, "a failed create leaves no room");

        let room = store.add_room_agents(&room.id, std::slice::from_ref(&reviewer.id)).unwrap();
        assert_eq!(room.agent_ids, vec![claude.id.clone(), reviewer.id.clone()]);
        let room = store.set_room_agents(&room.id, std::slice::from_ref(&reviewer.id)).unwrap();
        assert_eq!(room.agent_ids, vec![reviewer.id.clone()]);
        store.delete_agent(&reviewer.id).unwrap();
        assert!(store.get_room(&room.id).unwrap().agent_ids.is_empty());

        // A default agent, only while it is a member.
        let mut input = RoomInput::new("ops", "");
        input.default_agent_id = claude.id.clone();
        let ops = store.create_room_with(&input, std::slice::from_ref(&claude.id)).unwrap();
        assert_eq!(ops.default_agent_id.as_deref(), Some(claude.id.as_str()));
        input.default_agent_id = "nope".into();
        assert!(store.update_room(&ops.id, &input).is_err());
        let ops = store.set_room_agents(&ops.id, &[]).unwrap();
        assert_eq!(ops.default_agent_id, None);
        let ops = store.set_room_agents(&ops.id, std::slice::from_ref(&claude.id)).unwrap();
        assert_eq!(ops.default_agent_id, None, "coming back does not make it the default again");
        // Saved before it joins (the room dialog saves members second), it counts once it has.
        let other = store.create_agent(&AgentInput::new("other", &account.id, "", "/tmp/w")).unwrap();
        input.default_agent_id = other.id.clone();
        assert_eq!(store.update_room(&ops.id, &input).unwrap().default_agent_id, None);
        let ops = store.add_room_agents(&ops.id, std::slice::from_ref(&other.id)).unwrap();
        assert_eq!(ops.default_agent_id.as_deref(), Some(other.id.as_str()));
        store.delete_agent(&other.id).unwrap();
        assert_eq!(store.get_room(&ops.id).unwrap().default_agent_id, None);

        let dm = store.open_dm(&claude.id).unwrap();
        assert!(dm.has_agent(&claude.id) && dm.agent_ids.is_empty());
        assert!(store.set_room_agents(&dm.id, &[]).is_err());
    }

    #[test]
    fn schedules_run_then_move_on() {
        let store = Store::open_in_memory().unwrap();
        let (_, agent) = account_and_agent(&store);
        let room = store.create_room("standup", "").unwrap();
        let daily = ScheduleInput {
            agent_id: agent.id.clone(),
            room_id: Some(room.id.clone()),
            title: "Standup notes".into(),
            task: "  Summarise yesterday's commits.  ".into(),
            when: When { repeat: Repeat::Daily, time: "9:00".into(), date: None, weekday: None },
            enabled: true,
        };
        let job = store.create_schedule(&daily).unwrap();
        assert_eq!((job.title.as_str(), job.task.as_str()), ("Standup notes", "Summarise yesterday's commits."));
        assert!(store.create_schedule(&ScheduleInput { title: " ".into(), ..daily.clone() }).is_err());
        // A reply to the job carries its title, and keeps it when the job is gone.
        let reply = store.start_agent_message_for(&room.id, &agent.id, None, Some((&job.id, &job.title))).unwrap();
        assert_eq!(reply.schedule_title.as_deref(), Some("Standup notes"));
        assert_eq!(job.when.time, "09:00");
        let next = job.next_run_at.unwrap();
        assert!(next > now_ms());
        // Scheduling an agent into a room invites it.
        assert!(store.get_room(&room.id).unwrap().has_agent(&agent.id));

        assert!(store.due_schedules(next - 1).unwrap().is_empty());
        assert_eq!(store.due_schedules(next).unwrap().len(), 1);
        let ran = store.finish_schedule_run(&job.id, next, None).unwrap();
        assert_eq!(ran.last_run_at, Some(next));
        assert!(ran.next_run_at.unwrap() > next && ran.enabled);

        // A one-off job is done after its run; one in the past is refused.
        let tomorrow = chrono::Local::now() + chrono::Duration::days(1);
        let once = ScheduleInput {
            room_id: None,
            when: When {
                repeat: Repeat::Once,
                time: "10:00".into(),
                date: Some(tomorrow.format("%Y-%m-%d").to_string()),
                weekday: None,
            },
            ..daily.clone()
        };
        let job = store.create_schedule(&once).unwrap();
        let done = store.finish_schedule_run(&job.id, job.next_run_at.unwrap(), Some("boom")).unwrap();
        assert_eq!((done.next_run_at, done.enabled, done.last_error.as_deref()), (None, false, Some("boom")));
        let past =
            ScheduleInput { when: When { date: Some("2020-01-01".into()), ..once.when.clone() }, ..once.clone() };
        assert!(store.create_schedule(&past).is_err());
        // Turned off, it has no next run; deleting the agent deletes its jobs.
        let off = store.update_schedule(&job.id, &ScheduleInput { enabled: false, ..once }).unwrap();
        assert_eq!(off.next_run_at, None);
        assert_eq!(store.list_schedules().unwrap().len(), 2);
        store.delete_agent(&agent.id).unwrap();
        assert!(store.list_schedules().unwrap().is_empty());
    }

    #[test]
    fn an_agents_pictures_belong_to_its_reply() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        let reply = store.post_message(&room.id, &Author::Me, "draw an apple", None).unwrap();
        let dir = Path::new("/tmp/goni-attachments");
        let first = store.add_reply_image(&reply.id, true, "image/png", 10, dir).unwrap();
        let second = store.add_reply_image(&reply.id, true, "image/webp", 10, dir).unwrap();
        assert_eq!((first.attachment.name.as_str(), second.attachment.name.as_str()), ("image-1.png", "image-2.webp"));
        assert_eq!(store.get_message(&reply.id).unwrap().attachments.len(), 2);
        // A temporary reply isn't saved: its picture is pruned like an unsent file.
        let loose = store.add_reply_image("not-saved", false, "image/png", 10, dir).unwrap();
        assert_eq!(loose.message_id, None);
        assert!(!store.prune_attachments(now_ms() + 1).unwrap().contains(&loose.attachment.id));
        for _ in 2..goni_core::ATTACHMENTS_PER_MESSAGE {
            store.add_reply_image(&reply.id, true, "image/png", 10, dir).unwrap();
        }
        assert!(store.add_reply_image(&reply.id, true, "image/png", 10, dir).is_err());
    }

    #[test]
    fn attachments_are_staged_then_belong_to_a_message() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        let dir = Path::new("/tmp/goni-attachments");
        let shot = store.stage_attachment("../shot.PNG", "", 1200, dir).unwrap();
        assert_eq!(shot.attachment.name, "shot.PNG");
        assert_eq!(shot.attachment.mime, "image/png");
        assert_eq!(shot.path, dir.join(&shot.attachment.id).join("shot.PNG"));
        let notes = store.stage_attachment("notes.md", "text/markdown", 40, dir).unwrap();
        assert!(store.stage_attachment("huge.bin", "", 200 * 1024 * 1024, dir).is_err());

        // Files alone are a message; the text may be empty.
        let ids = vec![shot.attachment.id.clone(), notes.attachment.id.clone()];
        let message = store.post_message_with(&room.id, &Author::Me, "  ", None, &ids, None).unwrap();
        assert_eq!(message.body, "");
        assert_eq!(message.attachments, vec![shot.attachment.clone(), notes.attachment.clone()]);
        assert_eq!(store.list_messages(&room.id, None, 10).unwrap()[0].attachments.len(), 2);
        assert_eq!(store.attachments_of(&[message.id.as_str()]).unwrap().len(), 2);
        // A sent file cannot be sent again or discarded.
        assert!(store.post_message_with(&room.id, &Author::Me, "again", None, &ids[..1], None).is_err());
        assert_eq!(store.discard_attachment(&shot.attachment.id).unwrap(), None);
        assert!(store.post_message(&room.id, &Author::Me, " ", None).is_err());

        let unsent = store.stage_attachment("draft.txt", "", 5, dir).unwrap();
        assert_eq!(store.discard_attachment(&unsent.attachment.id).unwrap(), Some(unsent.path));
        let old = store.stage_attachment("old.txt", "", 5, dir).unwrap();
        let kept = store.prune_attachments(now_ms() + 1).unwrap();
        assert_eq!(kept.len(), 2);
        assert!(!kept.contains(&old.attachment.id));
        // A sent file can be deleted; its message and the other files stay. An unsent one cannot.
        let staged = store.stage_attachment("staged.txt", "", 5, dir).unwrap();
        assert!(store.delete_sent_file(&staged.attachment.id).is_err());
        store.discard_attachment(&staged.attachment.id).unwrap();
        let extra = store.stage_attachment("extra.txt", "", 5, dir).unwrap();
        let ids = [extra.attachment.id.clone()];
        let only_file = store.post_message_with(&room.id, &Author::Me, "", None, &ids, None).unwrap();
        assert_eq!(store.delete_sent_file(&extra.attachment.id).unwrap(), extra.path);
        assert!(store.get_message(&only_file.id).unwrap().attachments.is_empty());
        assert!(store.delete_sent_file(&extra.attachment.id).is_err());
        store.delete_message(&only_file.id).unwrap();
        // Not from a reply an agent is still writing.
        let writing = store.start_agent_message(&room.id, "a1", None).unwrap();
        let picture = store.add_reply_image(&writing.id, true, "image/png", 10, dir).unwrap();
        assert!(store.delete_sent_file(&picture.attachment.id).is_err());
        store.finish_agent_message(&writing.id, MessageStatus::Complete, None).unwrap();
        store.delete_sent_file(&picture.attachment.id).unwrap();
        // The Files page lists sent files only, newest message first.
        let later = store.stage_attachment("later.pdf", "", 9, dir).unwrap();
        let reply = store
            .post_message_with(
                &room.id,
                &Author::Me,
                "",
                Some(&message.id),
                std::slice::from_ref(&later.attachment.id),
                None,
            )
            .unwrap();
        let sent = store.list_sent_files(100).unwrap();
        let names: Vec<_> = sent.iter().map(|(f, _)| f.attachment.name.as_str()).collect();
        assert_eq!(names, ["later.pdf", "shot.PNG", "notes.md"]);
        assert_eq!(sent[0].0.thread_id.as_deref(), Some(message.id.as_str()));
        assert_eq!(sent[0].0.message_id, reply.id);
        assert_eq!(sent[1].0.room_id, room.id);
        assert_eq!(sent[1].1, shot.path);
        assert_eq!(store.list_sent_files(1).unwrap().len(), 1);
        // Deleting the message forgets its files.
        store.delete_message(&message.id).unwrap();
        assert!(store.list_sent_files(100).unwrap().is_empty());
        assert!(store.prune_attachments(0).unwrap().is_empty());
    }

    #[test]
    fn archived_rooms_take_no_new_messages_until_unarchived() {
        let store = Store::open_in_memory().unwrap();
        let room = store.create_room("general", "").unwrap();
        assert_eq!(room.archived_at, None);
        let archived = store.set_archived(&room.id, true).unwrap();
        let at = archived.archived_at.unwrap();
        assert_eq!(store.set_archived(&room.id, true).unwrap().archived_at, Some(at));
        assert_eq!(store.list_rooms().unwrap()[0].archived_at, Some(at));
        assert!(matches!(store.post_message(&room.id, &Author::Me, "hi", None), Err(StoreError::Conflict(_))));
        let (_, agent) = account_and_agent(&store);
        assert!(store.start_agent_message(&room.id, &agent.id, None).is_err());

        assert_eq!(store.set_archived(&room.id, false).unwrap().archived_at, None);
        assert!(store.post_message(&room.id, &Author::Me, "hi", None).is_ok());
        let dm = store.open_dm(&agent.id).unwrap();
        assert!(store.set_archived(&dm.id, true).is_err());
    }

    #[test]
    fn agents_keep_their_avatar_and_tools() {
        let store = Store::open_in_memory().unwrap();
        let (account, agent) = account_and_agent(&store);
        assert_eq!(agent.tools, AgentTools::default());
        assert_eq!(agent.avatar, None);
        let mut input = AgentInput::new("claude", &account.id, "", "~/Goni");
        input.avatar = "🦊".into();
        input.color = "teal".into();
        input.tools = AgentTools { run_commands: false, memory: false, ..AgentTools::default() };
        let saved = store.update_agent(&agent.id, &input).unwrap();
        assert_eq!(saved.avatar.as_deref(), Some("🦊"));
        assert_eq!(saved.color.as_deref(), Some("teal"));
        assert!(!saved.tools.run_commands && !saved.tools.memory && saved.tools.edit_files);
        input.color = "neon".into();
        assert!(store.update_agent(&agent.id, &input).is_err());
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

    pub(crate) fn account_and_agent(store: &Store) -> (Account, Agent) {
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
        // So is an effort level; blank or "default" means the account's default.
        input.effort = "high".into();
        assert_eq!(store.update_agent(&agent.id, &input).unwrap().effort.as_deref(), Some("high"));
        input.effort = "Default".into();
        assert_eq!(store.update_agent(&agent.id, &input).unwrap().effort, None);
        input.effort = "very high!".into();
        assert!(store.update_agent(&agent.id, &input).is_err());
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
    fn failed_replies_until_dismissed_answered_or_archived() {
        let store = Store::open_in_memory().unwrap();
        let (account, claude) = account_and_agent(&store);
        let reviewer = store.create_agent(&AgentInput::new("reviewer", &account.id, "", "/tmp/w")).unwrap();
        let room = store.create_room("dev", "").unwrap();
        let fail = |agent: &str, thread: Option<&str>| {
            let m = store.start_agent_message(&room.id, agent, thread).unwrap();
            store.finish_agent_message(&m.id, MessageStatus::Failed, Some("Usage limit")).unwrap()
        };
        let ids = |list: Vec<Message>| list.into_iter().map(|m| m.id).collect::<Vec<_>>();

        let old = fail(&claude.id, None);
        let root = store.post_message(&room.id, &Author::Me, "look", None).unwrap();
        let in_thread = fail(&reviewer.id, Some(&root.id));
        let mine = store.post_message(&room.id, &Author::Me, "hi", None).unwrap();
        assert_eq!(ids(store.list_failed_replies(0).unwrap()), vec![in_thread.id.clone(), old.id.clone()]);
        // Only newer than `since`; only agents' failed replies can be dismissed.
        assert!(store.list_failed_replies(now_ms() + 1).unwrap().is_empty());
        assert!(matches!(store.dismiss_failure(&mine.id), Err(StoreError::NotFound(_))));

        // A later reply by the same agent in the timeline answers the timeline failure only.
        let ok = store.start_agent_message(&room.id, &claude.id, None).unwrap();
        store.finish_agent_message(&ok.id, MessageStatus::Complete, None).unwrap();
        assert_eq!(ids(store.list_failed_replies(0).unwrap()), vec![in_thread.id.clone()]);

        store.dismiss_failure(&in_thread.id).unwrap();
        store.dismiss_failure(&in_thread.id).unwrap();
        assert!(store.list_failed_replies(0).unwrap().is_empty());
        assert_eq!(store.get_message(&in_thread.id).unwrap().status, MessageStatus::Failed);

        let again = fail(&reviewer.id, None);
        assert_eq!(ids(store.list_failed_replies(0).unwrap()), vec![again.id]);
        let gone = store.create_agent(&AgentInput::new("gone", &account.id, "", "/tmp/w")).unwrap();
        fail(&gone.id, None);
        assert_eq!(store.list_failed_replies(0).unwrap().len(), 2);
        store.delete_agent(&gone.id).unwrap();
        assert_eq!(store.list_failed_replies(0).unwrap().len(), 1);
        store.set_archived(&room.id, true).unwrap();
        assert!(store.list_failed_replies(0).unwrap().is_empty());
    }

    #[test]
    fn agent_activity_is_the_latest_message_and_todays_replies() {
        let store = Store::open_in_memory().unwrap();
        let (account, claude) = account_and_agent(&store);
        let idle = store.create_agent(&AgentInput::new("idle", &account.id, "", "/tmp/w")).unwrap();
        let room = store.create_room("dev", "").unwrap();
        let root = store.post_message(&room.id, &Author::Me, "look", None).unwrap();
        for status in [MessageStatus::Complete, MessageStatus::Complete, MessageStatus::Failed] {
            let m = store.start_agent_message(&room.id, &claude.id, None).unwrap();
            store.finish_agent_message(&m.id, status, None).unwrap();
        }
        let latest = store.start_agent_message(&room.id, &claude.id, Some(&root.id)).unwrap();

        let activity = store.agent_activity(0).unwrap();
        let by_id = |id: &str| activity.iter().find(|a| a.agent_id == id).unwrap().clone();
        let active = by_id(&claude.id);
        assert_eq!(active.last_active_at, Some(latest.created_at));
        assert_eq!(active.last_room_id.as_deref(), Some(room.id.as_str()));
        assert_eq!(active.last_thread_id.as_deref(), Some(root.id.as_str()));
        assert_eq!(active.replies_today, 2);
        assert_eq!(
            by_id(&idle.id),
            AgentActivity {
                agent_id: idle.id.clone(),
                last_active_at: None,
                last_room_id: None,
                last_thread_id: None,
                replies_today: 0
            }
        );
        assert_eq!(store.agent_activity(now_ms() + 1).unwrap().iter().map(|a| a.replies_today).sum::<u32>(), 0);
    }

    #[test]
    fn activity_lists_what_happened_newest_first() {
        use goni_core::{ActivityFilter, ActivityKind as K, ArtifactChanges, ArtifactInput, ArtifactKind};
        let store = Store::open_in_memory().unwrap();
        let (account, claude) = account_and_agent(&store);
        let reviewer = store.create_agent(&AgentInput::new("reviewer", &account.id, "", "/tmp/w")).unwrap();
        let dev = store.create_room("dev", "").unwrap();
        let ops = store.create_room("ops", "").unwrap();
        // Each step gets its own time, so the order is certain.
        let at = std::cell::Cell::new(1_000);
        let stamp = |table: &str, column: &str, id: &str| {
            at.set(at.get() + 10);
            store
                .conn
                .execute(&format!("UPDATE {table} SET created_at = ?1 WHERE {column} = ?2"), params![at.get(), id])
                .unwrap();
        };
        let reply = |room: &str, agent: &str, thread: Option<&str>, status: MessageStatus, error: Option<&str>| {
            let m = store.start_agent_message(room, agent, thread).unwrap();
            store.save_agent_progress(&m.id, "Here is the plan", &[]).unwrap();
            let m = store.finish_agent_message(&m.id, status, error).unwrap();
            stamp("messages", "id", &m.id);
            m
        };

        let dir = Path::new("/tmp/goni-activity");
        let file = store.stage_attachment("notes.md", "text/markdown", 4, dir).unwrap();
        let mine = store
            .post_message_with(
                &dev.id,
                &Author::Me,
                "@claude plan it",
                None,
                std::slice::from_ref(&file.attachment.id),
                None,
            )
            .unwrap();
        stamp("messages", "id", &mine.id);
        let done = reply(&dev.id, &claude.id, None, MessageStatus::Complete, None);
        let failed = reply(&dev.id, &reviewer.id, Some(&mine.id), MessageStatus::Failed, Some("Usage limit"));
        reply(&ops.id, &claude.id, None, MessageStatus::Cancelled, None);
        let handoff = store.post_handoff(&dev.id, &claude.id, "@reviewer check it", 1, None, None).unwrap();
        stamp("messages", "id", &handoff.id);
        // A job's reply keeps the job's title even once the job itself is deleted.
        let job = reply(&ops.id, &reviewer.id, None, MessageStatus::Complete, None);
        store.conn.execute("UPDATE messages SET schedule_title = 'Morning brief' WHERE id = ?1", [&job.id]).unwrap();
        let streaming = store.start_agent_message(&dev.id, &reviewer.id, None).unwrap();

        let place = ArtifactPlace { room_id: &dev.id, thread_id: None, message_id: Some(&done.id) };
        let input = ArtifactInput {
            kind: ArtifactKind::Document,
            title: "Launch plan".into(),
            description: String::new(),
            language: None,
            filename: None,
            content: "# v1".into(),
        };
        let by = Author::Agent { id: claude.id.clone() };
        let doc = store.create_artifact(&place, &by, &input, BTreeMap::new()).unwrap();
        let changes = ArtifactChanges { content: Some("# v2".into()), ..Default::default() };
        store.update_artifact(&doc.id, 1, &Author::Me, &changes, None).unwrap();
        store.restore_artifact_version(&doc.id, 1, 2, &by, Some(&done.id)).unwrap();
        for version in 1..=3 {
            at.set(at.get() + 10);
            store
                .conn
                .execute(
                    "UPDATE artifact_versions SET created_at = ?1 WHERE artifact_id = ?2 AND version = ?3",
                    params![at.get(), doc.id, version],
                )
                .unwrap();
        }
        let memory = store
            .add_memory(
                &MemoryInput {
                    text: "Ships on Fridays".into(),
                    scope: None,
                    tags: vec![],
                    source_agent_id: Some(reviewer.id.clone()),
                    source_message_id: Some(failed.id.clone()),
                    pinned: false,
                },
                goni_core::MemoryStatus::Suggested,
            )
            .unwrap();
        stamp("memories", "id", &memory.id);

        let all = store.list_activity(&ActivityFilter::default()).unwrap();
        let kinds: Vec<K> = all.iter().map(|a| a.kind).collect();
        assert_eq!(
            kinds,
            [
                K::Memory,
                K::Artifact,
                K::Artifact,
                K::Artifact,
                K::Job,
                K::Handoff,
                K::Stopped,
                K::Failed,
                K::Reply,
                K::Message
            ]
        );
        assert!(all.iter().all(|a| a.message_id.as_deref() != Some(streaming.id.as_str())));
        let by_key = |key: String| all.iter().find(|a| a.key == key).unwrap().clone();

        let me = by_key(format!("m:{}", mine.id));
        assert_eq!((me.agent_id, me.summary.as_str(), me.detail.as_deref()), (None, "@claude plan it", Some("1 file")));
        let fail = by_key(format!("m:{}", failed.id));
        assert_eq!((fail.summary.as_str(), fail.thread_id.as_deref()), ("Usage limit", Some(mine.id.as_str())));
        assert_eq!(by_key(format!("m:{}", job.id)).detail.as_deref(), Some("Morning brief"));
        let details: Vec<_> = all.iter().filter(|a| a.kind == K::Artifact).map(|a| a.detail.clone().unwrap()).collect();
        assert_eq!(details, ["restored", "updated", "created"]);
        let created = by_key(format!("a:{}:1", doc.id));
        assert_eq!(created.agent_id.as_deref(), Some(claude.id.as_str()));
        assert_eq!((created.summary.as_str(), created.target_id.as_deref()), ("Launch plan", Some(doc.id.as_str())));
        assert_eq!(by_key(format!("a:{}:2", doc.id)).agent_id, None);
        let mem = by_key(format!("mem:{}", memory.id));
        assert_eq!((mem.room_id.as_deref(), mem.thread_id.as_deref()), (Some(dev.id.as_str()), Some(mine.id.as_str())));
        assert_eq!(mem.detail.as_deref(), Some("suggested"));

        // Filters: room, agent, kinds; and all three together.
        let keys = |f: ActivityFilter| store.list_activity(&f).unwrap().into_iter().map(|a| a.kind).collect::<Vec<_>>();
        assert_eq!(keys(ActivityFilter { room_id: Some(ops.id.clone()), ..Default::default() }), [K::Job, K::Stopped]);
        assert_eq!(
            keys(ActivityFilter { agent_id: Some(reviewer.id.clone()), ..Default::default() }),
            [K::Memory, K::Job, K::Failed]
        );
        assert_eq!(
            keys(ActivityFilter { kinds: vec![K::Failed, K::Stopped], ..Default::default() }),
            [K::Stopped, K::Failed]
        );
        assert_eq!(
            keys(ActivityFilter {
                room_id: Some(dev.id.clone()),
                agent_id: Some(claude.id.clone()),
                kinds: vec![K::Reply, K::Handoff],
                ..Default::default()
            }),
            [K::Handoff, K::Reply]
        );

        // Pages of 3 cover everything once, in order.
        let mut paged = Vec::new();
        let mut before = None;
        loop {
            let page = store
                .list_activity(&ActivityFilter { before: before.clone(), limit: 3, ..Default::default() })
                .unwrap();
            if page.is_empty() {
                break;
            }
            before = page.last().map(ActivityItem::cursor);
            paged.extend(page);
        }
        assert_eq!(paged, all);
        assert!(store.list_activity(&ActivityFilter { before: Some("junk".into()), ..Default::default() }).is_err());

        // A deleted agent's entries stay; a deleted room takes its own with it.
        store.delete_agent(&reviewer.id).unwrap();
        assert!(
            store
                .list_activity(&ActivityFilter::default())
                .unwrap()
                .iter()
                .any(|a| a.key == format!("m:{}", failed.id))
        );
        store.delete_room(&ops.id).unwrap();
        let left = store.list_activity(&ActivityFilter::default()).unwrap();
        assert!(left.iter().all(|a| a.room_id.as_deref() != Some(ops.id.as_str())));
    }

    #[test]
    fn run_usage_is_kept_with_its_reply() {
        use goni_core::{RunUsage, TokenCounts};
        let store = Store::open_in_memory().unwrap();
        let (account, agent) = account_and_agent(&store);
        let room = store.create_room("dev", "").unwrap();
        let reply = store.start_agent_message(&room.id, &agent.id, None).unwrap();
        let usage = RunUsage {
            message_id: reply.id.clone(),
            agent_id: agent.id.clone(),
            account_id: Some(account.id.clone()),
            room_id: room.id.clone(),
            model: Some("opus".into()),
            tokens: Some(TokenCounts {
                input: 12,
                output: 340,
                cached_read: 20_000,
                cached_write: 1500,
                reasoning: 0,
                total: 21_852,
            }),
            cost_usd: Some(0.42),
            charge_usd: None,
            started_at: 5_000,
            duration_ms: 8_250,
        };
        store.record_run_usage(&usage).unwrap();
        assert_eq!(store.run_usage(&reply.id).unwrap(), Some(usage.clone()));

        // A second try of the same reply replaces the first; a reply with nothing reported keeps its time.
        let retry = RunUsage { tokens: None, cost_usd: None, duration_ms: 900, ..usage.clone() };
        store.record_run_usage(&retry).unwrap();
        assert_eq!(store.run_usage(&reply.id).unwrap(), Some(retry));
        assert_eq!(store.list_run_usage(5_000).unwrap().len(), 1);
        assert!(store.list_run_usage(5_001).unwrap().is_empty());

        // Totals: in all, by agent and by account. Costs add up only where there are some.
        let other = store.start_agent_message(&room.id, &agent.id, None).unwrap();
        let second = RunUsage {
            message_id: other.id.clone(),
            cost_usd: None,
            charge_usd: Some(0.031),
            started_at: 6_000,
            duration_ms: 750,
            ..usage.clone()
        };
        store.record_run_usage(&second).unwrap();
        let summary = store.usage_summary(0).unwrap();
        assert_eq!(summary.total.key, "");
        assert_eq!((summary.total.replies, summary.total.replies_with_tokens), (2, 1));
        assert_eq!(
            (summary.total.tokens.total, summary.total.cost_usd, summary.total.duration_ms),
            (21_852, None, 1_650)
        );
        // An estimated charge (Gemini's) is kept apart from the API-equivalent cost.
        assert_eq!(summary.total.charge_usd, Some(0.031));
        assert_eq!(store.run_usage(&other.id).unwrap().and_then(|u| u.charge_usd), Some(0.031));
        assert_eq!(summary.by_agent.len(), 1);
        assert_eq!((summary.by_agent[0].key.as_str(), summary.by_agent[0].replies), (agent.id.as_str(), 2));
        assert_eq!(summary.by_account[0].key, account.id);
        store.record_run_usage(&usage).unwrap();
        assert_eq!(store.usage_summary(0).unwrap().total.cost_usd, Some(0.42));
        let later = store.usage_summary(5_500).unwrap();
        assert_eq!((later.total.replies, later.total.tokens.total), (1, 21_852));
        assert_eq!(
            store.usage_summary(10_000).unwrap(),
            goni_core::UsageSummary { since: 10_000, ..Default::default() }
        );

        // Deleting the agent keeps the usage (for the totals); deleting the room takes it.
        store.record_run_usage(&usage).unwrap();
        store.delete_agent(&agent.id).unwrap();
        assert!(store.run_usage(&reply.id).unwrap().is_some());
        store.delete_room(&room.id).unwrap();
        assert_eq!(store.run_usage(&reply.id).unwrap(), None);
    }

    #[test]
    fn account_limits_keep_the_latest_of_each_window() {
        use goni_core::LimitWindowState as W;
        let store = Store::open_in_memory().unwrap();
        let (account, _) = account_and_agent(&store);
        let w = |window: &str, status: Option<&str>, used: Option<f64>, resets: Option<i64>| W {
            window: window.into(),
            status: status.map(Into::into),
            used_percent: used,
            resets_at: resets,
        };
        store
            .set_account_limits(
                &account.id,
                &[
                    w("five_hour", Some("allowed"), Some(40.0), Some(9_000)),
                    w("seven_day", None, Some(12.0), Some(99_000)),
                ],
                Some("max"),
                100,
            )
            .unwrap();
        // An update about one window, with only some fields: the others stay; the plan stays.
        store
            .set_account_limits(&account.id, &[w("five_hour", Some("allowed_warning"), Some(150.0), None)], None, 200)
            .unwrap();
        let limits = store.list_account_limits().unwrap();
        let five = &limits[0];
        assert_eq!(five.window, w("five_hour", Some("allowed_warning"), Some(100.0), Some(9_000)));
        assert_eq!((five.plan.as_deref(), five.seen_at), (Some("max"), 200));
        assert_eq!((limits[1].window.window.as_str(), limits[1].seen_at), ("seven_day", 100));

        // Removing the account removes its limits.
        store.conn.execute("DELETE FROM agents", []).unwrap();
        store.delete_account(&account.id).unwrap();
        assert!(store.list_account_limits().unwrap().is_empty());
    }

    #[test]
    fn briefing_gathers_what_happened_and_what_needs_me() {
        use goni_core::{ArtifactChanges, ArtifactInput, ArtifactKind, MemoryStatus, RunUsage};
        let store = Store::open_in_memory().unwrap();
        let (account, claude) = account_and_agent(&store);
        let reviewer = store.create_agent(&AgentInput::new("reviewer", &account.id, "", "/tmp/w")).unwrap();
        let dev = store.create_room("dev", "").unwrap();
        let ops = store.create_room("ops", "").unwrap();
        let (since, until) = (1_000_000, 2_000_000);
        let at = |table: &str, column: &str, id: &str, time: i64| {
            store.conn.execute(&format!("UPDATE {table} SET {column} = ?1 WHERE id = ?2"), params![time, id]).unwrap();
        };
        let reply = |room: &str,
                     agent: &str,
                     thread: Option<&str>,
                     time: i64,
                     body: &str,
                     status: MessageStatus,
                     error: Option<&str>| {
            let m = store.start_agent_message(room, agent, thread).unwrap();
            store.save_agent_progress(&m.id, body, &[]).unwrap();
            store.finish_agent_message(&m.id, status, error).unwrap();
            at("messages", "created_at", &m.id, time);
            m.id
        };
        let mine = |room: &str, thread: Option<&str>, time: i64, body: &str| {
            let m = store.post_message(room, &Author::Me, body, thread).unwrap();
            at("messages", "created_at", &m.id, time);
            m.id
        };
        use MessageStatus::{Cancelled, Complete, Failed};
        let (c, r) = (claude.id.as_str(), reviewer.id.as_str());

        reply(&dev.id, c, None, 500_000, "Old", Complete, None);
        reply(&dev.id, c, None, 1_100_000, "First plan", Complete, None);
        reply(&dev.id, c, None, 1_200_000, "Second plan\nmore", Complete, None);
        reply(&dev.id, r, None, 1_250_000, "Looks good", Complete, None);
        reply(&ops.id, c, None, 1_300_000, "Ops done", Complete, None);
        let job = reply(&ops.id, r, None, 1_350_000, "## Morning news\nToday…", Complete, None);
        store.conn.execute("UPDATE messages SET schedule_title = 'Morning brief' WHERE id = ?1", [&job]).unwrap();
        let failed = reply(&ops.id, r, None, 1_400_000, "", Failed, Some("Usage limit"));
        reply(&dev.id, c, None, 1_450_000, "", Failed, Some("Crashed"));
        reply(&dev.id, c, None, 1_460_000, "Recovered", Complete, None);
        let stopped = reply(&ops.id, c, None, 1_500_000, "Half", Cancelled, None);
        reply(&dev.id, r, None, 1_520_000, "Half", Cancelled, None);
        reply(&dev.id, r, None, 1_530_000, "Again", Complete, None);
        let ask = mine(&dev.id, None, 1_600_000, "@claude draft the email");
        let question = reply(&dev.id, c, None, 1_700_000, "Draft ready.\n\nShould I send it now?", Complete, None);
        reply(&dev.id, r, Some(&ask), 1_750_000, "Want me to add numbers?", Complete, None);
        mine(&dev.id, Some(&ask), 1_760_000, "Yes");
        reply(&dev.id, r, None, 1_800_000, "Sources below.\n- [x](https://a.com/?q=1)", Complete, None);
        reply(&dev.id, c, None, 2_100_000, "Later?", Complete, None);

        // Artifacts: one changed in the period (by me), one created in it (by claude).
        let place = ArtifactPlace { room_id: &dev.id, thread_id: None, message_id: Some(&question) };
        let doc = |title: &str| ArtifactInput {
            kind: ArtifactKind::Document,
            title: title.into(),
            description: String::new(),
            language: None,
            filename: None,
            content: "# v1".into(),
        };
        let by = Author::Agent { id: claude.id.clone() };
        let plan = store.create_artifact(&place, &by, &doc("Launch plan"), BTreeMap::new()).unwrap();
        let changes = ArtifactChanges { content: Some("# v2".into()), ..Default::default() };
        store.update_artifact(&plan.id, 1, &Author::Me, &changes, None).unwrap();
        let notes = store.create_artifact(&place, &by, &doc("Notes"), BTreeMap::new()).unwrap();
        for (id, version, time) in [(&plan.id, 1, 900_000), (&plan.id, 2, 1_650_000), (&notes.id, 1, 1_660_000)] {
            store
                .conn
                .execute(
                    "UPDATE artifact_versions SET created_at = ?1 WHERE artifact_id = ?2 AND version = ?3",
                    params![time, id, version],
                )
                .unwrap();
        }
        // Memories: one saved in the period; a suggestion and an older one don't count.
        let memory = |text: &str, status: MemoryStatus, time: i64| {
            let m = store
                .add_memory(
                    &MemoryInput {
                        text: text.into(),
                        scope: None,
                        tags: vec![],
                        source_agent_id: Some(claude.id.clone()),
                        source_message_id: Some(question.clone()),
                        pinned: false,
                    },
                    status,
                )
                .unwrap();
            at("memories", "updated_at", &m.id, time);
            m.id
        };
        let saved = memory("Emails go out on Fridays", MemoryStatus::Approved, 1_670_000);
        memory("Maybe Mondays", MemoryStatus::Suggested, 1_680_000);
        memory("Old fact", MemoryStatus::Approved, 900_000);
        // Jobs: one due within a day, one later, one paused, one whose last run failed.
        let job_input = |title: &str| ScheduleInput {
            agent_id: claude.id.clone(),
            room_id: Some(dev.id.clone()),
            title: title.into(),
            task: "Do it".into(),
            when: When { repeat: Repeat::Daily, time: "9:00".into(), date: None, weekday: None },
            enabled: true,
        };
        let soon = store.create_schedule(&job_input("Standup")).unwrap();
        let later = store.create_schedule(&job_input("Weekly review")).unwrap();
        let paused = store.create_schedule(&job_input("Paused job")).unwrap();
        let broken = store.create_schedule(&job_input("Broken job")).unwrap();
        at("schedules", "next_run_at", &soon.id, until + 3 * 3_600_000);
        at("schedules", "next_run_at", &later.id, until + 2 * 86_400_000);
        at("schedules", "next_run_at", &broken.id, until + 5 * 86_400_000);
        store.conn.execute("UPDATE schedules SET enabled = 0 WHERE id = ?1", [&paused.id]).unwrap();
        store
            .conn
            .execute(
                "UPDATE schedules SET last_error = 'The room is gone', last_run_at = 1500000 WHERE id = ?1",
                [&broken.id],
            )
            .unwrap();
        // Usage: one reply in the period, one after.
        let usage = |message: &str, started_at: i64| RunUsage {
            message_id: message.into(),
            agent_id: claude.id.clone(),
            account_id: Some(account.id.clone()),
            room_id: dev.id.clone(),
            model: None,
            tokens: None,
            cost_usd: Some(0.5),
            charge_usd: None,
            started_at,
            duration_ms: 4000,
        };
        store.record_run_usage(&usage(&question, 1_700_000)).unwrap();
        store.record_run_usage(&usage(&stopped, 2_500_000)).unwrap();

        let b = store.briefing(since, until).unwrap();
        let line = |i: &BriefingItem| {
            (i.agent_id.clone().unwrap_or_default(), i.room_id.clone().unwrap_or_default(), i.count, i.text.clone())
        };
        assert_eq!(
            b.conversations.iter().map(line).collect::<Vec<_>>(),
            [
                (r.to_owned(), dev.id.clone(), 4, "Sources below.".to_owned()),
                (c.to_owned(), dev.id.clone(), 4, "Draft ready.".to_owned()),
                (c.to_owned(), ops.id.clone(), 1, "Ops done".to_owned()),
            ]
        );
        assert_eq!(b.conversations[1].message_id.as_deref(), Some(question.as_str()));
        let jobs: Vec<_> = b.jobs_ran.iter().map(|i| (i.text.as_str(), i.detail.as_deref())).collect();
        assert_eq!(jobs, [("Morning news", Some("Morning brief"))]);
        let artifacts: Vec<_> =
            b.artifacts.iter().map(|i| (i.text.as_str(), i.detail.as_deref(), i.agent_id.is_some())).collect();
        assert_eq!(artifacts, [("Notes", Some("created"), true), ("Launch plan", Some("updated"), false)]);
        assert_eq!(b.memories.len(), 1);
        assert_eq!(
            (b.memories[0].target_id.as_deref(), b.memories[0].room_id.as_deref()),
            (Some(saved.as_str()), Some(dev.id.as_str()))
        );
        assert_eq!(
            b.failures.iter().map(|i| (i.message_id.clone().unwrap(), i.text.clone())).collect::<Vec<_>>(),
            [(failed.clone(), "Usage limit".to_owned())]
        );
        assert_eq!(b.stopped.iter().map(|i| i.message_id.as_deref().unwrap()).collect::<Vec<_>>(), [stopped.as_str()]);
        assert_eq!(
            b.job_errors.iter().map(|i| (i.detail.clone().unwrap(), i.text.clone())).collect::<Vec<_>>(),
            [("Broken job".to_owned(), "The room is gone".to_owned())]
        );
        assert_eq!(b.upcoming.iter().map(|i| i.text.as_str()).collect::<Vec<_>>(), ["Standup"]);
        assert_eq!(b.paused_jobs, 1);
        assert_eq!(
            b.questions.iter().map(|i| (i.message_id.clone().unwrap(), i.text.clone())).collect::<Vec<_>>(),
            [(question.clone(), "Should I send it now?".to_owned())]
        );
        assert_eq!((b.usage.replies, b.usage.cost_usd), (1, Some(0.5)));

        // Answering the question takes it off.
        mine(&dev.id, None, 1_900_000, "Send it");
        assert!(store.briefing(since, until).unwrap().questions.is_empty());
        // An archived room's items go; a deleted agent's replies stay.
        store.set_archived(&ops.id, true).unwrap();
        store.delete_agent(&reviewer.id).unwrap();
        let b = store.briefing(since, until).unwrap();
        assert!(b.failures.is_empty() && b.stopped.is_empty() && b.jobs_ran.is_empty());
        assert_eq!(b.conversations.len(), 2);
        assert_eq!(b.conversations[0].agent_id.as_deref(), Some(r));
    }

    #[test]
    fn the_briefing_is_read_up_to_a_time() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.briefing_read_at().unwrap(), None);
        assert_eq!(store.mark_briefing_read(5_000).unwrap(), 5_000);
        // A briefing opened earlier, marked later, doesn't move it back.
        assert_eq!(store.mark_briefing_read(4_000).unwrap(), 5_000);
        assert_eq!(store.briefing_read_at().unwrap(), Some(5_000));
    }

    #[test]
    fn my_avatar_is_set_and_removed() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.my_avatar().unwrap(), None);
        let png = goni_core::base64_encode(b"\x89PNG\r\n\x1a\nrest");
        let url = format!("data:image/png;base64,{png}");
        assert_eq!(store.set_my_avatar(Some(&url)).unwrap().as_deref(), Some(url.as_str()));
        assert!(store.set_my_avatar(Some("data:text/html;base64,PGh0bWw+")).is_err());
        assert_eq!(store.my_avatar().unwrap().as_deref(), Some(url.as_str()));
        assert_eq!(store.set_my_avatar(None).unwrap(), None);
        assert_eq!(store.my_avatar().unwrap(), None);
    }

    #[test]
    fn agent_text_is_capped_on_a_char_boundary() {
        let text = "გ".repeat(10);
        assert_eq!(truncate_utf8(&text, 10), "გგგ");
    }
}
