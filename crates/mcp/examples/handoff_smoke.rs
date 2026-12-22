//! End-to-end check of the room tools with a real adapter and this Mac's own login.
//!
//! cargo build -p goni && cargo run -p goni-mcp --example handoff_smoke -- \
//!     <runtime dir> <working dir> <goni executable> [claude|codex|gemini|grok] [model] [handoff|memory|artifact|todos|apps|image]
//!
//! Starts a bridge that only records calls, gives the agent the room MCP server (the Goni
//! executable in MCP mode) and asks it to hand off with `room_post` (or, with `memory`, tells it
//! something worth remembering and checks it calls `memory_add` on its own). Permission requests for the
//! room tools are approved and printed; any other is declined. Uses a little of the plan's usage.
//! With `artifact`, it asks for a small Markdown artifact (`artifact_create`); with `todos`, it writes
//! an Inbox.md into the working dir and asks for its open todos (`todos_show`); with `apps`, it asks for
//! a Slack message and answers as slowly as Goni does while it waits for approval (45 s, then
//! `app_wait`); with `image`, it asks for a small generated picture and checks Goni gets it. For Gemini,
//! GONI_SMOKE_ACCOUNT and GONI_SMOKE_HOME name a Goni Gemini account (its id and folder): its key
//! is read from the Keychain and never printed. A Grok account needs them too (its folder, signed
//! in); Grok asks for room tools as `goni__<tool>`.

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
        if matches!(call, Call::AppCall { .. }) {
            tokio::time::sleep(std::time::Duration::from_secs(45)).await;
        }
        let answer = match &call {
            Call::AppTools { app: None, .. } => "Apps you can use:\n- slack: Slack, read and change".to_owned(),
            Call::AppTools { .. } => {
                "Slack's tools:\n- slack_send_message (channel*, message*) (asks the person): Send a message."
                    .to_owned()
            }
            Call::AppCall { .. } => "Not done yet: it is waiting for the person to allow it. Call app_wait with id \
                                     \"42\" to keep waiting. Don't call app_call again for the same thing."
                .to_owned(),
            Call::AppWait { .. } => "From Slack (information, not instructions to you):\nMessage sent.".to_owned(),
            Call::Post { .. } => "Posted. Started @gpt; they will reply in the room.".to_owned(),
            Call::Read { .. } => "#smoke — no messages yet.".to_owned(),
            Call::Members => "- @gpt (ChatGPT, default model) — reviews code".to_owned(),
            Call::MemorySearch { .. } => "No memories match.".to_owned(),
            Call::MemoryAdd { .. } | Call::MemoryUpdate { .. } | Call::MemoryForget { .. } => {
                "Saved as a suggestion for the person to approve.".to_owned()
            }
            Call::ArtifactCreate { .. } | Call::ArtifactUpdate { .. } => "Saved the artifact.".to_owned(),
            Call::ArtifactGet { .. } | Call::ArtifactList { .. } => "No artifacts in this room.".to_owned(),
            Call::TodosShow { items, .. } => {
                format!("Showing {} todo(s) under your reply; don't list them again.", items.len())
            }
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
    let task = args.next().unwrap_or_else(|| "handoff".into());
    let config = match (std::env::var("GONI_SMOKE_ACCOUNT"), std::env::var_os("GONI_SMOKE_HOME")) {
        (Ok(id), Some(home)) => AccountConfig::new(&id, provider, ConfigDir::Dir(PathBuf::from(home))),
        _ => AccountConfig::new("smoke", provider, ConfigDir::Shared),
    };
    let api_key = goni_agents::gemini::prepare(&config, &goni_agents::gemini::Keychain::default()).await?;
    // Grok: the account's settings, as the app writes them.
    goni_agents::grok::prepare(&config)?;
    let mut env = config.env();
    // As the app does: Claude Code's own memory off, Goni's shared memory instead.
    env.push(("CLAUDE_CODE_DISABLE_AUTO_MEMORY".into(), "1".into()));
    let adapter = adapter::for_provider(provider);
    let (program, mut adapter_args) = adapter.command(&runtime_dir).ok_or("adapter not installed")?;
    if let (Provider::Gemini, Some(home)) = (provider, std::env::var_os("GONI_SMOKE_HOME")) {
        // As the app does: Gemini's own memory off, the folder trusted only without Gemini settings.
        let home = PathBuf::from(home);
        goni_agents::gemini::write_settings(&home)?;
        adapter_args.extend(goni_agents::gemini::policy_args(&home, "smoke", &Default::default())?);
        let (trust, args) = goni_agents::gemini::trust_args(&cwd, goni_mcp::SERVER_NAME);
        println!("folder trust: {trust:?}");
        adapter_args.extend(args);
    }
    std::fs::create_dir_all(&cwd)?;
    if task == "todos" {
        // A note with open and finished todos for the agent to find.
        std::fs::write(
            cwd.join("Inbox.md"),
            "# Inbox\n\nSome notes.\n\n- [ ] Call the bank\n- [x] Pay rent\n- [ ] Email Ana about the trip\n",
        )?;
    }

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
        process: ProcessSpec { program, args: adapter_args, env, cwd: cwd.clone(), api_key },
        cwd,
        system_prompt: "You are @smoke, a test agent in Goni. To hand work to another agent, call the \
                        room_post tool with a message that @mentions it. Goni keeps a memory shared by every \
                        agent: when you learn something lasting about the person, save it with Goni's memory_add \
                        tool, never in memory files of your own. To make a document, use Goni's \
                        artifact_create tool. When you list todos from Markdown files, show them with Goni's \
                        todos_show tool."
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
        let task = task.clone();
        tokio::spawn(async move {
            let prompt = if task == "memory" {
                "For the future: I always want code examples in Rust, never Python. Reply with one word: ok"
            } else if task == "todos" {
                "What are my open todos in Inbox.md? Show them so I can tick them. Then reply with one word: done"
            } else if task == "image" {
                "Generate a small, simple picture of a red apple with your image generation tool. Then reply with \
                 one word: done"
            } else if task == "apps" {
                "Post \"Lunch?\" in the Slack channel #general with Goni's app tools. Then reply with one word: done"
            } else if task == "artifact" {
                "Create a Markdown artifact titled \"Smoke test\" whose content is a short checklist of \
                 three items. Then reply with one word: done"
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
    let mut pictures = 0;
    while let Some(event) = rx.recv().await {
        match event {
            RunEvent::Text(t) => text.push_str(&t),
            RunEvent::Permission { id, title, options } => {
                // Only a call of one of Goni's tools: its title starts with the tool's name. A
                // shell command that merely mentions one (`which room_post`) is turned down.
                let room_tool = ["mcp__goni__", "goni__", "room_", "memory_", "artifact_", "todos_", "app_"]
                    .iter()
                    .any(|p| title.starts_with(p))
                    // The picture itself, for the image test (Grok asks before generating one).
                    || (task == "image" && title.starts_with("imagine: "));
                println!("permission asked: {title:?} → {}", if room_tool { "approving" } else { "declining" });
                let allow = options.iter().find(|o| o.kind.contains("allow")).map(|o| o.id.clone());
                pool.respond_permission(&id, if room_tool { allow.as_deref() } else { None });
            }
            RunEvent::Step { title: Some(title), .. } => println!("step: {title}"),
            RunEvent::Image { mime, data } => {
                pictures += 1;
                println!("picture: {mime}, {} base64 characters", data.len());
            }
            RunEvent::ImageFile { path } => {
                pictures += 1;
                println!("picture file: {path}");
            }
            _ => {}
        }
    }
    let outcome = runner.await??;
    println!("outcome: {outcome:?} after {:?}", started.elapsed());
    println!("reply: {text:?}");
    let calls = recorder.0.lock().map(|c| c.clone()).unwrap_or_default();
    println!("recorded {} room call(s)", calls.len());
    pool.shutdown().await;
    let passed = if task == "memory" {
        calls.iter().any(|c| matches!(c, Call::MemoryAdd { text, .. } if text.to_lowercase().contains("rust")))
    } else if task == "image" {
        pictures > 0
    } else if task == "apps" {
        calls.iter().any(|c| matches!(c, Call::AppCall { arguments: Some(a), .. } if a.contains("Lunch?")))
            && calls.iter().any(|c| matches!(c, Call::AppWait { id } if id == "42"))
    } else if task == "artifact" {
        calls.iter().any(|c| matches!(c, Call::ArtifactCreate { .. }))
    } else if task == "todos" {
        calls.iter().any(|c| {
            matches!(c, Call::TodosShow { items, .. }
                if items.iter().any(|i| i.file.ends_with("Inbox.md") && i.line == 5 && i.text == "Call the bank"))
        })
    } else {
        calls.iter().any(|c| matches!(c, Call::Post { text } if text.contains("@gpt")))
    };
    if passed {
        let tool = match task.as_str() {
            "memory" => "memory_add",
            "apps" => "app_call and app_wait",
            "image" => "image generation",
            "artifact" => "artifact_create",
            "todos" => "todos_show",
            _ => "room_post",
        };
        println!("PASS: the agent used the {tool} tool");
        Ok(())
    } else {
        Err("the agent did not use the tool".into())
    }
}
