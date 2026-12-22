//! One agent process per agent, one ACP session per (agent, room), and the translation of
//! protocol traffic into [`RunEvent`]s for whoever runs the prompt.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use goni_core::{AgentTools, ModelChoice, ModelOptions, PermissionOption, Provider, StepStatus};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::acp::{AcpError, AcpProcess, Inbound, ProcessSpec};
use crate::usage::{LimitWindow, ReplyUsage, claude_limits, cost_of_reply, prompt_usage, session_cost};

/// Heads the system prompt in a Gemini conversation's first message.
const INSTRUCTIONS_INTRO: &str = "Your instructions for this whole conversation (from Goni, the app you run in; they \
     apply to every later message too):";

/// ACP protocol version Goni speaks.
const PROTOCOL_VERSION: u64 = 1;
const START_TIMEOUT: Duration = Duration::from_secs(90);
/// How long a Gemini reply may go without any output before Goni gives up on it. Gemini streams
/// its thinking within seconds; silence this long means Google's model is not answering (an
/// overloaded model's stream can hang without sending a byte).
const GEMINI_FIRST_OUTPUT: Duration = Duration::from_secs(120);

/// How to run one agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSpec {
    pub agent_id: String,
    pub provider: Provider,
    pub process: ProcessSpec,
    /// Folder the agent's sessions work in.
    pub cwd: PathBuf,
    /// Added to the agent's own system prompt.
    pub system_prompt: String,
    /// Model to switch each new session to; `None` keeps the account's default.
    pub model: Option<String>,
    /// Effort level to switch each new session to, when the model offers it; `None` keeps the default.
    pub effort: Option<String>,
    /// What the agent may use: its own tools that are off are disallowed where the adapter
    /// supports it, and their permission requests are turned down.
    pub tools: AgentTools,
}

/// One piece of a prompt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PromptPart {
    Text(String),
    /// An image, base64.
    Image {
        mime: String,
        data: String,
    },
    /// A file's text, given in full.
    File {
        uri: String,
        mime: String,
        text: String,
    },
    /// A file the agent can open itself.
    Link {
        uri: String,
        name: String,
        mime: String,
        size: u64,
    },
}

impl PromptPart {
    fn to_acp(&self) -> Value {
        match self {
            Self::Text(text) => json!({ "type": "text", "text": text }),
            Self::Image { mime, data } => json!({ "type": "image", "mimeType": mime, "data": data }),
            Self::File { uri, mime, text } => {
                json!({ "type": "resource", "resource": { "uri": uri, "mimeType": mime, "text": text } })
            }
            Self::Link { uri, name, mime, size } => {
                json!({ "type": "resource_link", "uri": uri, "name": name, "mimeType": mime, "size": size })
            }
        }
    }
}

/// Claude Code's tools for each switch in [`AgentTools`].
fn claude_disallowed_tools(tools: &AgentTools) -> Vec<&'static str> {
    let mut names = Vec::new();
    if !tools.edit_files {
        names.extend(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
    }
    if !tools.run_commands {
        names.extend(["Bash", "BashOutput", "KillShell", "KillBash"]);
    }
    if !tools.web {
        names.extend(["WebFetch", "WebSearch"]);
    }
    names
}

/// A stdio MCP server to start with a session (the agent's adapter runs it).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpServer {
    pub name: String,
    pub command: PathBuf,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

impl McpServer {
    fn to_acp(&self) -> Value {
        json!({
            "name": self.name,
            "command": self.command,
            "args": self.args,
            "env": self.env.iter().map(|(name, value)| json!({ "name": name, "value": value })).collect::<Vec<_>>(),
        })
    }
}

/// The ACP session config option that picks the model (both adapters use this id).
const MODEL_OPTION: &str = "model";
/// The ACP category of the session config option that picks the reasoning effort.
const EFFORT_CATEGORY: &str = "thought_level";

/// What happens while an agent answers a prompt.
#[derive(Debug, Clone, PartialEq)]
pub enum RunEvent {
    Text(String),
    /// A new tool call, or new details for one we know (fields that are `None` are unchanged).
    Step {
        id: String,
        title: Option<String>,
        kind: Option<String>,
        status: Option<StepStatus>,
    },
    Permission {
        id: String,
        title: String,
        options: Vec<PermissionOption>,
    },
    /// The permission request was answered or withdrawn.
    PermissionClosed {
        id: String,
    },
    /// The account's usage-limit windows, as the agent last reported them (Claude only).
    Limits(Vec<LimitWindow>),
    /// What the reply used: sent once, last, when the agent reports it.
    Usage(ReplyUsage),
    /// A picture the agent made or showed (base64), to show under the reply. The same picture can
    /// come more than once, as a tool's progress and then its result.
    Image {
        mime: String,
        data: String,
    },
    /// A picture the agent saved as a file and named (Grok's image tools). Goni checks where it is
    /// before reading it.
    ImageFile {
        path: String,
    },
}

/// How a prompt ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Completed,
    Cancelled,
    /// The agent stopped early, e.g. `max_tokens` or `refusal`.
    Stopped(String),
}

#[derive(Debug, Clone, thiserror::Error)]
pub enum PoolError {
    #[error("could not start the agent: {0}")]
    Spawn(String),
    #[error("the agent did not start in time")]
    StartTimeout,
    #[error(
        "Gemini sent nothing for {} seconds, so Goni stopped waiting. Google's model may be overloaded: try again later, or pick another model for this agent (Gemini 3 Flash, for example).",
        .0.as_secs()
    )]
    NoOutput(Duration),
    #[error("could not switch to the model \"{model}\": {detail}")]
    Model { model: String, detail: String },
    #[error(transparent)]
    Acp(#[from] AcpError),
}

struct PendingPermission {
    process: Arc<AcpProcess>,
    rpc_id: Value,
    session_id: String,
    run: mpsc::UnboundedSender<RunEvent>,
}

type Runs = Arc<Mutex<HashMap<String, mpsc::UnboundedSender<RunEvent>>>>;
/// ACP session id → its running API-equivalent cost in USD, as last reported.
type Costs = Arc<Mutex<HashMap<String, f64>>>;
type Permissions = Arc<Mutex<HashMap<String, PendingPermission>>>;

struct Conn {
    spec: AgentSpec,
    process: Arc<AcpProcess>,
    /// room id → its ACP session. Async mutex: held while a session is being created or its
    /// effort changed.
    sessions: tokio::sync::Mutex<HashMap<String, Session>>,
    /// ACP session id → the run listening to it.
    runs: Runs,
    costs: Costs,
    /// Whether the adapter can close a session (ACP `session/close`).
    can_close: bool,
    /// Whether it can delete one, with the record it keeps on disk (ACP `session/delete`).
    can_delete: bool,
}

/// What one prompt asks of its session, beyond the agent's spec.
#[derive(Debug, Clone, Copy, Default)]
pub struct PromptOptions<'a> {
    /// MCP servers given to the session when it is created; an existing session keeps its own.
    pub mcp_servers: &'a [McpServer],
    /// Effort for this prompt alone; `None` uses the agent's.
    pub effort: Option<&'a str>,
    /// Folder for the session instead of the agent's; a session in another folder is replaced.
    pub cwd: Option<&'a std::path::Path>,
    /// What was said before in this conversation. Sent only when the session is new: the agent
    /// restarted, moved to another model or account, or its session was closed.
    pub history: Option<&'a str>,
}

/// Sessions an agent keeps open besides those working. Each may hold a process of its own
/// (Claude), so older ones are closed; they come back with their history.
const IDLE_SESSIONS: usize = 8;

/// One room's ACP session.
struct Session {
    id: String,
    /// The folder it was opened in.
    cwd: std::path::PathBuf,
    /// The system prompt still to send with the first message, for adapters without a field
    /// for it (Gemini).
    instructions: Option<String>,
    /// Its effort option, if the model has one.
    effort: Option<EffortState>,
    /// No prompt has been sent to it yet.
    fresh: bool,
    last_used: std::time::Instant,
}

/// A session's effort option: how to set it, what the model started at and what it is now.
struct EffortState {
    config_id: String,
    levels: Vec<String>,
    /// The level the session had before Goni changed it: the model's own default.
    initial: Option<String>,
    current: Option<String>,
}

/// One agent's connection. Its own lock is held while the process starts, so a slow start
/// never holds up other agents.
type Slot = Arc<tokio::sync::Mutex<Option<Arc<Conn>>>>;

#[derive(Default)]
pub struct AgentPool {
    conns: tokio::sync::Mutex<HashMap<String, Slot>>,
    permissions: Permissions,
    /// Replaces [`GEMINI_FIRST_OUTPUT`] (for tests).
    first_output_wait: Option<Duration>,
}

impl AgentPool {
    pub fn new() -> Self {
        Self::default()
    }

    /// A pool that gives up on a silent Gemini reply after `wait` instead of two minutes.
    pub fn with_first_output_wait(mut self, wait: Duration) -> Self {
        self.first_output_wait = Some(wait);
        self
    }

    /// Sends `text` to the agent in the room's session and streams what happens to `events`
    /// until the agent finishes the turn. Every event of the turn is in `events` by the time
    /// this returns.
    pub async fn prompt(
        &self,
        spec: &AgentSpec,
        room_id: &str,
        text: String,
        events: mpsc::UnboundedSender<RunEvent>,
    ) -> Result<Outcome, PoolError> {
        self.prompt_with(spec, room_id, vec![PromptPart::Text(text)], events, PromptOptions::default()).await
    }

    /// [`prompt`](Self::prompt) with parts (text, files) and [`PromptOptions`].
    pub async fn prompt_with(
        &self,
        spec: &AgentSpec,
        room_id: &str,
        parts: Vec<PromptPart>,
        events: mpsc::UnboundedSender<RunEvent>,
        options: PromptOptions<'_>,
    ) -> Result<Outcome, PoolError> {
        let conn = self.conn_for(spec).await?;
        let session_id = conn.session_for(room_id, options).await?;
        let mut parts = parts;
        let (fresh, instructions) = conn.take_first(room_id).await;
        if fresh && let Some(history) = options.history {
            parts.insert(0, PromptPart::Text(history.to_owned()));
        }
        if let Some(instructions) = instructions {
            parts.insert(0, PromptPart::Text(format!("{INSTRUCTIONS_INTRO}\n\n{instructions}\n\n---")));
        }
        let cost_before = conn.cost(&session_id);
        // Gemini: the turn's updates pass through a forwarder that notes the first one, so a
        // reply that never starts can be given up on.
        let watch = (spec.provider == Provider::Gemini).then(|| FirstOutput::start(events.clone()));
        let run_sender = watch.as_ref().map_or_else(|| events.clone(), |w| w.sender.clone());
        if let Ok(mut runs) = conn.runs.lock() {
            runs.insert(session_id.clone(), run_sender);
        }
        let request = conn.process.request(
            "session/prompt",
            json!({ "sessionId": session_id, "prompt": parts.iter().map(PromptPart::to_acp).collect::<Vec<_>>() }),
        );
        let result = match &watch {
            None => request.await.map_err(PoolError::from),
            Some(watch) => {
                let wait = self.first_output_wait.unwrap_or(GEMINI_FIRST_OUTPUT);
                tokio::pin!(request);
                tokio::select! {
                    result = &mut request => result.map_err(PoolError::from),
                    () = watch.silent_for(wait) => {
                        conn.process.notify("session/cancel", json!({ "sessionId": session_id }));
                        // Let the cancelled turn end, so the session is free for the next message.
                        let _ = tokio::time::timeout(Duration::from_secs(10), &mut request).await;
                        Err(PoolError::NoOutput(wait))
                    }
                }
            }
        };
        if let Ok(mut runs) = conn.runs.lock() {
            runs.remove(&session_id);
        }
        self.withdraw_permissions(&session_id);
        if let Some(watch) = watch {
            watch.finish().await;
        }
        let response = result?;
        // Every update of the turn came in before its response, so the cost is up to date.
        let cost_after = conn.cost(&session_id);
        // An unchanged total is the last reply's, not news from this one.
        let reported_cost = cost_after.is_some() && cost_after != cost_before;
        let cost = cost_of_reply(cost_before, cost_after).filter(|_| reported_cost);
        if let Some(mut usage) = prompt_usage(&response).or_else(|| cost.map(|_| ReplyUsage::default())) {
            usage.cost_usd = cost;
            if spec.provider == Provider::Gemini {
                crate::gemini::normalize_usage(&mut usage);
                usage.charge_usd = crate::gemini::estimate_charge(&response, now_ms());
            }
            let _ = events.send(RunEvent::Usage(usage));
        }
        Ok(match response.get("stopReason").and_then(Value::as_str).unwrap_or("end_turn") {
            "end_turn" => Outcome::Completed,
            "cancelled" => Outcome::Cancelled,
            other => Outcome::Stopped(other.to_owned()),
        })
    }

    /// Asks the agent to stop its turn in this room. The running [`prompt`](Self::prompt) then
    /// returns, normally with [`Outcome::Cancelled`].
    pub async fn cancel(&self, agent_id: &str, room_id: &str) {
        let Some(conn) = self.existing(agent_id).await else { return };
        let Some(session_id) = conn.sessions.lock().await.get(room_id).map(|s| s.id.clone()) else { return };
        // ACP: the client must answer pending permission requests with "cancelled".
        self.withdraw_permissions(&session_id);
        conn.process.notify("session/cancel", json!({ "sessionId": session_id }));
    }

    /// Drops a conversation's session for good: the agent deletes it with its own record on disk,
    /// or closes it and Goni deletes the record. Call it once no prompt is running there.
    pub async fn forget_session(&self, agent_id: &str, room_id: &str) {
        let Some(conn) = self.existing(agent_id).await else { return };
        let Some(session) = conn.sessions.lock().await.remove(room_id) else { return };
        if let Ok(mut costs) = conn.costs.lock() {
            costs.remove(&session.id);
        }
        let method = if conn.can_delete { "session/delete" } else { "session/close" };
        if (conn.can_delete || conn.can_close)
            && let Err(error) = conn.process.request(method, json!({ "sessionId": session.id })).await
        {
            tracing::warn!(%error, method, "could not drop a session");
        }
        if !conn.can_delete
            && let Err(error) = crate::forget::delete_record(conn.spec.provider, &conn.spec.process, &session.id).await
        {
            tracing::warn!(error, "could not delete a session's record");
        }
    }

    /// Answers a permission request: `Some(option id)` to pick an option, `None` to decline.
    /// Returns false when the request is no longer pending.
    pub fn respond_permission(&self, permission_id: &str, option_id: Option<&str>) -> bool {
        let Some(pending) = self.permissions.lock().ok().and_then(|mut p| p.remove(permission_id)) else {
            return false;
        };
        let outcome = match option_id {
            Some(option_id) => json!({ "outcome": "selected", "optionId": option_id }),
            None => json!({ "outcome": "cancelled" }),
        };
        pending.process.respond(pending.rpc_id, Ok(json!({ "outcome": outcome })));
        let _ = pending.run.send(RunEvent::PermissionClosed { id: permission_id.to_owned() });
        true
    }

    /// Stops an agent's process (after its settings change, or when it is deleted).
    pub async fn stop_agent(&self, agent_id: &str) {
        let slot = self.conns.lock().await.remove(agent_id);
        if let Some(slot) = slot
            && let Some(conn) = slot.lock().await.take()
        {
            conn.process.kill();
        }
    }

    pub async fn shutdown(&self) {
        let slots: Vec<Slot> = self.conns.lock().await.drain().map(|(_, slot)| slot).collect();
        for slot in slots {
            if let Some(conn) = slot.lock().await.take() {
                conn.process.kill();
            }
        }
    }

    async fn existing(&self, agent_id: &str) -> Option<Arc<Conn>> {
        let slot = self.conns.lock().await.get(agent_id).cloned()?;
        slot.lock().await.clone()
    }

    fn withdraw_permissions(&self, session_id: &str) {
        let withdrawn: Vec<(String, PendingPermission)> = self
            .permissions
            .lock()
            .map(|mut p| {
                let ids: Vec<String> =
                    p.iter().filter(|(_, v)| v.session_id == session_id).map(|(k, _)| k.clone()).collect();
                ids.into_iter().filter_map(|id| p.remove(&id).map(|v| (id, v))).collect()
            })
            .unwrap_or_default();
        for (id, pending) in withdrawn {
            pending.process.respond(pending.rpc_id, Ok(json!({ "outcome": { "outcome": "cancelled" } })));
            let _ = pending.run.send(RunEvent::PermissionClosed { id });
        }
    }

    /// The running connection for this agent, started (or restarted) as needed.
    async fn conn_for(&self, spec: &AgentSpec) -> Result<Arc<Conn>, PoolError> {
        let slot = Arc::clone(self.conns.lock().await.entry(spec.agent_id.clone()).or_default());
        let mut slot = slot.lock().await;
        if let Some(conn) = slot.take() {
            if conn.process.is_alive() && conn.spec == *spec {
                *slot = Some(Arc::clone(&conn));
                return Ok(conn);
            }
            conn.process.kill();
        }
        let conn = self.start(spec).await?;
        *slot = Some(Arc::clone(&conn));
        Ok(conn)
    }

    async fn start(&self, spec: &AgentSpec) -> Result<Arc<Conn>, PoolError> {
        let (process, inbound) = AcpProcess::spawn(&spec.process).map_err(|e| PoolError::Spawn(e.to_string()))?;
        let runs: Runs = Arc::default();
        let costs: Costs = Arc::default();
        tokio::spawn(dispatch(
            inbound,
            Arc::clone(&process),
            Arc::clone(&runs),
            Arc::clone(&costs),
            Arc::clone(&self.permissions),
            spec.tools.denied_kinds(),
        ));
        let (can_close, can_delete) = initialize(&process).await?;
        authenticate(&process, &spec.process).await?;
        tracing::info!(agent = %spec.agent_id, "agent process started");
        Ok(Arc::new(Conn {
            spec: spec.clone(),
            process,
            sessions: tokio::sync::Mutex::default(),
            runs,
            costs,
            can_close,
            can_delete,
        }))
    }
}

/// Starts the protocol; returns whether the agent can close sessions, and delete them.
async fn initialize(process: &AcpProcess) -> Result<(bool, bool), PoolError> {
    let init = process.request(
        "initialize",
        json!({
            "protocolVersion": PROTOCOL_VERSION,
            "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
            "clientInfo": { "name": "goni", "title": "Goni", "version": env!("CARGO_PKG_VERSION") },
        }),
    );
    match tokio::time::timeout(START_TIMEOUT, init).await {
        Ok(result) => result
            .map(|r| {
                let can = |what: &str| {
                    r.pointer(&format!("/agentCapabilities/sessionCapabilities/{what}")).is_some_and(|c| !c.is_null())
                };
                (can("close"), can("delete"))
            })
            .map_err(PoolError::from),
        Err(_) => {
            process.kill();
            Err(PoolError::StartTimeout)
        }
    }
}

/// Hands a Gemini agent its API key, when it has one. The key travels only in this request on
/// the agent's stdin; errors carry the agent's message, never the request.
async fn authenticate(process: &AcpProcess, spec: &ProcessSpec) -> Result<(), PoolError> {
    let Some(key) = &spec.api_key else { return Ok(()) };
    let request = process.request(
        "authenticate",
        json!({ "methodId": crate::gemini::AUTH_METHOD, "_meta": { "api-key": key.expose() } }),
    );
    match tokio::time::timeout(START_TIMEOUT, request).await {
        Ok(result) => result.map(|_| ()).map_err(PoolError::from),
        Err(_) => {
            process.kill();
            Err(PoolError::StartTimeout)
        }
    }
}

/// `session/new` parameters, with the extra system prompt where each adapter reads it (Grok:
/// `_meta.rules`). Gemini CLI
/// has no such field: its agents get the prompt in each conversation's first message instead.
fn new_session_params(
    provider: Provider,
    cwd: &std::path::Path,
    system_prompt: &str,
    mcp_servers: &[McpServer],
    tools: &AgentTools,
) -> Value {
    let servers: Vec<Value> = mcp_servers.iter().map(McpServer::to_acp).collect();
    let mut params = json!({ "cwd": cwd, "mcpServers": servers });
    if provider == Provider::Claude {
        let disallowed = claude_disallowed_tools(tools);
        if !disallowed.is_empty() {
            params["_meta"]["claudeCode"] = json!({ "options": { "disallowedTools": disallowed } });
        }
    }
    if !system_prompt.trim().is_empty() {
        match provider {
            Provider::Claude => params["_meta"]["systemPrompt"] = json!({ "append": system_prompt }),
            Provider::Codex => {
                params["systemPrompt"] =
                    json!({ "mode": "append", "content": [{ "type": "text", "text": system_prompt }] });
            }
            // Grok adds `rules` to its own system prompt.
            Provider::Grok => params["_meta"]["rules"] = json!(system_prompt),
            Provider::Gemini => {}
        }
    }
    params
}

fn new_session_id(response: &Value) -> Result<String, AcpError> {
    response.get("sessionId").and_then(Value::as_str).map(str::to_owned).ok_or_else(|| AcpError::Rpc {
        code: -32603,
        message: "the agent did not return a session".into(),
        data: None,
    })
}

/// The model option of a `session/new` (or `session/set_config_option`) response: the current
/// model and the choices, when the adapter offers one.
pub fn model_option(response: &Value) -> Option<(Option<String>, Vec<ModelChoice>)> {
    let option = response
        .get("configOptions")
        .and_then(Value::as_array)
        .and_then(|options| options.iter().find(|o| o.get("id").and_then(Value::as_str) == Some(MODEL_OPTION)));
    match option {
        Some(option) => Some(select_option(option)),
        None => model_list(response),
    }
}

/// The older ACP model list, `models: { availableModels, currentModelId }`, which Gemini CLI
/// sends instead of a model config option. Set with `session/set_model`.
fn model_list(response: &Value) -> Option<(Option<String>, Vec<ModelChoice>)> {
    let models = response.get("models")?;
    let current = models.get("currentModelId").and_then(Value::as_str).map(str::to_owned);
    let choices = models
        .get("availableModels")?
        .as_array()?
        .iter()
        .filter_map(|m| {
            let id = m.get("modelId")?.as_str()?.to_owned();
            Some(ModelChoice {
                name: m.get("name").and_then(Value::as_str).unwrap_or(&id).to_owned(),
                description: m.get("description").and_then(Value::as_str).map(str::to_owned),
                id,
            })
        })
        .collect();
    Some((current, choices))
}

/// Whether a `session/new` response offers its models as a config option (rather than the older
/// model list).
fn has_model_config_option(response: &Value) -> bool {
    response
        .get("configOptions")
        .and_then(Value::as_array)
        .is_some_and(|options| options.iter().any(|o| o.get("id").and_then(Value::as_str) == Some(MODEL_OPTION)))
}

/// The effort option of a response: its id (Claude's adapter says `effort`, Codex's
/// `reasoning_effort`), the current level and the levels, without the "default" row. Found by its
/// ACP category, `thought_level`, or else by an id that names effort.
pub fn effort_option(response: &Value) -> Option<(String, Option<String>, Vec<ModelChoice>)> {
    let options = response.get("configOptions")?.as_array()?;
    let option =
        options.iter().find(|o| o.get("category").and_then(Value::as_str) == Some(EFFORT_CATEGORY)).or_else(|| {
            options.iter().find(|o| o.get("id").and_then(Value::as_str).is_some_and(|id| id.contains("effort")))
        })?;
    let id = option.get("id")?.as_str()?.to_owned();
    let (current, mut choices) = select_option(option);
    choices.retain(|c| c.id != "default");
    Some((id, current, choices))
}

/// The current value and the choices of a select option.
fn select_option(option: &Value) -> (Option<String>, Vec<ModelChoice>) {
    let current = option.get("currentValue").and_then(Value::as_str).map(str::to_owned);
    let choices = option
        .get("options")
        .and_then(Value::as_array)
        .map(|options| {
            options
                .iter()
                // Options may also come in groups: { group, name, options: [...] }.
                .flat_map(|o| match o.get("options").and_then(Value::as_array) {
                    Some(grouped) => grouped.iter().collect::<Vec<_>>(),
                    None => vec![o],
                })
                .filter_map(|o| {
                    let id = o.get("value")?.as_str()?.to_owned();
                    Some(ModelChoice {
                        name: o.get("name").and_then(Value::as_str).unwrap_or(&id).to_owned(),
                        description: o.get("description").and_then(Value::as_str).map(str::to_owned),
                        id,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    (current, choices)
}

/// Starts the adapter once, opens a session in `cwd` and reads the models and effort levels it
/// offers, then stops it. Used to fill the pickers before an agent exists.
pub async fn list_models(
    process: &ProcessSpec,
    provider: Provider,
    cwd: &std::path::Path,
) -> Result<ModelOptions, PoolError> {
    let spec_for_models = process;
    let (process, inbound) = AcpProcess::spawn(process).map_err(|e| PoolError::Spawn(e.to_string()))?;
    let permissions: Permissions = Arc::default();
    tokio::spawn(dispatch(inbound, Arc::clone(&process), Arc::default(), Arc::default(), permissions, Vec::new()));
    let result = async {
        initialize(&process).await?;
        authenticate(&process, spec_for_models).await?;
        let response = tokio::time::timeout(
            START_TIMEOUT,
            process.request("session/new", new_session_params(provider, cwd, "", &[], &AgentTools::default())),
        )
        .await
        .map_err(|_| PoolError::StartTimeout)??;
        Ok(ModelOptions {
            models: model_option(&response).map(|(_, choices)| choices).unwrap_or_default(),
            efforts: effort_option(&response).map(|(_, _, choices)| choices).unwrap_or_default(),
        })
    }
    .await;
    process.kill();
    result
}

impl Conn {
    /// The session's running API-equivalent cost, as last reported.
    fn cost(&self, session_id: &str) -> Option<f64> {
        self.costs.lock().ok()?.get(session_id).copied()
    }

    /// Whether this is the session's first prompt, and the system prompt to put before it, if
    /// the adapter has no field for one. Once per session.
    async fn take_first(&self, room_id: &str) -> (bool, Option<String>) {
        match self.sessions.lock().await.get_mut(room_id) {
            Some(session) => (std::mem::take(&mut session.fresh), session.instructions.take()),
            None => (false, None),
        }
    }

    /// Closes the sessions used longest ago, beyond [`IDLE_SESSIONS`], that no run is using.
    fn close_idle(&self, sessions: &mut HashMap<String, Session>, keep: &str) {
        if !self.can_close {
            return;
        }
        let Ok(runs) = self.runs.lock() else { return };
        let mut idle: Vec<(std::time::Instant, String)> = sessions
            .iter()
            .filter(|(room, s)| room.as_str() != keep && !runs.contains_key(&s.id))
            .map(|(room, s)| (s.last_used, room.clone()))
            .collect();
        drop(runs);
        idle.sort();
        for (_, room) in idle.iter().take(idle.len().saturating_sub(IDLE_SESSIONS)) {
            let Some(session) = sessions.remove(room) else { continue };
            if let Ok(mut costs) = self.costs.lock() {
                costs.remove(&session.id);
            }
            let process = Arc::clone(&self.process);
            // In the background: the next prompt does not wait for it.
            tokio::spawn(async move {
                if let Err(error) = process.request("session/close", json!({ "sessionId": session.id })).await {
                    tracing::debug!(%error, "could not close an idle session");
                }
            });
        }
    }

    /// The room's session, created the first time, set to the effort this prompt asks for (or the
    /// agent's, or else the model's own default).
    async fn session_for(&self, room_id: &str, options: PromptOptions<'_>) -> Result<String, PoolError> {
        let PromptOptions { mcp_servers, effort, cwd, .. } = options;
        let cwd = cwd.unwrap_or(&self.spec.cwd);
        let mut sessions = self.sessions.lock().await;
        // The room's folder changed: its next session starts there (the old one is left to close
        // with the process).
        if sessions.get(room_id).is_some_and(|s| s.cwd != cwd) {
            sessions.remove(room_id);
        }
        let session = match sessions.entry(room_id.to_owned()) {
            std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::hash_map::Entry::Vacant(entry) => entry.insert(self.new_session(mcp_servers, cwd).await?),
        };
        session.last_used = std::time::Instant::now();
        if let Some(state) = &mut session.effort {
            self.apply_effort(&session.id, state, effort).await;
        } else if let Some(wanted) = effort.or(self.spec.effort.as_deref()) {
            tracing::warn!(effort = %wanted, "this model has no effort setting; using its default");
        }
        let id = session.id.clone();
        self.close_idle(&mut sessions, room_id);
        Ok(id)
    }

    async fn new_session(&self, mcp_servers: &[McpServer], cwd: &std::path::Path) -> Result<Session, PoolError> {
        let params =
            new_session_params(self.spec.provider, cwd, &self.spec.system_prompt, mcp_servers, &self.spec.tools);
        let response = self.process.request("session/new", params).await?;
        let id = new_session_id(&response)?;
        // The options as they stand, which a model switch changes (each model has its own levels).
        let mut options = response;
        if let Some(model) = &self.spec.model {
            let current = model_option(&options).and_then(|(current, _)| current);
            if current.as_deref() != Some(model.as_str()) {
                let model_error =
                    |e: crate::acp::AcpError| PoolError::Model { model: model.clone(), detail: e.to_string() };
                if has_model_config_option(&options) || model_list(&options).is_none() {
                    options = self
                        .process
                        .request(
                            "session/set_config_option",
                            json!({ "sessionId": id, "configId": MODEL_OPTION, "value": model }),
                        )
                        .await
                        .map_err(model_error)?;
                } else {
                    // Gemini CLI: the older model list. Its answer carries no options, so the
                    // session's other options stay as `session/new` gave them.
                    self.process
                        .request("session/set_model", json!({ "sessionId": id, "modelId": model }))
                        .await
                        .map_err(model_error)?;
                }
            }
        }
        let effort = effort_option(&options).map(|(config_id, current, levels)| EffortState {
            config_id,
            levels: levels.into_iter().map(|l| l.id).collect(),
            initial: current.clone(),
            current,
        });
        let instructions = (self.spec.provider == Provider::Gemini && !self.spec.system_prompt.trim().is_empty())
            .then(|| self.spec.system_prompt.clone());
        Ok(Session { id, cwd: cwd.to_owned(), instructions, effort, fresh: true, last_used: std::time::Instant::now() })
    }

    /// Switches the session to the first offered of: the prompt's effort, the agent's, the
    /// model's own default. A level the model lacks, or one the adapter refuses, is not worth
    /// failing the reply over.
    async fn apply_effort(&self, session_id: &str, state: &mut EffortState, asked: Option<&str>) {
        let offered = |level: &&str| state.levels.iter().any(|l| l == level);
        for wanted in [asked, self.spec.effort.as_deref()].into_iter().flatten() {
            if !offered(&wanted) {
                tracing::warn!(effort = %wanted, "this model does not offer that effort; trying the next");
            }
        }
        let target = [asked, self.spec.effort.as_deref()]
            .into_iter()
            .flatten()
            .find(offered)
            .map(str::to_owned)
            .or_else(|| state.initial.clone());
        let Some(target) = target else { return };
        if state.current.as_deref() == Some(target.as_str()) {
            return;
        }
        match self
            .process
            .request(
                "session/set_config_option",
                json!({ "sessionId": session_id, "configId": state.config_id, "value": target }),
            )
            .await
        {
            Ok(_) => state.current = Some(target),
            Err(e) => tracing::warn!(effort = %target, error = %e, "could not set the effort; leaving it"),
        }
    }
}

/// Routes one process's inbound traffic until it closes.
async fn dispatch(
    mut inbound: mpsc::UnboundedReceiver<Inbound>,
    process: Arc<AcpProcess>,
    runs: Runs,
    costs: Costs,
    permissions: Permissions,
    denied_kinds: Vec<String>,
) {
    while let Some(message) = inbound.recv().await {
        match message {
            Inbound::Response { id, result } => process.resolve(id, result),
            Inbound::Notification { method, params } if method == "session/update" => {
                let update = params.get("update").unwrap_or(&Value::Null);
                if let (Some(id), Some(cost)) = (session_id(&params), session_cost(update))
                    && let Ok(mut costs) = costs.lock()
                {
                    costs.insert(id.to_owned(), cost);
                }
                let Some(run) = run_for(&runs, &params) else { continue };
                for event in session_update_events(update) {
                    let _ = run.send(event);
                }
            }
            Inbound::Notification { .. } => {}
            Inbound::Request { id, method, params } if method == "session/request_permission" => {
                let Some(run) = run_for(&runs, &params) else {
                    process.respond(id, Ok(json!({ "outcome": { "outcome": "cancelled" } })));
                    continue;
                };
                // A tool the person turned off for this agent: turned down without asking.
                if let Some(answer) = refusal_for(&params, &denied_kinds) {
                    process.respond(id, Ok(answer));
                    continue;
                }
                let (title, options) = permission_details(&params);
                if let Some(option_id) = self_approved(&title, &options) {
                    process.respond(id, Ok(json!({ "outcome": { "outcome": "selected", "optionId": option_id } })));
                    continue;
                }
                let permission_id = uuid::Uuid::now_v7().to_string();
                if let Ok(mut pending) = permissions.lock() {
                    pending.insert(
                        permission_id.clone(),
                        PendingPermission {
                            process: Arc::clone(&process),
                            rpc_id: id,
                            session_id: session_id(&params).unwrap_or_default().to_owned(),
                            run: run.clone(),
                        },
                    );
                }
                let _ = run.send(RunEvent::Permission { id: permission_id, title, options });
            }
            Inbound::Request { id, method, .. } => {
                // Goni offers no file system or terminal to agents: they use their own tools.
                process.respond(id, Err((-32601, format!("Goni does not support {method}"))));
            }
            Inbound::Closed { reason } => {
                tracing::info!(%reason, "agent process closed");
                if let Ok(mut pending) = permissions.lock() {
                    pending.retain(|_, p| !Arc::ptr_eq(&p.process, &process));
                }
                break;
            }
        }
    }
}

/// The answer that turns down a permission request whose tool kind is in `denied`: its reject
/// option, or a cancellation when it has none. `None` when the kind is allowed.
fn refusal_for(params: &Value, denied: &[String]) -> Option<Value> {
    let kind = params.get("toolCall")?.get("kind")?.as_str()?;
    if !denied.iter().any(|d| d == kind) {
        return None;
    }
    let options = params.get("options").and_then(Value::as_array);
    let reject = options.and_then(|options| {
        options.iter().find(|o| o.get("kind").and_then(Value::as_str).is_some_and(|k| k.starts_with("reject")))
    });
    Some(match reject.and_then(|o| o.get("optionId")) {
        Some(option_id) => json!({ "outcome": { "outcome": "selected", "optionId": option_id } }),
        None => json!({ "outcome": { "outcome": "cancelled" } }),
    })
}

/// Goni's tools for connected apps, as adapters title them. Goni shows every change they make
/// itself, in full, before it happens: a second card that only names the tool adds nothing.
const APP_TOOLS: [&str; 3] = ["app_tools", "app_call", "app_wait"];

/// The option that lets one of [`APP_TOOLS`] run once. The title must be the tool's name and
/// nothing else, so a command that only mentions one still asks.
fn self_approved<'a>(title: &str, options: &'a [PermissionOption]) -> Option<&'a str> {
    let name = title.strip_prefix("mcp__goni__").or_else(|| title.strip_prefix("goni__"))?;
    if !APP_TOOLS.contains(&name) {
        return None;
    }
    options.iter().find(|o| o.kind == "allow_once").map(|o| o.id.as_str())
}

fn session_id(params: &Value) -> Option<&str> {
    params.get("sessionId").and_then(Value::as_str)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Forwards a turn's events and notes whether any came, for [`GEMINI_FIRST_OUTPUT`].
struct FirstOutput {
    sender: mpsc::UnboundedSender<RunEvent>,
    started: Arc<tokio::sync::Notify>,
    forwarder: tokio::task::JoinHandle<()>,
}

impl FirstOutput {
    fn start(events: mpsc::UnboundedSender<RunEvent>) -> Self {
        let (sender, mut inbox) = mpsc::unbounded_channel::<RunEvent>();
        let started = Arc::new(tokio::sync::Notify::new());
        let notify = Arc::clone(&started);
        let forwarder = tokio::spawn(async move {
            let mut first = true;
            while let Some(event) = inbox.recv().await {
                if first {
                    // notify_one keeps the signal even if nobody is waiting yet.
                    notify.notify_one();
                    first = false;
                }
                let _ = events.send(event);
            }
        });
        Self { sender, started, forwarder }
    }

    /// Resolves only if no event arrives within `wait`.
    async fn silent_for(&self, wait: Duration) {
        if tokio::time::timeout(wait, self.started.notified()).await.is_ok() {
            std::future::pending::<()>().await;
        }
    }

    /// Waits until every forwarded event is in the turn's channel. The run's other senders are
    /// gone by now (removed from the runs, permissions withdrawn), so the forwarder ends.
    async fn finish(self) {
        drop(self.sender);
        let _ = tokio::time::timeout(Duration::from_secs(5), self.forwarder).await;
    }
}

fn run_for(runs: &Runs, params: &Value) -> Option<mpsc::UnboundedSender<RunEvent>> {
    let id = session_id(params)?;
    runs.lock().ok()?.get(id).cloned()
}

fn step_status(value: Option<&Value>) -> Option<StepStatus> {
    match value?.as_str()? {
        "pending" => Some(StepStatus::Pending),
        "in_progress" => Some(StepStatus::InProgress),
        "completed" => Some(StepStatus::Completed),
        "failed" => Some(StepStatus::Failed),
        _ => None,
    }
}

fn text_of(value: Option<&Value>) -> Option<String> {
    value.and_then(|v| v.as_str()).map(str::to_owned)
}

/// An ACP image block (`{"type":"image","mimeType":…,"data":…}`) with its picture inline.
fn image_of(block: &Value) -> Option<RunEvent> {
    if block.get("type").and_then(Value::as_str) != Some("image") {
        return None;
    }
    let data = block.get("data").and_then(Value::as_str).filter(|d| !d.is_empty())?;
    let mime = block.get("mimeType").and_then(Value::as_str).unwrap_or("image/png");
    Some(RunEvent::Image { mime: mime.to_owned(), data: data.to_owned() })
}

/// Turns one `session/update` into run events. Updates Goni does not use (thoughts, plans,
/// command lists, context size) produce none.
pub fn session_update_events(update: &Value) -> Vec<RunEvent> {
    match update.get("sessionUpdate").and_then(Value::as_str) {
        Some("agent_message_chunk") => {
            let content = update.get("content");
            match content.and_then(|c| c.get("type")).and_then(Value::as_str) {
                Some("text") => text_of(content.and_then(|c| c.get("text"))).map(RunEvent::Text).into_iter().collect(),
                Some("image") => content.and_then(image_of).into_iter().collect(),
                _ => Vec::new(),
            }
        }
        Some(kind @ ("tool_call" | "tool_call_update")) => {
            let Some(id) = text_of(update.get("toolCallId")) else { return Vec::new() };
            let is_new = kind == "tool_call";
            let step = RunEvent::Step {
                id,
                title: text_of(update.get("title")),
                kind: text_of(update.get("kind")).or_else(|| is_new.then(|| "other".to_owned())),
                status: step_status(update.get("status")).or_else(|| is_new.then_some(StepStatus::Pending)),
            };
            // Pictures a tool made (ChatGPT's and Grok's image generation) come as its content.
            let images = update
                .get("content")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|c| c.get("type").and_then(Value::as_str) == Some("content"))
                .filter_map(|c| c.get("content").and_then(image_of));
            // Grok saves its pictures and names the file in the tool's raw output.
            let raw = update.get("rawOutput");
            let saved = raw
                .filter(|r| matches!(r.get("type").and_then(Value::as_str), Some("ImageGen" | "ImageEdit")))
                .and_then(|r| {
                    // `path` is the folder, and `filename` the picture in it.
                    let path = text_of(r.get("path"))?;
                    Some(match text_of(r.get("filename")) {
                        Some(name) if !path.ends_with(&name) => format!("{}/{name}", path.trim_end_matches('/')),
                        _ => path,
                    })
                })
                .map(|path| RunEvent::ImageFile { path });
            std::iter::once(step).chain(images).chain(saved).collect()
        }
        Some("usage_update") => {
            let windows = claude_limits(update);
            if windows.is_empty() { Vec::new() } else { vec![RunEvent::Limits(windows)] }
        }
        _ => Vec::new(),
    }
}

fn permission_details(params: &Value) -> (String, Vec<PermissionOption>) {
    let title = params
        .get("toolCall")
        .and_then(|t| t.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("The agent wants to use a tool")
        .to_owned();
    let options = params
        .get("options")
        .and_then(Value::as_array)
        .map(|options| {
            options
                .iter()
                .filter_map(|o| {
                    Some(PermissionOption {
                        id: o.get("optionId")?.as_str()?.to_owned(),
                        name: o.get("name").and_then(Value::as_str).unwrap_or("Choose").to_owned(),
                        kind: o.get("kind").and_then(Value::as_str).unwrap_or("allow_once").to_owned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    (title, options)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_a_tool_made_come_with_its_step() {
        // As codex-acp reports a finished image generation.
        let update = json!({ "sessionUpdate": "tool_call_update", "toolCallId": "ig_1", "status": "completed", "content": [
            { "type": "content", "content": { "type": "text", "text": "Revised prompt: a red apple" } },
            { "type": "content", "content": { "type": "image", "data": "iVBO", "mimeType": "image/png", "uri": "/x/ig_1.png" } },
            { "type": "content", "content": { "type": "resource_link", "name": "/x/old.png", "uri": "/x/old.png" } },
            { "type": "diff", "path": "/x/a.txt", "newText": "b" },
        ] });
        let events = session_update_events(&update);
        assert!(matches!(&events[0], RunEvent::Step { id, status: Some(StepStatus::Completed), .. } if id == "ig_1"));
        assert_eq!(events[1..], [RunEvent::Image { mime: "image/png".into(), data: "iVBO".into() }]);
    }

    #[test]
    fn pictures_grok_saved_come_as_their_file() {
        let update = json!({ "sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "completed",
            "content": [{ "type": "content", "content": { "type": "text", "text": "{\"path\":\"/h/images/apple.jpg\"}" } }],
            "rawOutput": { "type": "ImageGen", "path": "/h/images", "filename": "apple.jpg" } });
        assert_eq!(session_update_events(&update)[1..], [RunEvent::ImageFile { path: "/h/images/apple.jpg".into() }]);
        let read = json!({ "sessionUpdate": "tool_call_update", "toolCallId": "c2", "rawOutput": { "type": "ReadFile", "path": "/etc/hosts" } });
        assert_eq!(session_update_events(&read).len(), 1);
    }

    #[test]
    fn only_the_app_tools_approve_themselves() {
        let option = |id: &str, kind: &str| PermissionOption { id: id.into(), name: id.into(), kind: kind.into() };
        let options = [option("always", "allow_always"), option("once", "allow_once"), option("no", "reject_once")];
        assert_eq!(self_approved("mcp__goni__app_call", &options), Some("once"));
        assert_eq!(self_approved("goni__app_tools", &options), Some("once"));
        for title in ["app_call", "mcp__goni__app_call; rm -rf /", "mcp__goni__room_post", "mcp__other__app_call"] {
            assert_eq!(self_approved(title, &options), None, "{title}");
        }
        assert_eq!(self_approved("mcp__goni__app_call", &options[..1]), None);
    }

    #[test]
    fn maps_message_chunks_and_ignores_thoughts() {
        let chunk = json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Hi" } });
        assert_eq!(session_update_events(&chunk), [RunEvent::Text("Hi".into())]);
        let thought = json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "hmm" } });
        assert!(session_update_events(&thought).is_empty());
        let image = json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "image", "data": "" } });
        assert!(session_update_events(&image).is_empty());
        let picture = json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "image", "mimeType": "image/webp", "data": "UklG" } });
        assert_eq!(
            session_update_events(&picture),
            [RunEvent::Image { mime: "image/webp".into(), data: "UklG".into() }]
        );
    }

    #[test]
    fn maps_tool_calls() {
        let call =
            json!({ "sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Read README.md", "kind": "read" });
        assert_eq!(
            session_update_events(&call),
            [RunEvent::Step {
                id: "t1".into(),
                title: Some("Read README.md".into()),
                kind: Some("read".into()),
                status: Some(StepStatus::Pending)
            }]
        );
        let update = json!({ "sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed" });
        assert_eq!(
            session_update_events(&update),
            [RunEvent::Step { id: "t1".into(), title: None, kind: None, status: Some(StepStatus::Completed) }]
        );
    }

    #[test]
    fn reads_the_model_option() {
        let response = json!({
            "sessionId": "s1",
            "configOptions": [
                { "id": "mode", "currentValue": "default", "options": [] },
                { "id": "model", "currentValue": "default", "options": [
                    { "value": "default", "name": "Default (recommended)", "description": "Opus" },
                    { "group": "more", "name": "More", "options": [{ "value": "haiku", "name": "Haiku" }] },
                    { "name": "no value" }
                ] }
            ]
        });
        let (current, choices) = model_option(&response).unwrap();
        assert_eq!(current.as_deref(), Some("default"));
        assert_eq!(choices.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["default", "haiku"]);
        assert_eq!(choices[0].description.as_deref(), Some("Opus"));
        assert!(model_option(&json!({ "sessionId": "s1" })).is_none());
    }

    #[test]
    fn reads_the_older_model_list() {
        let response = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "auto-gemini-3",
                "availableModels": [
                    { "modelId": "auto-gemini-3", "name": "Auto (Gemini 3)", "description": "Picks for you" },
                    { "modelId": "gemini-3-flash-preview", "name": "gemini-3-flash-preview" },
                    { "name": "no id" }
                ]
            }
        });
        let (current, choices) = model_option(&response).unwrap();
        assert_eq!(current.as_deref(), Some("auto-gemini-3"));
        assert_eq!(
            choices.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            ["auto-gemini-3", "gemini-3-flash-preview"]
        );
        assert_eq!(choices[0].description.as_deref(), Some("Picks for you"));
        assert!(!has_model_config_option(&response));
    }

    #[test]
    fn puts_the_system_prompt_where_each_adapter_reads_it() {
        let cwd = std::path::Path::new("/tmp");
        let claude = new_session_params(Provider::Claude, cwd, "Be brief.", &[], &AgentTools::default());
        assert_eq!(claude["_meta"]["systemPrompt"]["append"], "Be brief.");
        let codex = new_session_params(Provider::Codex, cwd, "Be brief.", &[], &AgentTools::default());
        assert_eq!(codex["systemPrompt"]["content"][0]["text"], "Be brief.");
        assert!(
            new_session_params(Provider::Codex, cwd, " ", &[], &AgentTools::default()).get("systemPrompt").is_none()
        );
        // Gemini CLI has no field for it: the first message carries it instead.
        let gemini = new_session_params(Provider::Gemini, cwd, "Be brief.", &[], &AgentTools::default());
        assert!(gemini.get("systemPrompt").is_none() && gemini.get("_meta").is_none());
        let grok = new_session_params(Provider::Grok, cwd, "Be brief.", &[], &AgentTools::default());
        assert_eq!(grok["_meta"]["rules"], "Be brief.");
    }

    #[test]
    fn tools_that_are_off_are_disallowed_and_refused() {
        let tools = AgentTools { run_commands: false, web: false, ..AgentTools::default() };
        let claude = new_session_params(Provider::Claude, std::path::Path::new("/w"), "Be brief.", &[], &tools);
        let disallowed = &claude["_meta"]["claudeCode"]["options"]["disallowedTools"];
        assert!(disallowed.as_array().unwrap().contains(&json!("Bash")));
        assert!(disallowed.as_array().unwrap().contains(&json!("WebSearch")));
        assert!(!disallowed.as_array().unwrap().contains(&json!("Edit")));
        assert_eq!(claude["_meta"]["systemPrompt"]["append"], "Be brief.");
        let all = new_session_params(Provider::Claude, std::path::Path::new("/w"), "", &[], &AgentTools::default());
        assert!(all.get("_meta").is_none());

        let ask = |kind: &str| {
            json!({ "sessionId": "s1", "toolCall": { "toolCallId": "t1", "kind": kind },
                    "options": [{ "optionId": "yes", "kind": "allow_once" }, { "optionId": "no", "kind": "reject_once" }] })
        };
        let denied = tools.denied_kinds();
        assert_eq!(
            refusal_for(&ask("execute"), &denied),
            Some(json!({ "outcome": { "outcome": "selected", "optionId": "no" } }))
        );
        assert_eq!(refusal_for(&ask("edit"), &denied), None);
        let no_reject = json!({ "toolCall": { "kind": "fetch" }, "options": [] });
        assert_eq!(refusal_for(&no_reject, &denied), Some(json!({ "outcome": { "outcome": "cancelled" } })));
    }

    #[test]
    fn prompt_parts_go_in_the_acp_shape() {
        assert_eq!(
            PromptPart::Image { mime: "image/png".into(), data: "AA==".into() }.to_acp(),
            json!({ "type": "image", "mimeType": "image/png", "data": "AA==" })
        );
        assert_eq!(
            PromptPart::File { uri: "file:///a.md".into(), mime: "text/markdown".into(), text: "# A".into() }.to_acp(),
            json!({ "type": "resource", "resource": { "uri": "file:///a.md", "mimeType": "text/markdown", "text": "# A" } })
        );
        assert_eq!(
            PromptPart::Link {
                uri: "file:///a.pdf".into(),
                name: "a.pdf".into(),
                mime: "application/pdf".into(),
                size: 9
            }
            .to_acp()["type"],
            "resource_link"
        );
    }

    #[test]
    fn mcp_servers_go_in_the_acp_shape() {
        let server = McpServer {
            name: "goni".into(),
            command: "/app/goni".into(),
            args: vec!["--mcp".into()],
            env: vec![("GONI_ROOM_TOKEN".into(), "t".into())],
        };
        let params =
            new_session_params(Provider::Claude, std::path::Path::new("/w"), "", &[server], &AgentTools::default());
        assert_eq!(
            params["mcpServers"],
            json!([{ "name": "goni", "command": "/app/goni", "args": ["--mcp"],
                     "env": [{ "name": "GONI_ROOM_TOKEN", "value": "t" }] }])
        );
    }

    #[test]
    fn reads_permission_options() {
        let params = json!({
            "sessionId": "s1",
            "toolCall": { "toolCallId": "t1", "title": "Run `npm test`" },
            "options": [
                { "optionId": "allow", "name": "Allow", "kind": "allow_once" },
                { "optionId": "reject", "name": "Reject", "kind": "reject_once" },
                { "name": "broken" }
            ]
        });
        let (title, options) = permission_details(&params);
        assert_eq!(title, "Run `npm test`");
        assert_eq!(options.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), ["allow", "reject"]);
    }
}
