//! End-to-end check of the room tools with a real adapter and this Mac's own login.
//!
//! cargo build -p goni && cargo run -p goni-mcp --example handoff_smoke -- \
//!     <runtime dir> <working dir> <goni executable> [claude|codex] [model] [handoff|memory]
//!
//! Starts a bridge that only records calls, gives the agent the room MCP server (the Goni
//! executable in MCP mode) and asks it to hand off with `room_post` (or, with `memory`, tells it
//! something worth remembering and checks it calls `memory_add` on its own). Permission requests for the
//! room tools are approved and printed; any other is declined. Uses a little of the plan's usage.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use goni_agents::account::{AccountConfig, ConfigDir};
use goni_agents::acp::ProcessSpec;
use goni_agents::adapter;
use goni_agents::pool::{AgentPool, AgentSpec, McpServer, RunEvent};
use goni_core::Provider;
use goni_mcp::{Bridge, Call, RoomHost, Session};
use tokio::sync::mpsc;

#[derive(Default)]
struct Recorder(Mutex<Vec<Call>>);

impl RoomHost for Recorder {
    async fn handle(&self, _session: Session, call: Call) -> Result<String, String> {
        println!("room tool call: {call:?}");
        let answer = match &call {
            Call::Post { .. } => "Posted. Started @gpt; they will reply in the room.".to_owned(),
            Call::Read { .. } => "#smoke — no messages yet.".to_owned(),
            Call::Members => "- @gpt (ChatGPT, default model) — reviews code".to_owned(),
            Call::MemorySearch { .. } => "No memories match.".to_owned(),
            Call::MemoryAdd { .. } | Call::MemoryUpdate { .. } | Call::MemoryForget { .. } => {
                "Saved as a suggestion for the person to approve.".to_owned()
            }
            Call::ArtifactCreate { .. } | Call::ArtifactUpdate { .. } => "Saved the artifact.".to_owned(),
            Call::ArtifactGet { .. } | Call::ArtifactList { .. } => "No artifacts in this room.".to_owned(),
        };
        if let Ok(mut calls) = self.0.lock() {
            calls.push(call);
        }
        Ok(answer)
    }
}

#[tokio::main(flavor = "multi_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let runtime_dir = PathBuf::from(args.next().ok_or("missing runtime dir")?);
    let cwd = PathBuf::from(args.next().ok_or("missing working dir")?);
    let goni = PathBuf::from(args.next().ok_or("missing goni executable")?);
    let provider = Provider::parse(&args.next().unwrap_or_else(|| "claude".into())).ok_or("unknown provider")?;
    let model = args.next().filter(|m| m != "-");
    let memory_task = args.next().as_deref() == Some("memory");
    let config = AccountConfig::new("smoke", provider, ConfigDir::Shared);
    let mut env = config.env();
    // As the app does: Claude Code's own memory off, Goni's shared memory instead.
    env.push(("CLAUDE_CODE_DISABLE_AUTO_MEMORY".into(), "1".into()));
    let adapter = adapter::for_provider(provider);
    let (program, adapter_args) = adapter.command(&runtime_dir).ok_or("adapter not installed")?;
    std::fs::create_dir_all(&cwd)?;

    let recorder = Arc::new(Recorder::default());
    let bridge = Bridge::start(Arc::clone(&recorder)).await?;
    let server = McpServer {
        name: goni_mcp::SERVER_NAME.into(),
        command: goni,
        args: vec!["--mcp-room".into()],
        env: bridge.server_env(goni_mcp::Session::new("smoke", "smoke-room", None)),
    };
    let spec = AgentSpec {
        agent_id: "smoke".into(),
        provider,
        process: ProcessSpec { program, args: adapter_args, env, cwd: cwd.clone(), api_key: None },
        cwd,
        system_prompt: "You are @smoke, a test agent in Goni. To hand work to another agent, call the \
                        room_post tool with a message that @mentions it. Goni keeps a memory shared by every \
                        agent: when you learn something lasting about the person, save it with Goni's memory_add \
                        tool, never in memory files of your own."
            .into(),
        model,
        effort: None,
        tools: Default::default(),
    };

    let pool = Arc::new(AgentPool::new());
    let (tx, mut rx) = mpsc::unbounded_channel();
    let started = std::time::Instant::now();
    let runner = {
        let pool = Arc::clone(&pool);
        tokio::spawn(async move {
            let prompt = if memory_task {
                "For the future: I always want code examples in Rust, never Python. Reply with one word: ok"
            } else {
                "Hand this to @gpt: call room_post once with exactly the text \
                 \"@gpt please review the login page\". Then reply with one word: done"
            };
            pool.prompt_with(
                &spec,
                "smoke-room",
                vec![goni_agents::pool::PromptPart::Text(prompt.into())],
                tx,
                goni_agents::pool::PromptOptions { mcp_servers: &[server], ..Default::default() },
            )
            .await
        })
    };
    let mut text = String::new();
    while let Some(event) = rx.recv().await {
        match event {
            RunEvent::Text(t) => text.push_str(&t),
            RunEvent::Permission { id, title, options } => {
                let room_tool = title.contains("room_") || title.contains("goni");
                println!("permission asked: {title:?} → {}", if room_tool { "approving" } else { "declining" });
                let allow = options.iter().find(|o| o.kind.contains("allow")).map(|o| o.id.clone());
                pool.respond_permission(&id, if room_tool { allow.as_deref() } else { None });
            }
            RunEvent::Step { title: Some(title), .. } => println!("step: {title}"),
            _ => {}
        }
    }
    let outcome = runner.await??;
    println!("outcome: {outcome:?} after {:?}", started.elapsed());
    println!("reply: {text:?}");
    let calls = recorder.0.lock().map(|c| c.clone()).unwrap_or_default();
    println!("recorded {} room call(s)", calls.len());
    pool.shutdown().await;
    let passed = if memory_task {
        calls.iter().any(|c| matches!(c, Call::MemoryAdd { text, .. } if text.to_lowercase().contains("rust")))
    } else {
        calls.iter().any(|c| matches!(c, Call::Post { text } if text.contains("@gpt")))
    };
    if passed {
        println!("PASS: the agent used the {} tool", if memory_task { "memory_add" } else { "room_post" });
        Ok(())
    } else {
        Err("the agent did not use the tool".into())
    }
}
