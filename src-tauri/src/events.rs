//! Events the Rust side pushes to the UI. Typed in `ui/src/bindings.ts` as `events.*`.

use goni_core::{Message, PermissionRequest};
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

/// Output of `claude auth login` for an account, line by line, then `finished`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct LoginProgress {
    pub account_id: String,
    pub line: Option<String>,
    pub finished: bool,
}

/// Output of installing the Claude adapter, line by line, then `finished` with an error if it failed.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgress {
    pub line: Option<String>,
    pub finished: bool,
    pub error: Option<String>,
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
}
