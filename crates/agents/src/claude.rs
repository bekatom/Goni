//! Claude accounts, through the official `claude` CLI and its `CLAUDE_CONFIG_DIR`.

use std::path::PathBuf;

use serde::Deserialize;
use tokio::process::Command;

use crate::account::{AccountConfig, AuthError, AuthStatus, CLI_TIMEOUT, cli_command, stderr_detail};
use crate::env;

const MISSING_CLI: &str =
    "Claude Code is not installed. Install it with: curl -fsSL https://claude.ai/install.sh | bash";

/// What `claude auth status --json` says, keeping only what Goni shows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeStatus {
    #[serde(default)]
    logged_in: bool,
    #[serde(default)]
    auth_method: Option<String>,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    subscription_type: Option<String>,
}

pub fn find_cli() -> Option<PathBuf> {
    env::find_program("claude")
}

fn command(config: &AccountConfig, args: &[&str]) -> Result<Command, AuthError> {
    let cli = find_cli().ok_or(AuthError::MissingCli(MISSING_CLI))?;
    let args: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
    Ok(cli_command(&cli, &args, config))
}

/// `claude auth status --json` for one account.
pub(crate) async fn auth_status(config: &AccountConfig) -> Result<AuthStatus, AuthError> {
    let output = tokio::time::timeout(CLI_TIMEOUT, command(config, &["auth", "status", "--json"])?.output())
        .await
        .map_err(|_| AuthError::Timeout("claude auth status"))??;
    // `auth status` exits non-zero when signed out but still prints JSON.
    let status: ClaudeStatus = serde_json::from_slice(&output.stdout)
        .map_err(|_| AuthError::Failed { command: "claude auth status", detail: stderr_detail(&output) })?;
    Ok(AuthStatus {
        logged_in: status.logged_in,
        email: status.email,
        plan: status.subscription_type,
        method: status.auth_method,
    })
}

/// `claude auth logout` for one account.
pub(crate) async fn logout(config: &AccountConfig) -> Result<(), AuthError> {
    let output = tokio::time::timeout(CLI_TIMEOUT, command(config, &["auth", "logout"])?.output())
        .await
        .map_err(|_| AuthError::Timeout("claude auth logout"))??;
    if output.status.success() {
        Ok(())
    } else {
        Err(AuthError::Failed { command: "claude auth logout", detail: stderr_detail(&output) })
    }
}

/// `claude auth login --claudeai`: signs in with a Claude subscription in the browser.
pub(crate) fn login_command(config: &AccountConfig) -> Result<Command, AuthError> {
    command(config, &["auth", "login", "--claudeai"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_status_and_ignores_extra_fields() {
        let status: ClaudeStatus = serde_json::from_str(
            r#"{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","orgId":"x","email":"a@b.c"}"#,
        )
        .unwrap();
        assert!(status.logged_in);
        assert_eq!(status.subscription_type.as_deref(), Some("max"));
        let signed_out: ClaudeStatus = serde_json::from_str(r#"{"loggedIn":false,"authMethod":"none"}"#).unwrap();
        assert!(!signed_out.logged_in);
    }
}
