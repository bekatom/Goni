//! Talks to an app's MCP server over HTTPS: lists its tools and calls them.
//!
//! Google's servers keep no session: each request stands alone, and a call that needs the
//! person's word comes back as "input required" with the choices to offer. Slack's may open a
//! session with `initialize`.

use std::sync::Mutex;
use std::time::Duration;

use goni_core::App;
use serde_json::{Value, json};

use crate::{ConnectError, Tool};

/// The longest answer read from a server.
const ANSWER_MAX: usize = 8 * 1024 * 1024;
const GOOGLE_PROTOCOL: &str = "2026-07-28";
const SESSION_PROTOCOL: &str = "2025-06-18";
const SESSION_HEADER: &str = "mcp-session-id";

/// The app wants the person's word before it goes on.
#[derive(Debug, Clone, PartialEq)]
pub struct Approval {
    pub question: String,
    /// What would happen, in the app's words.
    pub message: String,
    pub choices: Vec<Choice>,
    /// The server's name for the question, and its state to send back untouched.
    key: String,
    state: Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    pub id: String,
    pub label: String,
}

impl Choice {
    pub fn allows(&self) -> bool {
        self.id.starts_with("ALLOW")
    }
}

/// My answer to an [`Approval`].
#[derive(Debug, Clone)]
pub struct Answer {
    pub approval: Approval,
    pub choice: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    Done {
        text: String,
        /// The tool ran and reported an error.
        failed: bool,
    },
    Ask(Approval),
}

pub(crate) struct Remote {
    pub app: App,
    pub url: String,
    session: Mutex<Session>,
}

#[derive(Default, Clone)]
struct Session {
    started: bool,
    id: Option<String>,
}

pub(crate) enum RpcError {
    /// The token is no longer good.
    Unauthorized,
    /// The server forgot the session.
    SessionGone,
    Connect(ConnectError),
}

impl From<ConnectError> for RpcError {
    fn from(e: ConnectError) -> Self {
        Self::Connect(e)
    }
}

impl Remote {
    pub fn new(app: App, url: impl Into<String>) -> Self {
        Self { app, url: url.into(), session: Mutex::default() }
    }

    fn stateless(&self) -> bool {
        self.app != App::Slack
    }

    /// Forgets the session, for example after signing in as someone else.
    pub fn reset(&self) {
        if let Ok(mut session) = self.session.lock() {
            *session = Session::default();
        }
    }

    async fn start(&self, http: &reqwest::Client, token: &str) -> Result<(), RpcError> {
        if self.stateless() || self.session.lock().map(|s| s.started).unwrap_or(false) {
            return Ok(());
        }
        let params = json!({
            "protocolVersion": SESSION_PROTOCOL,
            "capabilities": {},
            "clientInfo": { "name": "Goni", "version": env!("CARGO_PKG_VERSION") },
        });
        let (_, id) = self
            .post(http, token, json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": params }), None)
            .await?;
        let note = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        // A server that wants no such note may say so; that changes nothing.
        let _ = self.post(http, token, note, id.as_deref()).await;
        if let Ok(mut session) = self.session.lock() {
            *session = Session { started: true, id };
        }
        Ok(())
    }

    async fn rpc(
        &self,
        http: &reqwest::Client,
        token: &str,
        method: &str,
        mut params: Value,
    ) -> Result<Value, RpcError> {
        for retry in [true, false] {
            self.start(http, token).await?;
            if self.stateless() {
                params["_meta"] = json!({
                    "io.modelcontextprotocol/protocolVersion": GOOGLE_PROTOCOL,
                    "io.modelcontextprotocol/clientInfo": { "name": "Goni", "version": env!("CARGO_PKG_VERSION") },
                    "io.modelcontextprotocol/clientCapabilities": { "elicitation": { "form": {} } },
                });
            }
            let session = self.session.lock().ok().and_then(|s| s.id.clone());
            let body = json!({ "jsonrpc": "2.0", "id": 2, "method": method, "params": params });
            match self.post(http, token, body, session.as_deref()).await {
                // Refused before anything was done, so asking again is safe.
                Err(RpcError::SessionGone) if retry => self.reset(),
                Err(e) => return Err(e),
                Ok((answer, _)) => {
                    if let Some(message) = answer["error"]["message"].as_str() {
                        return Err(
                            ConnectError::refused(self.app, message.chars().take(500).collect::<String>()).into()
                        );
                    }
                    return Ok(answer["result"].clone());
                }
            }
        }
        Err(RpcError::SessionGone)
    }

    /// One request; the JSON-RPC answer and the session it belongs to.
    async fn post(
        &self,
        http: &reqwest::Client,
        token: &str,
        body: Value,
        session: Option<&str>,
    ) -> Result<(Value, Option<String>), RpcError> {
        let network = |e: reqwest::Error| ConnectError::network(self.app, e.without_url().to_string());
        let protocol = if self.stateless() { GOOGLE_PROTOCOL } else { SESSION_PROTOCOL };
        let mut request = http
            .post(&self.url)
            .timeout(Duration::from_secs(90))
            .bearer_auth(token)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .header("mcp-protocol-version", protocol)
            .body(body.to_string());
        if let Some(id) = session {
            request = request.header(SESSION_HEADER, id);
        }
        let mut response = request.send().await.map_err(network)?;
        let status = response.status();
        let id = response.headers().get(SESSION_HEADER).and_then(|v| v.to_str().ok()).map(str::to_owned);
        if status == reqwest::StatusCode::UNAUTHORIZED {
            return Err(RpcError::Unauthorized);
        }
        if status == reqwest::StatusCode::NOT_FOUND && session.is_some() {
            return Err(RpcError::SessionGone);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(network)? {
            bytes.extend_from_slice(&chunk);
            if bytes.len() > ANSWER_MAX {
                return Err(ConnectError::refused(self.app, "its answer was too long").into());
            }
        }
        let answer = parse_answer(&String::from_utf8_lossy(&bytes));
        if !status.is_success() && answer["error"].is_null() {
            return Err(ConnectError::refused(self.app, format!("it answered {status}")).into());
        }
        Ok((answer, id))
    }

    pub async fn tools(&self, http: &reqwest::Client, token: &str) -> Result<Vec<Tool>, RpcError> {
        let mut tools = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..10 {
            let params = cursor.take().map_or_else(|| json!({}), |c| json!({ "cursor": c }));
            let page = self.rpc(http, token, "tools/list", params).await?;
            tools.extend(page["tools"].as_array().into_iter().flatten().filter_map(|t| read_tool(self.app, t)));
            cursor = page["nextCursor"].as_str().filter(|c| !c.is_empty()).map(str::to_owned);
            if cursor.is_none() {
                break;
            }
        }
        Ok(tools)
    }

    pub async fn call(
        &self,
        http: &reqwest::Client,
        token: &str,
        tool: &str,
        arguments: &Value,
        answer: Option<&Answer>,
    ) -> Result<Outcome, RpcError> {
        let mut params = json!({ "name": tool, "arguments": arguments });
        if let Some(Answer { approval, choice }) = answer {
            params["requestState"] = approval.state.clone();
            params["inputResponses"] =
                json!({ &approval.key: { "action": "accept", "content": { &approval.key: choice } } });
        }
        let result = self.rpc(http, token, "tools/call", params).await?;
        read_result(self.app, &result).map_err(RpcError::from)
    }
}

/// A JSON-RPC message, sent as plain JSON or as the last message of an event stream.
fn parse_answer(text: &str) -> Value {
    if let Ok(value) = serde_json::from_str::<Value>(text) {
        return value;
    }
    let text = text.replace("\r\n", "\n");
    text.split("\n\n")
        .filter_map(|event| {
            let data: Vec<&str> = event
                .lines()
                .filter_map(|l| l.strip_prefix("data:"))
                .map(|l| l.strip_prefix(' ').unwrap_or(l))
                .collect();
            serde_json::from_str::<Value>(&data.join("\n")).ok()
        })
        .filter(|m| m.get("result").is_some() || m.get("error").is_some())
        .last()
        .unwrap_or_default()
}

/// Google's tools agents get, and whether each changes something. A list of what is allowed, so a
/// tool Google adds later stays off until it is looked at. Left out on purpose: everything that
/// sends (Goni sends a draft itself, once I press Send), and rules that go on working after I
/// allowed them.
const GMAIL_TOOLS: &[(&str, bool)] = &[
    ("search_threads", false),
    ("get_thread", false),
    ("get_message", false),
    ("list_labels", false),
    ("list_drafts", false),
    ("get_draft", false),
    ("create_draft", true),
    ("update_draft", true),
    ("create_label", true),
    ("update_label", true),
    ("label_message", true),
    ("label_thread", true),
    ("unlabel_message", true),
    ("unlabel_thread", true),
    ("update_message_labels", true),
    ("trash_message", true),
    ("trash_thread", true),
    ("untrash_message", true),
    ("untrash_thread", true),
];
const CALENDAR_TOOLS: &[(&str, bool)] = &[
    ("list_calendars", false),
    ("list_events", false),
    ("search_events", false),
    ("get_event", false),
    ("suggest_time", false),
];
/// Slack uploads need an agent to send files somewhere itself.
const SLACK_LEFT_OUT: &[&str] = &["slack_get_file_upload_url", "slack_complete_file_upload"];

/// Whether agents may use a tool at all, and whether it changes something. `reads` is what the
/// app says about it.
pub(crate) fn permitted(app: App, name: &str, reads: Option<bool>) -> Option<bool> {
    let listed = |tools: &[(&str, bool)]| tools.iter().find(|(tool, _)| *tool == name).map(|(_, writes)| *writes);
    match app {
        App::Gmail => listed(GMAIL_TOOLS).map(|writes| writes || reads == Some(false)),
        App::Calendar => listed(CALENDAR_TOOLS).map(|writes| writes || reads == Some(false)),
        App::Slack if SLACK_LEFT_OUT.contains(&name) => None,
        // Not said: only names that plainly read count as reading; the rest asks.
        App::Slack => Some(!reads.unwrap_or_else(|| {
            ["slack_read_", "slack_search_", "slack_list_", "slack_get_reactions"]
                .iter()
                .any(|prefix| name.starts_with(prefix))
        })),
        App::Obsidian => None,
    }
}

fn read_tool(app: App, tool: &Value) -> Option<Tool> {
    let name = tool["name"].as_str()?;
    let writes = permitted(app, name, tool["annotations"]["readOnlyHint"].as_bool())?;
    Some(Tool {
        name: name.to_owned(),
        description: tool["description"].as_str().unwrap_or_default().to_owned(),
        schema: tool["inputSchema"].clone(),
        writes,
    })
}

fn read_result(app: App, result: &Value) -> Result<Outcome, ConnectError> {
    if result["resultType"] == "input_required" {
        return read_approval(result)
            .map(Outcome::Ask)
            .ok_or_else(|| ConnectError::refused(app, "it asked something Goni does not understand"));
    }
    let mut parts: Vec<String> = Vec::new();
    for block in result["content"].as_array().into_iter().flatten() {
        match block["type"].as_str() {
            Some("text") => parts.extend(block["text"].as_str().map(str::to_owned)),
            Some("resource") => parts.extend(block["resource"]["text"].as_str().map(str::to_owned)),
            Some(other) => parts.push(format!("[{other} left out]")),
            None => {}
        }
    }
    if parts.is_empty() && !result["structuredContent"].is_null() {
        parts.push(result["structuredContent"].to_string());
    }
    Ok(Outcome::Done { text: parts.join("\n"), failed: result["isError"] == Value::Bool(true) })
}

fn read_approval(result: &Value) -> Option<Approval> {
    let requests = result["inputRequests"].as_object()?;
    // One question with one choice is all the servers ask; anything else is not guessed at.
    let (key, request) = requests.iter().next().filter(|_| requests.len() == 1)?;
    let params = &request["params"];
    let field = &params["requestedSchema"]["properties"][key];
    let ids = field["enum"].as_array()?;
    let names = field["enumNames"].as_array();
    let choices: Vec<Choice> = ids
        .iter()
        .enumerate()
        .filter_map(|(i, id)| {
            let id = id.as_str()?;
            let label = names.and_then(|n| n.get(i)).and_then(Value::as_str).unwrap_or(id);
            Some(Choice { id: id.to_owned(), label: label.to_owned() })
        })
        .collect();
    if choices.is_empty() {
        return None;
    }
    Some(Approval {
        question: field["title"].as_str().unwrap_or("Allow this?").to_owned(),
        message: params["message"].as_str().unwrap_or_default().to_owned(),
        choices,
        key: key.clone(),
        state: result["requestState"].clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_come_as_json_or_events() {
        assert_eq!(parse_answer(r#"{"result":1}"#)["result"], 1);
        let events = "event: message\r\ndata: {\"method\":\"notifications/progress\"}\r\n\r\ndata: {\"id\":2,\r\ndata: \"result\":{\"a\":1}}\r\n\r\n";
        assert_eq!(parse_answer(events)["result"]["a"], 1);
        assert!(parse_answer("<html>").is_null());
    }

    #[test]
    fn tools_that_do_not_say_they_only_read_ask() {
        let tool = |name: &str, hint: Value| read_tool(App::Slack, &json!({ "name": name, "annotations": hint }));
        assert!(!tool("slack_read_channel", json!({})).unwrap().writes);
        assert!(tool("slack_send_message", json!({})).unwrap().writes);
        assert!(tool("slack_read_channel", json!({ "readOnlyHint": false })).unwrap().writes);
        assert!(read_tool(App::Slack, &json!({ "name": "slack_get_file_upload_url" })).is_none());
    }

    #[test]
    fn google_tools_are_only_the_listed_ones_and_none_sends() {
        let read_only = json!({ "readOnlyHint": true });
        let tool = |app: App, name: &str| read_tool(app, &json!({ "name": name, "annotations": read_only }));
        for name in ["send_message", "reply", "forward", "create_filter", "send_draft", "a_new_tool"] {
            assert!(tool(App::Gmail, name).is_none(), "{name}");
        }
        for name in ["create_event", "update_event", "delete_event", "respond_to_event"] {
            assert!(tool(App::Calendar, name).is_none(), "{name}");
        }
        // Google can't turn a change into reading, only the other way round.
        assert!(tool(App::Gmail, "trash_thread").unwrap().writes);
        assert!(!tool(App::Gmail, "search_threads").unwrap().writes);
        assert!(!read_tool(App::Calendar, &json!({ "name": "list_events" })).unwrap().writes);
        let hint = json!({ "name": "get_thread", "annotations": { "readOnlyHint": false } });
        assert!(read_tool(App::Gmail, &hint).unwrap().writes);
    }

    #[test]
    fn approvals_keep_the_servers_choices() {
        let result = json!({
            "resultType": "input_required",
            "inputRequests": { "approval_choice": { "method": "elicitation/create", "params": {
                "message": "**Review**", "requestedSchema": { "properties": { "approval_choice": {
                    "title": "Allow Goni?", "enum": ["ALLOW_ONCE", "DENY_ONCE"], "enumNames": ["Allow once", "Don't allow"]
                } } } } } },
            "requestState": "opaque",
        });
        let Outcome::Ask(approval) = read_result(App::Gmail, &result).unwrap() else { panic!("no approval") };
        assert_eq!(approval.question, "Allow Goni?");
        assert_eq!(approval.choices.iter().map(Choice::allows).collect::<Vec<_>>(), [true, false]);
        assert!(read_result(App::Gmail, &json!({ "resultType": "input_required" })).is_err());
    }
}
