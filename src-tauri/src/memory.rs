//! Shared memory: my commands for the Memory panel, and agents' memory tools.

use std::path::PathBuf;

use goni_core::{ImportItem, Memory, MemoryAction, MemoryScope, MemoryStatus};
use goni_mcp::Session;
use goni_store::{MemoryFilter, MemoryInput, StoreError};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

use crate::error::CommandError;
use crate::events::MemoryChanged;
use crate::state::{AppState, with_store};

const SEARCH_DEFAULT: u32 = 10;
const SEARCH_MAX: u32 = 50;
/// Most items one import saves.
const IMPORT_MAX: usize = 500;

async fn changed(app: &AppHandle) {
    let state = app.state::<AppState>();
    let suggestions = with_store(&state.store, |s| s.count_suggestions()).await.unwrap_or(0);
    let _ = MemoryChanged { suggestions }.emit(app);
}

// ---------------------------------------------------------------------------------------------
// Commands

/// Memories and suggestions, best matches first when `query` is given.
#[tauri::command]
#[specta::specta]
pub async fn list_memories(
    state: State<'_, AppState>,
    query: Option<String>,
    status: Option<MemoryStatus>,
) -> Result<Vec<Memory>, CommandError> {
    with_store(&state.store, move |s| s.list_memories(&MemoryFilter { status, query, limit: 0 })).await
}

/// A memory I write myself: approved at once.
#[tauri::command]
#[specta::specta]
pub async fn create_memory(
    app: AppHandle,
    state: State<'_, AppState>,
    text: String,
    scope: MemoryScope,
    tags: Vec<String>,
) -> Result<Memory, CommandError> {
    let input = MemoryInput { text, scope: Some(scope), tags, ..Default::default() };
    let memory = with_store(&state.store, move |s| s.add_memory(&input, MemoryStatus::Approved)).await?;
    changed(&app).await;
    Ok(memory)
}

#[tauri::command]
#[specta::specta]
pub async fn update_memory(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    text: String,
    tags: Vec<String>,
    scope: MemoryScope,
) -> Result<Memory, CommandError> {
    let memory = with_store(&state.store, move |s| s.edit_memory(&id, &text, &tags, &scope)).await?;
    changed(&app).await;
    Ok(memory)
}

#[tauri::command]
#[specta::specta]
pub async fn set_memory_pinned(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    pinned: bool,
) -> Result<Memory, CommandError> {
    let memory = with_store(&state.store, move |s| s.set_memory_pinned(&id, pinned)).await?;
    changed(&app).await;
    Ok(memory)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_memory(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    with_store(&state.store, move |s| s.delete_memory(&id)).await?;
    changed(&app).await;
    Ok(())
}

/// Accepts an agent's suggestion. Returns the memory that now holds it (none for a forget).
#[tauri::command]
#[specta::specta]
pub async fn approve_memory(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<Memory>, CommandError> {
    let memory = with_store(&state.store, move |s| s.approve_memory(&id)).await?;
    changed(&app).await;
    Ok(memory)
}

/// Drops an agent's suggestion.
#[tauri::command]
#[specta::specta]
pub async fn reject_memory(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    with_store(&state.store, move |s| {
        let memory = s.get_memory(&id)?;
        if memory.status != MemoryStatus::Suggested {
            return Err(StoreError::Conflict("Only suggestions can be rejected; delete a memory instead".into()));
        }
        s.delete_memory(&id)
    })
    .await?;
    changed(&app).await;
    Ok(())
}

/// Splits pasted or loaded text into items to review before importing.
#[tauri::command]
#[specta::specta]
pub async fn split_memory_import(text: String) -> Result<Vec<ImportItem>, CommandError> {
    Ok(goni_core::split_import(&text))
}

/// Saves the items I reviewed, approved, for every agent. Returns how many were saved.
#[tauri::command]
#[specta::specta]
pub async fn import_memories(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<ImportItem>,
) -> Result<u32, CommandError> {
    if items.len() > IMPORT_MAX {
        return Err(CommandError::invalid(format!("Import at most {IMPORT_MAX} memories at a time")));
    }
    let saved = with_store(&state.store, move |s| {
        let existing: Vec<String> = s.list_memories(&MemoryFilter::default())?.into_iter().map(|m| m.text).collect();
        let mut saved = 0;
        for item in items {
            if existing.iter().any(|t| t.trim() == item.text.trim()) {
                continue;
            }
            let input = MemoryInput { text: item.text, tags: item.tags, ..Default::default() };
            s.add_memory(&input, MemoryStatus::Approved)?;
            saved += 1;
        }
        Ok(saved)
    })
    .await?;
    changed(&app).await;
    Ok(saved)
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExportFormat {
    Json,
    Markdown,
}

/// Writes my approved memories to the Downloads folder. Returns the file's path.
#[tauri::command]
#[specta::specta]
pub async fn export_memories(state: State<'_, AppState>, format: ExportFormat) -> Result<String, CommandError> {
    let (memories, rooms, agents) = with_store(&state.store, |s| {
        let filter = MemoryFilter { status: Some(MemoryStatus::Approved), ..Default::default() };
        Ok((s.list_memories(&filter)?, s.list_rooms()?, s.list_agents()?))
    })
    .await?;
    let scope_name = |scope: &MemoryScope| match scope {
        MemoryScope::Global => "Everywhere".to_owned(),
        MemoryScope::Room { id } => {
            format!("Room #{}", rooms.iter().find(|r| &r.id == id).map_or("deleted", |r| r.name.as_str()))
        }
        MemoryScope::Agent { id } => {
            format!("Agent @{}", agents.iter().find(|a| &a.id == id).map_or("deleted", |a| a.name.as_str()))
        }
    };
    let (extension, body) = match format {
        ExportFormat::Json => {
            let items: Vec<serde_json::Value> = memories
                .iter()
                .map(|m| {
                    serde_json::json!({
                        "text": m.text, "scope": scope_name(&m.scope), "tags": m.tags, "pinned": m.pinned,
                        "createdAt": m.created_at, "updatedAt": m.updated_at,
                    })
                })
                .collect();
            let body = serde_json::to_string_pretty(&serde_json::json!({ "memories": items }))
                .map_err(|e| CommandError::internal(e.to_string()))?;
            ("json", body)
        }
        ExportFormat::Markdown => ("md", markdown(&memories, &scope_name)),
    };
    let dir = downloads_dir(&state);
    std::fs::create_dir_all(&dir)
        .map_err(|e| CommandError::internal(format!("Could not create {}: {e}", dir.display())))?;
    let path = free_path(&dir, &format!("goni-memory-{}", today()), extension);
    std::fs::write(&path, body)
        .map_err(|e| CommandError::internal(format!("Could not write {}: {e}", path.display())))?;
    Ok(path.display().to_string())
}

fn markdown(memories: &[Memory], scope_name: &dyn Fn(&MemoryScope) -> String) -> String {
    let mut out = String::from("# Goni memory\n");
    let mut scopes: Vec<String> = Vec::new();
    for memory in memories {
        let name = scope_name(&memory.scope);
        if !scopes.contains(&name) {
            scopes.push(name);
        }
    }
    for scope in scopes {
        out.push_str(&format!("\n## {scope}\n\n"));
        for memory in memories.iter().filter(|m| scope_name(&m.scope) == scope) {
            out.push_str(&format!("- {}", memory.text.replace('\n', " ")));
            if memory.pinned {
                out.push_str(" (pinned)");
            }
            if !memory.tags.is_empty() {
                out.push_str(&format!(
                    " — {}",
                    memory.tags.iter().map(|t| format!("#{t}")).collect::<Vec<_>>().join(" ")
                ));
            }
            out.push('\n');
        }
    }
    out
}

fn downloads_dir(state: &AppState) -> PathBuf {
    match std::env::var_os("HOME") {
        Some(home) => PathBuf::from(home).join("Downloads"),
        None => state.data_dir.join("exports"),
    }
}

/// `dir/stem.ext`, or `dir/stem-2.ext`, … if that exists.
fn free_path(dir: &std::path::Path, stem: &str, extension: &str) -> PathBuf {
    let mut path = dir.join(format!("{stem}.{extension}"));
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("{stem}-{n}.{extension}"));
        n += 1;
    }
    path
}

/// Today's date (UTC) as YYYY-MM-DD.
fn today() -> String {
    let days = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_secs() / 86_400).unwrap_or(0))
        .unwrap_or(0);
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

/// Days since 1970-01-01 → (year, month, day), proleptic Gregorian.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = u32::try_from(doy - (153 * mp + 2) / 5 + 1).unwrap_or(1);
    let m = u32::try_from(if mp < 10 { mp + 3 } else { mp - 9 }).unwrap_or(1);
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

// ---------------------------------------------------------------------------------------------
// Agents' memory tools

fn format_memories(memories: &[Memory]) -> String {
    memories
        .iter()
        .map(|m| {
            let tags = if m.tags.is_empty() { String::new() } else { format!(" #{}", m.tags.join(" #")) };
            format!("- [{}] {}{tags}", m.id, m.text.replace('\n', " "))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub async fn search(app: &AppHandle, session: &Session, query: String, limit: Option<u32>) -> Result<String, String> {
    let state = app.state::<AppState>();
    let limit = limit.unwrap_or(SEARCH_DEFAULT).clamp(1, SEARCH_MAX);
    let (agent_id, room_id) = (session.agent_id.clone(), session.room_id.clone());
    let found = with_store(&state.store, move |s| s.search_memories_for(&agent_id, &room_id, &query, limit))
        .await
        .map_err(|e| e.message)?;
    Ok(if found.is_empty() {
        "No memories match.".to_owned()
    } else {
        format!("Shared memories (id in brackets):\n{}", format_memories(&found))
    })
}

pub async fn add(
    app: &AppHandle,
    session: &Session,
    text: String,
    scope: Option<String>,
    tags: Option<Vec<String>>,
) -> Result<String, String> {
    let state = app.state::<AppState>();
    let scope = match scope.as_deref().map(str::trim) {
        Some("room") => MemoryScope::Room { id: session.room_id.clone() },
        Some("agent") => MemoryScope::Agent { id: session.agent_id.clone() },
        _ => MemoryScope::Global,
    };
    let conv = crate::runner::Conv::new(&session.room_id, session.thread_id.as_deref());
    let message_id = state.runs.message_id(&session.agent_id, &conv);
    let input = MemoryInput {
        text,
        scope: Some(scope),
        tags: tags.unwrap_or_default(),
        source_agent_id: Some(session.agent_id.clone()),
        source_message_id: message_id,
        pinned: false,
    };
    let result = with_store(&state.store, move |s| {
        let wanted = goni_core::memory_text(&input.text)?;
        let same = s.list_memories(&MemoryFilter { query: Some(wanted.clone()), limit: 20, ..Default::default() })?;
        if let Some(existing) = same.into_iter().find(|m| m.text == wanted && m.action == MemoryAction::Add) {
            return Ok((existing, false, true));
        }
        let auto = s.settings()?.auto_approve_memories;
        let status = if auto { MemoryStatus::Approved } else { MemoryStatus::Suggested };
        Ok((s.add_memory(&input, status)?, auto, false))
    })
    .await
    .map_err(|e| e.message)?;
    let (memory, auto, duplicate) = result;
    if duplicate {
        return Ok(format!("Already remembered as [{}].", memory.id));
    }
    changed(app).await;
    Ok(if auto {
        format!("Saved to shared memory as [{}].", memory.id)
    } else {
        format!("Suggested as [{}]; the person approves it in Goni's Memory panel before agents see it.", memory.id)
    })
}

/// An update (`text` given) or forget (`text` none) of memory `id` by an agent.
pub async fn change(
    app: &AppHandle,
    session: &Session,
    id: String,
    text: Option<String>,
    tags: Option<Vec<String>>,
) -> Result<String, String> {
    let state = app.state::<AppState>();
    let (agent_id, room_id) = (session.agent_id.clone(), session.room_id.clone());
    let conv = crate::runner::Conv::new(&room_id, session.thread_id.as_deref());
    let message_id = state.runs.message_id(&agent_id, &conv);
    let answer = with_store(&state.store, move |s| {
        let target = s.get_memory(&id).map_err(|_| StoreError::Conflict(format!("No memory [{id}].")))?;
        let own_suggestion =
            target.status == MemoryStatus::Suggested && target.source_agent_id.as_deref() == Some(agent_id.as_str());
        let visible = target.status == MemoryStatus::Approved && target.scope.visible_to(&agent_id, &room_id);
        if !own_suggestion && !visible {
            return Err(StoreError::Conflict(format!("No memory [{id}].")));
        }
        let direct = own_suggestion || s.settings()?.auto_approve_memories;
        Ok(match (text, direct) {
            (Some(text), true) => {
                s.rewrite_memory(&id, &text, tags.as_deref())?;
                format!("Updated [{id}].")
            }
            (None, true) => {
                s.delete_memory(&id)?;
                format!("Forgot [{id}].")
            }
            (Some(text), false) => {
                let suggestion = s.suggest_change(
                    &id,
                    MemoryAction::Update,
                    Some(&text),
                    tags.as_deref(),
                    &agent_id,
                    message_id.as_deref(),
                )?;
                format!("Suggested the change as [{}]; the person approves it in Goni's Memory panel.", suggestion.id)
            }
            (None, false) => {
                let suggestion =
                    s.suggest_change(&id, MemoryAction::Forget, None, None, &agent_id, message_id.as_deref())?;
                format!("Asked the person to forget it ([{}]); they approve it in Goni's Memory panel.", suggestion.id)
            }
        })
    })
    .await
    .map_err(|e| e.message)?;
    changed(app).await;
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_are_gregorian() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20_796), (2026, 12, 9));
        assert_eq!(civil_from_days(11_016), (2000, 2, 29));
    }

    #[test]
    fn markdown_groups_by_scope() {
        let memory = |text: &str, scope: MemoryScope, pinned: bool, tags: &[&str]| Memory {
            id: text.into(),
            text: text.into(),
            scope,
            tags: tags.iter().map(|t| (*t).to_owned()).collect(),
            source_agent_id: None,
            source_message_id: None,
            pinned,
            status: MemoryStatus::Approved,
            action: MemoryAction::Add,
            target_id: None,
            created_at: 0,
            updated_at: 0,
        };
        let memories = [
            memory("Uses pnpm", MemoryScope::Global, true, &["goni"]),
            memory("Ship Friday", MemoryScope::Room { id: "r".into() }, false, &[]),
        ];
        let name = |s: &MemoryScope| {
            if matches!(s, MemoryScope::Global) { "Everywhere".into() } else { "Room #release".into() }
        };
        assert_eq!(
            markdown(&memories, &name),
            "# Goni memory\n\n## Everywhere\n\n- Uses pnpm (pinned) — #goni\n\n## Room #release\n\n- Ship Friday\n"
        );
    }
}
