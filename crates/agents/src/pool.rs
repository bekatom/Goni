//! One agent process per agent, one ACP session per (agent, room), and the translation of
//! protocol traffic into [`RunEvent`]s for whoever runs the prompt.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use goni_core::{PermissionOption, StepStatus};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::acp::{AcpError, AcpProcess, Inbound, ProcessSpec};

/// ACP protocol version Goni speaks.
const PROTOCOL_VERSION: u64 = 1;
const START_TIMEOUT: Duration = Duration::from_secs(90);

/// How to run one agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSpec {
    pub agent_id: String,
    pub process: ProcessSpec,
    /// Folder the agent's sessions work in.
    pub cwd: PathBuf,
    /// Added to the agent's own system prompt.
    pub system_prompt: String,
}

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
type Permissions = Arc<Mutex<HashMap<String, PendingPermission>>>;

struct Conn {
    spec: AgentSpec,
    process: Arc<AcpProcess>,
    /// room id → ACP session id. Async mutex: held while a session is being created.
    sessions: tokio::sync::Mutex<HashMap<String, String>>,
    /// ACP session id → the run listening to it.
    runs: Runs,
}

#[derive(Default)]
pub struct AgentPool {
    conns: tokio::sync::Mutex<HashMap<String, Arc<Conn>>>,
    permissions: Permissions,
}

impl AgentPool {
    pub fn new() -> Self {
        Self::default()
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
        let conn = self.conn_for(spec).await?;
        let session_id = conn.session_for(room_id).await?;
        if let Ok(mut runs) = conn.runs.lock() {
            runs.insert(session_id.clone(), events);
        }
        let result = conn
            .process
            .request("session/prompt", json!({ "sessionId": session_id, "prompt": [{ "type": "text", "text": text }] }))
            .await;
        if let Ok(mut runs) = conn.runs.lock() {
            runs.remove(&session_id);
        }
        self.withdraw_permissions(&session_id);
        let response = result?;
        Ok(match response.get("stopReason").and_then(Value::as_str).unwrap_or("end_turn") {
            "end_turn" => Outcome::Completed,
            "cancelled" => Outcome::Cancelled,
            other => Outcome::Stopped(other.to_owned()),
        })
    }

    /// Asks the agent to stop its turn in this room. The running [`prompt`](Self::prompt) then
    /// returns, normally with [`Outcome::Cancelled`].
    pub async fn cancel(&self, agent_id: &str, room_id: &str) {
        let Some(conn) = self.conns.lock().await.get(agent_id).cloned() else { return };
        let Some(session_id) = conn.sessions.lock().await.get(room_id).cloned() else { return };
        // ACP: the client must answer pending permission requests with "cancelled".
        self.withdraw_permissions(&session_id);
        conn.process.notify("session/cancel", json!({ "sessionId": session_id }));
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
        if let Some(conn) = self.conns.lock().await.remove(agent_id) {
            conn.process.kill();
        }
    }

    pub async fn shutdown(&self) {
        for (_, conn) in self.conns.lock().await.drain() {
            conn.process.kill();
        }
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
        let mut conns = self.conns.lock().await;
        if let Some(conn) = conns.get(&spec.agent_id) {
            if conn.process.is_alive() && conn.spec == *spec {
                return Ok(Arc::clone(conn));
            }
            conn.process.kill();
            conns.remove(&spec.agent_id);
        }
        let conn = self.start(spec).await?;
        conns.insert(spec.agent_id.clone(), Arc::clone(&conn));
        Ok(conn)
    }

    async fn start(&self, spec: &AgentSpec) -> Result<Arc<Conn>, PoolError> {
        let (process, inbound) = AcpProcess::spawn(&spec.process).map_err(|e| PoolError::Spawn(e.to_string()))?;
        let runs: Runs = Arc::default();
        tokio::spawn(dispatch(inbound, Arc::clone(&process), Arc::clone(&runs), Arc::clone(&self.permissions)));

        let init = process.request(
            "initialize",
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
                "clientInfo": { "name": "goni", "title": "Goni", "version": env!("CARGO_PKG_VERSION") },
            }),
        );
        match tokio::time::timeout(START_TIMEOUT, init).await {
            Ok(result) => {
                result?;
            }
            Err(_) => {
                process.kill();
                return Err(PoolError::StartTimeout);
            }
        }
        tracing::info!(agent = %spec.agent_id, "agent process started");
        Ok(Arc::new(Conn { spec: spec.clone(), process, sessions: tokio::sync::Mutex::default(), runs }))
    }
}

impl Conn {
    async fn session_for(&self, room_id: &str) -> Result<String, PoolError> {
        let mut sessions = self.sessions.lock().await;
        if let Some(id) = sessions.get(room_id) {
            return Ok(id.clone());
        }
        let mut params = json!({ "cwd": self.spec.cwd, "mcpServers": [] });
        if !self.spec.system_prompt.trim().is_empty() {
            params["_meta"] = json!({ "systemPrompt": { "append": self.spec.system_prompt } });
        }
        let response = self.process.request("session/new", params).await?;
        let id = response
            .get("sessionId")
            .and_then(Value::as_str)
            .ok_or_else(|| AcpError::Rpc {
                code: -32603,
                message: "the agent did not return a session".into(),
                data: None,
            })?
            .to_owned();
        sessions.insert(room_id.to_owned(), id.clone());
        Ok(id)
    }
}

/// Routes one process's inbound traffic until it closes.
async fn dispatch(
    mut inbound: mpsc::UnboundedReceiver<Inbound>,
    process: Arc<AcpProcess>,
    runs: Runs,
    permissions: Permissions,
) {
    while let Some(message) = inbound.recv().await {
        match message {
            Inbound::Response { id, result } => process.resolve(id, result),
            Inbound::Notification { method, params } if method == "session/update" => {
                let Some(run) = run_for(&runs, &params) else { continue };
                for event in session_update_events(params.get("update").unwrap_or(&Value::Null)) {
                    let _ = run.send(event);
                }
            }
            Inbound::Notification { .. } => {}
            Inbound::Request { id, method, params } if method == "session/request_permission" => {
                let Some(run) = run_for(&runs, &params) else {
                    process.respond(id, Ok(json!({ "outcome": { "outcome": "cancelled" } })));
                    continue;
                };
                let permission_id = uuid::Uuid::now_v7().to_string();
                let (title, options) = permission_details(&params);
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

fn session_id(params: &Value) -> Option<&str> {
    params.get("sessionId").and_then(Value::as_str)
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

/// Turns one `session/update` into run events. Updates Goni does not show (thoughts, plans,
/// command lists, usage) produce none.
pub fn session_update_events(update: &Value) -> Vec<RunEvent> {
    match update.get("sessionUpdate").and_then(Value::as_str) {
        Some("agent_message_chunk") => {
            let content = update.get("content");
            match content.and_then(|c| c.get("type")).and_then(Value::as_str) {
                Some("text") => text_of(content.and_then(|c| c.get("text"))).map(RunEvent::Text).into_iter().collect(),
                _ => Vec::new(),
            }
        }
        Some(kind @ ("tool_call" | "tool_call_update")) => {
            let Some(id) = text_of(update.get("toolCallId")) else { return Vec::new() };
            let is_new = kind == "tool_call";
            vec![RunEvent::Step {
                id,
                title: text_of(update.get("title")),
                kind: text_of(update.get("kind")).or_else(|| is_new.then(|| "other".to_owned())),
                status: step_status(update.get("status")).or_else(|| is_new.then_some(StepStatus::Pending)),
            }]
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
    fn maps_message_chunks_and_ignores_thoughts() {
        let chunk = json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Hi" } });
        assert_eq!(session_update_events(&chunk), [RunEvent::Text("Hi".into())]);
        let thought = json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "hmm" } });
        assert!(session_update_events(&thought).is_empty());
        let image = json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "image", "data": "" } });
        assert!(session_update_events(&image).is_empty());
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
