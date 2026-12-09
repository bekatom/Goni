//! Turns @mentions into agent runs: one run at a time per agent and conversation (a room's
//! timeline, or one thread), a reply message that streams into it, permission cards, and stopping.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use goni_agents::acp::ProcessSpec;
use goni_agents::pool::{AgentSpec, McpServer, Outcome, RunEvent};
use goni_core::{Agent, Author, Message, MessageStatus, PermissionRequest, Room, StepStatus, ToolStep};
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::sync::mpsc;

use crate::events::{
    AccountLimitChanged, ActiveRun, MessageChanged, PermissionClosed, PermissionRequested, RunsChanged,
};
use crate::state::{AppState, account_config, expand_home, with_store};

/// How many unseen room messages an agent gets with each prompt.
const CONTEXT_LIMIT: u32 = 30;
/// Turns off Claude Code's built-in memory files for Goni's Claude agents.
const DISABLE_CLAUDE_MEMORY: &str = "CLAUDE_CODE_DISABLE_AUTO_MEMORY";
/// How many of the newest context messages pick the relevant memories.
const MEMORY_ABOUT_MESSAGES: usize = 4;
/// Most relevant memories considered for one prompt (before the size budget).
const MEMORY_RELEVANT: u32 = 12;
/// How often a streaming message is pushed to the UI, and saved.
const EMIT_EVERY: Duration = Duration::from_millis(50);
const SAVE_EVERY: Duration = Duration::from_millis(750);

/// Where a run happens: a room's timeline, or one thread in it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Conv {
    pub room_id: String,
    pub thread_id: Option<String>,
}

impl Conv {
    pub fn new(room_id: &str, thread_id: Option<&str>) -> Self {
        Self { room_id: room_id.to_owned(), thread_id: thread_id.map(str::to_owned) }
    }

    /// The conversation a message is in.
    pub fn of(message: &Message) -> Self {
        Self::new(&message.room_id, message.thread_id.as_deref())
    }

    /// The agent's ACP session for it: one per room timeline and one per thread.
    fn session_key(&self) -> String {
        match &self.thread_id {
            Some(thread) => format!("{}/{thread}", self.room_id),
            None => self.room_id.clone(),
        }
    }

    fn mcp_session(&self, agent_id: &str) -> goni_mcp::Session {
        goni_mcp::Session::new(agent_id, &self.room_id, self.thread_id.as_deref())
    }
}

#[derive(Default)]
pub struct Runs {
    inner: Mutex<RunsInner>,
}

#[derive(Default)]
struct RunsInner {
    /// (agent id, conversation) → the run in progress.
    active: HashMap<(String, Conv), ActiveRunState>,
    /// Pending permission cards, so the UI can reload them.
    permissions: HashMap<String, PermissionRequest>,
}

struct ActiveRunState {
    message_id: Option<String>,
    /// Hand-offs that led to this run (0 when I started it).
    hops: u32,
    /// Mentioned again while running: run once more with the new messages when this one ends,
    /// at these hops (the lowest of the mentions, so my own mention resets the chain).
    again: Option<u32>,
}

impl Runs {
    fn snapshot(&self) -> Vec<ActiveRun> {
        self.inner
            .lock()
            .map(|r| {
                r.active
                    .iter()
                    .filter_map(|((agent_id, conv), run)| {
                        Some(ActiveRun {
                            message_id: run.message_id.clone()?,
                            agent_id: agent_id.clone(),
                            room_id: conv.room_id.clone(),
                            thread_id: conv.thread_id.clone(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn active(&self) -> Vec<ActiveRun> {
        self.snapshot()
    }

    pub fn permissions(&self) -> Vec<PermissionRequest> {
        self.inner.lock().map(|r| r.permissions.values().cloned().collect()).unwrap_or_default()
    }

    /// Claims the (agent, conversation) slot for a run `hops` hand-offs deep. False when a run is already
    /// going there (it is then asked to run again when it ends).
    fn claim(&self, agent_id: &str, conv: &Conv, hops: u32) -> bool {
        let Ok(mut inner) = self.inner.lock() else { return false };
        let key = (agent_id.to_owned(), conv.clone());
        if let Some(run) = inner.active.get_mut(&key) {
            run.again = Some(run.again.map_or(hops, |again| again.min(hops)));
            return false;
        }
        inner.active.insert(key, ActiveRunState { message_id: None, hops, again: None });
        true
    }

    /// The hops of the run going in (agent, conversation), if one is.
    pub fn hops(&self, agent_id: &str, conv: &Conv) -> Option<u32> {
        let inner = self.inner.lock().ok()?;
        inner.active.get(&(agent_id.to_owned(), conv.clone())).map(|run| run.hops)
    }

    fn set_message(&self, agent_id: &str, conv: &Conv, message_id: &str) {
        if let Ok(mut inner) = self.inner.lock()
            && let Some(run) = inner.active.get_mut(&(agent_id.to_owned(), conv.clone()))
        {
            run.message_id = Some(message_id.to_owned());
        }
    }

    /// Releases the slot; the hops to run again at, if it should.
    fn release(&self, agent_id: &str, conv: &Conv) -> Option<u32> {
        self.inner
            .lock()
            .ok()
            .and_then(|mut inner| inner.active.remove(&(agent_id.to_owned(), conv.clone())))
            .and_then(|run| run.again)
    }

    /// Stops a queued re-run, so stopping really stops.
    fn clear_again(&self, agent_id: &str, conv: &Conv) {
        if let Ok(mut inner) = self.inner.lock()
            && let Some(run) = inner.active.get_mut(&(agent_id.to_owned(), conv.clone()))
        {
            run.again = None;
        }
    }

    /// The reply message of the run going in (agent, conversation), if one is.
    pub fn message_id(&self, agent_id: &str, conv: &Conv) -> Option<String> {
        let inner = self.inner.lock().ok()?;
        inner.active.get(&(agent_id.to_owned(), conv.clone())).and_then(|run| run.message_id.clone())
    }

    pub fn find_by_message(&self, message_id: &str) -> Option<(String, Conv)> {
        let inner = self.inner.lock().ok()?;
        inner.active.iter().find(|(_, run)| run.message_id.as_deref() == Some(message_id)).map(|(k, _)| k.clone())
    }

    /// Runs in a room, its threads included.
    pub fn in_room(&self, room_id: &str) -> Vec<(String, Conv)> {
        self.inner
            .lock()
            .map(|r| r.active.keys().filter(|(_, conv)| conv.room_id == room_id).cloned().collect())
            .unwrap_or_default()
    }
}

fn emit_runs(app: &AppHandle, runs: &Runs) {
    let _ = RunsChanged { active: runs.active() }.emit(app);
}

/// Starts runs for a message I wrote, a new chain 0 hand-offs deep: in a DM, the DM's agent; in
/// a room, every agent it @mentions. They answer where I wrote it (the timeline or the thread).
pub async fn on_my_message(app: &AppHandle, message: &Message) {
    let state = app.state::<AppState>();
    let room_id = message.room_id.clone();
    let Ok((room, agents)) = with_store(&state.store, move |s| Ok((s.get_room(&room_id)?, s.list_agents()?))).await
    else {
        return;
    };
    let targets: Vec<String> = match &room.dm_agent_id {
        Some(agent_id) => vec![agent_id.clone()],
        None => {
            let names = goni_core::mentions(&message.body);
            agents.into_iter().filter(|a| names.contains(&a.name)).map(|a| a.id).collect()
        }
    };
    for agent_id in targets {
        start(app.clone(), agent_id, Conv::of(message), 0);
    }
}

/// Starts a run of `agent_id` in a conversation, `hops` hand-offs deep, unless one is going
/// there (then it runs again after).
pub fn start(app: AppHandle, agent_id: String, conv: Conv, hops: u32) {
    let state = app.state::<AppState>();
    if !state.runs.claim(&agent_id, &conv, hops) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            run_once(&app, &agent_id, &conv).await;
            let state = app.state::<AppState>();
            let again = state.runs.release(&agent_id, &conv);
            emit_runs(&app, &state.runs);
            match again {
                Some(hops) if state.runs.claim(&agent_id, &conv, hops) => {}
                _ => break,
            }
        }
    });
}

/// Asks the agent writing this message to stop.
pub async fn cancel_message(app: &AppHandle, message_id: &str) {
    let state = app.state::<AppState>();
    if let Some((agent_id, conv)) = state.runs.find_by_message(message_id) {
        state.runs.clear_again(&agent_id, &conv);
        state.pool.cancel(&agent_id, &conv.session_key()).await;
    }
}

/// Asks every agent working in this room, or in its threads, to stop.
pub async fn cancel_room(app: &AppHandle, room_id: &str) {
    let state = app.state::<AppState>();
    for (agent_id, conv) in state.runs.in_room(room_id) {
        state.runs.clear_again(&agent_id, &conv);
        state.pool.cancel(&agent_id, &conv.session_key()).await;
    }
}

pub fn respond_permission(app: &AppHandle, permission_id: &str, option_id: Option<&str>) -> bool {
    app.state::<AppState>().pool.respond_permission(permission_id, option_id)
}

async fn run_once(app: &AppHandle, agent_id: &str, conv: &Conv) {
    let state = app.state::<AppState>();
    let store = Arc::clone(&state.store);
    let (agent_id_owned, room_id_owned, thread_id) =
        (agent_id.to_owned(), conv.room_id.clone(), conv.thread_id.clone());
    let loaded = with_store(&store, move |s| {
        let agent = s.get_agent(&agent_id_owned)?;
        let account = s.get_account(&agent.account_id)?;
        let room = s.get_room(&room_id_owned)?;
        let context = s.context_for_agent(&room_id_owned, &agent_id_owned, thread_id.as_deref(), CONTEXT_LIMIT)?;
        let agents = s.list_agents()?;
        // A missing fallback account only means there is nothing to switch to.
        let fallback = agent.fallback_account_id.as_deref().and_then(|id| s.get_account(id).ok());
        let about: String =
            context.iter().rev().take(MEMORY_ABOUT_MESSAGES).map(|m| m.body.as_str()).collect::<Vec<_>>().join("\n");
        let (pinned, relevant) = s.memories_for_context(&agent_id_owned, &room_id_owned, &about, MEMORY_RELEVANT)?;
        let memories = goni_core::pick_for_context(pinned, relevant, goni_core::MEMORY_CONTEXT_CHARS);
        let reply = s.start_agent_message(&room_id_owned, &agent_id_owned, thread_id.as_deref())?;
        Ok((agent, account, fallback, room, context, agents, memories, reply))
    })
    .await;
    let Ok((agent, account, fallback, room, context, agents, memories, reply)) = loaded else {
        tracing::warn!("could not start a run: agent, account or room is gone");
        return;
    };
    state.runs.set_message(agent_id, conv, &reply.id);
    let _ = MessageChanged(reply.clone()).emit(app);
    emit_runs(app, &state.runs);

    let prompt = build_prompt(&agent, &room, conv.thread_id.is_some(), &context, &agents, &memories);
    let servers: Vec<McpServer> = room_tools_server(&state, agent_id, conv).into_iter().collect();
    let session_key = conv.session_key();
    let accounts = account_order(&state.limits, account, fallback, goni_store::now_ms());
    for (i, account) in accounts.iter().enumerate() {
        let spec = match agent_spec(&state, &agent, account) {
            Ok(spec) => spec,
            Err(error) => {
                finish(app, &reply.id, String::new(), Vec::new(), MessageStatus::Failed, Some(error)).await;
                return;
            }
        };
        if let Err(error) = std::fs::create_dir_all(&spec.cwd) {
            let detail = format!("Could not create the working folder {}: {error}", spec.cwd.display());
            finish(app, &reply.id, String::new(), Vec::new(), MessageStatus::Failed, Some(detail)).await;
            return;
        }

        let (tx, rx) = mpsc::unbounded_channel();
        let progress = tauri::async_runtime::spawn(stream_progress(app.clone(), reply.clone(), rx));
        let outcome = state.pool.prompt_with(&spec, &session_key, prompt.clone(), tx, &servers).await;
        // The channel closes when the pool drops its sender; `stream_progress` then returns the totals.
        let (body, steps) = progress.await.unwrap_or_default();

        let switched = (account.id != agent.account_id).then(|| {
            format!(
                "Answered with the fallback account {}: the agent's own account is at its usage limit.",
                account.label
            )
        });
        let (status, error) = match outcome {
            Ok(Outcome::Completed) => (MessageStatus::Complete, switched),
            Ok(Outcome::Cancelled) => (MessageStatus::Cancelled, None),
            Ok(Outcome::Stopped(reason)) => (MessageStatus::Complete, Some(stop_reason_text(&reason))),
            Err(error) => {
                let text = error.to_string();
                if goni_core::is_usage_limit(&text) {
                    let now = goni_store::now_ms();
                    state.limits.mark(&account.id, goni_core::usage_limit_reset(&text, now), now);
                    let _ = AccountLimitChanged { account_id: account.id.clone() }.emit(app);
                    // Nothing was said yet: the next allowed account answers in the same reply.
                    if body.is_empty() && i + 1 < accounts.len() {
                        continue;
                    }
                }
                (MessageStatus::Failed, Some(explain_error(&text)))
            }
        };
        if status != MessageStatus::Failed && state.limits.clear(&account.id) {
            let _ = AccountLimitChanged { account_id: account.id.clone() }.emit(app);
        }
        finish(app, &reply.id, body, steps, status, error).await;
        return;
    }
}

/// The accounts to try, in order: the agent's own, then its fallback; any at its usage limit go
/// last (a limit may have ended early, so it is still tried).
fn account_order(
    limits: &crate::state::UsageLimits,
    account: goni_core::Account,
    fallback: Option<goni_core::Account>,
    now: goni_core::TimestampMs,
) -> Vec<goni_core::Account> {
    let mut accounts: Vec<_> = std::iter::once(account).chain(fallback).collect();
    accounts.sort_by_key(|a| limits.get(&a.id, now).is_some());
    accounts
}

/// Collects a run's events into the reply, pushing it to the UI as it grows.
async fn stream_progress(
    app: AppHandle,
    mut message: Message,
    mut rx: mpsc::UnboundedReceiver<RunEvent>,
) -> (String, Vec<ToolStep>) {
    let state = app.state::<AppState>();
    let mut emit_tick = tokio::time::interval(EMIT_EVERY);
    let mut last_save = tokio::time::Instant::now();
    let mut dirty = false;
    loop {
        tokio::select! {
            event = rx.recv() => {
                let Some(event) = event else { break };
                dirty |= apply(&app, &state, &mut message, event);
            }
            _ = emit_tick.tick(), if dirty => {
                dirty = false;
                let _ = MessageChanged(message.clone()).emit(&app);
                if last_save.elapsed() >= SAVE_EVERY {
                    last_save = tokio::time::Instant::now();
                    let (id, body, steps) = (message.id.clone(), message.body.clone(), message.steps.clone());
                    let _ = with_store(&state.store, move |s| s.save_agent_progress(&id, &body, &steps)).await;
                }
            }
        }
    }
    (message.body, message.steps)
}

/// Applies one event to the reply; true when the reply changed.
fn apply(app: &AppHandle, state: &AppState, message: &mut Message, event: RunEvent) -> bool {
    match event {
        RunEvent::Text(text) => {
            message.body.push_str(&text);
            true
        }
        RunEvent::Step { id, title, kind, status } => {
            match message.steps.iter_mut().find(|s| s.id == id) {
                Some(step) => {
                    if let Some(title) = title {
                        step.title = title;
                    }
                    if let Some(kind) = kind {
                        step.kind = kind;
                    }
                    if let Some(status) = status {
                        step.status = status;
                    }
                }
                None => message.steps.push(ToolStep {
                    id,
                    title: title.unwrap_or_else(|| "Tool call".to_owned()),
                    kind: kind.unwrap_or_else(|| "other".to_owned()),
                    status: status.unwrap_or(StepStatus::Pending),
                }),
            }
            true
        }
        RunEvent::Permission { id, title, options } => {
            let request = PermissionRequest {
                id: id.clone(),
                message_id: message.id.clone(),
                room_id: message.room_id.clone(),
                title,
                options,
            };
            if let Ok(mut inner) = state.runs.inner.lock() {
                inner.permissions.insert(id, request.clone());
            }
            let _ = PermissionRequested(request).emit(app);
            false
        }
        RunEvent::PermissionClosed { id } => {
            if let Ok(mut inner) = state.runs.inner.lock() {
                inner.permissions.remove(&id);
            }
            let _ = PermissionClosed { id }.emit(app);
            false
        }
    }
}

async fn finish(
    app: &AppHandle,
    message_id: &str,
    body: String,
    mut steps: Vec<ToolStep>,
    status: MessageStatus,
    error: Option<String>,
) {
    // Steps still open when the turn ends did not finish.
    if status != MessageStatus::Complete || error.is_some() {
        for step in &mut steps {
            if matches!(step.status, StepStatus::Pending | StepStatus::InProgress) {
                step.status = StepStatus::Failed;
            }
        }
    }
    let state = app.state::<AppState>();
    let id = message_id.to_owned();
    let saved = with_store(&state.store, move |s| {
        s.save_agent_progress(&id, &body, &steps)?;
        s.finish_agent_message(&id, status, error.as_deref())
    })
    .await;
    if let Ok(message) = saved {
        let _ = MessageChanged(message).emit(app);
    }
}

/// The `room` MCP server for an agent's session in a room: this executable in MCP mode, told how
/// to reach the bridge. `None` (agents then work without room tools) if either is unavailable.
fn room_tools_server(state: &AppState, agent_id: &str, conv: &Conv) -> Option<McpServer> {
    let bridge = state.bridge.get()?;
    let command = match std::env::current_exe() {
        Ok(path) => path,
        Err(error) => {
            tracing::warn!("room tools unavailable: cannot find this executable: {error}");
            return None;
        }
    };
    Some(McpServer {
        name: goni_mcp::SERVER_NAME.to_owned(),
        command,
        args: vec![crate::MCP_FLAG.to_owned()],
        env: bridge.server_env(conv.mcp_session(agent_id)),
    })
}

fn agent_spec(state: &AppState, agent: &Agent, account: &goni_core::Account) -> Result<AgentSpec, String> {
    let adapter = goni_agents::adapter::for_provider(account.provider);
    let (program, args) = adapter.command(&state.runtime_dir()).ok_or_else(|| {
        format!("The {} adapter is not installed. Open Accounts and choose Install to set it up.", adapter.name)
    })?;
    let cwd = expand_home(&agent.working_dir);
    let mut env = account_config(account).env();
    if account.provider == goni_core::Provider::Claude {
        // Claude Code's own memory would keep facts where ChatGPT agents never see them; Goni's
        // shared memory replaces it.
        env.push((DISABLE_CLAUDE_MEMORY.to_owned(), "1".into()));
    }
    Ok(AgentSpec {
        agent_id: agent.id.clone(),
        provider: account.provider,
        process: ProcessSpec { program, args, env, cwd: cwd.clone() },
        cwd,
        system_prompt: system_prompt(agent),
        model: agent.model.clone(),
    })
}

/// Fixed per agent, so changing it restarts the agent's process (and nothing else does).
fn system_prompt(agent: &Agent) -> String {
    let mut prompt = format!(
        "You are @{name}, an AI agent in Goni, a desktop workspace where a person and AI agents work \
         together in rooms. Each prompt gives you the room messages you have not seen yet; messages \
         from the person are marked \"You\". Your reply is posted in the room as one chat message, so \
         write it for the room, in Markdown, and keep it focused. Your working folder is {dir}.\n\n\
         You can hand work to the other agents in the room: call the room_post tool (from the goni \
         MCP server) with a message that @mentions them, for example \"@reviewer please check \
         this\". They start when you post and see the room. Mentions in your reply do not start \
         anyone. Hand off only when it helps the person; room_members lists the agents.\n\n\
         Goni keeps a memory shared by every agent, Claude and ChatGPT alike; each prompt shows the \
         parts that matter now. When you learn something lasting about the person, their \
         preferences or their projects, save it with Goni's memory_add tool (one fact per call; they \
         approve it), never in memory files or notes of your own, which the other agents cannot see. \
         Correct or remove outdated memories with memory_update and memory_forget, and use \
         memory_search before asking something they may have said before. Never save secrets.",
        name = agent.name,
        dir = agent.working_dir,
    );
    if !agent.instructions.trim().is_empty() {
        prompt.push_str("\n\nInstructions from the person for you:\n");
        prompt.push_str(agent.instructions.trim());
    }
    prompt
}

pub fn build_prompt(
    agent: &Agent,
    room: &Room,
    in_thread: bool,
    context: &[Message],
    agents: &[Agent],
    memories: &[goni_core::Memory],
) -> String {
    let names: HashMap<&str, &str> = agents.iter().map(|a| (a.id.as_str(), a.name.as_str())).collect();
    let mut prompt = if room.dm_agent_id.is_some() {
        "Direct messages: a private conversation between you and the person. No other agent is here, \
         and room_post starts no one."
            .to_owned()
    } else {
        let mut header = format!("Room: #{}", room.name);
        if !room.topic.is_empty() {
            header.push_str(&format!(" ({})", room.topic));
        }
        let others: Vec<String> = agents.iter().filter(|a| a.id != agent.id).map(|a| format!("@{}", a.name)).collect();
        if !others.is_empty() {
            header.push_str(&format!("\nOther agents here: {}", others.join(", ")));
        }
        header
    };
    if in_thread {
        prompt.push_str(
            "\nYou are in a thread: the replies to one message. Your reply, and anything you post with \
             room_post, goes into this thread.",
        );
    }
    if !memories.is_empty() {
        prompt.push_str("\n\nShared memory (what Goni remembers; id in brackets, memory_search finds more):");
        for memory in memories {
            prompt.push_str(&format!("\n- [{}] {}", memory.id, memory.text.replace('\n', " ")));
        }
    }
    prompt.push_str("\n\nNew messages since your last reply, oldest first:\n");
    for message in context {
        let who = match &message.author {
            Author::Me => "You".to_owned(),
            Author::Agent { id } => format!("@{}", names.get(id.as_str()).copied().unwrap_or("agent")),
        };
        prompt.push_str(&format!("\n--- {who} ---\n{}\n", message.body.trim()));
    }
    prompt.push_str(&format!("\nReply as @{} to what is addressed to you.", agent.name));
    prompt
}

fn stop_reason_text(reason: &str) -> String {
    match reason {
        "max_tokens" => "The agent stopped because the reply got too long.".to_owned(),
        "max_turn_requests" => "The agent stopped after too many steps.".to_owned(),
        "refusal" => "The agent declined to continue.".to_owned(),
        other => format!("The agent stopped early ({other})."),
    }
}

/// Adds what to do to errors the person can fix.
fn explain_error(error: &str) -> String {
    let lower = error.to_lowercase();
    if lower.contains("auth") || lower.contains("log in") || lower.contains("login") {
        format!("{error}. Open Accounts and sign in to this agent's account.")
    } else if lower.contains("rate limit") || lower.contains("usage limit") || lower.contains("429") {
        format!("{error}. This account has hit its usage limit; try again later or move the agent to another account.")
    } else {
        error.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(id: &str, name: &str) -> Agent {
        Agent {
            id: id.into(),
            name: name.into(),
            account_id: "acc".into(),
            instructions: String::new(),
            working_dir: "~/Goni".into(),
            model: None,
            fallback_account_id: None,
            created_at: 0,
        }
    }

    fn message(author: Author, body: &str) -> Message {
        Message {
            id: "m".into(),
            room_id: "r".into(),
            author,
            body: body.into(),
            created_at: 0,
            status: MessageStatus::Complete,
            steps: Vec::new(),
            error: None,
            hops: 0,
            error_action: None,
            thread_id: None,
            reply_count: 0,
            last_reply_at: None,
        }
    }

    #[test]
    fn prompt_names_authors_and_other_agents() {
        let claude = agent("a1", "claude");
        let reviewer = agent("a2", "reviewer");
        let room = Room {
            id: "r".into(),
            name: "release".into(),
            topic: "v0.2".into(),
            created_at: 0,
            last_activity_at: 0,
            dm_agent_id: None,
        };
        let context = [
            message(Author::Me, "@claude draft the notes"),
            message(Author::Agent { id: "a2".into() }, "I can check them after"),
        ];
        let prompt = build_prompt(&claude, &room, false, &context, &[claude.clone(), reviewer], &[]);
        assert!(prompt.starts_with("Room: #release (v0.2)\nOther agents here: @reviewer"));
        assert!(prompt.contains("--- You ---\n@claude draft the notes"));
        assert!(prompt.contains("--- @reviewer ---\nI can check them after"));
        assert!(prompt.ends_with("Reply as @claude to what is addressed to you."));
    }

    #[test]
    fn prompt_lists_shared_memories_with_their_ids() {
        let claude = agent("a1", "claude");
        let room = Room {
            id: "r".into(),
            name: "dev".into(),
            topic: String::new(),
            created_at: 0,
            last_activity_at: 0,
            dm_agent_id: None,
        };
        let memory = goni_core::Memory {
            id: "m1".into(),
            text: "Uses pnpm,\nnot npm".into(),
            scope: goni_core::MemoryScope::Global,
            tags: vec![],
            source_agent_id: None,
            source_message_id: None,
            pinned: true,
            status: goni_core::MemoryStatus::Approved,
            action: goni_core::MemoryAction::Add,
            target_id: None,
            created_at: 0,
            updated_at: 0,
        };
        let context = [message(Author::Me, "@claude install deps")];
        let prompt = build_prompt(&claude, &room, false, &context, std::slice::from_ref(&claude), &[memory]);
        assert!(prompt.contains("Shared memory (what Goni remembers; id in brackets, memory_search finds more):\n- [m1] Uses pnpm, not npm\n\nNew messages"));
        assert!(
            !build_prompt(&claude, &room, false, &context, std::slice::from_ref(&claude), &[])
                .contains("Shared memory")
        );
    }

    #[test]
    fn system_prompt_includes_instructions_only_when_set() {
        let mut a = agent("a1", "claude");
        assert!(!system_prompt(&a).contains("Instructions"));
        a.instructions = "Answer in Georgian.".into();
        assert!(system_prompt(&a).ends_with("Answer in Georgian."));
    }

    #[test]
    fn runs_claim_once_and_rerun_when_mentioned_again() {
        let runs = Runs::default();
        let r = Conv::new("r", None);
        assert!(runs.claim("a", &r, 2));
        assert_eq!(runs.hops("a", &r), Some(2));
        assert!(!runs.claim("a", &r, 3));
        assert_eq!(runs.release("a", &r), Some(3), "mentioned while running, so it runs again");
        assert!(runs.claim("a", &r, 0));
        runs.clear_again("a", &r);
        assert_eq!(runs.release("a", &r), None);
        assert_eq!(runs.hops("a", &r), None);
    }

    #[test]
    fn my_mention_during_a_chain_resets_the_rerun() {
        let runs = Runs::default();
        let r = Conv::new("r", None);
        assert!(runs.claim("a", &r, 4));
        assert!(!runs.claim("a", &r, 5));
        assert!(!runs.claim("a", &r, 0));
        assert!(!runs.claim("a", &r, 6));
        assert_eq!(runs.release("a", &r), Some(0));
    }

    #[test]
    fn a_thread_is_its_own_conversation() {
        let runs = Runs::default();
        let (room, thread) = (Conv::new("r", None), Conv::new("r", Some("t")));
        assert!(runs.claim("a", &room, 0));
        assert!(runs.claim("a", &thread, 0), "the same agent can work in the room and a thread at once");
        assert_eq!(runs.in_room("r").len(), 2);
        assert_eq!(thread.session_key(), "r/t");
        assert_eq!(room.session_key(), "r");
    }

    #[test]
    fn explains_fixable_errors() {
        assert!(explain_error("Authentication required").contains("Open Accounts"));
        assert!(explain_error("Rate limit reached").contains("usage limit"));
        assert_eq!(explain_error("Boom"), "Boom");
    }

    #[test]
    fn stopping_unknown_messages_is_harmless() {
        let runs = Runs::default();
        assert_eq!(runs.find_by_message("nope"), None);
    }

    #[test]
    fn limited_accounts_are_tried_last() {
        let account = |id: &str| goni_core::Account {
            id: id.into(),
            provider: goni_core::Provider::Claude,
            label: id.into(),
            config_dir: String::new(),
            shared_config: false,
            created_at: 0,
        };
        let limits = crate::state::UsageLimits::default();
        let ids = |list: Vec<goni_core::Account>| list.into_iter().map(|a| a.id).collect::<Vec<_>>();
        assert_eq!(ids(account_order(&limits, account("own"), Some(account("spare")), 0)), ["own", "spare"]);
        limits.mark("own", Some(5_000), 0);
        assert_eq!(ids(account_order(&limits, account("own"), Some(account("spare")), 1_000)), ["spare", "own"]);
        assert_eq!(ids(account_order(&limits, account("own"), None, 1_000)), ["own"]);
        // The limit ends on time.
        assert_eq!(ids(account_order(&limits, account("own"), Some(account("spare")), 6_000)), ["own", "spare"]);
    }

    #[test]
    fn dm_and_thread_prompts_say_where_the_agent_is() {
        let claude = agent("a1", "claude");
        let dm = Room {
            id: "d".into(),
            name: "claude".into(),
            topic: String::new(),
            created_at: 0,
            last_activity_at: 0,
            dm_agent_id: Some("a1".into()),
        };
        let context = [message(Author::Me, "hi")];
        let prompt = build_prompt(&claude, &dm, false, &context, &[claude.clone(), agent("a2", "gpt")], &[]);
        assert!(prompt.starts_with("Direct messages"));
        assert!(!prompt.contains("@gpt"));
        let room = Room { dm_agent_id: None, name: "dev".into(), ..dm };
        assert!(build_prompt(&claude, &room, true, &context, &[], &[]).contains("You are in a thread"));
    }
}
