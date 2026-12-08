//! Domain types and validation for Goni. No I/O lives here.

use serde::{Deserialize, Serialize};
use specta::Type;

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
}

/// An agent asks before doing something (run a command, edit a file). Shown as a card under
/// the agent's message until I pick an option or the run ends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRequest {
    pub id: String,
    pub message_id: String,
    pub room_id: String,
    pub title: String,
    pub options: Vec<PermissionOption>,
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

/// Which subscription an account signs in to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    /// A Claude subscription, through Claude Code.
    Claude,
    /// A ChatGPT subscription, through OpenAI Codex.
    Codex,
}

impl Provider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            _ => None,
        }
    }
}

/// One sign-in to a provider, with its own config directory (`CLAUDE_CONFIG_DIR` or `CODEX_HOME`).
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
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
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
pub const AGENT_INSTRUCTIONS_MAX: usize = 8_000;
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

/// Trims a room name and checks it is 1..=ROOM_NAME_MAX characters.
pub fn room_name(value: &str) -> Result<String, ValidationError> {
    check("Room name", value, ROOM_NAME_MAX, false)
}

/// Trims a room topic; an empty topic is allowed.
pub fn room_topic(value: &str) -> Result<String, ValidationError> {
    check("Topic", value, ROOM_TOPIC_MAX, true)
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
    Ok(name)
}

/// The agent handles @mentioned in `body`, in order of first mention, without duplicates.
/// A mention starts at the beginning or after a character that cannot be part of a word or
/// email address, so `me@claude.ai` does not mention `@claude`.
pub fn mentions(body: &str) -> Vec<String> {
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
            if agent_name(&handle).is_ok() && !found.contains(&handle) {
                found.push(handle);
            }
            i = end.max(i + 1);
        } else {
            i += 1;
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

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
    }

    #[test]
    fn status_round_trips() {
        for status in
            [MessageStatus::Complete, MessageStatus::Streaming, MessageStatus::Cancelled, MessageStatus::Failed]
        {
            assert_eq!(MessageStatus::parse(status.as_str()), status);
        }
    }
}
