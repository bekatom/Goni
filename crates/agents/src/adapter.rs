//! The official ACP adapters: `@agentclientprotocol/claude-agent-acp` runs Claude Code, and
//! `@agentclientprotocol/codex-acp` runs OpenAI Codex (it bundles the `codex` CLI), and Google's
//! `@google/gemini-cli` speaks ACP itself with `--acp`. Goni installs
//! pinned copies into its own data folder with npm, so it never depends on what else is
//! installed globally.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use goni_core::Provider;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use crate::env;

/// One provider's adapter package.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Adapter {
    /// Shown to me, e.g. "Claude".
    pub name: &'static str,
    pub package: &'static str,
    pub version: &'static str,
    /// Folder under the runtime folder.
    dir: &'static str,
    /// Entry script, relative to that folder.
    entry: &'static str,
    /// Arguments after the entry script.
    args: &'static [&'static str],
}

pub const CLAUDE: Adapter = Adapter {
    name: "Claude",
    package: "@agentclientprotocol/claude-agent-acp",
    version: "0.115.1",
    dir: "claude-agent-acp",
    entry: "node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js",
    args: &[],
};

pub const CODEX: Adapter = Adapter {
    name: "ChatGPT",
    package: "@agentclientprotocol/codex-acp",
    version: "2.13.0",
    dir: "codex-acp",
    entry: "node_modules/@agentclientprotocol/codex-acp/dist/index.js",
    args: &[],
};

pub const GEMINI: Adapter = Adapter {
    name: "Gemini",
    package: "@google/gemini-cli",
    version: "0.73.0",
    dir: "gemini-cli",
    entry: "node_modules/@google/gemini-cli/bundle/gemini.js",
    args: &["--acp"],
};

/// The `codex` CLI that the Codex adapter bundles, relative to its folder.
const CODEX_CLI: &str = "node_modules/@openai/codex/bin/codex.js";

/// The adapters need Node 22 or newer.
pub const MIN_NODE_MAJOR: u32 = 22;

pub fn for_provider(provider: Provider) -> &'static Adapter {
    match provider {
        Provider::Claude => &CLAUDE,
        Provider::Codex => &CODEX,
        Provider::Gemini => &GEMINI,
    }
}

#[derive(Debug, thiserror::Error)]
pub enum AdapterError {
    #[error("Node.js {MIN_NODE_MAJOR} or newer is needed to run agents. Install it from https://nodejs.org")]
    MissingNode,
    #[error("Node.js {found} is too old; agents need {MIN_NODE_MAJOR} or newer.")]
    OldNode { found: String },
    #[error("npm could not install the {name} adapter: {detail}")]
    Install { name: &'static str, detail: String },
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

impl Adapter {
    /// `<runtime_dir>/<adapter folder>`, where Goni keeps its copy.
    pub fn install_dir(&self, runtime_dir: &Path) -> PathBuf {
        runtime_dir.join(self.dir)
    }

    /// The adapter's entry script in Goni's copy, if installed.
    pub fn installed_entry(&self, runtime_dir: &Path) -> Option<PathBuf> {
        let entry = self.install_dir(runtime_dir).join(self.entry);
        entry.is_file().then_some(entry)
    }

    /// How to start the adapter: `node <entry> <args>`.
    pub fn command(&self, runtime_dir: &Path) -> Option<(PathBuf, Vec<String>)> {
        let entry = self.installed_entry(runtime_dir)?;
        let node = env::find_program("node")?;
        let mut args = vec![entry.to_string_lossy().into_owned()];
        args.extend(self.args.iter().map(|a| (*a).to_owned()));
        Some((node, args))
    }
}

/// How to run the `codex` CLI bundled with Goni's Codex adapter: `node <codex.js>`.
pub fn codex_cli(runtime_dir: &Path) -> Option<(PathBuf, Vec<String>)> {
    let script = CODEX.install_dir(runtime_dir).join(CODEX_CLI);
    if !script.is_file() {
        return None;
    }
    let node = env::find_program("node")?;
    Some((node, vec![script.to_string_lossy().into_owned()]))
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
pub async fn install(
    adapter: &Adapter,
    runtime_dir: &Path,
    on_line: impl Fn(String) + Send + Sync + 'static,
) -> Result<(), AdapterError> {
    check_node().await?;
    let npm = env::find_program("npm").ok_or(AdapterError::MissingNode)?;
    let dir = adapter.install_dir(runtime_dir);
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
            &format!("{}@{}", adapter.package, adapter.version),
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
    if status.success() && adapter.installed_entry(runtime_dir).is_some() {
        Ok(())
    } else {
        let last = last_line.lock().map(|l| l.clone()).unwrap_or_default();
        let detail = if last.is_empty() { format!("npm exited with {status}") } else { last };
        Err(AdapterError::Install { name: adapter.name, detail })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gemini_cli_runs_in_acp_mode() {
        let dir = std::env::temp_dir().join(format!("goni-adapter-{}", std::process::id()));
        let entry = GEMINI.install_dir(&dir).join(GEMINI.entry);
        std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
        std::fs::write(&entry, "").unwrap();
        if let Some((_, args)) = GEMINI.command(&dir) {
            assert_eq!(args, [entry.to_string_lossy().into_owned(), "--acp".to_owned()]);
        }
        assert_eq!(for_provider(Provider::Gemini).package, "@google/gemini-cli");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
