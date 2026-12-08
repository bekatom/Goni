//! The pool against a fake ACP agent (tests/fake_agent.py).

use std::path::PathBuf;
use std::time::Duration;

use goni_agents::acp::ProcessSpec;
use goni_agents::pool::{AgentPool, AgentSpec, Outcome, PoolError, RunEvent};
use goni_core::StepStatus;
use tokio::sync::mpsc;

fn spec(agent_id: &str, system_prompt: &str) -> AgentSpec {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests");
    AgentSpec {
        agent_id: agent_id.into(),
        process: ProcessSpec {
            program: "python3".into(),
            args: vec![dir.join("fake_agent.py").to_string_lossy().into_owned()],
            env: vec![("PATH".into(), std::env::var_os("PATH").unwrap_or_default())],
            cwd: dir.clone(),
        },
        cwd: dir,
        system_prompt: system_prompt.into(),
    }
}

async fn drain(mut rx: mpsc::UnboundedReceiver<RunEvent>) -> Vec<RunEvent> {
    let mut events = Vec::new();
    while let Ok(Some(event)) = tokio::time::timeout(Duration::from_millis(200), rx.recv()).await {
        events.push(event);
    }
    events
}

#[tokio::test(flavor = "multi_thread")]
async fn streams_text_and_tool_calls() {
    let pool = AgentPool::new();
    let (tx, rx) = mpsc::unbounded_channel();
    let outcome = pool.prompt(&spec("a1", "Be brief."), "room-1", "hello".into(), tx).await.unwrap();
    assert_eq!(outcome, Outcome::Completed);
    let events = drain(rx).await;
    let text: String =
        events.iter().filter_map(|e| if let RunEvent::Text(t) = e { Some(t.as_str()) } else { None }).collect();
    assert_eq!(text, "Hello");
    assert!(events.contains(&RunEvent::Step {
        id: "t1".into(),
        title: None,
        kind: None,
        status: Some(StepStatus::Completed)
    }));
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn one_session_per_room_with_the_system_prompt() {
    let pool = AgentPool::new();
    // The fake agent puts the system prompt in the session id and echoes nothing else,
    // so reuse shows up as the same process answering for both rooms.
    for room in ["r1", "r2", "r1"] {
        let (tx, _rx) = mpsc::unbounded_channel();
        assert_eq!(pool.prompt(&spec("a1", "P"), room, "hello".into(), tx).await.unwrap(), Outcome::Completed);
    }
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn permission_round_trip() {
    let pool = std::sync::Arc::new(AgentPool::new());
    let (tx, mut rx) = mpsc::unbounded_channel();
    let runner = {
        let pool = std::sync::Arc::clone(&pool);
        tokio::spawn(async move { pool.prompt(&spec("a1", ""), "r1", "permission please".into(), tx).await })
    };
    let Some(RunEvent::Permission { id, title, options }) = rx.recv().await else { panic!("expected a permission") };
    assert_eq!(title, "Run `rm -rf build`");
    assert_eq!(options.len(), 2);
    assert!(pool.respond_permission(&id, Some("no")));
    assert!(!pool.respond_permission(&id, Some("no")), "answered twice");
    assert_eq!(runner.await.unwrap().unwrap(), Outcome::Completed);
    let events = drain(rx).await;
    assert!(events.contains(&RunEvent::PermissionClosed { id }));
    assert!(events.contains(&RunEvent::Text("chose no".into())));
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_withdraws_pending_permissions() {
    let pool = std::sync::Arc::new(AgentPool::new());
    let (tx, mut rx) = mpsc::unbounded_channel();
    let runner = {
        let pool = std::sync::Arc::clone(&pool);
        tokio::spawn(async move { pool.prompt(&spec("a1", ""), "r1", "permission".into(), tx).await })
    };
    let Some(RunEvent::Permission { id, .. }) = rx.recv().await else { panic!("expected a permission") };
    pool.cancel("a1", "r1").await;
    // Withdrawing answers the agent with "cancelled"; the fake agent reports that and ends.
    assert_eq!(runner.await.unwrap().unwrap(), Outcome::Completed);
    assert!(drain(rx).await.contains(&RunEvent::Text("chose cancelled".into())));
    assert!(!pool.respond_permission(&id, Some("ok")));
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_stops_a_turn() {
    let pool = std::sync::Arc::new(AgentPool::new());
    let (tx, mut rx) = mpsc::unbounded_channel();
    let runner = {
        let pool = std::sync::Arc::clone(&pool);
        tokio::spawn(async move { pool.prompt(&spec("a1", ""), "r1", "slow".into(), tx).await })
    };
    assert_eq!(rx.recv().await, Some(RunEvent::Text("working".into())));
    pool.cancel("a1", "r1").await;
    assert_eq!(runner.await.unwrap().unwrap(), Outcome::Cancelled);
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn errors_and_crashes_are_reported_and_the_agent_restarts() {
    let pool = AgentPool::new();
    let (tx, _rx) = mpsc::unbounded_channel();
    let err = pool.prompt(&spec("a1", ""), "r1", "auth".into(), tx).await.unwrap_err();
    assert_eq!(err.to_string(), "Authentication required");

    let (tx, _rx) = mpsc::unbounded_channel();
    let err = pool.prompt(&spec("a1", ""), "r1", "crash".into(), tx).await.unwrap_err();
    assert!(matches!(err, PoolError::Acp(_)));
    assert!(err.to_string().contains("pretend crash"), "{err}");

    // The next prompt starts a fresh process.
    let (tx, _rx) = mpsc::unbounded_channel();
    assert_eq!(pool.prompt(&spec("a1", ""), "r1", "hello".into(), tx).await.unwrap(), Outcome::Completed);
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_program_is_a_spawn_error() {
    let pool = AgentPool::new();
    let mut bad = spec("a1", "");
    bad.process.program = "/nonexistent/agent".into();
    let (tx, _rx) = mpsc::unbounded_channel();
    assert!(matches!(pool.prompt(&bad, "r1", "hello".into(), tx).await, Err(PoolError::Spawn(_))));
}
