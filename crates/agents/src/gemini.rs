//! Gemini accounts, through Google's Gemini CLI (`gemini --acp`) and its `GEMINI_CLI_HOME`.
//!
//! Google AI Pro and Ultra no longer work in Gemini CLI, so a Gemini account signs in with a
//! Gemini API key. Each account's key is kept in the macOS Keychain under its own entry (Gemini
//! CLI's own Keychain slot is a single one, so two accounts would overwrite each other). Goni
//! reads it when an agent starts and hands it over through ACP `authenticate` on the agent's
//! stdin: it never goes into the database, logs, settings files, the environment or a command
//! line.

use std::fmt;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde_json::{Map, Value, json};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::account::{AccountConfig, AuthError, AuthStatus, CLI_TIMEOUT};

/// The Keychain service Goni keeps Gemini keys under; the entry's account is Goni's account id.
pub const KEYCHAIN_SERVICE: &str = "dev.goni.desktop.gemini-api-key";
/// The ACP auth method for a Gemini Developer API key.
pub const AUTH_METHOD: &str = "gemini-api-key";
/// Longest key accepted; Gemini keys are about 40 characters.
const KEY_MAX: usize = 256;
const KEY_MIN: usize = 20;
/// `security`'s exit status when the entry doesn't exist.
const NOT_FOUND: i32 = 44;

/// A Gemini API key. Its `Debug` hides the value, so it can't end up in a log by accident.
#[derive(Clone, PartialEq, Eq)]
pub struct ApiKey(String);

impl fmt::Debug for ApiKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ApiKey(hidden)")
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum KeyError {
    #[error("Paste a Gemini API key: it's about 40 letters, numbers, dashes and underscores.")]
    Invalid,
}

impl ApiKey {
    /// Checks a pasted key: letters, numbers, `-`, `_` and `.`, of a key's length. Spaces around
    /// it are dropped.
    pub fn parse(text: &str) -> Result<Self, KeyError> {
        let key = text.trim();
        let ok = (KEY_MIN..=KEY_MAX).contains(&key.len())
            && key.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
        if ok { Ok(Self(key.to_owned())) } else { Err(KeyError::Invalid) }
    }

    /// The key itself, for the one place that sends it.
    pub(crate) fn expose(&self) -> &str {
        &self.0
    }
}

/// Where keys are kept: the macOS Keychain through `/usr/bin/security`. Tests point it at a
/// stand-in program.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Keychain {
    program: PathBuf,
}

impl Default for Keychain {
    fn default() -> Self {
        Self { program: PathBuf::from("/usr/bin/security") }
    }
}

/// An account id as the Keychain entry's name: Goni's ids are letters, numbers and dashes.
fn entry_name(account_id: &str) -> Result<&str, AuthError> {
    let ok = !account_id.is_empty()
        && account_id.len() <= 64
        && account_id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
    if ok { Ok(account_id) } else { Err(AuthError::Failed { command: "security", detail: "not an account id".into() }) }
}

/// The line `security -i` reads to save (or replace) a key. Both values are checked to hold no
/// spaces or quotes, so the line needs no quoting.
fn save_line(account_id: &str, key: &ApiKey) -> String {
    format!(
        "add-generic-password -U -s {KEYCHAIN_SERVICE} -a {account_id} -l Goni-Gemini-API-key -w {}\n",
        key.expose()
    )
}

impl Keychain {
    /// A stand-in for `security`, for tests.
    pub fn with_program(program: PathBuf) -> Self {
        Self { program }
    }

    fn command(&self) -> Command {
        let mut command = Command::new(&self.program);
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        command
    }

    /// Saves the account's key, replacing one already there. The key goes to `security` on its
    /// stdin, never on its command line.
    pub async fn save(&self, account_id: &str, key: &ApiKey) -> Result<(), AuthError> {
        let account_id = entry_name(account_id)?;
        let mut child = self.command().arg("-i").stdin(Stdio::piped()).spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(save_line(account_id, key).as_bytes()).await?;
            // Closing stdin ends `security -i`.
            drop(stdin);
        }
        let output = tokio::time::timeout(CLI_TIMEOUT, child.wait_with_output())
            .await
            .map_err(|_| AuthError::Timeout("security"))??;
        // `security -i` exits 0 even when a command fails, and says so on stderr.
        let stderr = String::from_utf8_lossy(&output.stderr);
        if output.status.success() && stderr.trim().is_empty() {
            Ok(())
        } else {
            Err(AuthError::Failed { command: "security add-generic-password", detail: keychain_detail(&stderr) })
        }
    }

    /// The account's key, or `None` when there isn't one.
    pub async fn read(&self, account_id: &str) -> Result<Option<ApiKey>, AuthError> {
        let account_id = entry_name(account_id)?;
        let output = self.run(&["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account_id, "-w"]).await?;
        if output.status.code() == Some(NOT_FOUND) {
            return Ok(None);
        }
        if !output.status.success() {
            let detail = keychain_detail(&String::from_utf8_lossy(&output.stderr));
            return Err(AuthError::Failed { command: "security find-generic-password", detail });
        }
        let text = String::from_utf8_lossy(&output.stdout);
        // A key that no longer passes the check is treated as none, so the account asks again.
        Ok(ApiKey::parse(&text).ok())
    }

    /// Deletes the account's key; no key is not an error.
    pub async fn delete(&self, account_id: &str) -> Result<(), AuthError> {
        let account_id = entry_name(account_id)?;
        let output = self.run(&["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account_id]).await?;
        if output.status.success() || output.status.code() == Some(NOT_FOUND) {
            Ok(())
        } else {
            let detail = keychain_detail(&String::from_utf8_lossy(&output.stderr));
            Err(AuthError::Failed { command: "security delete-generic-password", detail })
        }
    }

    async fn run(&self, args: &[&str]) -> Result<std::process::Output, AuthError> {
        tokio::time::timeout(CLI_TIMEOUT, self.command().args(args).output())
            .await
            .map_err(|_| AuthError::Timeout("security"))?
            .map_err(AuthError::from)
    }
}

/// What `security` said went wrong, without anything that could carry the key.
fn keychain_detail(stderr: &str) -> String {
    let line = stderr.lines().find(|l| !l.trim().is_empty()).unwrap_or("the Keychain refused");
    // `security -i` echoes the failing command, key and all: keep only the reason after it.
    let reason = line.rsplit(": ").next().unwrap_or(line);
    reason.chars().take(200).collect()
}

/// The settings Goni keeps in each Gemini account's `settings.json`: sign in with an API key,
/// no usage statistics sent to Google, no update checks.
fn goni_settings() -> Value {
    json!({
        "security": { "auth": { "selectedType": AUTH_METHOD } },
        "privacy": { "usageStatisticsEnabled": false },
        "general": { "enableAutoUpdate": false, "enableAutoUpdateNotification": false },
    })
}

/// Copies `from` into `into`, key by key, objects merged.
fn merge(into: &mut Map<String, Value>, from: &Map<String, Value>) {
    for (key, value) in from {
        match (into.get_mut(key), value) {
            (Some(Value::Object(existing)), Value::Object(update)) => merge(existing, update),
            _ => {
                into.insert(key.clone(), value.clone());
            }
        }
    }
}

/// Gemini CLI's own tools behind each Goni tool switch.
fn denied_tools(tools: &goni_core::AgentTools) -> Vec<&'static str> {
    let mut denied = Vec::new();
    if !tools.edit_files {
        denied.extend(["write_file", "replace"]);
    }
    if !tools.run_commands {
        denied.push("run_shell_command");
    }
    if !tools.web {
        denied.extend(["google_web_search", "web_fetch"]);
    }
    denied
}

/// A Gemini CLI policy that refuses the tools switched off for an agent. Gemini runs read-only
/// commands (`ls`, `cat`) without asking, so turning tools down at the permission prompt is not
/// enough; a policy refuses them before they run. `None` when every tool is on.
pub fn policy(tools: &goni_core::AgentTools) -> Option<String> {
    let denied = denied_tools(tools);
    if denied.is_empty() {
        return None;
    }
    let names = denied.iter().map(|t| format!("\"{t}\"")).collect::<Vec<_>>().join(", ");
    Some(format!(
        "# Written by Goni: the tools switched off for this agent.\n\
         [[rule]]\n\
         toolName = [{names}]\n\
         decision = \"deny\"\n\
         priority = 999\n\
         denyMessage = \"This tool is switched off for this agent in Goni.\"\n"
    ))
}

/// Writes the agent's [`policy`] into the account's folder and returns the arguments that load
/// it as an admin policy (the tier nothing else overrides). No arguments when every tool is on.
pub fn policy_args(home: &Path, agent_id: &str, tools: &goni_core::AgentTools) -> std::io::Result<Vec<String>> {
    let dir = home.join(".gemini").join("goni-policies");
    let path = dir.join(format!("{agent_id}.toml"));
    let Some(policy) = policy(tools) else {
        let _ = std::fs::remove_file(&path);
        return Ok(Vec::new());
    };
    std::fs::create_dir_all(&dir)?;
    std::fs::write(&path, policy)?;
    Ok(vec!["--admin-policy".to_owned(), path.to_string_lossy().into_owned()])
}

/// `<home>/.gemini/settings.json`, where Gemini CLI reads its settings when `GEMINI_CLI_HOME`
/// is `home`.
pub fn settings_path(home: &Path) -> PathBuf {
    home.join(".gemini").join("settings.json")
}

/// Writes Goni's settings into the account's `settings.json`, keeping any others there.
pub fn write_settings(home: &Path) -> std::io::Result<()> {
    let path = settings_path(home);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut settings = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| match v {
            Value::Object(map) => Some(map),
            _ => None,
        })
        .unwrap_or_default();
    if let Value::Object(ours) = goni_settings() {
        merge(&mut settings, &ours);
    }
    let text = serde_json::to_string_pretty(&Value::Object(settings)).map_err(std::io::Error::other)?;
    std::fs::write(path, text + "\n")
}

/// What an agent of this account needs before it starts: for a Gemini account, its settings
/// written into its own folder and its key from the Keychain; other accounts need neither.
pub async fn prepare(config: &AccountConfig, keychain: &Keychain) -> Result<Option<ApiKey>, String> {
    if config.provider != goni_core::Provider::Gemini {
        return Ok(None);
    }
    let crate::account::ConfigDir::Dir(home) = &config.dir else {
        return Err("A Gemini account needs its own folder; remove it and add it again.".into());
    };
    write_settings(home).map_err(|e| format!("Could not write this Gemini account's settings: {e}"))?;
    match keychain.read(&config.account_id).await {
        Ok(Some(key)) => Ok(Some(key)),
        Ok(None) => Err(NO_KEY.into()),
        Err(error) => Err(format!("Could not read this Gemini account's API key from the Keychain: {error}")),
    }
}

/// Shown when a Gemini account has no key.
pub const NO_KEY: &str = "This Gemini account has no API key. Add one on the Accounts page.";

/// Signed in means the account has a key in the Keychain.
pub(crate) async fn auth_status(config: &AccountConfig, keychain: &Keychain) -> Result<AuthStatus, AuthError> {
    let has_key = keychain.read(&config.account_id).await?.is_some();
    Ok(AuthStatus { logged_in: has_key, email: None, plan: None, method: Some("API key".into()) })
}

/// Signing out deletes the account's key.
pub(crate) async fn logout(config: &AccountConfig, keychain: &Keychain) -> Result<(), AuthError> {
    keychain.delete(&config.account_id).await
}

#[cfg(test)]
mod policy_tests {
    use super::*;

    #[test]
    fn denies_only_the_tools_switched_off() {
        let all = goni_core::AgentTools::default();
        assert!(policy(&all).is_none());
        let no_commands = goni_core::AgentTools { run_commands: false, ..Default::default() };
        let text = policy(&no_commands).unwrap();
        assert!(text.contains(r#"toolName = ["run_shell_command"]"#), "{text}");
        assert!(text.contains(r#"decision = "deny""#));
        let nothing =
            goni_core::AgentTools { edit_files: false, run_commands: false, web: false, ..Default::default() };
        assert_eq!(
            denied_tools(&nothing),
            ["write_file", "replace", "run_shell_command", "google_web_search", "web_fetch"]
        );
    }

    #[test]
    fn writes_and_removes_the_policy_file() {
        let home = std::env::temp_dir().join(format!("goni-policy-{}", std::process::id()));
        let off = goni_core::AgentTools { web: false, ..Default::default() };
        let args = policy_args(&home, "agent-1", &off).unwrap();
        assert_eq!(args[0], "--admin-policy");
        let path = PathBuf::from(&args[1]);
        assert!(std::fs::read_to_string(&path).unwrap().contains("web_fetch"));
        assert!(policy_args(&home, "agent-1", &goni_core::AgentTools::default()).unwrap().is_empty());
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&home);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "AIzaSyTestKey-0123456789_abcdefghijklm";

    #[test]
    fn keys_are_checked_and_never_shown() {
        let key = ApiKey::parse(&format!("  {KEY}\n")).unwrap();
        assert_eq!(key.expose(), KEY);
        assert_eq!(format!("{key:?}"), "ApiKey(hidden)");
        for bad in ["", "short", "has space in it 0123456789", "quote\"0123456789abcdefgh", &"x".repeat(300)] {
            assert_eq!(ApiKey::parse(bad), Err(KeyError::Invalid), "{bad}");
        }
    }

    #[test]
    fn the_save_line_needs_no_quoting_and_ids_are_checked() {
        let key = ApiKey::parse(KEY).unwrap();
        let line = save_line("acc-1", &key);
        assert!(line.starts_with("add-generic-password -U -s dev.goni.desktop.gemini-api-key -a acc-1 "));
        assert!(line.ends_with(&format!("-w {KEY}\n")));
        assert!(entry_name("acc-1").is_ok());
        assert!(entry_name("acc 1; rm").is_err() && entry_name("").is_err());
    }

    #[test]
    fn errors_from_security_drop_the_echoed_command() {
        let echoed = format!("add-generic-password -U -s x -a y -w {KEY}: The specified item already exists.");
        let detail = keychain_detail(&echoed);
        assert_eq!(detail, "The specified item already exists.");
        assert!(!detail.contains(KEY));
    }

    #[test]
    fn settings_keep_what_is_there_and_add_ours() {
        let home = std::env::temp_dir().join(format!("goni-gemini-settings-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join(".gemini")).unwrap();
        std::fs::write(settings_path(&home), r#"{"ui":{"theme":"dark"},"privacy":{"usageStatisticsEnabled":true}}"#)
            .unwrap();
        write_settings(&home).unwrap();
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(settings_path(&home)).unwrap()).unwrap();
        assert_eq!(saved["ui"]["theme"], "dark");
        assert_eq!(saved["privacy"]["usageStatisticsEnabled"], false);
        assert_eq!(saved["security"]["auth"]["selectedType"], AUTH_METHOD);
        assert_eq!(saved["general"]["enableAutoUpdate"], false);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// A stand-in for `security` that keeps entries as files in a folder.
    fn fake_security(dir: &Path) -> PathBuf {
        let script = dir.join("security");
        let store = dir.join("store");
        std::fs::create_dir_all(&store).unwrap();
        let body = format!(
            r#"#!/bin/sh
store="{store}"
if [ "$1" = "-i" ]; then
  read -r line
  set -- $line
  acct=""; key=""
  while [ $# -gt 0 ]; do
    case "$1" in -a) acct="$2"; shift;; -w) key="$2"; shift;; esac
    shift
  done
  printf '%s' "$key" > "$store/$acct"
  exit 0
fi
cmd="$1"; shift
acct=""
while [ $# -gt 0 ]; do case "$1" in -a) acct="$2"; shift;; esac; shift; done
case "$cmd" in
  find-generic-password) [ -f "$store/$acct" ] || exit 44; cat "$store/$acct"; echo;;
  delete-generic-password) [ -f "$store/$acct" ] || exit 44; rm "$store/$acct";;
esac
"#,
            store = store.display()
        );
        std::fs::write(&script, body).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    #[tokio::test]
    async fn keys_are_saved_read_replaced_and_deleted_per_account() {
        let dir = std::env::temp_dir().join(format!("goni-gemini-keychain-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let keychain = Keychain::with_program(fake_security(&dir));
        let first = ApiKey::parse(KEY).unwrap();
        let second = ApiKey::parse("AIzaSySecondKey-9876543210_zyxwvutsrqpo").unwrap();

        assert_eq!(keychain.read("acc-1").await.unwrap(), None);
        keychain.save("acc-1", &first).await.unwrap();
        keychain.save("acc-2", &second).await.unwrap();
        assert_eq!(keychain.read("acc-1").await.unwrap(), Some(first.clone()));
        assert_eq!(keychain.read("acc-2").await.unwrap(), Some(second.clone()));
        keychain.save("acc-1", &second).await.unwrap();
        assert_eq!(keychain.read("acc-1").await.unwrap(), Some(second));

        let config =
            AccountConfig::new("acc-1", goni_core::Provider::Gemini, crate::account::ConfigDir::Dir(dir.clone()));
        assert!(auth_status(&config, &keychain).await.unwrap().logged_in);
        logout(&config, &keychain).await.unwrap();
        assert!(!auth_status(&config, &keychain).await.unwrap().logged_in);
        // Deleting again is fine.
        keychain.delete("acc-1").await.unwrap();

        // Before an agent starts: settings written, the key read, or a clear message without one.
        let home = dir.join("home");
        let config =
            AccountConfig::new("acc-2", goni_core::Provider::Gemini, crate::account::ConfigDir::Dir(home.clone()));
        let key = prepare(&config, &keychain).await.unwrap();
        assert_eq!(key.map(|k| k.expose().to_owned()).as_deref(), Some("AIzaSySecondKey-9876543210_zyxwvutsrqpo"));
        assert!(settings_path(&home).is_file());
        let none = AccountConfig::new("acc-1", goni_core::Provider::Gemini, crate::account::ConfigDir::Dir(home));
        assert_eq!(prepare(&none, &keychain).await, Err(NO_KEY.to_owned()));
        let claude = AccountConfig::new("acc-1", goni_core::Provider::Claude, crate::account::ConfigDir::Shared);
        assert_eq!(prepare(&claude, &keychain).await, Ok(None));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
