//! Typed commands for rooms, messages and runs. Each command is also listed in `build.rs` and
//! allowed in `capabilities/default.json`; anything not listed there is refused by Tauri.

use goni_core::{
    ActiveRun, ActivityFilter, ActivityItem, AgentActivity, Author, Chat, Message, MessageStatus, PermissionRequest,
    Room, SearchHit, Settings, UnreadMessage,
};
use goni_remote::protocol::Event as PhoneEvent;
use goni_store::{RoomInput, Store};
use tauri::{AppHandle, State};
use tauri_specta::Event;

use crate::error::CommandError;
use crate::events::{MessageChanged, MessageDeleted, MessagesRead, RoomChanged};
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
    room: RoomForm,
    agent_ids: Vec<String>,
) -> Result<Room, CommandError> {
    let room = with_store(&state.store, move |s| s.create_room_with(&room.into(), &agent_ids)).await?;
    state.phones.tell(PhoneEvent::Room { room: room.clone().into() });
    Ok(room)
}

/// A room as the room dialog sends it.
#[derive(Debug, Clone, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoomForm {
    pub name: String,
    pub topic: String,
    /// May be empty.
    pub instructions: String,
    /// Blank for each agent's own folder.
    pub working_dir: String,
    /// Blank for none: then only the agents a message mentions answer it.
    pub default_agent_id: String,
}

impl From<RoomForm> for RoomInput {
    fn from(f: RoomForm) -> Self {
        RoomInput {
            name: f.name,
            topic: f.topic,
            instructions: f.instructions,
            working_dir: f.working_dir,
            default_agent_id: f.default_agent_id,
        }
    }
}

/// Sets which agents are in a room; only they can be started there.
#[tauri::command]
#[specta::specta]
pub async fn set_room_agents(
    state: State<'_, AppState>,
    id: String,
    agent_ids: Vec<String>,
) -> Result<Room, CommandError> {
    let room = with_store(&state.store, move |s| s.set_room_agents(&id, &agent_ids)).await?;
    state.phones.tell(PhoneEvent::Room { room: room.clone().into() });
    Ok(room)
}

#[tauri::command]
#[specta::specta]
pub async fn update_room(state: State<'_, AppState>, id: String, room: RoomForm) -> Result<Room, CommandError> {
    let room = with_store(&state.store, move |s| s.update_room(&id, &room.into())).await?;
    state.phones.tell(PhoneEvent::Room { room: room.clone().into() });
    Ok(room)
}

/// Archives a room (stopping its agents) or brings it back.
#[tauri::command]
#[specta::specta]
pub async fn archive_room(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    archived: bool,
) -> Result<Room, CommandError> {
    if archived {
        runner::cancel_room(&app, &id).await;
    }
    let room = with_store(&state.store, move |s| s.set_archived(&id, archived)).await?;
    let _ = RoomChanged(room.clone()).emit(&app);
    Ok(room)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_room(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    runner::cancel_room(&app, &id).await;
    crate::apps::withdraw(&app, |_, conv| conv.room_id == id);
    with_store(&state.store, move |s| s.delete_room(&id)).await?;
    state.phones.tell(PhoneEvent::Reload);
    Ok(())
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

/// The agent messages I haven't seen, for the sidebar's counts.
#[tauri::command]
#[specta::specta]
pub async fn list_unread(state: State<'_, AppState>) -> Result<Vec<UnreadMessage>, CommandError> {
    with_store(&state.store, Store::list_unread).await
}

/// Marks messages as seen.
#[tauri::command]
#[specta::specta]
pub async fn mark_read(
    app: AppHandle,
    state: State<'_, AppState>,
    message_ids: Vec<String>,
) -> Result<(), CommandError> {
    let ids = message_ids.clone();
    with_store(&state.store, move |s| s.mark_read(&ids)).await?;
    let _ = MessagesRead { message_ids }.emit(&app);
    Ok(())
}

/// A thread: the message that started it, then its replies.
#[tauri::command]
#[specta::specta]
pub async fn list_thread(state: State<'_, AppState>, thread_id: String) -> Result<Vec<Message>, CommandError> {
    with_store(&state.store, move |s| s.list_thread(&thread_id, 1000)).await
}

/// The chats in a multi-threaded agent's direct messages: pinned first, then by latest activity.
#[tauri::command]
#[specta::specta]
pub async fn list_chats(state: State<'_, AppState>, room_id: String) -> Result<Vec<Chat>, CommandError> {
    with_store(&state.store, move |s| s.list_chats(&room_id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn rename_chat(state: State<'_, AppState>, id: String, title: String) -> Result<Chat, CommandError> {
    with_store(&state.store, move |s| s.rename_chat(&id, &title)).await
}

/// Pins a chat to the top of its agent's list, or unpins it.
#[tauri::command]
#[specta::specta]
pub async fn pin_chat(state: State<'_, AppState>, id: String, pinned: bool) -> Result<Chat, CommandError> {
    with_store(&state.store, move |s| s.set_chat_pinned(&id, pinned)).await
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
    effort: Option<String>,
) -> Result<Message, CommandError> {
    let message = with_store(&state.store, move |s| {
        s.post_message_with(&room_id, &Author::Me, &body, thread_id.as_deref(), &attachment_ids, effort.as_deref())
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
    if let Some((agent_id, message)) = state.temporary.take_failed(&id) {
        let conv = runner::Conv::of(&message);
        let _ = MessageDeleted { id: message.id, room_id: message.room_id, thread_id: message.thread_id }.emit(&app);
        runner::start(app, agent_id, conv, 0);
        return Ok(());
    }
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
    if message.reply_count > 0 {
        // Trying again replaces it, and its thread would go with it.
        return Err(CommandError::invalid("This reply has a thread. Send a new message instead."));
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

/// Pins a message to its room, or unpins it.
#[tauri::command]
#[specta::specta]
pub async fn pin_message(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    pinned: bool,
) -> Result<Message, CommandError> {
    let message = with_store(&state.store, move |s| s.set_pinned(&id, pinned)).await?;
    let _ = MessageChanged(message.clone()).emit(&app);
    Ok(message)
}

/// A room's pinned messages, latest pinned first.
#[tauri::command]
#[specta::specta]
pub async fn list_pinned(state: State<'_, AppState>, room_id: String) -> Result<Vec<Message>, CommandError> {
    with_store(&state.store, move |s| s.list_pinned(&room_id)).await
}

/// Saves a message's text as a Markdown file in Downloads, shows it in Finder, and returns its path.
#[tauri::command]
#[specta::specta]
pub async fn export_message(state: State<'_, AppState>, id: String) -> Result<String, CommandError> {
    let message = with_store(&state.store, move |s| s.get_message(&id)).await?;
    if message.body.trim().is_empty() {
        return Err(CommandError::invalid("This message has no text to export."));
    }
    let home = std::env::var_os("HOME").ok_or_else(|| CommandError::invalid("Could not find your home folder."))?;
    let dir = std::path::PathBuf::from(home).join("Downloads");
    let stem = export_name(message.schedule_title.as_deref().unwrap_or(&message.body));
    let path = tokio::task::spawn_blocking(move || -> std::io::Result<std::path::PathBuf> {
        std::fs::create_dir_all(&dir)?;
        let mut body = message.body;
        if !body.ends_with('\n') {
            body.push('\n');
        }
        for n in 1..1000 {
            let name = if n == 1 { format!("{stem}.md") } else { format!("{stem} {n}.md") };
            let path = dir.join(name);
            // create_new never overwrites a file that is already there.
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut file) => {
                    std::io::Write::write_all(&mut file, body.as_bytes())?;
                    return Ok(path);
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(std::io::Error::other("too many files with this name"))
    })
    .await
    .map_err(|_| CommandError::invalid("Could not save the file."))?
    .map_err(|e| {
        tracing::warn!(error = %e, "export failed");
        CommandError::invalid("Could not save the file in Downloads.")
    })?;
    // Showing it in Finder is a convenience; the file is saved either way.
    let _ = std::process::Command::new("open").arg("-R").arg(&path).spawn();
    Ok(path.to_string_lossy().into_owned())
}

/// A file name from a title or the text's first line: Markdown marks and characters Finder
/// dislikes removed, at most 60 characters, "Goni message" if nothing is left.
fn export_name(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let cleaned: String = line
        .trim_start_matches(|c: char| c == '#' || c == '>' || c == '-' || c == '*' || c.is_whitespace())
        .chars()
        .filter(|c| {
            !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '`' | '_' | '~') && !c.is_control()
        })
        .take(60)
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').trim().to_string();
    if cleaned.is_empty() { "Goni message".to_string() } else { cleaned }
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
    let mut waiting = state.runs.permissions();
    waiting.extend(state.apps.waiting());
    Ok(waiting)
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

/// Failed agent replies from the last 7 days that still need me, for Mission Control.
#[tauri::command]
#[specta::specta]
pub async fn list_failed_replies(state: State<'_, AppState>) -> Result<Vec<Message>, CommandError> {
    let since = goni_store::now_ms() - goni_core::FAILURES_SHOWN_MS;
    with_store(&state.store, move |s| s.list_failed_replies(since)).await
}

/// Hides a failed reply from Mission Control; the message stays in its room.
#[tauri::command]
#[specta::specta]
pub async fn dismiss_failure(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    with_store(&state.store, move |s| s.dismiss_failure(&id)).await
}

/// Each agent's latest message and its finished replies since `since` (my local midnight, in
/// milliseconds; a number, since JavaScript has no 64-bit integers).
#[tauri::command]
#[specta::specta]
pub async fn agent_activity(state: State<'_, AppState>, since: f64) -> Result<Vec<AgentActivity>, CommandError> {
    // `as` saturates, and NaN becomes 0.
    let since = since as goni_core::TimestampMs;
    with_store(&state.store, move |s| s.agent_activity(since)).await
}

/// What replies that started since `since` (milliseconds, as a number) used: in all, by agent
/// and by account.
#[tauri::command]
#[specta::specta]
pub async fn usage_summary(state: State<'_, AppState>, since: f64) -> Result<goni_core::UsageSummary, CommandError> {
    let since = since as goni_core::TimestampMs;
    with_store(&state.store, move |s| s.usage_summary(since)).await
}

/// Every account's usage-limit windows, as last seen.
#[tauri::command]
#[specta::specta]
pub async fn account_limits(state: State<'_, AppState>) -> Result<Vec<goni_core::AccountLimit>, CommandError> {
    with_store(&state.store, |s| s.list_account_limits()).await
}

/// What one reply used, if Goni recorded it.
#[tauri::command]
#[specta::specta]
pub async fn get_run_usage(
    state: State<'_, AppState>,
    message_id: String,
) -> Result<Option<goni_core::RunUsage>, CommandError> {
    with_store(&state.store, move |s| s.run_usage(&message_id)).await
}

/// The briefing: what happened from `since` until before `until`, and what needs me
/// (milliseconds, as numbers).
#[tauri::command]
#[specta::specta]
pub async fn briefing(state: State<'_, AppState>, since: f64, until: f64) -> Result<goni_core::Briefing, CommandError> {
    let (since, until) = (since as goni_core::TimestampMs, until as goni_core::TimestampMs);
    with_store(&state.store, move |s| s.briefing(since, until)).await
}

/// When I last marked the briefing as read (milliseconds), or `None`.
#[tauri::command]
#[specta::specta]
pub async fn briefing_read_at(state: State<'_, AppState>) -> Result<Option<f64>, CommandError> {
    with_store(&state.store, |s| s.briefing_read_at()).await.map(|at| at.map(|at| at as f64))
}

/// Marks the briefing as read up to `at` (milliseconds); returns the time kept.
#[tauri::command]
#[specta::specta]
pub async fn mark_briefing_read(state: State<'_, AppState>, at: f64) -> Result<f64, CommandError> {
    let at = at as goni_core::TimestampMs;
    with_store(&state.store, move |s| s.mark_briefing_read(at)).await.map(|at| at as f64)
}

/// Recent activity for Mission Control, newest first, filtered and a page at a time.
#[tauri::command]
#[specta::specta]
pub async fn list_activity(
    state: State<'_, AppState>,
    filter: ActivityFilter,
) -> Result<Vec<ActivityItem>, CommandError> {
    with_store(&state.store, move |s| s.list_activity(&filter)).await
}

/// My avatar as a `data:` URL, or `None`.
#[tauri::command]
#[specta::specta]
pub async fn get_my_avatar(state: State<'_, AppState>) -> Result<Option<String>, CommandError> {
    with_store(&state.store, |s| s.my_avatar()).await
}

/// Sets my avatar (a small PNG, JPEG or WebP `data:` URL) or removes it with `None`.
/// It stays in Goni's database and is never sent to agents.
#[tauri::command]
#[specta::specta]
pub async fn set_my_avatar(state: State<'_, AppState>, avatar: Option<String>) -> Result<Option<String>, CommandError> {
    with_store(&state.store, move |s| s.set_my_avatar(avatar.as_deref())).await
}

#[cfg(test)]
mod export_tests {
    use super::export_name;

    #[test]
    fn export_names_are_safe_file_names() {
        assert_eq!(export_name("# Daily **AI** Brief: 9/12\n\nbody"), "Daily AI Brief 912");
        assert_eq!(export_name("\n\n  ../../etc"), "etc");
        assert_eq!(export_name("###"), "Goni message");
        assert_eq!(export_name(&"x".repeat(100)).len(), 60);
    }
}
