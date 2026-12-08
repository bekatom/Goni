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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub room_id: String,
    pub author: Author,
    pub body: String,
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ValidationError {
    #[error("{field} cannot be empty")]
    Empty { field: &'static str },
    #[error("{field} is longer than {max} characters")]
    TooLong { field: &'static str, max: usize },
}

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
}
