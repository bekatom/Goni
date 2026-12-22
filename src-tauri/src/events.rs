//! Events the Rust side pushes to the UI. Typed in `ui/src/bindings.ts` as `events.*`.

use goni_core::{Message, PermissionRequest, Provider, Room};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_specta::Event;

/// A message was created or changed (an agent streaming, finishing, failing).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct MessageChanged(pub Message);

#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct PermissionRequested(pub PermissionRequest);

#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct PermissionClosed {
    pub id: String,
}

/// Output of an account's sign-in (`claude auth login` or `codex login`), line by line, then `finished`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct LoginProgress {
    pub account_id: String,
    pub line: Option<String>,
    pub finished: bool,
}

/// Output of installing a provider's adapter, line by line, then `finished` with an error if it failed.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgress {
    pub provider: Provider,
    pub line: Option<String>,
    pub finished: bool,
    pub error: Option<String>,
}

/// Shared memory changed (an agent suggested or saved something, or I edited it).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct MemoryChanged {
    /// Suggestions waiting for me now.
    pub suggestions: u32,
}

/// A message was deleted (a failed reply tried again).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct MessageDeleted {
    pub id: String,
    pub room_id: String,
    pub thread_id: Option<String>,
}

/// An account reached its usage limit, or its limit ended.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct AccountLimitChanged {
    pub account_id: String,
}

/// Which agents are working right now changed.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct RunsChanged {
    pub active: Vec<ActiveRun>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRun {
    pub message_id: String,
    pub agent_id: String,
    pub room_id: String,
    /// Set when the run is in a thread.
    pub thread_id: Option<String>,
    /// When the agent started writing this reply.
    #[specta(type = specta_typescript::Number)]
    pub started_at: goni_core::TimestampMs,
    /// Hand-offs that led to this run (0 when I started it).
    pub hops: u32,
}

/// A room changed outside my own edits (an agent was invited by a mention or a schedule).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct RoomChanged(pub Room);

/// A reply's usage or an account's usage limits were recorded.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct UsageChanged;

/// Scheduled jobs changed (one ran, or could not start).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct SchedulesChanged;

/// A connected app was connected, disconnected or needs me to sign in again.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct ConnectorsChanged;

/// A change in a connected app finished after the reply that asked for it had ended.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct AppActionDone {
    pub title: String,
    /// What went wrong, if it did.
    pub error: Option<String>,
}
