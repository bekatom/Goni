//! What agents' `room` tool calls do in the app: post (and hand off), read, list members.

use goni_core::{Agent, Author, HandOff, LoopGuard, Provider};
use goni_mcp::{Call, RoomHost, Session};
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use crate::events::MessageChanged;
use crate::state::{AppState, with_store};
use crate::{apps, artifacts, memory, runner, todos};

const READ_DEFAULT: u32 = 20;
const READ_MAX: u32 = 50;

pub struct RoomTools {
    pub app: AppHandle,
}

impl RoomHost for RoomTools {
    async fn handle(&self, session: Session, call: Call) -> Result<String, String> {
        match call {
            Call::Post { text } => post(&self.app, &session, text).await,
            Call::Read { limit } => read(&self.app, &session, limit.unwrap_or(READ_DEFAULT).clamp(1, READ_MAX)).await,
            Call::Members => members(&self.app, &session).await,
            Call::MemorySearch { query, limit } => memory::search(&self.app, &session, query, limit).await,
            Call::MemoryAdd { text, scope, tags } => memory::add(&self.app, &session, text, scope, tags).await,
            Call::MemoryUpdate { id, text, tags } => memory::change(&self.app, &session, id, Some(text), tags).await,
            Call::MemoryForget { id } => memory::change(&self.app, &session, id, None, None).await,
            Call::ArtifactCreate { title, description, kind, format, language, filename, content } => {
                let args = artifacts::CreateArgs { title, description, kind, format, language, filename, content };
                artifacts::agent_create(&self.app, &session, args).await
            }
            Call::ArtifactUpdate { id, base_version, title, description, language, filename, content } => {
                let changes = goni_core::ArtifactChanges { title, description, language, filename, content };
                artifacts::agent_update(&self.app, &session, artifacts::UpdateArgs { id, base_version, changes }).await
            }
            Call::ArtifactGet { id, version } => artifacts::agent_get(&self.app, &session, id, version).await,
            Call::ArtifactList { kind, query } => artifacts::agent_list(&self.app, &session, kind, query).await,
            Call::AppTools { app, tool } => apps::agent_tools(&self.app, &session, app, tool).await,
            Call::AppCall { app, tool, arguments, reason } => {
                apps::agent_call(&self.app, &session, apps::CallArgs { app, tool, arguments, reason }).await
            }
            Call::AppWait { id } => apps::agent_wait(&self.app, &session, id).await,
            Call::TodosShow { title, items } => todos::agent_show(&self.app, &session, title, items).await,
        }
    }
}

async fn post(app: &AppHandle, session: &Session, text: String) -> Result<String, String> {
    let state = app.state::<AppState>();
    let conv = runner::Conv::new(&session.room_id, session.thread_id.as_deref());
    let Some(run_hops) = state.runs.hops(&session.agent_id, &conv) else {
        return Err("You can post to the room only while you are working on a request there.".to_owned());
    };
    let agent_id = session.agent_id.clone();
    let room_id = session.room_id.clone();
    let (room, agents, settings) =
        with_store(&state.store, move |s| Ok((s.get_room(&room_id)?, s.list_agents()?, s.settings()?)))
            .await
            .map_err(|e| e.message)?;
    let is_dm = room.dm_agent_id.is_some();
    let Some(poster) = agents.iter().find(|a| a.id == agent_id) else {
        return Err("This agent no longer exists.".to_owned());
    };

    let guard = LoopGuard { max_handoffs: settings.max_handoffs };
    let decision = guard.post(&poster.name, run_hops, &text);
    let (hops, mentioned, blocked) = match decision {
        // No one else joins a direct-message conversation.
        HandOff::Start { hops, .. } | HandOff::Blocked { hops, .. } | HandOff::None { hops } if is_dm => {
            (hops, Vec::new(), false)
        }
        HandOff::Start { hops, agents } => (hops, agents, false),
        HandOff::Blocked { hops, agents } => (hops, agents, true),
        HandOff::None { hops } => (hops, Vec::new(), false),
    };
    let (targets, unknown): (Vec<&Agent>, Vec<&String>) = {
        let found: Vec<&Agent> = mentioned.iter().filter_map(|name| agents.iter().find(|a| &a.name == name)).collect();
        let unknown = mentioned.iter().filter(|name| !agents.iter().any(|a| &a.name == *name)).collect();
        (found, unknown)
    };
    // Only agents in the room can be started; the person invites the others.
    let (targets, outside): (Vec<&Agent>, Vec<&Agent>) = targets.into_iter().partition(|a| room.has_agent(&a.id));
    let note = (blocked && !targets.is_empty()).then(|| blocked_note(settings.max_handoffs));

    let (room_id, poster_id, body, note_db, thread_id) =
        (session.room_id.clone(), session.agent_id.clone(), text.clone(), note.clone(), session.thread_id.clone());
    let message = with_store(&state.store, move |s| {
        s.post_handoff(&room_id, &poster_id, &body, hops, note_db.as_deref(), thread_id.as_deref())
    })
    .await
    .map_err(|e| e.message)?;
    let _ = MessageChanged(message).emit(app);

    let mut answer = if is_dm {
        "Posted. This is a direct-message conversation, so no other agent joins it.".to_owned()
    } else {
        "Posted.".to_owned()
    };
    if !targets.is_empty() {
        let names = targets.iter().map(|a| format!("@{}", a.name)).collect::<Vec<_>>().join(", ");
        if blocked {
            answer.push_str(&format!(
                " {names} did not start: {} Finish your reply for the person.",
                blocked_note(settings.max_handoffs)
            ));
        } else {
            for target in &targets {
                runner::start(app.clone(), target.id.clone(), conv.clone(), hops);
            }
            let place = if conv.thread_id.is_some() { "this thread" } else { "the room" };
            answer.push_str(&format!(" Started {names}; they will reply in {place}."));
        }
    }
    if !outside.is_empty() {
        let names = outside.iter().map(|a| format!("@{}", a.name)).collect::<Vec<_>>().join(", ");
        answer.push_str(&format!(
            " {names} did not start: not in this room. Ask the person to invite them if they should help."
        ));
    }
    if !unknown.is_empty() {
        let names = unknown.iter().map(|n| format!("@{n}")).collect::<Vec<_>>().join(", ");
        answer.push_str(&format!(" No agent is called {names}; room_members lists them."));
    }
    Ok(answer)
}

fn blocked_note(max: u32) -> String {
    if max == 0 {
        "Hand-offs between agents are turned off in Settings.".to_owned()
    } else {
        format!("Stopped after {max} hand-offs in a row. Mention an agent yourself to continue.")
    }
}

async fn read(app: &AppHandle, session: &Session, limit: u32) -> Result<String, String> {
    let state = app.state::<AppState>();
    let (room_id, thread_id) = (session.room_id.clone(), session.thread_id.clone());
    let (room, messages, agents) = with_store(&state.store, move |s| {
        Ok((s.get_room(&room_id)?, s.recent_messages(&room_id, thread_id.as_deref(), limit)?, s.list_agents()?))
    })
    .await
    .map_err(|e| e.message)?;
    let place =
        if session.thread_id.is_some() { format!("A thread in #{}", room.name) } else { format!("#{}", room.name) };
    let mut out = format!("{place} — the latest {} messages, oldest first:\n", messages.len());
    for message in messages {
        let who = match &message.author {
            Author::Me => "You".to_owned(),
            Author::Agent { id } => {
                format!("@{}", agents.iter().find(|a| &a.id == id).map_or("agent", |a| a.name.as_str()))
            }
        };
        out.push_str(&format!("\n--- {who} ---\n{}\n", message.body.trim()));
    }
    Ok(out)
}

async fn members(app: &AppHandle, session: &Session) -> Result<String, String> {
    let state = app.state::<AppState>();
    let room_id = session.room_id.clone();
    let (room, agents, accounts) =
        with_store(&state.store, move |s| Ok((s.get_room(&room_id)?, s.list_agents()?, s.list_accounts()?)))
            .await
            .map_err(|e| e.message)?;
    let others: Vec<String> = agents
        .iter()
        .filter(|a| a.id != session.agent_id && room.agent_ids.contains(&a.id))
        .map(|agent| {
            let provider =
                accounts.iter().find(|acc| acc.id == agent.account_id).map_or("unknown", |acc| match acc.provider {
                    Provider::Claude => "Claude",
                    Provider::Codex => "ChatGPT",
                    Provider::Gemini => "Gemini",
                    Provider::Grok => "Grok",
                });
            let model = agent.model.as_deref().unwrap_or("default model");
            let about = agent.instructions.lines().next().unwrap_or("").trim();
            let about = if about.is_empty() { String::new() } else { format!(" — {about}") };
            format!("- @{} ({provider}, {model}){about}", agent.name)
        })
        .collect();
    Ok(if room.dm_agent_id.is_some() {
        "This is a direct-message conversation: no other agent is here.".to_owned()
    } else if others.is_empty() {
        "No other agent is in this room. The person can invite more from the room's header.".to_owned()
    } else {
        format!("Agents in this room you can hand work to by @mentioning them in room_post:\n{}", others.join("\n"))
    })
}
