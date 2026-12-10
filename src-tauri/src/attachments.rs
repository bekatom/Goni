//! Files I attach to messages: staged on disk as I add them, then sent with the message.

use std::path::{Path, PathBuf};

use goni_core::{Attachment, SentFile};
use tauri::State;

use crate::error::CommandError;
use crate::state::{AppState, with_store};

/// Staged files not sent within a day are cleaned up when Goni starts.
const STAGED_FOR_MS: i64 = 24 * 60 * 60 * 1000;

pub fn attachments_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("attachments")
}

/// Keeps a file I am attaching (sent as base64) until the message goes out.
#[tauri::command]
#[specta::specta]
pub async fn stage_attachment(
    state: State<'_, AppState>,
    name: String,
    mime: String,
    data: String,
) -> Result<Attachment, CommandError> {
    let bytes = goni_core::base64_decode(&data).ok_or_else(|| CommandError::invalid("The file could not be read."))?;
    let dir = attachments_dir(&state.data_dir);
    let size = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    let file = with_store(&state.store, move |s| s.stage_attachment(&name, &mime, size, &dir)).await?;
    let written = async {
        if let Some(parent) = file.path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        tokio::fs::write(&file.path, &bytes).await
    }
    .await;
    if let Err(error) = written {
        let id = file.attachment.id.clone();
        let _ = with_store(&state.store, move |s| s.discard_attachment(&id)).await;
        return Err(CommandError::internal(format!("could not save the file: {error}")));
    }
    Ok(file.attachment)
}

/// Removes a file I attached and then took off before sending.
#[tauri::command]
#[specta::specta]
pub async fn discard_attachment(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    if let Some(path) = with_store(&state.store, move |s| s.discard_attachment(&id)).await? {
        remove_folder_of(&path).await;
    }
    Ok(())
}

/// An attached image as a `data:` URL, for its thumbnail.
#[tauri::command]
#[specta::specta]
pub async fn attachment_preview(state: State<'_, AppState>, id: String) -> Result<String, CommandError> {
    let file = with_store(&state.store, move |s| s.get_attachment(&id)).await?;
    let a = &file.attachment;
    if !a.mime.starts_with("image/") || a.mime == "image/svg+xml" {
        return Err(CommandError::invalid("Only images have a preview."));
    }
    let bytes = tokio::fs::read(&file.path)
        .await
        .map_err(|_| CommandError::invalid(format!("{} is no longer on this Mac.", a.name)))?;
    Ok(format!("data:{};base64,{}", a.mime, goni_core::base64_encode(&bytes)))
}

/// Opens an attached file in its default app.
#[tauri::command]
#[specta::specta]
pub async fn open_attachment(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let file = with_store(&state.store, move |s| s.get_attachment(&id)).await?;
    if !file.path.is_file() {
        return Err(CommandError::invalid(format!("{} is no longer on this Mac.", file.attachment.name)));
    }
    std::process::Command::new("open")
        .arg(&file.path)
        .spawn()
        .map(|_| ())
        .map_err(|e| CommandError::internal(format!("could not open the file: {e}")))
}

/// Most files the Files page lists.
const FILES_LIMIT: u32 = 5000;

/// Every file I sent in a room or a direct message, newest first.
#[tauri::command]
#[specta::specta]
pub async fn list_files(state: State<'_, AppState>) -> Result<Vec<SentFile>, CommandError> {
    let files = with_store(&state.store, |s| s.list_sent_files(FILES_LIMIT)).await?;
    tokio::task::spawn_blocking(move || {
        files.into_iter().map(|(file, path)| SentFile { on_disk: path.is_file(), ..file }).collect()
    })
    .await
    .map_err(|_| CommandError::internal("could not list the files"))
}

/// Shows an attached file in Finder.
#[tauri::command]
#[specta::specta]
pub async fn reveal_attachment(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    let file = with_store(&state.store, move |s| s.get_attachment(&id)).await?;
    if !file.path.is_file() {
        return Err(CommandError::invalid(format!("{} is no longer on this Mac.", file.attachment.name)));
    }
    std::process::Command::new("open")
        .arg("-R")
        .arg(&file.path)
        .spawn()
        .map(|_| ())
        .map_err(|e| CommandError::internal(format!("could not show the file: {e}")))
}

/// Forgets staged files that were never sent and deletes every folder no attachment uses
/// (those of deleted messages, too).
pub fn prune(store: &goni_store::Store, data_dir: &Path) {
    let kept = match store.prune_attachments(goni_store::now_ms() - STAGED_FOR_MS) {
        Ok(kept) => kept,
        Err(error) => {
            tracing::warn!("could not clean up attachments: {error}");
            return;
        }
    };
    let Ok(entries) = std::fs::read_dir(attachments_dir(data_dir)) else { return };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !kept.contains(&name) && std::fs::remove_dir_all(entry.path()).is_ok() {
            removed += 1;
        }
    }
    if removed > 0 {
        tracing::info!(removed, "removed unused attachment folders");
    }
}

async fn remove_folder_of(path: &Path) {
    if let Some(folder) = path.parent() {
        let _ = tokio::fs::remove_dir_all(folder).await;
    }
}
