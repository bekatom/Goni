//! Grok accounts, through xAI's Grok Build (`grok`), with one `GROK_HOME` per account. The
//! account signs in with a code (`grok login --device-auth`); Grok keeps the sign-in in its folder.
//!
//! Grok also reads the person's Claude Code, Codex and Cursor setup (MCP servers, plugins, skills,
//! hooks, permission rules) and sends product telemetry by default. Goni writes the account's
//! `config.toml` before every start so none of that applies to its agents.

use std::path::Path;

use tokio::process::Command;

use crate::account::{AccountConfig, AuthError, AuthStatus, CLI_TIMEOUT, ConfigDir, cli_command, stderr_detail};
use crate::adapter;

const MISSING_CLI: &str = "The Grok adapter is not installed. Choose Install on the Accounts page first.";

/// The account's `config.toml`, rewritten whole before every start.
pub const CONFIG: &str = r#"# Written by Goni before every start: changes here are replaced.

[marketplace]
default_skills_installs_purged = true

[cli]
# Goni pins Grok's version.
auto_update = false

[features]
telemetry = "off"
campaigns = false

[telemetry]
trace_upload = false

[diagnostics]
error_reporting = false

[experiments]
enabled = false

[managed_mcps]
enabled = false

# Goni's shared memory instead.
[memory]
enabled = false

# Nothing from the person's Claude Code, Codex or Cursor setup.
[claude_compat]
imported = true

[compat.claude]
agents = false
hooks = false
mcps = false
rules = false
skills = false

[compat.codex]
hooks = false
skills = false

[compat.cursor]
agents = false
hooks = false
mcps = false
rules = false
skills = false

# The tools switched off for an agent: Goni names them in GONI_DENIED_TOOLS (a pattern) for that
# agent's process. Grok runs read-only commands and web tools without asking, so turning down its
# permission requests is not enough.
[[hooks.PreToolUse]]
matcher = ".*"

[[hooks.PreToolUse.hooks]]
type = "command"
command = '''input=$(cat); [ -n "$GONI_DENIED_TOOLS" ] || exit 0; printf '%s' "$input" | /usr/bin/grep -Eiq "\"toolName\": ?\"($GONI_DENIED_TOOLS)\"" || exit 0; echo 'This tool is switched off for this agent in Goni.' >&2; exit 2'''
"#;

/// The variable that names an agent's switched-off tools for the hook in [`CONFIG`].
pub const DENIED_TOOLS_ENV: &str = "GONI_DENIED_TOOLS";

/// The pattern of Grok tool names to turn down for an agent; `None` when every tool is on.
/// Edits also ask permission, which Goni turns down by kind; commands and the web may not.
pub fn denied_tools(tools: &goni_core::AgentTools) -> Option<String> {
    let mut names: Vec<&str> = Vec::new();
    if !tools.run_commands {
        names.extend(["run_terminal_command", "bash", "shell"]);
    }
    if !tools.edit_files {
        names.extend(["write", "search_replace", "edit", "multi_edit", "delete_file", "apply_patch"]);
    }
    if !tools.web {
        names.extend([
            "web_search",
            "web_fetch",
            "x_keyword_search",
            "x_semantic_search",
            "x_user_search",
            "x_thread_fetch",
        ]);
    }
    (!names.is_empty()).then(|| names.join("|"))
}

/// Environment for every Grok process, besides `GROK_HOME`.
pub const ENV: [(&str, &str); 3] =
    [("GROK_TELEMETRY_ENABLED", "false"), ("GROK_DISABLE_AUTOUPDATER", "1"), ("DISABLE_ERROR_REPORTING", "1")];

/// Writes the account's `config.toml`.
pub fn write_config(home: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(home)?;
    let path = home.join("config.toml");
    let part = home.join("config.toml.part");
    std::fs::write(&part, CONFIG)?;
    std::fs::rename(part, path)
}

/// Before an agent of the account starts: its settings written. A Grok account always has its own
/// folder: Grok's default one (`~/.grok`) is the person's own.
pub fn prepare(config: &AccountConfig) -> Result<(), String> {
    if config.provider != goni_core::Provider::Grok {
        return Ok(());
    }
    let ConfigDir::Dir(home) = &config.dir else {
        return Err("A Grok account needs its own folder; remove it and add it again.".into());
    };
    write_config(home).map_err(|e| format!("Could not write this Grok account's settings: {e}"))
}

fn command(config: &AccountConfig, runtime_dir: &Path, args: &[&str]) -> Result<Command, AuthError> {
    prepare(config).map_err(|detail| AuthError::Failed { command: "grok", detail })?;
    let program = adapter::GROK.installed_entry(runtime_dir).ok_or(AuthError::MissingCli(MISSING_CLI))?;
    let args: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
    Ok(cli_command(&program, &args, config))
}

/// `grok models` says whether the account is signed in, and with what.
pub(crate) async fn auth_status(config: &AccountConfig, runtime_dir: &Path) -> Result<AuthStatus, AuthError> {
    let output = tokio::time::timeout(CLI_TIMEOUT, command(config, runtime_dir, &["models"])?.output())
        .await
        .map_err(|_| AuthError::Timeout("grok models"))??;
    Ok(parse_status(&String::from_utf8_lossy(&output.stdout)))
}

fn parse_status(text: &str) -> AuthStatus {
    let line = text.lines().map(str::trim).find_map(|l| l.strip_prefix("You are logged in with "));
    match line {
        Some(method) => AuthStatus {
            logged_in: true,
            email: None,
            plan: None,
            method: Some(method.trim_end_matches('.').trim().to_owned()).filter(|m| !m.is_empty()),
        },
        None => AuthStatus::default(),
    }
}

/// `grok logout` for one account.
pub(crate) async fn logout(config: &AccountConfig, runtime_dir: &Path) -> Result<(), AuthError> {
    let output = tokio::time::timeout(CLI_TIMEOUT, command(config, runtime_dir, &["logout"])?.output())
        .await
        .map_err(|_| AuthError::Timeout("grok logout"))??;
    if output.status.success() {
        Ok(())
    } else {
        Err(AuthError::Failed { command: "grok logout", detail: stderr_detail(&output) })
    }
}

/// `grok login --device-auth`: shows a link and a code to confirm on grok.com. (Its browser
/// sign-in waits for a callback on this Mac that didn't arrive when tried.)
pub(crate) fn login_command(config: &AccountConfig, runtime_dir: &Path) -> Result<Command, AuthError> {
    command(config, runtime_dir, &["login", "--device-auth"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_tools_switched_off() {
        assert_eq!(denied_tools(&goni_core::AgentTools::default()), None);
        let no_commands = goni_core::AgentTools { run_commands: false, ..Default::default() };
        let pattern = denied_tools(&no_commands).unwrap();
        assert!(pattern.split('|').any(|n| n == "run_terminal_command"));
        assert!(!pattern.contains("web_fetch"));
        let no_web = goni_core::AgentTools { web: false, edit_files: false, ..Default::default() };
        let pattern = denied_tools(&no_web).unwrap();
        assert!(pattern.contains("web_fetch") && pattern.contains("search_replace"));
        assert!(CONFIG.contains(DENIED_TOOLS_ENV));
    }

    #[test]
    fn reads_the_sign_in() {
        let signed_in = parse_status("You are logged in with grok.com.\n\nDefault model: grok-4.7\n");
        assert!(signed_in.logged_in);
        assert_eq!(signed_in.method.as_deref(), Some("grok.com"));
        let signed_out = parse_status("You are not authenticated.\n\nDefault model: grok-4.6\n");
        assert!(!signed_out.logged_in);
    }

    #[test]
    fn settings_keep_the_persons_own_setup_out() {
        for line in [
            "telemetry = \"off\"",
            "trace_upload = false",
            "error_reporting = false",
            "auto_update = false",
            "imported = true",
            "mcps = false",
            "hooks = false",
        ] {
            assert!(CONFIG.contains(line), "missing {line}");
        }
        let dir = std::env::temp_dir().join(format!("goni-grok-{}", std::process::id()));
        let config = AccountConfig::new("g", goni_core::Provider::Grok, ConfigDir::Dir(dir.clone()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.toml"), "[compat.claude]\nmcps = true\n").unwrap();
        prepare(&config).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("config.toml")).unwrap(), CONFIG);
        let _ = std::fs::remove_dir_all(&dir);
        let shared = AccountConfig::new("g", goni_core::Provider::Grok, ConfigDir::Shared);
        assert!(prepare(&shared).is_err());
        let claude = AccountConfig::new("c", goni_core::Provider::Claude, ConfigDir::Shared);
        assert!(prepare(&claude).is_ok());
    }
}
