//! Provider accounts: where each one's config lives, and signing in and out through the
//! provider's own CLI (`claude` for Claude, the `codex` CLI bundled with the Codex adapter for
//! ChatGPT, `grok` for Grok). The CLIs keep those credentials; Goni never reads or stores them.
//! Gemini accounts use an API key instead, kept in the macOS Keychain (see [`crate::gemini`]).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use goni_core::Provider;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};

use crate::{claude, codex, env, gemini, grok};

/// Where an account's config lives. `Shared` is the CLI's own default (`~/.claude` or
/// `~/.codex`), used by the provider's apps on this Mac; `Dir` is a folder Goni made for the
/// account.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigDir {
    Shared,
    Dir(PathBuf),
}

/// One account as the CLIs and adapters need it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountConfig {
    /// Goni's id for the account; a Gemini account's key is kept under it.
    pub account_id: String,
    pub provider: Provider,
    pub dir: ConfigDir,
}

impl AccountConfig {
    pub fn new(account_id: &str, provider: Provider, dir: ConfigDir) -> Self {
        Self { account_id: account_id.to_owned(), provider, dir }
    }

    /// Environment to give every CLI or adapter process of this account.
    pub fn env(&self) -> Vec<(String, OsString)> {
        let mut vars = vec![("PATH".to_owned(), env::search_path().clone())];
        if let ConfigDir::Dir(dir) = &self.dir {
            let key = match self.provider {
                Provider::Claude => "CLAUDE_CONFIG_DIR",
                Provider::Codex => "CODEX_HOME",
                Provider::Gemini => "GEMINI_CLI_HOME",
                Provider::Grok => "GROK_HOME",
            };
            vars.push((key.to_owned(), dir.clone().into_os_string()));
        }
        if self.provider == Provider::Gemini {
            // Gemini CLI otherwise starts itself again as a child process (for a bigger heap),
            // and that child outlives the agent when Goni stops it.
            vars.push(("GEMINI_CLI_NO_RELAUNCH".to_owned(), "true".into()));
        }
        if self.provider == Provider::Grok {
            vars.extend(grok::ENV.iter().map(|(k, v)| ((*k).to_owned(), (*v).into())));
        }
        vars
    }
}

/// Whether an account is signed in, keeping only what Goni shows.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AuthStatus {
    pub logged_in: bool,
    pub email: Option<String>,
    /// e.g. "max", "pro".
    pub plan: Option<String>,
    /// How it is signed in, when the CLI says, e.g. "ChatGPT".
    pub method: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum AuthError {
    #[error("{0}")]
    MissingCli(&'static str),
    #[error("Gemini accounts sign in with an API key, not in the browser: add one on the account.")]
    UsesApiKey,
    #[error("`{0}` took too long")]
    Timeout(&'static str),
    #[error("`{command}` failed: {detail}")]
    Failed { command: &'static str, detail: String },
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub(crate) const CLI_TIMEOUT: Duration = Duration::from_secs(30);

/// A CLI command with the account's environment.
pub(crate) fn cli_command(program: &Path, args: &[String], config: &AccountConfig) -> Command {
    let mut command = Command::new(program);
    command.args(args).envs(config.env()).stdin(Stdio::null()).kill_on_drop(true);
    command
}

pub(crate) fn stderr_detail(output: &std::process::Output) -> String {
    let text = String::from_utf8_lossy(&output.stderr);
    let text = if text.trim().is_empty() { String::from_utf8_lossy(&output.stdout) } else { text };
    strip_ansi(text.trim()).chars().take(300).collect()
}

/// Is the account signed in? `runtime_dir` holds the Codex adapter and its CLI.
pub async fn auth_status(config: &AccountConfig, runtime_dir: &Path) -> Result<AuthStatus, AuthError> {
    match config.provider {
        Provider::Claude => claude::auth_status(config).await,
        Provider::Codex => codex::auth_status(config, runtime_dir).await,
        Provider::Gemini => gemini::auth_status(config, &gemini::Keychain::default()).await,
        Provider::Grok => grok::auth_status(config, runtime_dir).await,
    }
}

pub async fn logout(config: &AccountConfig, runtime_dir: &Path) -> Result<(), AuthError> {
    match config.provider {
        Provider::Claude => claude::logout(config).await,
        Provider::Codex => codex::logout(config, runtime_dir).await,
        Provider::Gemini => gemini::logout(config, &gemini::Keychain::default()).await,
        Provider::Grok => grok::logout(config, runtime_dir).await,
    }
}

/// Starts the provider's sign-in for the account: in the browser, or for Grok with a code.
pub fn start_login(
    config: &AccountConfig,
    runtime_dir: &Path,
    on_event: impl Fn(LoginEvent) + Send + Sync + 'static,
) -> Result<Arc<LoginSession>, AuthError> {
    let command = match config.provider {
        Provider::Claude => claude::login_command(config)?,
        Provider::Codex => codex::login_command(config, runtime_dir)?,
        Provider::Gemini => return Err(AuthError::UsesApiKey),
        Provider::Grok => grok::login_command(config, runtime_dir)?,
    };
    LoginSession::start(command, on_event)
}

/// A running sign-in (`claude auth login` or `codex login`). The CLI opens the browser itself;
/// if it asks for a code instead, [`LoginSession::send_input`] passes what the user pastes.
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
    /// Starts `command` (a CLI's login command) and reports its output.
    pub fn start(
        mut command: Command,
        on_event: impl Fn(LoginEvent) + Send + Sync + 'static,
    ) -> Result<Arc<Self>, AuthError> {
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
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
    fn each_provider_gets_its_own_config_variable() {
        let claude = AccountConfig::new("a", Provider::Claude, ConfigDir::Dir("/tmp/a".into()));
        assert!(claude.env().iter().any(|(k, v)| k == "CLAUDE_CONFIG_DIR" && v == "/tmp/a"));
        let codex = AccountConfig::new("b", Provider::Codex, ConfigDir::Dir("/tmp/b".into()));
        assert!(codex.env().iter().any(|(k, v)| k == "CODEX_HOME" && v == "/tmp/b"));
        let gemini = AccountConfig::new("c", Provider::Gemini, ConfigDir::Dir("/tmp/c".into()));
        assert!(gemini.env().iter().any(|(k, v)| k == "GEMINI_CLI_HOME" && v == "/tmp/c"));
        assert!(gemini.env().iter().any(|(k, v)| k == "GEMINI_CLI_NO_RELAUNCH" && v == "true"));
        assert!(!codex.env().iter().any(|(k, _)| k == "GEMINI_CLI_NO_RELAUNCH"));
        // A Gemini key never goes into the environment.
        assert!(!gemini.env().iter().any(|(k, _)| k.contains("API_KEY")));
        let shared = AccountConfig::new("d", Provider::Codex, ConfigDir::Shared);
        assert!(!shared.env().iter().any(|(k, _)| k == "CODEX_HOME" || k == "CLAUDE_CONFIG_DIR"));
        let grok = AccountConfig::new("e", Provider::Grok, ConfigDir::Dir("/tmp/e".into()));
        assert!(grok.env().iter().any(|(k, v)| k == "GROK_HOME" && v == "/tmp/e"));
        assert!(grok.env().iter().any(|(k, v)| k == "GROK_TELEMETRY_ENABLED" && v == "false"));
        assert!(!codex.env().iter().any(|(k, _)| k.starts_with("GROK_")));
    }

    #[test]
    fn gemini_accounts_have_no_browser_sign_in() {
        let gemini = AccountConfig::new("c", Provider::Gemini, ConfigDir::Dir("/tmp/c".into()));
        let started = start_login(&gemini, std::path::Path::new("/tmp"), |_| {});
        assert!(matches!(started, Err(AuthError::UsesApiKey)));
    }
}
