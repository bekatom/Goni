//! ChatGPT accounts, through the `codex` CLI that the Codex adapter bundles, with one
//! `CODEX_HOME` per account. `codex login` signs in with ChatGPT in the browser.

use std::path::Path;

use tokio::process::Command;

use crate::account::{AccountConfig, AuthError, AuthStatus, CLI_TIMEOUT, cli_command, stderr_detail};
use crate::adapter;

const MISSING_CLI: &str = "The ChatGPT adapter is not installed. Choose Install on the Accounts page first.";

fn command(config: &AccountConfig, runtime_dir: &Path, args: &[&str]) -> Result<Command, AuthError> {
    let (program, mut full) = adapter::codex_cli(runtime_dir).ok_or(AuthError::MissingCli(MISSING_CLI))?;
    full.extend(args.iter().map(|a| (*a).to_owned()));
    if let crate::account::ConfigDir::Dir(dir) = &config.dir {
        // Codex refuses a CODEX_HOME that does not exist.
        std::fs::create_dir_all(dir)?;
    }
    Ok(cli_command(&program, &full, config))
}

/// `codex login status`: exits 0 and says how when signed in.
pub(crate) async fn auth_status(config: &AccountConfig, runtime_dir: &Path) -> Result<AuthStatus, AuthError> {
    let output = tokio::time::timeout(CLI_TIMEOUT, command(config, runtime_dir, &["login", "status"])?.output())
        .await
        .map_err(|_| AuthError::Timeout("codex login status"))??;
    let text = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    Ok(parse_status(output.status.success(), &text))
}

fn parse_status(success: bool, text: &str) -> AuthStatus {
    let line = text.lines().map(str::trim).find(|l| l.starts_with("Logged in"));
    match line {
        Some(line) if success => AuthStatus {
            logged_in: true,
            email: None,
            plan: None,
            method: line.strip_prefix("Logged in using ").map(|m| m.trim().to_owned()),
        },
        _ => AuthStatus::default(),
    }
}

/// `codex logout` for one account.
pub(crate) async fn logout(config: &AccountConfig, runtime_dir: &Path) -> Result<(), AuthError> {
    let output = tokio::time::timeout(CLI_TIMEOUT, command(config, runtime_dir, &["logout"])?.output())
        .await
        .map_err(|_| AuthError::Timeout("codex logout"))??;
    if output.status.success() {
        Ok(())
    } else {
        Err(AuthError::Failed { command: "codex logout", detail: stderr_detail(&output) })
    }
}

/// `codex login`: signs in with ChatGPT in the browser.
pub(crate) fn login_command(config: &AccountConfig, runtime_dir: &Path) -> Result<Command, AuthError> {
    command(config, runtime_dir, &["login"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_login_status() {
        let status = parse_status(true, "Logged in using ChatGPT\n");
        assert!(status.logged_in);
        assert_eq!(status.method.as_deref(), Some("ChatGPT"));
        assert!(!parse_status(false, "Not logged in\n").logged_in);
        assert!(!parse_status(true, "").logged_in);
    }
}
