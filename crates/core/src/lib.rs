//! Domain types and validation for Goni. No I/O lives here.

use serde::{Deserialize, Serialize};
use specta::Type;

mod activity;
mod apps;
mod artifact;
mod attach;
mod briefing;
mod errors;
mod memory;
mod schedule;
mod todo;
mod usage;
pub use activity::*;
pub use apps::*;
pub use artifact::*;
pub use attach::*;
pub use briefing::*;
pub use errors::*;
pub use memory::*;
pub use schedule::*;
pub use todo::*;
pub use usage::*;

/// Longest room name, in characters.
pub const ROOM_NAME_MAX: usize = 80;
/// Longest room topic, in characters.
pub const ROOM_TOPIC_MAX: usize = 300;
/// Longest message body, in characters.
pub const MESSAGE_BODY_MAX: usize = 20_000;

/// Milliseconds since the Unix epoch. Exported to TypeScript as `number`: exact up to the
/// year 287396, so the precision warning for 64-bit integers does not apply.
pub type TimestampMs = i64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Room {
    pub id: String,
    pub name: String,
    pub topic: String,
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
    /// Time of the latest message, or `created_at` when the room is empty.
    #[specta(type = specta_typescript::Number)]
    pub last_activity_at: TimestampMs,
    /// Set for a direct-message room: the one agent I talk to privately there.
    pub dm_agent_id: Option<String>,
    /// The agents invited to the room, who can be started there. Empty for a DM.
    pub agent_ids: Vec<String>,
    /// When I archived the room: hidden from the sidebar and closed to new messages.
    #[specta(type = Option<specta_typescript::Number>)]
    pub archived_at: Option<TimestampMs>,
    /// What agents should do in this room, on top of their own instructions; may be empty.
    pub instructions: String,
    /// The folder agents work in here, instead of their own; `None` keeps each agent's.
    pub working_dir: Option<String>,
    /// The member that answers my messages here that mention no one; `None` for none.
    pub default_agent_id: Option<String>,
}

impl Room {
    /// Whether an agent works in this room: one of its members, or the agent of a DM.
    pub fn has_agent(&self, agent_id: &str) -> bool {
        self.dm_agent_id.as_deref() == Some(agent_id) || self.agent_ids.iter().any(|id| id == agent_id)
    }
}

/// Who wrote a message. Agents arrive in milestone 2.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Author {
    Me,
    Agent { id: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MessageStatus {
    /// Finished, or written by me.
    Complete,
    /// An agent is still writing it.
    Streaming,
    /// Stopped by me before the agent finished.
    Cancelled,
    /// The agent failed; `error` says why.
    Failed,
}

impl MessageStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Complete => "complete",
            Self::Streaming => "streaming",
            Self::Cancelled => "cancelled",
            Self::Failed => "failed",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "streaming" => Self::Streaming,
            "cancelled" => Self::Cancelled,
            "failed" => Self::Failed,
            _ => Self::Complete,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum StepStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
}

/// One tool call an agent made while writing a message (read a file, run a command, ...).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ToolStep {
    pub id: String,
    pub title: String,
    /// ACP tool kind: read, edit, delete, move, search, execute, think, fetch, other.
    pub kind: String,
    pub status: StepStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub room_id: String,
    pub author: Author,
    pub body: String,
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
    pub status: MessageStatus,
    pub steps: Vec<ToolStep>,
    pub error: Option<String>,
    /// Hand-offs that led here: 0 for my messages and agents' replies; 1 or more for a message an
    /// agent posted with the `room` tool (see [`LoopGuard`]).
    pub hops: u32,
    /// For a failed reply: the fix its card offers.
    pub error_action: Option<ErrorAction>,
    /// For a reply in a thread: the message that started the thread.
    pub thread_id: Option<String>,
    /// For a message that started a thread: how many replies it has.
    pub reply_count: u32,
    #[specta(type = Option<specta_typescript::Number>)]
    pub last_reply_at: Option<TimestampMs>,
    /// Files I attached.
    pub attachments: Vec<Attachment>,
    /// For an agent's reply to a scheduled job: the job, and its title when it ran.
    pub schedule_id: Option<String>,
    pub schedule_title: Option<String>,
    /// When I pinned it to its room; `None` if it isn't pinned.
    #[specta(type = Option<specta_typescript::Number>)]
    pub pinned_at: Option<TimestampMs>,
    /// Artifacts made or changed in this message (an agent's reply), with the version made here.
    pub artifacts: Vec<ArtifactRef>,
    /// For my message in a DM: the effort level I asked the agent to reply with; `None` for its
    /// own default.
    pub effort: Option<String>,
    /// Todo lists an agent showed in this reply, which I can tick.
    pub todos: Vec<TodoList>,
}

/// An agent working right now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRun {
    pub message_id: String,
    pub agent_id: String,
    pub room_id: String,
    /// Set when the run is in a thread.
    pub thread_id: Option<String>,
    /// When the agent started writing this reply.
    #[specta(type = specta_typescript::Number)]
    pub started_at: TimestampMs,
    /// Hand-offs that led to this run (0 when I started it).
    pub hops: u32,
}

/// An agent asks before doing something (run a command, edit a file). Shown as a card under
/// the agent's message until I pick an option or the run ends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRequest {
    pub id: String,
    pub message_id: String,
    pub room_id: String,
    /// Who asks. A change in a connected app can still wait after the agent's reply ended.
    pub agent_id: Option<String>,
    pub thread_id: Option<String>,
    pub title: String,
    /// What exactly would be done, for an action in a connected app: label and value pairs.
    pub details: Vec<PermissionDetail>,
    pub options: Vec<PermissionOption>,
}

/// One line of what an action would do, shown as plain text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PermissionDetail {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PermissionOption {
    pub id: String,
    pub name: String,
    /// ACP kind: allow_once, allow_always, reject_once, reject_always.
    pub kind: String,
}

// ---------------------------------------------------------------------------------------------
// Accounts and agents

/// Which provider an account uses: a subscription (Claude, ChatGPT, Grok) or an API key (Gemini).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    /// A Claude subscription, through Claude Code.
    Claude,
    /// A ChatGPT subscription, through OpenAI Codex.
    Codex,
    /// A Gemini API key, through Google's Gemini CLI. Paid per token.
    Gemini,
    /// A SuperGrok or X Premium+ subscription, through xAI's Grok Build (`grok`).
    Grok,
}

impl Provider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::Grok => "grok",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "gemini" => Some(Self::Gemini),
            "grok" => Some(Self::Grok),
            _ => None,
        }
    }
}

/// One sign-in to a provider, with its own config directory (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`,
/// `GEMINI_CLI_HOME` or `GROK_HOME`).
/// Goni never reads or stores the provider's tokens; the provider's CLI owns them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub provider: Provider,
    pub label: String,
    pub config_dir: String,
    /// True when the account uses the CLI's default directory (e.g. `~/.claude`), shared with
    /// the provider's own apps; Goni then never deletes that directory.
    pub shared_config: bool,
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
}

/// An AI member of rooms, bound to one account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    /// The @handle, e.g. `claude` or `reviewer`.
    pub name: String,
    pub account_id: String,
    /// Extra instructions added to the agent's system prompt.
    pub instructions: String,
    /// Folder the agent works in (its tools read and edit files here).
    pub working_dir: String,
    /// Model id the agent asks its provider for; `None` uses the account's default.
    pub model: Option<String>,
    /// Reasoning effort level, as the adapter names it (`low`, `high`, `max`…); `None` uses the
    /// account's default.
    pub effort: Option<String>,
    /// Another account of the same provider to switch to while `account_id` is at its usage limit.
    pub fallback_account_id: Option<String>,
    /// One emoji shown for the agent; `None` shows the default robot.
    pub avatar: Option<String>,
    /// One of [`AVATAR_COLORS`]; `None` is the default.
    pub color: Option<String>,
    pub tools: AgentTools,
    /// Its direct messages are separate chats, each with its own history, instead of one
    /// conversation. Rooms are not affected.
    pub threaded: bool,
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
}

/// One chat with a multi-threaded agent: a thread in its direct messages, with a title.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    /// The message that started it, which is also its thread id.
    pub id: String,
    pub room_id: String,
    pub title: String,
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
    #[specta(type = specta_typescript::Number)]
    pub last_activity_at: TimestampMs,
    /// When I pinned it to the top of the list; `None` if it isn't pinned.
    #[specta(type = Option<specta_typescript::Number>)]
    pub pinned_at: Option<TimestampMs>,
}

/// A finished agent message I haven't seen yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UnreadMessage {
    pub message_id: String,
    pub room_id: String,
    /// Set when it is a reply in a thread or chat.
    pub thread_id: Option<String>,
}

/// A model an account offers, as its agent adapter lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    /// What Goni stores on the agent and sends back to the adapter.
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

/// What an account's adapter offers for agents: its models and its effort levels.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ModelOptions {
    pub models: Vec<ModelChoice>,
    /// Lowest to highest, as the adapter lists them, without its "default" row.
    pub efforts: Vec<ModelChoice>,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ValidationError {
    #[error("{field} cannot be empty")]
    Empty { field: &'static str },
    #[error("{field} is longer than {max} characters")]
    TooLong { field: &'static str, max: usize },
    #[error("{field} {reason}")]
    Format { field: &'static str, reason: &'static str },
}

/// Longest account label, in characters.
pub const ACCOUNT_LABEL_MAX: usize = 60;
/// Agent handles: 2–32 characters.
pub const AGENT_NAME_MAX: usize = 32;
/// Longest agent instructions, in characters.
pub const AGENT_INSTRUCTIONS_MAX: usize = 32_000;
/// Longest model id, in characters.
pub const AGENT_MODEL_MAX: usize = 100;

fn check(field: &'static str, value: &str, max: usize, allow_empty: bool) -> Result<String, ValidationError> {
    let trimmed = value.trim();
    if trimmed.is_empty() && !allow_empty {
        return Err(ValidationError::Empty { field });
    }
    if trimmed.chars().count() > max {
        return Err(ValidationError::TooLong { field, max });
    }
    Ok(trimmed.to_owned())
}

/// Longest chat title, in characters.
pub const CHAT_TITLE_MAX: usize = 80;
/// How much of a chat's first message becomes its title.
const CHAT_TITLE_AUTO: usize = 60;

/// Trims a chat title and checks its length.
pub fn chat_title(value: &str) -> Result<String, ValidationError> {
    check("Chat title", value, CHAT_TITLE_MAX, false)
}

/// A title for a chat from its first message: the first line with text, without Markdown marks
/// at its start, cut at a word. `None` if there is no text.
pub fn chat_title_from(body: &str) -> Option<String> {
    let line = body
        .lines()
        .map(|l| l.trim_start_matches(|c: char| matches!(c, '#' | '>' | '-' | '*' | '`') || c.is_whitespace()).trim())
        .find(|l| !l.is_empty())?;
    if line.chars().count() <= CHAT_TITLE_AUTO {
        return Some(line.to_owned());
    }
    let cut: String = line.chars().take(CHAT_TITLE_AUTO).collect();
    let at_word = cut.rfind(' ').filter(|at| *at > CHAT_TITLE_AUTO / 2).map_or(cut.as_str(), |at| &cut[..at]);
    Some(format!("{}…", at_word.trim_end()))
}

/// Trims a room name and checks it is 1..=ROOM_NAME_MAX characters.
pub fn room_name(value: &str) -> Result<String, ValidationError> {
    check("Room name", value, ROOM_NAME_MAX, false)
}

/// Trims a room topic; an empty topic is allowed.
pub fn room_topic(value: &str) -> Result<String, ValidationError> {
    check("Topic", value, ROOM_TOPIC_MAX, true)
}

/// Longest room instructions, in characters (as for an agent's).
pub const ROOM_INSTRUCTIONS_MAX: usize = 32_000;
/// Longest working folder path, in characters.
pub const WORKING_DIR_MAX: usize = 1_000;

/// Trims a room's instructions; empty is allowed.
pub fn room_instructions(value: &str) -> Result<String, ValidationError> {
    check("Room instructions", value, ROOM_INSTRUCTIONS_MAX, true)
}

/// A room's working folder; blank for each agent's own.
pub fn room_working_dir(value: &str) -> Result<Option<String>, ValidationError> {
    let dir = check("Working folder", value, WORKING_DIR_MAX, true)?;
    if dir.chars().any(char::is_control) {
        return Err(ValidationError::Format { field: "Working folder", reason: "can't have line breaks or tabs" });
    }
    Ok((!dir.is_empty()).then_some(dir))
}

/// Checks a message body is not blank and not too long. Inner whitespace and
/// leading indentation are kept (code blocks); only trailing whitespace is dropped.
pub fn message_body(value: &str) -> Result<String, ValidationError> {
    if value.trim().is_empty() {
        return Err(ValidationError::Empty { field: "Message" });
    }
    let body = value.trim_end().trim_start_matches(['\n', '\r']);
    if body.chars().count() > MESSAGE_BODY_MAX {
        return Err(ValidationError::TooLong { field: "Message", max: MESSAGE_BODY_MAX });
    }
    Ok(body.to_owned())
}

pub fn account_label(value: &str) -> Result<String, ValidationError> {
    check("Account name", value, ACCOUNT_LABEL_MAX, false)
}

pub fn agent_instructions(value: &str) -> Result<String, ValidationError> {
    check("Instructions", value, AGENT_INSTRUCTIONS_MAX, true)
}

/// A model id as the provider names it (e.g. `opus`, `gpt-5.5`, `claude-opus-5-5[1m]`).
/// Blank means the account's default model.
/// Longest effort level name kept.
pub const AGENT_EFFORT_MAX: usize = 32;

/// An effort level as the adapter names it; blank (or "default") for the account's default.
pub fn agent_effort(value: &str) -> Result<Option<String>, ValidationError> {
    let effort = value.trim();
    if effort.is_empty() || effort.eq_ignore_ascii_case("default") {
        return Ok(None);
    }
    if effort.chars().count() > AGENT_EFFORT_MAX {
        return Err(ValidationError::TooLong { field: "Effort", max: AGENT_EFFORT_MAX });
    }
    if !effort.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(ValidationError::Format { field: "Effort", reason: "can only use letters, digits, - and _" });
    }
    Ok(Some(effort.to_owned()))
}

pub fn agent_model(value: &str) -> Result<Option<String>, ValidationError> {
    let model = value.trim();
    if model.is_empty() {
        return Ok(None);
    }
    if model.chars().count() > AGENT_MODEL_MAX {
        return Err(ValidationError::TooLong { field: "Model", max: AGENT_MODEL_MAX });
    }
    let allowed = |c: char| c.is_ascii_alphanumeric() || "-_.:/[]@".contains(c);
    if !model.chars().all(allowed) {
        return Err(ValidationError::Format {
            field: "Model",
            reason: "can only use letters, digits and - _ . : / [ ] @",
        });
    }
    Ok(Some(model.to_owned()))
}

fn is_handle_char(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_'
}

/// An agent handle: lowercase letters, digits, `-` and `_`, starting with a letter, 2–32 long.
/// Input is trimmed, a leading `@` dropped and letters lowercased.
pub fn agent_name(value: &str) -> Result<String, ValidationError> {
    let name = value.trim().trim_start_matches('@').to_ascii_lowercase();
    if name.is_empty() {
        return Err(ValidationError::Empty { field: "Name" });
    }
    if name.len() < 2 || name.len() > AGENT_NAME_MAX {
        return Err(ValidationError::Format { field: "Name", reason: "must be 2 to 32 characters" });
    }
    if !name.starts_with(|c: char| c.is_ascii_lowercase()) || !name.chars().all(is_handle_char) {
        return Err(ValidationError::Format {
            field: "Name",
            reason: "must start with a letter and use only a-z, 0-9, - and _",
        });
    }
    if name == MENTION_ALL {
        return Err(ValidationError::Format {
            field: "Name",
            reason: "@all is kept for mentioning every agent in a room",
        });
    }
    Ok(name)
}

/// `@all` mentions every agent in the room, so no agent can be called that.
pub const MENTION_ALL: &str = "all";

/// True when I wrote `@all` in `body`: every agent in the room should answer.
pub fn mentions_all(body: &str) -> bool {
    handles(body).iter().any(|h| h == MENTION_ALL)
}

/// The agent handles @mentioned in `body`, in order of first mention, without duplicates.
/// A mention starts at the beginning or after a character that cannot be part of a word or
/// email address, so `me@claude.ai` does not mention `@claude`.
pub fn mentions(body: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for handle in handles(body) {
        if agent_name(&handle).is_ok() && !found.contains(&handle) {
            found.push(handle);
        }
    }
    found
}

/// Every @handle in `body`, lower case, in order (see [`mentions`] for where one may start).
fn handles(body: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let chars: Vec<char> = body.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let preceded_ok = i == 0 || !(chars[i - 1].is_alphanumeric() || matches!(chars[i - 1], '.' | '_' | '-' | '@'));
        if chars[i] == '@' && preceded_ok {
            let start = i + 1;
            let mut end = start;
            while end < chars.len() && is_handle_char(chars[end].to_ascii_lowercase()) {
                end += 1;
            }
            let handle: String = chars[start..end].iter().collect::<String>().to_ascii_lowercase();
            let handle = handle.trim_end_matches(['-', '_']).to_owned();
            if !handle.is_empty() {
                found.push(handle);
            }
            i = end.max(i + 1);
        } else {
            i += 1;
        }
    }
    found
}

/// A message that matches a search, with an excerpt around the match. The excerpt marks matched
/// words with [`SEARCH_MARK_START`] … [`SEARCH_MARK_END`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub message: Message,
    pub snippet: String,
}

/// What one agent has been doing, for Mission Control.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentActivity {
    pub agent_id: String,
    /// When it last started a reply or a post, and where; `None` if it never has.
    #[specta(type = Option<specta_typescript::Number>)]
    pub last_active_at: Option<TimestampMs>,
    pub last_room_id: Option<String>,
    pub last_thread_id: Option<String>,
    /// Replies and posts it finished since the time asked about (my local midnight).
    pub replies_today: u32,
}

/// How long a failed reply stays in Mission Control's "Needs you".
pub const FAILURES_SHOWN_MS: TimestampMs = 7 * 24 * 60 * 60 * 1000;

pub const SEARCH_MARK_START: char = '\u{E000}';
pub const SEARCH_MARK_END: char = '\u{E001}';

/// Most hand-offs in a chain when I have not chosen a limit.
pub const DEFAULT_MAX_HANDOFFS: u32 = 6;
/// Highest limit I can choose.
pub const MAX_HANDOFFS_LIMIT: u32 = 50;

/// App-wide settings I can change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// How many times agents may hand work to each other after one of my messages; 0 turns
    /// hand-offs off.
    pub max_handoffs: u32,
    /// Save memories agents write without asking me first.
    pub auto_approve_memories: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self { max_handoffs: DEFAULT_MAX_HANDOFFS, auto_approve_memories: false }
    }
}

pub fn max_handoffs(value: u32) -> Result<u32, ValidationError> {
    if value > MAX_HANDOFFS_LIMIT {
        return Err(ValidationError::Format { field: "Hand-off limit", reason: "can be at most 50" });
    }
    Ok(value)
}

/// Stops agents from handing work back and forth forever.
///
/// Every message carries its `hops`: 0 when I wrote it, and one more than the run that posted it
/// when an agent posts with the `room` tool. A run takes the hops of the message that started it.
/// A post past the limit is kept, but the agents it mentions are not started; my next message
/// starts a new chain at 0.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LoopGuard {
    pub max_handoffs: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandOff {
    /// Start these agents (never the poster itself); the post has `hops`.
    Start { hops: u32, agents: Vec<String> },
    /// The post mentions agents but the chain is at its limit.
    Blocked { hops: u32, agents: Vec<String> },
    /// The post mentions no other agent.
    None { hops: u32 },
}

impl LoopGuard {
    /// What a post by `poster` (an agent name), from a run at `run_hops`, may start.
    pub fn post(&self, poster: &str, run_hops: u32, body: &str) -> HandOff {
        let hops = run_hops.saturating_add(1);
        let agents: Vec<String> = mentions(body).into_iter().filter(|name| name != poster).collect();
        if agents.is_empty() {
            HandOff::None { hops }
        } else if hops > self.max_handoffs {
            HandOff::Blocked { hops, agents }
        } else {
            HandOff::Start { hops, agents }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chat_is_named_after_its_first_message() {
        assert_eq!(chat_title_from("\n\n## Plan my trip\nto Rome").as_deref(), Some("Plan my trip"));
        assert_eq!(chat_title_from(" \n```\n"), None);
        let long = chat_title_from(&"word ".repeat(40)).unwrap();
        assert!(long.ends_with("word…") && long.chars().count() <= CHAT_TITLE_AUTO);
        assert!(chat_title_from(&"é".repeat(200)).unwrap().chars().count() <= CHAT_TITLE_AUTO + 1);
        assert!(chat_title("").is_err() && chat_title(&"x".repeat(CHAT_TITLE_MAX + 1)).is_err());
    }

    #[test]
    fn room_name_is_trimmed_and_required() {
        assert_eq!(room_name("  general ").unwrap(), "general");
        assert_eq!(room_name("   "), Err(ValidationError::Empty { field: "Room name" }));
    }

    #[test]
    fn room_name_counts_characters_not_bytes() {
        // Georgian letters are 3 bytes each in UTF-8.
        assert!(room_name(&"გ".repeat(ROOM_NAME_MAX)).is_ok());
        assert!(room_name(&"გ".repeat(ROOM_NAME_MAX + 1)).is_err());
    }

    #[test]
    fn topic_may_be_empty() {
        assert_eq!(room_topic("  ").unwrap(), "");
    }

    #[test]
    fn message_keeps_indentation() {
        assert_eq!(message_body("\n    let x = 1;\n  \n").unwrap(), "    let x = 1;");
        assert!(message_body(" \n\t ").is_err());
    }

    #[test]
    fn agent_names() {
        assert_eq!(agent_name(" @Claude ").unwrap(), "claude");
        assert_eq!(agent_name("code-reviewer_2").unwrap(), "code-reviewer_2");
        assert!(agent_name("c").is_err());
        assert!(agent_name("2fast").is_err());
        assert!(agent_name("no spaces").is_err());
        assert!(agent_name("ზოგადი").is_err());
    }

    #[test]
    fn checks_models() {
        assert_eq!(agent_model("  ").unwrap(), None);
        assert_eq!(agent_model(" gpt-5.5 ").unwrap().as_deref(), Some("gpt-5.5"));
        assert_eq!(agent_model("claude-opus-5-5[1m]").unwrap().as_deref(), Some("claude-opus-5-5[1m]"));
        assert!(agent_model("rm -rf").is_err());
        assert!(agent_model(&"x".repeat(101)).is_err());
        assert_eq!(Provider::parse(Provider::Codex.as_str()), Some(Provider::Codex));
    }

    #[test]
    fn finds_mentions() {
        assert_eq!(mentions("@claude can you and @GPT-5 review? @claude"), ["claude", "gpt-5"]);
        assert_eq!(mentions("ping @reviewer, then (@writer)."), ["reviewer", "writer"]);
        assert!(mentions("mail me@claude.ai or @x or @ alone").is_empty());
        assert_eq!(mentions("@claude-"), ["claude"]);
        // @all is not an agent: it means everyone in the room, and no agent may take the name.
        assert_eq!(mentions("@all and @claude"), ["claude"]);
        assert!(mentions_all("Morning @ALL, any news?"));
        assert!(!mentions_all("me@all.com, @alleyway, all of you"));
        assert!(agent_name("all").is_err());
    }

    #[test]
    fn status_round_trips() {
        for status in
            [MessageStatus::Complete, MessageStatus::Streaming, MessageStatus::Cancelled, MessageStatus::Failed]
        {
            assert_eq!(MessageStatus::parse(status.as_str()), status);
        }
    }

    #[test]
    fn loop_guard_counts_hops_and_stops_at_the_limit() {
        let guard = LoopGuard { max_handoffs: 2 };
        assert_eq!(
            guard.post("claude", 0, "@gpt please review, cc @claude"),
            HandOff::Start { hops: 1, agents: vec!["gpt".into()] }
        );
        assert_eq!(
            guard.post("gpt", 1, "back to you @claude"),
            HandOff::Start { hops: 2, agents: vec!["claude".into()] }
        );
        assert_eq!(guard.post("claude", 2, "@gpt again"), HandOff::Blocked { hops: 3, agents: vec!["gpt".into()] });
        assert_eq!(guard.post("claude", 0, "done, no mentions"), HandOff::None { hops: 1 });
        assert_eq!(guard.post("claude", 0, "note to self @claude"), HandOff::None { hops: 1 });
    }

    #[test]
    fn a_zero_limit_turns_hand_offs_off() {
        let guard = LoopGuard { max_handoffs: 0 };
        assert!(matches!(guard.post("claude", 0, "@gpt hi"), HandOff::Blocked { hops: 1, .. }));
        assert_eq!(max_handoffs(50), Ok(50));
        assert!(max_handoffs(51).is_err());
    }
}
