//! The pool against a fake ACP agent (tests/fake_agent.py).

use std::path::PathBuf;
use std::time::Duration;

use goni_agents::acp::ProcessSpec;
use goni_agents::pool::{
    AgentPool, AgentSpec, McpServer, Outcome, PoolError, PromptOptions, PromptPart, RunEvent, list_models,
};
use goni_core::{Provider, StepStatus};
use tokio::sync::mpsc;

fn spec(agent_id: &str, system_prompt: &str) -> AgentSpec {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests");
    AgentSpec {
        agent_id: agent_id.into(),
        provider: Provider::Claude,
        process: ProcessSpec {
            program: "python3".into(),
            args: vec![dir.join("fake_agent.py").to_string_lossy().into_owned()],
            env: vec![("PATH".into(), std::env::var_os("PATH").unwrap_or_default())],
            cwd: dir.clone(),
            api_key: None,
        },
        cwd: dir,
        system_prompt: system_prompt.into(),
        model: None,
        effort: None,
        tools: Default::default(),
    }
}

fn text_of(events: &[RunEvent]) -> String {
    events.iter().filter_map(|e| if let RunEvent::Text(t) = e { Some(t.as_str()) } else { None }).collect()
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
async fn tools_that_are_off_are_refused_without_asking() {
    let pool = AgentPool::new();
    let (tx, rx) = mpsc::unbounded_channel();
    let mut no_commands = spec("a1", "");
    no_commands.tools.run_commands = false;
    let outcome = pool.prompt(&no_commands, "r1", "permission please".into(), tx).await.unwrap();
    assert_eq!(outcome, Outcome::Completed);
    let events = drain(rx).await;
    assert!(!events.iter().any(|e| matches!(e, RunEvent::Permission { .. })), "no card for a tool that is off");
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
async fn agents_on_different_accounts_run_in_parallel() {
    let pool = std::sync::Arc::new(AgentPool::new());
    let (slow_tx, mut slow_rx) = mpsc::unbounded_channel();
    let mut work = spec("work", "");
    work.process.env.push(("CLAUDE_CONFIG_DIR".into(), "/tmp/goni-test-work".into()));
    let slow = {
        let pool = std::sync::Arc::clone(&pool);
        let work = work.clone();
        tokio::spawn(async move { pool.prompt(&work, "r1", "slow".into(), slow_tx).await })
    };
    assert_eq!(slow_rx.recv().await, Some(RunEvent::Text("working".into())));

    // While "work" is mid-turn, another agent on another account answers in full,
    // and so does "work" itself in a second room.
    let mut home = spec("home", "");
    home.process.env.push(("CLAUDE_CONFIG_DIR".into(), "/tmp/goni-test-home".into()));
    for (agent, room) in [(&home, "r1"), (&work, "r2")] {
        let (tx, rx) = mpsc::unbounded_channel();
        let outcome = tokio::time::timeout(Duration::from_secs(10), pool.prompt(agent, room, "hello".into(), tx))
            .await
            .unwrap_or_else(|_| panic!("{} in {room} was blocked by the slow turn", agent.agent_id))
            .unwrap();
        assert_eq!(outcome, Outcome::Completed);
        assert_eq!(text_of(&drain(rx).await), "Hello");
    }

    pool.cancel("work", "r1").await;
    assert_eq!(slow.await.unwrap().unwrap(), Outcome::Cancelled);
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn new_sessions_get_the_mcp_servers() {
    let pool = AgentPool::new();
    let room = McpServer { name: "goni".into(), command: "/bin/true".into(), args: vec![], env: vec![] };
    let ask = |room_id: &'static str, servers: Vec<McpServer>| {
        let pool = &pool;
        async move {
            let (tx, rx) = mpsc::unbounded_channel();
            pool.prompt_with(
                &spec("a1", ""),
                room_id,
                vec![goni_agents::pool::PromptPart::Text("mcp?".into())],
                tx,
                PromptOptions { mcp_servers: &servers, ..Default::default() },
            )
            .await
            .unwrap();
            text_of(&drain(rx).await)
        }
    };
    assert_eq!(ask("r1", vec![room.clone()]).await, "goni");
    // The session keeps the servers it was created with.
    assert_eq!(ask("r1", vec![]).await, "goni");
    assert_eq!(ask("r2", vec![]).await, "none");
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

#[tokio::test(flavor = "multi_thread")]
async fn sessions_switch_to_the_agents_model() {
    let pool = AgentPool::new();
    let (tx, rx) = mpsc::unbounded_channel();
    pool.prompt(&spec("a1", ""), "r1", "model?".into(), tx).await.unwrap();
    assert_eq!(text_of(&drain(rx).await), "default");

    // A new model is a new spec: the agent restarts and its sessions use the model.
    let mut fast = spec("a1", "");
    fast.model = Some("fast".into());
    let (tx, rx) = mpsc::unbounded_channel();
    pool.prompt(&fast, "r1", "model?".into(), tx).await.unwrap();
    assert_eq!(text_of(&drain(rx).await), "fast");

    let mut unknown = spec("a1", "");
    unknown.model = Some("huge".into());
    let (tx, _rx) = mpsc::unbounded_channel();
    let err = pool.prompt(&unknown, "r1", "model?".into(), tx).await.unwrap_err();
    assert!(matches!(err, PoolError::Model { .. }), "{err:?}");
    assert!(err.to_string().contains("Unknown model huge"), "{err}");
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn lists_an_accounts_models() {
    let spec = spec("probe", "");
    let models = list_models(&spec.process, Provider::Claude, &spec.cwd).await.unwrap();
    let ids = |list: &[goni_core::ModelChoice]| list.iter().map(|m| m.id.clone()).collect::<Vec<_>>();
    assert_eq!(ids(&models.models), ["default", "fast"]);
    assert_eq!(models.models[1].name, "Fast");
    // The adapter's effort levels, without its "default" row.
    assert_eq!(ids(&models.efforts), ["low", "high"]);
}

/// What the agent says its session's effort is.
async fn ask(pool: &AgentPool, spec: AgentSpec) -> String {
    ask_at(pool, spec, None).await
}

/// [`ask`], asking for `effort` for this prompt alone.
async fn ask_at(pool: &AgentPool, spec: AgentSpec, effort: Option<&str>) -> String {
    let (tx, rx) = mpsc::unbounded_channel();
    let parts = vec![goni_agents::pool::PromptPart::Text("effort?".into())];
    if let Err(e) = pool.prompt_with(&spec, "r1", parts, tx, PromptOptions { effort, ..Default::default() }).await {
        panic!("prompt failed: {e}");
    }
    text_of(&drain(rx).await)
}

#[tokio::test(flavor = "multi_thread")]
async fn sessions_switch_to_the_agents_effort_when_the_model_offers_it() {
    let pool = AgentPool::new();
    assert_eq!(ask(&pool, spec("a1", "")).await, "default");

    let mut high = spec("a1", "");
    high.effort = Some("high".into());
    assert_eq!(ask(&pool, high.clone()).await, "high");

    // The effort is set after the model, against that model's levels; one it lacks keeps the
    // default instead of failing the reply.
    let mut fast_high = high.clone();
    fast_high.model = Some("fast".into());
    assert_eq!(ask(&pool, fast_high).await, "default");
    let mut fast_low = spec("a1", "");
    fast_low.model = Some("fast".into());
    fast_low.effort = Some("low".into());
    assert_eq!(ask(&pool, fast_low).await, "low");
    pool.shutdown().await;
}

/// The session's number and folder, as the agent says them.
async fn folder_of(pool: &AgentPool, agent: &AgentSpec, cwd: Option<&std::path::Path>) -> String {
    let (tx, rx) = mpsc::unbounded_channel();
    let parts = vec![goni_agents::pool::PromptPart::Text("cwd?".into())];
    if let Err(e) = pool.prompt_with(agent, "r1", parts, tx, PromptOptions { cwd, ..Default::default() }).await {
        panic!("prompt failed: {e}");
    }
    text_of(&drain(rx).await)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_room_folder_gives_the_session_that_folder() {
    let pool = AgentPool::new();
    let agent = spec("a1", "");
    let room_dir = std::env::temp_dir().join("goni-room-folder");
    let own = agent.cwd.display().to_string();
    let here = room_dir.display().to_string();
    assert_eq!(folder_of(&pool, &agent, None).await, format!("s1 {own}"));
    // Another folder is another session; the same folder keeps it.
    assert_eq!(folder_of(&pool, &agent, Some(&room_dir)).await, format!("s2 {here}"));
    assert_eq!(folder_of(&pool, &agent, Some(&room_dir)).await, format!("s2 {here}"));
    assert_eq!(folder_of(&pool, &agent, None).await, format!("s3 {own}"));
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_prompt_can_ask_for_its_own_effort_and_the_next_goes_back() {
    let pool = AgentPool::new();
    let mut agent = spec("a1", "");
    // The same session throughout: one prompt's effort, then the agent's own again.
    assert_eq!(ask_at(&pool, agent.clone(), Some("high")).await, "high");
    assert_eq!(ask(&pool, agent.clone()).await, "default");
    agent.effort = Some("low".into());
    let pool2 = AgentPool::new();
    assert_eq!(ask_at(&pool2, agent.clone(), Some("high")).await, "high");
    assert_eq!(ask(&pool2, agent.clone()).await, "low");
    // A level the model lacks falls back to the agent's.
    assert_eq!(ask_at(&pool2, agent.clone(), Some("ultra")).await, "low");
    pool.shutdown().await;
    pool2.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn reports_each_replys_usage_and_the_accounts_limits() {
    use goni_agents::usage::{LimitWindow, ReplyUsage};
    let pool = AgentPool::new();
    let spec = spec("a1", "");
    for _ in 0..2 {
        let (tx, rx) = mpsc::unbounded_channel();
        pool.prompt(&spec, "room-1", "usage please".into(), tx).await.unwrap();
        let events = drain(rx).await;
        assert_eq!(text_of(&events), "counted");
        assert!(events.contains(&RunEvent::Limits(vec![LimitWindow {
            window: "five_hour".into(),
            status: Some("allowed".into()),
            used_percent: Some(40.0),
            resets_at: Some(1_765_465_200_000),
        }])));
        // Usage comes last, and the cost is this reply's alone (the session's total grows by 0.25).
        assert_eq!(
            events.last(),
            Some(&RunEvent::Usage(ReplyUsage {
                input_tokens: 100,
                output_tokens: 50,
                cached_read_tokens: 2000,
                cached_write_tokens: 0,
                reasoning_tokens: 0,
                total_tokens: 2150,
                cost_usd: Some(0.25),
                charge_usd: None,
            }))
        );
    }
    // A reply that reports nothing sends no usage.
    let (tx, rx) = mpsc::unbounded_channel();
    pool.prompt(&spec, "room-1", "hello".into(), tx).await.unwrap();
    assert!(!drain(rx).await.iter().any(|e| matches!(e, RunEvent::Usage(_) | RunEvent::Limits(_))));
    pool.shutdown().await;
}

const GEMINI_KEY: &str = "AIzaSyFakeKeyForTests-0123456789abcdef";

fn gemini_spec(agent_id: &str, key: &str) -> AgentSpec {
    let mut spec = spec(agent_id, "Be kind.");
    spec.provider = Provider::Gemini;
    spec.process.env.push(("FAKE_REQUIRES_AUTH".into(), "1".into()));
    spec.process.env.push(("FAKE_MODEL_LIST".into(), "1".into()));
    spec.process.api_key = goni_agents::gemini::ApiKey::parse(key).ok();
    spec
}

async fn ask_in(pool: &AgentPool, spec: &AgentSpec, room: &str, text: &str) -> Result<String, PoolError> {
    let (tx, rx) = mpsc::unbounded_channel();
    pool.prompt(spec, room, text.into(), tx).await?;
    Ok(text_of(&drain(rx).await))
}

#[tokio::test(flavor = "multi_thread")]
async fn gemini_agents_get_their_key_once_and_instructions_in_each_first_message() {
    let pool = AgentPool::new();
    let agent = gemini_spec("gem", GEMINI_KEY);
    // The key arrives through `authenticate`, never in the environment or arguments; the
    // instructions come first in the room's first message only.
    let first = ask_in(&pool, &agent, "r1", "whoami?").await.unwrap();
    assert_eq!(first, "auth=1 key=cdef parts=2 first=Your instructions fo leaked=False model=default");
    let again = ask_in(&pool, &agent, "r1", "whoami?").await.unwrap();
    assert_eq!(again, "auth=1 key=cdef parts=1 first=whoami? leaked=False model=default");
    let other_room = ask_in(&pool, &agent, "r2", "whoami?").await.unwrap();
    assert_eq!(other_room, "auth=1 key=cdef parts=2 first=Your instructions fo leaked=False model=default");

    // Gemini CLI lists its models the older way, and switches with `session/set_model`.
    let mut fast = gemini_spec("gem-fast", GEMINI_KEY);
    fast.model = Some("fast".into());
    let reply = ask_in(&pool, &fast, "r1", "whoami?").await.unwrap();
    assert!(reply.ends_with("model=fast"), "{reply}");
    let mut unknown = gemini_spec("gem-x", GEMINI_KEY);
    unknown.model = Some("gone".into());
    let error = ask_in(&pool, &unknown, "r1", "whoami?").await.unwrap_err().to_string();
    assert!(error.contains("gone"), "{error}");

    // A refused key is the agent's message, without the key.
    let bad_key = "AIzaBadKeyForTests-0123456789abcdefgh";
    let error = ask_in(&pool, &gemini_spec("gem-bad", bad_key), "r1", "whoami?").await.unwrap_err().to_string();
    assert!(error.contains("API key not valid"), "{error}");
    assert!(!error.contains(bad_key));

    // A reply that sends nothing is given up on (the pool here waits a moment, not two minutes),
    // and the session still answers the next message.
    let quick = AgentPool::new().with_first_output_wait(std::time::Duration::from_millis(300));
    let error = ask_in(&quick, &agent, "r1", "silent").await.unwrap_err();
    assert!(matches!(error, PoolError::NoOutput(_)), "{error}");
    assert!(error.to_string().contains("try again later"), "{error}");
    assert!(ask_in(&quick, &agent, "r1", "hello").await.unwrap().starts_with("Hello"));
    // Output that starts in time is never cut off, however long the turn then runs.
    let (tx, rx) = mpsc::unbounded_channel();
    let slow = {
        let agent = agent.clone();
        let quick = &quick;
        async move { quick.prompt(&agent, "r1", "slow".into(), tx).await }
    };
    let cancel = async {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        quick.cancel(&agent.agent_id, "r1").await;
    };
    let (outcome, ()) = tokio::join!(slow, cancel);
    assert_eq!(outcome.unwrap(), Outcome::Cancelled);
    assert_eq!(text_of(&drain(rx).await), "working");
    quick.shutdown().await;

    // A Gemini reply's usage: cache reads out of the input, thinking in the total, and an estimated
    // charge from Google's prices (1M input of which 400k cached, 100k output, 50k thinking on
    // Flash Lite: 600k × 0.30 + 400k × 0.03 + 150k × 2.50 per 1M = $0.567).
    let (tx, rx) = mpsc::unbounded_channel();
    pool.prompt(&agent, "r1", "bill?".into(), tx).await.unwrap();
    let usage = drain(rx).await.into_iter().find_map(|e| match e {
        RunEvent::Usage(u) => Some(u),
        _ => None,
    });
    let usage = usage.unwrap();
    assert_eq!((usage.input_tokens, usage.cached_read_tokens, usage.total_tokens), (600_000, 400_000, 1_150_000));
    assert!((usage.charge_usd.unwrap() - 0.567).abs() < 1e-9, "{usage:?}");
    assert_eq!(usage.cost_usd, None);

    // Listing models authenticates first too.
    let models = list_models(&agent.process, Provider::Gemini, &agent.cwd).await.unwrap();
    assert_eq!(models.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["default", "fast"]);
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_session_is_told_the_history_once() {
    let pool = AgentPool::new();
    let ask = async |spec: &AgentSpec, text: &str| {
        let (tx, rx) = mpsc::unbounded_channel();
        let options = PromptOptions { history: Some("EARLIER"), ..Default::default() };
        pool.prompt_with(spec, "r1", vec![PromptPart::Text(text.into())], tx, options).await.unwrap();
        text_of(&drain(rx).await)
    };
    let first = spec("a1", "");
    assert_eq!(ask(&first, "heard?").await, "EARLIER | heard?");
    assert_eq!(ask(&first, "heard?").await, "heard?", "the session remembers by itself");
    // Another model restarts the agent, which then knows nothing.
    let other = AgentSpec { model: Some("fast".into()), ..first };
    assert_eq!(ask(&other, "heard?").await, "EARLIER | heard?");
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_forgotten_session_is_deleted_by_the_agent() {
    let pool = AgentPool::new();
    let spec = spec("a1", "");
    let ask = async |room: &str| {
        let (tx, rx) = mpsc::unbounded_channel();
        pool.prompt(&spec, room, "deleted?".into(), tx).await.unwrap();
        text_of(&drain(rx).await)
    };
    assert_eq!(ask("r1/t1").await, "s1 deleted=");
    assert_eq!(ask("r1").await, "s2 deleted=");
    pool.forget_session("a1", "r1/t1").await;
    // Again, or for an agent that never ran: nothing to do.
    pool.forget_session("a1", "r1/t1").await;
    pool.forget_session("a2", "r1").await;
    assert_eq!(ask("r1").await, "s2 deleted=s1", "the other conversation keeps its session");
    assert_eq!(ask("r1/t1").await, "s3 deleted=s1");
    pool.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_longest_idle_sessions_are_closed() {
    let pool = AgentPool::new();
    let spec = spec("a1", "");
    let ask = async |room: &str| {
        let (tx, rx) = mpsc::unbounded_channel();
        pool.prompt(&spec, room, "closed?".into(), tx).await.unwrap();
        text_of(&drain(rx).await)
    };
    for n in 1..=9 {
        ask(&format!("r{n}")).await;
    }
    // r1 is used again, so r2 has been idle longest when a tenth opens.
    assert_eq!(ask("r1").await, "s1 closed=");
    ask("r10").await;
    assert_eq!(ask("r10").await, "s10 closed=s2");
    // A closed one comes back as a new session.
    assert!(ask("r2").await.starts_with("s11 "));
    pool.shutdown().await;
}
