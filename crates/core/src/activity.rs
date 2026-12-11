//! Mission Control's recent activity: what agents and I did, newest first.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{TimestampMs, ValidationError};

/// What one activity entry is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ActivityKind {
    /// An agent finished a reply.
    Reply,
    /// An agent's reply to a scheduled job.
    Job,
    /// An agent's reply failed.
    Failed,
    /// I stopped an agent's reply (or Goni closed before it finished).
    Stopped,
    /// An agent posted with the room tool, handing work to the agents it mentions.
    Handoff,
    /// I wrote a message.
    Message,
    /// An artifact was created, changed or restored.
    Artifact,
    /// A memory was suggested or saved.
    Memory,
}

impl ActivityKind {
    pub const ALL: [Self; 8] = [
        Self::Reply,
        Self::Job,
        Self::Failed,
        Self::Stopped,
        Self::Handoff,
        Self::Message,
        Self::Artifact,
        Self::Memory,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Reply => "reply",
            Self::Job => "job",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
            Self::Handoff => "handoff",
            Self::Message => "message",
            Self::Artifact => "artifact",
            Self::Memory => "memory",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.as_str() == value)
    }
}

/// One thing that happened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ActivityItem {
    /// Unique across kinds; also the paging cursor's tie-breaker.
    pub key: String,
    pub kind: ActivityKind,
    #[specta(type = specta_typescript::Number)]
    pub at: TimestampMs,
    /// The agent that did it; `None` when I did.
    pub agent_id: Option<String>,
    pub room_id: Option<String>,
    pub thread_id: Option<String>,
    /// The message it happened in, to open it there.
    pub message_id: Option<String>,
    /// The artifact or memory it is about.
    pub target_id: Option<String>,
    /// A short excerpt: the message's text (or the error), the artifact's title, the memory's text.
    pub summary: String,
    /// More about it: "created", "updated" or "restored" for an artifact; the memory's status;
    /// the job's title; how many files I sent with a message.
    pub detail: Option<String>,
}

/// Which activity to list.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ActivityFilter {
    #[serde(default)]
    pub room_id: Option<String>,
    #[serde(default)]
    pub agent_id: Option<String>,
    /// Only these kinds; empty for all.
    #[serde(default)]
    pub kinds: Vec<ActivityKind>,
    /// Only entries older than this one: the `cursor` of the last entry of the previous page.
    #[serde(default)]
    pub before: Option<String>,
    /// At most this many (1 to [`ACTIVITY_PAGE_MAX`]); 0 for the default.
    #[serde(default)]
    pub limit: u32,
}

pub const ACTIVITY_PAGE_DEFAULT: u32 = 50;
pub const ACTIVITY_PAGE_MAX: u32 = 200;
/// Characters of text kept in an entry's summary.
pub const ACTIVITY_SUMMARY_CHARS: u32 = 200;

impl ActivityItem {
    /// Where the next page starts: this entry's time and key.
    pub fn cursor(&self) -> String {
        format!("{}|{}", self.at, self.key)
    }
}

/// Splits a cursor into its time and key.
pub fn activity_cursor(value: &str) -> Result<(TimestampMs, String), ValidationError> {
    let bad = ValidationError::Format { field: "Activity cursor", reason: "is not one Goni made" };
    let (at, key) = value.split_once('|').ok_or(bad.clone())?;
    let at = at.parse::<TimestampMs>().map_err(|_| bad.clone())?;
    if key.is_empty() {
        return Err(bad);
    }
    Ok((at, key.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_and_cursors_round_trip() {
        for kind in ActivityKind::ALL {
            assert_eq!(ActivityKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(ActivityKind::parse("nope"), None);
        assert_eq!(activity_cursor("12|m:abc").unwrap(), (12, "m:abc".to_owned()));
        assert_eq!(activity_cursor("12|a:x|y").unwrap(), (12, "a:x|y".to_owned()));
        for bad in ["", "12", "x|m:1", "12|"] {
            assert!(activity_cursor(bad).is_err(), "{bad}");
        }
    }
}
