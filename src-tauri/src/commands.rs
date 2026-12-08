//! Typed commands the UI may call. Each one is also listed in `build.rs` and allowed in
//! `capabilities/default.json`; anything not listed there is refused by Tauri.

use std::sync::{Arc, Mutex};

use goni_core::{Author, Message, Room};
use goni_store::Store;
use tauri::State;

use crate::error::CommandError;

pub struct AppState {
    store: Arc<Mutex<Store>>,
}

impl AppState {
    pub fn new(store: Store) -> Self {
        Self { store: Arc::new(Mutex::new(store)) }
    }
}

/// Runs `f` with the store on a blocking thread, so SQLite never stalls the UI thread.
async fn with_store<T, F>(state: &State<'_, AppState>, f: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(&Store) -> Result<T, goni_store::StoreError> + Send + 'static,
{
    let store = Arc::clone(&state.store);
    tauri::async_runtime::spawn_blocking(move || {
        let guard = store.lock().map_err(|_| CommandError::internal("store lock poisoned"))?;
        f(&guard).map_err(CommandError::from)
    })
    .await
    .map_err(|e| CommandError::internal(format!("store task failed: {e}")))?
}

#[tauri::command]
#[specta::specta]
pub async fn list_rooms(state: State<'_, AppState>) -> Result<Vec<Room>, CommandError> {
    with_store(&state, Store::list_rooms).await
}

#[tauri::command]
#[specta::specta]
pub async fn create_room(state: State<'_, AppState>, name: String, topic: String) -> Result<Room, CommandError> {
    with_store(&state, move |s| s.create_room(&name, &topic)).await
}

#[tauri::command]
#[specta::specta]
pub async fn update_room(
    state: State<'_, AppState>,
    id: String,
    name: String,
    topic: String,
) -> Result<Room, CommandError> {
    with_store(&state, move |s| s.update_room(&id, &name, &topic)).await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_room(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    with_store(&state, move |s| s.delete_room(&id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn list_messages(
    state: State<'_, AppState>,
    room_id: String,
    before: Option<String>,
    limit: u32,
) -> Result<Vec<Message>, CommandError> {
    with_store(&state, move |s| s.list_messages(&room_id, before.as_deref(), limit)).await
}

/// Posts a message as me. Agents post through their own path (milestone 2).
#[tauri::command]
#[specta::specta]
pub async fn post_message(state: State<'_, AppState>, room_id: String, body: String) -> Result<Message, CommandError> {
    with_store(&state, move |s| s.post_message(&room_id, &Author::Me, &body)).await
}

#[tauri::command]
#[specta::specta]
pub async fn search_messages(state: State<'_, AppState>, query: String) -> Result<Vec<Message>, CommandError> {
    with_store(&state, move |s| s.search_messages(&query, 50)).await
}
