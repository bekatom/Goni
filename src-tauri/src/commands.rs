//! Typed commands for rooms, messages and runs. Each command is also listed in `build.rs` and
//! allowed in `capabilities/default.json`; anything not listed there is refused by Tauri.

use goni_core::{Author, Message, MessageStatus, PermissionRequest, Room, SearchHit, Settings};
use goni_store::Store;
use tauri::{AppHandle, State};
use tauri_specta::Event;

use crate::error::CommandError;
use crate::events::{ActiveRun, MessageChanged, MessageDeleted};
use crate::runner;
use crate::state::{AppState, with_store};

#[tauri::command]
#[specta::specta]
pub async fn list_rooms(state: State<'_, AppState>) -> Result<Vec<Room>, CommandError> {
    with_store(&state.store, Store::list_rooms).await
}

#[tauri::command]
#[specta::specta]
pub async fn create_room(
    state: State<'_, AppState>,
    name: String,
    topic: String,
    agent_ids: Vec<String>,
) -> Result<Room, CommandError> {
    with_store(&state.store, move |s| s.create_room_with(&name, &topic, &agent_ids)).await
}

/// Sets which agents are in a room; only they can be started there.
#[tauri::command]
#[specta::specta]
pub async fn set_room_agents(
    state: State<'_, AppState>,
    id: String,
    agent_ids: Vec<String>,
) -> Result<Room, CommandError> {
    with_store(&state.store, move |s| s.set_room_agents(&id, &agent_ids)).await
}

#[tauri::command]
#[specta::specta]
pub async fn update_room(
    state: State<'_, AppState>,
    id: String,
    name: String,
    topic: String,
) -> Result<Room, CommandError> {
    with_store(&state.store, move |s| s.update_room(&id, &name, &topic)).await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_room(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    runner::cancel_room(&app, &id).await;
    with_store(&state.store, move |s| s.delete_room(&id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn list_messages(
    state: State<'_, AppState>,
    room_id: String,
    before: Option<String>,
    limit: u32,
) -> Result<Vec<Message>, CommandError> {
    with_store(&state.store, move |s| s.list_messages(&room_id, before.as_deref(), limit)).await
}

/// A thread: the message that started it, then its replies.
#[tauri::command]
#[specta::specta]
pub async fn list_thread(state: State<'_, AppState>, thread_id: String) -> Result<Vec<Message>, CommandError> {
    with_store(&state.store, move |s| s.list_thread(&thread_id, 1000)).await
}

/// The direct-message room with an agent, created the first time.
#[tauri::command]
#[specta::specta]
pub async fn open_dm(state: State<'_, AppState>, agent_id: String) -> Result<Room, CommandError> {
    with_store(&state.store, move |s| s.open_dm(&agent_id)).await
}

/// Posts a message as me (to the room's timeline, or to a thread), and starts the agents it is
/// for: those it @mentions, or the agent of a DM.
#[tauri::command]
#[specta::specta]
pub async fn post_message(
    app: AppHandle,
    state: State<'_, AppState>,
    room_id: String,
    body: String,
    thread_id: Option<String>,
    attachment_ids: Vec<String>,
) -> Result<Message, CommandError> {
    let message = with_store(&state.store, move |s| {
        s.post_message_with(&room_id, &Author::Me, &body, thread_id.as_deref(), &attachment_ids)
    })
    .await?;
    let _ = MessageChanged(message.clone()).emit(&app);
    runner::on_my_message(&app, &message).await;
    Ok(message)
}

#[tauri::command]
#[specta::specta]
pub async fn search_messages(state: State<'_, AppState>, query: String) -> Result<Vec<SearchHit>, CommandError> {
    with_store(&state.store, move |s| s.search_messages(&query, 50)).await
}

/// Tries a failed reply again: the failed card goes and the agent answers afresh.
#[tauri::command]
#[specta::specta]
pub async fn retry_message(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let message = with_store(&state.store, {
        let id = id.clone();
        move |s| s.get_message(&id)
    })
    .await?;
    let Author::Agent { id: agent_id } = message.author.clone() else {
        return Err(CommandError::invalid("Only an agent's reply can be tried again."));
    };
    if message.status != MessageStatus::Failed {
        return Err(CommandError::invalid("Only a failed reply can be tried again."));
    }
    let conv = runner::Conv::of(&message);
    if state.runs.hops(&agent_id, &conv).is_some() {
        return Err(CommandError::invalid("This agent is already working here."));
    }
    with_store(&state.store, move |s| s.delete_message(&id)).await?;
    let _ = MessageDeleted {
        id: message.id.clone(),
        room_id: message.room_id.clone(),
        thread_id: message.thread_id.clone(),
    }
    .emit(&app);
    // A reply to a scheduled job does that job again, if it still exists.
    let job = match message.schedule_id.clone() {
        Some(id) => with_store(&state.store, move |s| s.get_schedule(&id)).await.ok(),
        None => None,
    };
    match job {
        Some(job) => runner::start_job(
            app,
            agent_id,
            conv,
            runner::JobTask { schedule_id: job.id, title: job.title, task: job.task },
        ),
        None => runner::start(app, agent_id, conv, 0),
    }
    Ok(())
}

/// Deletes a message, with the replies of a thread it started and its files. Not while an
/// agent is writing it or replying in its thread: stop the agent first.
#[tauri::command]
#[specta::specta]
pub async fn delete_message(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let message = with_store(&state.store, {
        let id = id.clone();
        move |s| s.get_message(&id)
    })
    .await?;
    if message.status == MessageStatus::Streaming {
        return Err(CommandError::invalid("An agent is still writing this message. Stop it first."));
    }
    if state.runs.in_room(&message.room_id).iter().any(|(_, conv)| conv.thread_id.as_deref() == Some(id.as_str())) {
        return Err(CommandError::invalid("An agent is replying in this thread. Stop it first."));
    }
    with_store(&state.store, move |s| s.delete_message(&id)).await?;
    let _ = MessageDeleted { id: message.id, room_id: message.room_id, thread_id: message.thread_id }.emit(&app);
    Ok(())
}

/// Agents working right now.
#[tauri::command]
#[specta::specta]
pub async fn list_active_runs(state: State<'_, AppState>) -> Result<Vec<ActiveRun>, CommandError> {
    Ok(state.runs.active())
}

/// Permission cards waiting for an answer.
#[tauri::command]
#[specta::specta]
pub async fn list_permissions(state: State<'_, AppState>) -> Result<Vec<PermissionRequest>, CommandError> {
    Ok(state.runs.permissions())
}

/// Answers a permission card: an option id, or `None` to decline.
#[tauri::command]
#[specta::specta]
pub async fn respond_permission(
    app: AppHandle,
    permission_id: String,
    option_id: Option<String>,
) -> Result<bool, CommandError> {
    Ok(runner::respond_permission(&app, &permission_id, option_id.as_deref()))
}

/// Asks the agent writing this message to stop.
#[tauri::command]
#[specta::specta]
pub async fn stop_message(app: AppHandle, message_id: String) -> Result<(), CommandError> {
    runner::cancel_message(&app, &message_id).await;
    Ok(())
}

/// Asks every agent working in the room to stop.
#[tauri::command]
#[specta::specta]
pub async fn stop_room(app: AppHandle, room_id: String) -> Result<(), CommandError> {
    runner::cancel_room(&app, &room_id).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn get_settings(state: State<'_, AppState>) -> Result<Settings, CommandError> {
    with_store(&state.store, |s| s.settings()).await
}

/// Saves my settings; the hand-off limit applies to the next post an agent makes.
#[tauri::command]
#[specta::specta]
pub async fn save_settings(state: State<'_, AppState>, settings: Settings) -> Result<Settings, CommandError> {
    with_store(&state.store, move |s| s.save_settings(&settings)).await
}
