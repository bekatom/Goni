//! The official Claude ACP adapter (`@agentclientprotocol/claude-agent-acp`), which runs
//! Claude Code behind the Agent Client Protocol. Goni installs a pinned copy into its own data
//! folder with npm, so it never depends on what else is installed globally.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use crate::env;

pub const CLAUDE_ADAPTER_PACKAGE: &str = "@agentclientprotocol/claude-agent-acp";
pub const CLAUDE_ADAPTER_VERSION: &str = "0.115.1";
/// The adapter needs Node 22 or newer.
pub const MIN_NODE_MAJOR: u32 = 22;

#[derive(Debug, thiserror::Error)]
pub enum AdapterError {
    #[error("Node.js {MIN_NODE_MAJOR} or newer is needed to run Claude agents. Install it from https://nodejs.org")]
    MissingNode,
    #[error("Node.js {found} is too old; Claude agents need {MIN_NODE_MAJOR} or newer.")]
    OldNode { found: String },
    #[error("npm could not install the Claude adapter: {0}")]
    Install(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

/// `<runtime_dir>/claude-agent-acp`, where Goni keeps its copy.
pub fn install_dir(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join("claude-agent-acp")
}

/// The adapter's entry script in Goni's copy, if installed.
pub fn installed_entry(runtime_dir: &Path) -> Option<PathBuf> {
    let entry = install_dir(runtime_dir).join("node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js");
    entry.is_file().then_some(entry)
}

/// How to start the adapter: `node <entry>`.
pub fn command(runtime_dir: &Path) -> Option<(PathBuf, Vec<String>)> {
    let entry = installed_entry(runtime_dir)?;
    let node = env::find_program("node")?;
    Some((node, vec![entry.to_string_lossy().into_owned()]))
}

/// `node --version`, checked against [`MIN_NODE_MAJOR`].
pub async fn check_node() -> Result<(), AdapterError> {
    let node = env::find_program("node").ok_or(AdapterError::MissingNode)?;
    let output = Command::new(node).arg("--version").env("PATH", env::search_path()).output().await?;
    let version = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let major = version.trim_start_matches('v').split('.').next().and_then(|m| m.parse::<u32>().ok());
    match major {
        Some(major) if major >= MIN_NODE_MAJOR => Ok(()),
        _ => Err(AdapterError::OldNode { found: version }),
    }
}

/// Installs (or updates to) the pinned adapter version, reporting npm's output line by line.
pub async fn install(runtime_dir: &Path, on_line: impl Fn(String) + Send + Sync + 'static) -> Result<(), AdapterError> {
    check_node().await?;
    let npm = env::find_program("npm").ok_or(AdapterError::MissingNode)?;
    let dir = install_dir(runtime_dir);
    tokio::fs::create_dir_all(&dir).await?;
    // A package.json keeps npm from walking up to an unrelated project.
    let manifest = dir.join("package.json");
    if !manifest.exists() {
        tokio::fs::write(&manifest, "{\"name\":\"goni-runtime\",\"private\":true}\n").await?;
    }
    let mut child = Command::new(npm)
        .args([
            "install",
            "--no-audit",
            "--no-fund",
            "--omit=dev",
            "--save-exact",
            &format!("{CLAUDE_ADAPTER_PACKAGE}@{CLAUDE_ADAPTER_VERSION}"),
        ])
        .current_dir(&dir)
        .env("PATH", env::search_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let on_line = std::sync::Arc::new(on_line);
    let mut tasks = Vec::new();
    let streams: Vec<Box<dyn tokio::io::AsyncRead + Send + Unpin>> = [
        child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>),
        child.stderr.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>),
    ]
    .into_iter()
    .flatten()
    .collect();
    let last_line = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    for stream in streams {
        let on_line = std::sync::Arc::clone(&on_line);
        let last_line = std::sync::Arc::clone(&last_line);
        tasks.push(tokio::spawn(async move {
            let mut lines = BufReader::new(stream).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    if let Ok(mut last) = last_line.lock() {
                        last.clone_from(&line);
                    }
                    on_line(line);
                }
            }
        }));
    }
    let status = child.wait().await?;
    for task in tasks {
        let _ = task.await;
    }
    if status.success() && installed_entry(runtime_dir).is_some() {
        Ok(())
    } else {
        let last = last_line.lock().map(|l| l.clone()).unwrap_or_default();
        Err(AdapterError::Install(if last.is_empty() { format!("npm exited with {status}") } else { last }))
    }
}
