//! Claude accounts, through the official `claude` CLI. Each account is a config directory
//! passed as `CLAUDE_CONFIG_DIR`; the CLI keeps the credentials, Goni never sees them.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};

use crate::env;

/// Where an account's config lives. `Shared` is the CLI's own default (`~/.claude`), used by the
/// Claude apps on this Mac; `Dir` is a folder Goni made for the account.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigDir {
    Shared,
    Dir(PathBuf),
}

impl ConfigDir {
    /// Environment to give every `claude` or adapter process of this account.
    pub fn env(&self) -> Vec<(String, std::ffi::OsString)> {
        let mut vars = vec![("PATH".to_owned(), env::search_path().clone())];
        if let Self::Dir(dir) = self {
            vars.push(("CLAUDE_CONFIG_DIR".to_owned(), dir.clone().into_os_string()));
        }
        vars
    }
}

/// What `claude auth status --json` says, keeping only what Goni shows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    #[serde(default)]
    pub logged_in: bool,
    #[serde(default)]
    pub auth_method: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub subscription_type: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum ClaudeError {
    #[error("Claude Code is not installed. Install it with: curl -fsSL https://claude.ai/install.sh | bash")]
    MissingCli,
    #[error("`claude {0}` took too long")]
    Timeout(&'static str),
    #[error("`claude {command}` failed: {detail}")]
    Failed { command: &'static str, detail: String },
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub fn find_cli() -> Option<PathBuf> {
    env::find_program("claude")
}

fn command(cli: &Path, config: &ConfigDir) -> Command {
    let mut command = Command::new(cli);
    command.envs(config.env()).stdin(Stdio::null()).kill_on_drop(true);
    command
}

/// `claude auth status --json` for one account.
pub async fn auth_status(config: &ConfigDir) -> Result<AuthStatus, ClaudeError> {
    let cli = find_cli().ok_or(ClaudeError::MissingCli)?;
    let output = tokio::time::timeout(
        Duration::from_secs(20),
        command(&cli, config).args(["auth", "status", "--json"]).output(),
    )
    .await
    .map_err(|_| ClaudeError::Timeout("auth status"))??;
    // `auth status` exits non-zero when signed out but still prints JSON.
    serde_json::from_slice(&output.stdout).map_err(|_| ClaudeError::Failed {
        command: "auth status",
        detail: String::from_utf8_lossy(&output.stderr).trim().chars().take(300).collect(),
    })
}

/// `claude auth logout` for one account.
pub async fn logout(config: &ConfigDir) -> Result<(), ClaudeError> {
    let cli = find_cli().ok_or(ClaudeError::MissingCli)?;
    let output = tokio::time::timeout(Duration::from_secs(30), command(&cli, config).args(["auth", "logout"]).output())
        .await
        .map_err(|_| ClaudeError::Timeout("auth logout"))??;
    if output.status.success() {
        Ok(())
    } else {
        Err(ClaudeError::Failed {
            command: "auth logout",
            detail: String::from_utf8_lossy(&output.stderr).trim().chars().take(300).collect(),
        })
    }
}

/// A running `claude auth login`. The CLI opens the browser itself; if it asks for a code
/// instead, [`LoginSession::send_input`] passes what the user pastes.
pub struct LoginSession {
    stdin: tokio::sync::Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
}

/// Output of a login, line by line, without terminal colour codes.
pub enum LoginEvent {
    Line(String),
    /// The CLI exited; `success` is its exit status.
    Exited {
        success: bool,
    },
}

impl LoginSession {
    pub fn start(
        config: &ConfigDir,
        on_event: impl Fn(LoginEvent) + Send + Sync + 'static,
    ) -> Result<Arc<Self>, ClaudeError> {
        let cli = find_cli().ok_or(ClaudeError::MissingCli)?;
        let mut child = command(&cli, config)
            .args(["auth", "login", "--claudeai"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let session = Arc::new(Self { stdin: tokio::sync::Mutex::new(stdin), child: Mutex::new(Some(child)) });

        let on_event = Arc::new(on_event);
        let readers: Vec<_> = [
            stdout.map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>),
            stderr.map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>),
        ]
        .into_iter()
        .flatten()
        .map(|stream| {
            let on_event = Arc::clone(&on_event);
            tokio::spawn(async move {
                let mut lines = BufReader::new(stream).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let clean = strip_ansi(&line);
                    if !clean.trim().is_empty() {
                        on_event(LoginEvent::Line(clean));
                    }
                }
            })
        })
        .collect();

        let watcher = Arc::clone(&session);
        tokio::spawn(async move {
            for reader in readers {
                let _ = reader.await;
            }
            let status = loop {
                let polled = watcher.child.lock().ok().and_then(|mut c| c.as_mut().map(Child::try_wait));
                match polled {
                    Some(Ok(Some(status))) => break status.success(),
                    Some(Ok(None)) => tokio::time::sleep(Duration::from_millis(100)).await,
                    _ => break false,
                }
            };
            on_event(LoginEvent::Exited { success: status });
        });
        Ok(session)
    }

    /// Writes one line (e.g. a pasted code) to the CLI.
    pub async fn send_input(&self, text: &str) -> std::io::Result<()> {
        let mut guard = self.stdin.lock().await;
        let stdin = guard.as_mut().ok_or_else(|| std::io::Error::other("login has finished"))?;
        stdin.write_all(text.trim().as_bytes()).await?;
        stdin.write_all(b"\n").await?;
        stdin.flush().await
    }

    pub fn cancel(&self) {
        if let Ok(mut child) = self.child.lock()
            && let Some(child) = child.as_mut()
        {
            let _ = child.start_kill();
        }
    }
}

/// Drops terminal escape sequences (colours, cursor moves, hyperlinks) from a line.
pub fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            if c != '\r' {
                out.push(c);
            }
            continue;
        }
        match chars.next() {
            // CSI: ESC [ ... final byte in @..~
            Some('[') => {
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            // OSC: ESC ] ... BEL or ESC \
            Some(']') => {
                while let Some(c) = chars.next() {
                    if c == '\u{7}' || (c == '\u{1b}' && chars.peek() == Some(&'\\')) {
                        if c == '\u{1b}' {
                            chars.next();
                        }
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_colours_and_links() {
        assert_eq!(strip_ansi("\u{1b}[1;32mDone\u{1b}[0m\r"), "Done");
        assert_eq!(
            strip_ansi("Open \u{1b}]8;;https://claude.ai/x\u{1b}\\https://claude.ai/x\u{1b}]8;;\u{1b}\\ now"),
            "Open https://claude.ai/x now"
        );
    }

    #[test]
    fn parses_status_and_ignores_extra_fields() {
        let status: AuthStatus = serde_json::from_str(
            r#"{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","orgId":"x","email":"a@b.c"}"#,
        )
        .unwrap();
        assert!(status.logged_in);
        assert_eq!(status.subscription_type.as_deref(), Some("max"));
        let signed_out: AuthStatus = serde_json::from_str(r#"{"loggedIn":false,"authMethod":"none"}"#).unwrap();
        assert!(!signed_out.logged_in);
    }

    #[test]
    fn shared_config_sets_no_config_dir() {
        assert!(!ConfigDir::Shared.env().iter().any(|(k, _)| k == "CLAUDE_CONFIG_DIR"));
        let dir = ConfigDir::Dir("/tmp/a".into());
        assert!(dir.env().iter().any(|(k, v)| k == "CLAUDE_CONFIG_DIR" && v == "/tmp/a"));
    }
}
