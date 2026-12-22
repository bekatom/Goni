//! Agent commands: create, edit and delete agents.

use goni_core::{Agent, AgentTools};
use goni_remote::protocol::Event as PhoneEvent;
use goni_store::AgentInput;
use tauri::{AppHandle, State};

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

/// An agent's settings as the agent dialog sends them.
#[derive(Debug, Clone, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentForm {
    pub name: String,
    pub account_id: String,
    pub instructions: String,
    pub working_dir: String,
    /// Blank for the account's default.
    pub model: String,
    /// Blank for the account's default.
    pub effort: String,
    /// Blank for none.
    pub fallback_account_id: String,
    /// One emoji, or blank.
    pub avatar: String,
    /// One of Goni's avatar colours, or blank.
    pub color: String,
    pub tools: AgentTools,
    /// Separate chats in its direct messages, instead of one conversation.
    pub threaded: bool,
}

impl From<AgentForm> for AgentInput {
    fn from(f: AgentForm) -> Self {
        AgentInput {
            name: f.name,
            account_id: f.account_id,
            instructions: f.instructions,
            working_dir: f.working_dir,
            model: f.model,
            effort: f.effort,
            fallback_account_id: f.fallback_account_id,
            avatar: f.avatar,
            color: f.color,
            tools: f.tools,
            threaded: f.threaded,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn create_agent(state: State<'_, AppState>, agent: AgentForm) -> Result<Agent, CommandError> {
    let input = AgentInput::from(agent);
    let agent = with_store(&state.store, move |s| s.create_agent(&input)).await?;
    state.phones.tell(PhoneEvent::Reload);
    Ok(agent)
}

/// Saves an agent. Its process restarts with the new settings (model, tools) on its next run.
#[tauri::command]
#[specta::specta]
pub async fn update_agent(state: State<'_, AppState>, id: String, agent: AgentForm) -> Result<Agent, CommandError> {
    let input = AgentInput::from(agent);
    let (dm, switching) = with_store(&state.store, {
        let (id, threaded) = (id.clone(), input.threaded);
        move |s| {
            let dm = s.list_rooms()?.into_iter().find(|r| r.dm_agent_id.as_deref() == Some(id.as_str()));
            Ok((dm, s.get_agent(&id)?.threaded != threaded))
        }
    })
    .await?;
    // Switching moves its direct messages into (or out of) chats: not under a reply being written.
    if switching && dm.is_some_and(|r| !state.runs.in_room(&r.id).is_empty()) {
        return Err(CommandError::invalid(
            "This agent is replying in its direct messages. Wait or stop it, then change Multi-threaded.",
        ));
    }
    let agent = with_store(&state.store, move |s| s.update_agent(&id, &input)).await?;
    state.phones.tell(PhoneEvent::Reload);
    Ok(agent)
}

/// Deletes an agent and stops it. Its messages stay in their rooms; its DM room goes with it.
#[tauri::command]
#[specta::specta]
pub async fn delete_agent(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    crate::apps::withdraw(&app, |agent, _| agent == id);
    state.pool.stop_agent(&id).await;
    if let Some(bridge) = state.bridge.get() {
        bridge.forget_agent(&id);
    }
    with_store(&state.store, move |s| s.delete_agent(&id)).await?;
    state.phones.tell(PhoneEvent::Reload);
    Ok(())
}
