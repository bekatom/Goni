//! End-to-end check against the real Claude adapter, with this Mac's Claude login.
//!
//! cargo run -p goni-agents --example smoke -- <runtime dir> <working dir>
//!
//! Installs the adapter into <runtime dir> if needed, then asks Claude for a one-word reply.
//! Uses a little of the signed-in plan's usage. Any permission request is declined.

use std::path::PathBuf;
use std::sync::Arc;

use goni_agents::acp::ProcessSpec;
use goni_agents::adapter;
use goni_agents::claude::{self, ConfigDir};
use goni_agents::pool::{AgentPool, AgentSpec, RunEvent};
use tokio::sync::mpsc;

#[tokio::main(flavor = "multi_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let runtime_dir = PathBuf::from(args.next().ok_or("missing runtime dir")?);
    let cwd = PathBuf::from(args.next().ok_or("missing working dir")?);

    let status = claude::auth_status(&ConfigDir::Shared).await?;
    println!("signed in: {} (plan: {:?})", status.logged_in, status.subscription_type);

    if adapter::installed_entry(&runtime_dir).is_none() {
        println!("installing adapter…");
        adapter::install(&runtime_dir, |line| println!("  npm: {line}")).await?;
    }
    let (program, args) = adapter::command(&runtime_dir).ok_or("adapter not runnable")?;
    std::fs::create_dir_all(&cwd)?;
    let spec = AgentSpec {
        agent_id: "smoke".into(),
        process: ProcessSpec { program, args, env: ConfigDir::Shared.env(), cwd: cwd.clone() },
        cwd,
        system_prompt: "You are @smoke, a test agent in Goni. Do not use tools.".into(),
    };

    let pool = Arc::new(AgentPool::new());
    let (tx, mut rx) = mpsc::unbounded_channel();
    let started = std::time::Instant::now();
    let runner = {
        let pool = Arc::clone(&pool);
        tokio::spawn(
            async move { pool.prompt(&spec, "smoke-room", "Reply with exactly one word: pong".into(), tx).await },
        )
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
