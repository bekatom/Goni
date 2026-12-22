//! The room tools end to end: an MCP client, the server, the bridge, and a fake app.

use std::sync::{Arc, Mutex};

use goni_mcp::{Bridge, Call, RoomHost, RoomServer, Session};
use rmcp::model::{CallToolRequestParams, ClientConfig};
use rmcp::{ClientHandler, ServiceExt};
use serde_json::json;

#[derive(Default)]
struct FakeApp {
    calls: Mutex<Vec<(Session, Call)>>,
}

impl RoomHost for FakeApp {
    async fn handle(&self, session: Session, call: Call) -> Result<String, String> {
        let answer = match &call {
            Call::Post { text } if text.contains("@nobody") => Err("No agent called @nobody.".to_owned()),
            Call::Post { .. } => Ok("Posted. Started @gpt.".to_owned()),
            Call::Read { limit } => Ok(format!("read {}", limit.unwrap_or(20))),
            Call::Members => Ok("@gpt (ChatGPT)".to_owned()),
            Call::MemorySearch { query, .. } => Ok(format!("found {query}")),
            Call::MemoryAdd { .. } => Ok("Suggested.".to_owned()),
            Call::MemoryUpdate { id, .. } | Call::MemoryForget { id } => Ok(format!("changed {id}")),
            Call::ArtifactCreate { title, kind, .. } => Ok(format!("created {kind} {title}")),
            Call::ArtifactUpdate { id, base_version, .. } => Ok(format!("updated {id} from {base_version}")),
            Call::ArtifactGet { id, .. } => Ok(format!("content of {id}")),
            Call::ArtifactList { .. } => Ok("no artifacts".to_owned()),
            Call::AppTools { app, .. } => Ok(format!("tools of {}", app.as_deref().unwrap_or("all"))),
            Call::AppCall { app, tool, arguments, .. } => {
                Ok(format!("{app}.{tool} {}", arguments.as_deref().unwrap_or("{}")))
            }
            Call::AppWait { id } => Ok(format!("waited for {id}")),
            Call::TodosShow { items, .. } => Ok(format!("showing {} todos", items.len())),
        };
        if let Ok(mut calls) = self.calls.lock() {
            calls.push((session, call));
        }
        answer
    }
}

#[derive(Debug, Clone, Default)]
struct Client;

impl ClientHandler for Client {
    fn get_info(&self) -> ClientConfig {
        ClientConfig::default()
    }
}

async fn tool(
    client: &rmcp::service::RunningService<rmcp::RoleClient, Client>,
    name: &'static str,
    args: serde_json::Value,
) -> (bool, String) {
    let mut params = CallToolRequestParams::new(name);
    if let Some(args) = args.as_object() {
        params = params.with_arguments(args.clone());
    }
    let Ok(result) = client.call_tool(params).await else { panic!("{name} failed at the protocol level") };
    let text = result.content.first().and_then(|c| c.as_text()).map(|t| t.text.clone()).unwrap_or_default();
    (result.is_error != Some(true), text)
}

#[tokio::test(flavor = "multi_thread")]
async fn tools_reach_the_app_as_their_own_session() {
    let app = Arc::new(FakeApp::default());
    let bridge = Bridge::start(Arc::clone(&app)).await.unwrap();
    let token = bridge.token(Session::new("a1", "r1", None));
    assert_eq!(bridge.token(Session::new("a1", "r1", None)), token, "one token per session");
    assert_ne!(bridge.token(Session::new("a1", "r2", None)), token);

    let (client_io, server_io) = tokio::io::duplex(64 * 1024);
    let server = RoomServer::new(bridge.addr().to_string(), token);
    tokio::spawn(async move {
        if let Ok(running) = server.serve(server_io).await {
            let _ = running.waiting().await;
        }
    });
    let client = Client.serve(client_io).await.unwrap();

    let mut names: Vec<String> = client.list_all_tools().await.unwrap().into_iter().map(|t| t.name.into()).collect();
    names.sort();
    assert_eq!(
        names,
        [
            "app_call",
            "app_tools",
            "app_wait",
            "artifact_create",
            "artifact_get",
            "artifact_list",
            "artifact_update",
            "memory_add",
            "memory_forget",
            "memory_search",
            "memory_update",
            "room_members",
            "room_post",
            "room_read",
            "todos_show"
        ]
    );

    assert_eq!(
        tool(&client, "room_post", json!({ "text": "@gpt review" })).await,
        (true, "Posted. Started @gpt.".into())
    );
    assert_eq!(
        tool(&client, "room_post", json!({ "text": "@nobody" })).await,
        (false, "No agent called @nobody.".into())
    );
    assert_eq!(tool(&client, "room_read", json!({ "limit": 5 })).await, (true, "read 5".into()));
    assert_eq!(tool(&client, "room_members", json!({})).await, (true, "@gpt (ChatGPT)".into()));

    assert_eq!(tool(&client, "memory_search", json!({ "query": "deploy" })).await, (true, "found deploy".into()));
    let add = json!({ "text": "Uses pnpm", "scope": "room", "tags": ["goni"] });
    assert_eq!(tool(&client, "memory_add", add).await, (true, "Suggested.".into()));
    assert_eq!(tool(&client, "memory_forget", json!({ "id": "m1" })).await, (true, "changed m1".into()));

    let create = json!({ "title": "Plan", "type": "document", "content": "# Plan" });
    assert_eq!(tool(&client, "artifact_create", create).await, (true, "created document Plan".into()));
    let update = json!({ "id": "x1", "base_version": 2, "content": "# Plan v3" });
    assert_eq!(tool(&client, "artifact_update", update).await, (true, "updated x1 from 2".into()));
    // An update must say which version it starts from.
    assert!(!tool(&client, "artifact_update", json!({ "id": "x1", "content": "x" })).await.0);
    assert_eq!(tool(&client, "artifact_get", json!({ "id": "x1" })).await, (true, "content of x1".into()));
    assert_eq!(tool(&client, "artifact_list", json!({})).await, (true, "no artifacts".into()));
    let todos = json!({ "title": "Today", "items": [{ "file": "Inbox.md", "line": 3, "text": "Call the bank" }] });
    assert_eq!(tool(&client, "todos_show", todos).await, (true, "showing 1 todos".into()));
    // Each item must say where it is.
    assert!(!tool(&client, "todos_show", json!({ "items": [{ "text": "Call the bank" }] })).await.0);

    let calls = app.calls.lock().unwrap().clone();
    assert!(calls.contains(&(
        Session::new("a1", "r1", None),
        Call::TodosShow {
            title: Some("Today".into()),
            items: vec![goni_mcp::TodoArg { file: "Inbox.md".into(), line: 3, text: "Call the bank".into() }],
        }
    )));
    assert!(calls.contains(&(
        Session::new("a1", "r1", None),
        Call::ArtifactCreate {
            title: "Plan".into(),
            description: None,
            kind: "document".into(),
            format: None,
            language: None,
            filename: None,
            content: "# Plan".into()
        }
    )));
    assert!(calls.contains(&(
        Session::new("a1", "r1", None),
        Call::MemoryAdd { text: "Uses pnpm".into(), scope: Some("room".into()), tags: Some(vec!["goni".into()]) }
    )));
    assert!(calls.iter().all(|(s, _)| s == &Session::new("a1", "r1", None)));
    assert_eq!(calls[0].1, Call::Post { text: "@gpt review".into() });
    client.cancel().await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn unknown_and_forgotten_tokens_are_refused() {
    let app = Arc::new(FakeApp::default());
    let bridge = Bridge::start(Arc::clone(&app)).await.unwrap();
    let token = bridge.token(Session::new("a1", "r1", None));
    bridge.forget_agent("a1");

    for token in [token, "made-up".to_owned()] {
        let (client_io, server_io) = tokio::io::duplex(64 * 1024);
        let server = RoomServer::new(bridge.addr().to_string(), token);
        tokio::spawn(async move {
            if let Ok(running) = server.serve(server_io).await {
                let _ = running.waiting().await;
            }
        });
        let client = Client.serve(client_io).await.unwrap();
        let (ok, text) = tool(&client, "room_post", json!({ "text": "hi" })).await;
        assert!(!ok);
        assert!(text.contains("no longer known"), "{text}");
        client.cancel().await.unwrap();
    }
    assert!(app.calls.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_server_explains_a_missing_app() {
    // Nothing listens on this port once the listener is dropped.
    let addr = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    let (client_io, server_io) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move {
        if let Ok(running) = RoomServer::new(addr.to_string(), "t").serve(server_io).await {
            let _ = running.waiting().await;
        }
    });
    let client = Client.serve(client_io).await.unwrap();
    let (ok, text) = tool(&client, "room_members", json!({})).await;
    assert!(!ok);
    assert!(text.contains("not reachable"), "{text}");
    client.cancel().await.unwrap();
}

#[tokio::test]
async fn tool_groups_that_are_off_are_not_offered() {
    let app = Arc::new(FakeApp::default());
    let bridge = Bridge::start(Arc::clone(&app)).await.unwrap();
    let token = bridge.token(Session::new("a1", "r1", None));
    let (client_io, server_io) = tokio::io::duplex(64 * 1024);
    let server = RoomServer::new(bridge.addr().to_string(), token).with_groups(false, true, false).without_apps();
    tokio::spawn(async move {
        if let Ok(running) = server.serve(server_io).await {
            let _ = running.waiting().await;
        }
    });
    let client = Client.serve(client_io).await.unwrap();
    let mut names: Vec<String> = client.list_all_tools().await.unwrap().into_iter().map(|t| t.name.into()).collect();
    names.sort();
    assert_eq!(names, ["memory_add", "memory_forget", "memory_search", "memory_update"]);
    let refused = client
        .call_tool(
            rmcp::model::CallToolRequestParams::new("room_post")
                .with_arguments(json!({ "text": "@gpt hi" }).as_object().cloned().unwrap_or_default()),
        )
        .await;
    assert!(refused.is_err() || refused.is_ok_and(|r| r.is_error == Some(true)));
    assert!(app.calls.lock().unwrap().is_empty());
    client.cancel().await.unwrap();
}

#[tokio::test]
async fn app_calls_reach_the_app_with_their_arguments() {
    let app = Arc::new(FakeApp::default());
    let bridge = Bridge::start(Arc::clone(&app)).await.unwrap();
    let token = bridge.token(Session::new("a1", "r1", None));
    let (client_io, server_io) = tokio::io::duplex(64 * 1024);
    let server = RoomServer::new(bridge.addr().to_string(), token).with_groups(false, false, false);
    tokio::spawn(async move {
        if let Ok(running) = server.serve(server_io).await {
            let _ = running.waiting().await;
        }
    });
    let client = Client.serve(client_io).await.unwrap();
    let mut names: Vec<String> = client.list_all_tools().await.unwrap().into_iter().map(|t| t.name.into()).collect();
    names.sort();
    assert_eq!(names, ["app_call", "app_tools", "app_wait"]);
    assert_eq!(tool(&client, "app_tools", json!({})).await, (true, "tools of all".to_owned()));
    let args = json!({ "app": "gmail", "tool": "search_threads", "arguments": "{\"query\":\"x\"}" });
    assert_eq!(tool(&client, "app_call", args).await, (true, "gmail.search_threads {\"query\":\"x\"}".to_owned()));
    assert_eq!(tool(&client, "app_wait", json!({ "id": "7" })).await, (true, "waited for 7".to_owned()));
    client.cancel().await.unwrap();
}
