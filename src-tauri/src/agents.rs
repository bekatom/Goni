//! Agent commands: create, edit and delete agents.

use goni_core::Agent;
use goni_store::AgentInput;
use tauri::State;

use crate::error::CommandError;
use crate::state::{AppState, with_store};

/// The working folder new agents get unless I choose another.
pub const DEFAULT_WORKING_DIR: &str = "~/Goni";

#[tauri::command]
#[specta::specta]
pub async fn list_agents(state: State<'_, AppState>) -> Result<Vec<Agent>, CommandError> {
    with_store(&state.store, |s| s.list_agents()).await
}

#[tauri::command]
#[specta::specta]
pub async fn default_working_dir() -> Result<String, CommandError> {
    Ok(DEFAULT_WORKING_DIR.to_owned())
}

#[tauri::command]
#[specta::specta]
pub async fn create_agent(
    state: State<'_, AppState>,
    name: String,
    account_id: String,
    instructions: String,
    working_dir: String,
    model: String,
    fallback_account_id: String,
) -> Result<Agent, CommandError> {
    let input = AgentInput { name, account_id, instructions, working_dir, model, fallback_account_id };
    with_store(&state.store, move |s| s.create_agent(&input)).await
}

/// Saves an agent. Its process restarts with the new settings (and model) on its next run.
#[tauri::command]
#[specta::specta]
// Each field is a named argument the UI passes; Tauri commands cannot group them more cheaply.
#[allow(clippy::too_many_arguments)]
pub async fn update_agent(
    state: State<'_, AppState>,
    id: String,
    name: String,
    account_id: String,
    instructions: String,
    working_dir: String,
    model: String,
    fallback_account_id: String,
) -> Result<Agent, CommandError> {
    let input = AgentInput { name, account_id, instructions, working_dir, model, fallback_account_id };
    with_store(&state.store, move |s| s.update_agent(&id, &input)).await
}

/// Deletes an agent and stops it. Its messages stay in their rooms; its DM room goes with it.
#[tauri::command]
#[specta::specta]
pub async fn delete_agent(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    state.pool.stop_agent(&id).await;
    if let Some(bridge) = state.bridge.get() {
        bridge.forget_agent(&id);
    }
    with_store(&state.store, move |s| s.delete_agent(&id)).await
}
