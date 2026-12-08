//! Agent commands: create, edit and delete agents.

use goni_core::Agent;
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
) -> Result<Agent, CommandError> {
    with_store(&state.store, move |s| s.create_agent(&name, &account_id, &instructions, &working_dir)).await
}

/// Saves an agent. Its process restarts with the new settings on its next run.
#[tauri::command]
#[specta::specta]
pub async fn update_agent(
    state: State<'_, AppState>,
    id: String,
    name: String,
    account_id: String,
    instructions: String,
    working_dir: String,
) -> Result<Agent, CommandError> {
    with_store(&state.store, move |s| s.update_agent(&id, &name, &account_id, &instructions, &working_dir)).await
}

/// Deletes an agent and stops it. Its messages stay in their rooms.
#[tauri::command]
#[specta::specta]
pub async fn delete_agent(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    state.pool.stop_agent(&id).await;
    with_store(&state.store, move |s| s.delete_agent(&id)).await
}
