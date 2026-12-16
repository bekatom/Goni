//! End-to-end check against a real adapter, with this Mac's own login (`~/.claude` or `~/.codex`).
//!
//! cargo run -p goni-agents --example smoke -- <runtime dir> <working dir> [claude|codex|gemini|grok] [model]
//!
//! Installs the adapter into <runtime dir> if needed, lists the account's models, then asks for a
//! one-word reply. Uses a little of the signed-in plan's usage. Any permission request is declined.
//!
//! Optional environment: GONI_SMOKE_PROMPT replaces the prompt, GONI_SMOKE_IMAGE attaches a PNG,
//! and GONI_SMOKE_NO_COMMANDS=1 turns the agent's terminal off. For Gemini, GONI_SMOKE_ACCOUNT and
//! GONI_SMOKE_HOME name a Goni Gemini account (its id and folder): its key is read from the Keychain
//! and never printed. Gemini replies are billed per token. A Grok account needs them too (its
//! folder, signed in with `GROK_HOME=<folder> grok login --device-auth`).

use std::path::PathBuf;
use std::sync::Arc;

use goni_agents::account::{self, AccountConfig, ConfigDir};
use goni_agents::acp::ProcessSpec;
use goni_agents::adapter;
use goni_agents::pool::{AgentPool, AgentSpec, PromptPart, RunEvent, list_models};
use goni_core::Provider;
use tokio::sync::mpsc;

#[tokio::main(flavor = "multi_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let runtime_dir = PathBuf::from(args.next().ok_or("missing runtime dir")?);
    let cwd = PathBuf::from(args.next().ok_or("missing working dir")?);
    let provider = Provider::parse(&args.next().unwrap_or_else(|| "claude".into())).ok_or("unknown provider")?;
    let model = args.next();
    let config = match (std::env::var("GONI_SMOKE_ACCOUNT"), std::env::var_os("GONI_SMOKE_HOME")) {
        (Ok(id), Some(home)) => AccountConfig::new(&id, provider, ConfigDir::Dir(PathBuf::from(home))),
        _ => AccountConfig::new("smoke", provider, ConfigDir::Shared),
    };
    let api_key = goni_agents::gemini::prepare(&config, &goni_agents::gemini::Keychain::default()).await?;
    // Grok: the account's settings, as the app writes them.
    goni_agents::grok::prepare(&config)?;
    let adapter = adapter::for_provider(provider);

    if adapter.installed_entry(&runtime_dir).is_none() {
        println!("installing {} adapter…", adapter.name);
        adapter::install(adapter, &runtime_dir, |line| println!("  npm: {line}")).await?;
    }
    let status = account::auth_status(&config, &runtime_dir).await?;
    println!("signed in: {} ({:?}, plan {:?})", status.logged_in, status.method, status.plan);

    let tools = goni_core::AgentTools {
        run_commands: std::env::var_os("GONI_SMOKE_NO_COMMANDS").is_none(),
        ..Default::default()
    };
    let (program, mut args) = adapter.command(&runtime_dir).ok_or("adapter not runnable")?;
    if let (Provider::Gemini, Some(home)) = (provider, std::env::var_os("GONI_SMOKE_HOME")) {
        args.extend(goni_agents::gemini::policy_args(&PathBuf::from(home), "smoke", &tools)?);
    }
    std::fs::create_dir_all(&cwd)?;
    let mut env = config.env();
    if let (Provider::Grok, Some(denied)) = (provider, goni_agents::grok::denied_tools(&tools)) {
        env.push((goni_agents::grok::DENIED_TOOLS_ENV.to_owned(), denied.into()));
    }
    let process = ProcessSpec { program, args, env, cwd: cwd.clone(), api_key };
    let models = list_models(&process, provider, &cwd).await?;
    println!("models: {:?}", models.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>());
    println!("efforts: {:?}", models.efforts.iter().map(|m| m.id.as_str()).collect::<Vec<_>>());
    let spec = AgentSpec {
        agent_id: "smoke".into(),
        provider,
        process,
        cwd,
        system_prompt: if std::env::var_os("GONI_SMOKE_PROMPT").is_some() {
            "You are @smoke, a test agent in Goni.".into()
        } else {
            "You are @smoke, a test agent in Goni. Do not use tools.".into()
        },
        model,
        effort: None,
        tools,
    };

    let pool = Arc::new(AgentPool::new());
    let (tx, mut rx) = mpsc::unbounded_channel();
    let started = std::time::Instant::now();
    let text = std::env::var("GONI_SMOKE_PROMPT").unwrap_or_else(|_| "Reply with exactly one word: pong".into());
    let mut parts = vec![PromptPart::Text(text)];
    if let Ok(image) = std::env::var("GONI_SMOKE_IMAGE") {
        let data = goni_core::base64_encode(&std::fs::read(image)?);
        parts.push(PromptPart::Image { mime: "image/png".into(), data });
    }
    let runner = {
        let pool = Arc::clone(&pool);
        tokio::spawn(async move { pool.prompt_with(&spec, "smoke-room", parts, tx, Default::default()).await })
    };
    let mut text = String::new();
    while let Some(event) = rx.recv().await {
        match event {
            RunEvent::Text(t) => {
                if text.is_empty() {
                    println!("first text after {:?}", started.elapsed());
                }
                text.push_str(&t);
            }
            RunEvent::Permission { id, title, .. } => {
                println!("permission asked ({title}); declining");
                pool.respond_permission(&id, None);
            }
            other => println!("event: {other:?}"),
        }
    }
    let outcome = runner.await??;
    println!("outcome: {outcome:?} after {:?}", started.elapsed());
    println!("reply: {text:?}");
    pool.shutdown().await;
    Ok(())
}
