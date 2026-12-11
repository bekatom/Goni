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

/// The usage limits Codex last wrote to its own session files: Codex doesn't send them over ACP.
#[derive(Debug, Clone, PartialEq)]
pub struct CodexLimits {
    pub windows: Vec<crate::usage::LimitWindow>,
    /// "plus", "pro", … when Codex says.
    pub plan: Option<String>,
}

/// How much of the end of a session file to read: the latest entries are at the end.
const SESSION_TAIL_BYTES: u64 = 1024 * 1024;

/// The account's `CODEX_HOME`: its own folder, or for the shared one `$CODEX_HOME` or `~/.codex`.
pub fn codex_home(config: &AccountConfig) -> Option<std::path::PathBuf> {
    match &config.dir {
        crate::account::ConfigDir::Dir(dir) => Some(dir.clone()),
        crate::account::ConfigDir::Shared => std::env::var_os("CODEX_HOME")
            .filter(|v| !v.is_empty())
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|home| Path::new(&home).join(".codex"))),
    }
}

/// The limits in the newest session file under `codex_home/sessions/YYYY/MM/DD/`. This is
/// Codex's own, undocumented format: `None` when there is no file or Goni can't read it.
pub fn latest_limits(codex_home: &Path) -> Option<CodexLimits> {
    let file = newest_session_file(&codex_home.join("sessions"))?;
    let tail = read_tail(&file, SESSION_TAIL_BYTES).ok()?;
    tail.lines().rev().find_map(limits_in_line)
}

/// Newest by modification time among the files of the two latest days (a session that started
/// before midnight is still being written in yesterday's folder).
fn newest_session_file(sessions: &Path) -> Option<std::path::PathBuf> {
    fn sorted_dirs(dir: &Path) -> Vec<std::path::PathBuf> {
        let mut dirs: Vec<_> = std::fs::read_dir(dir)
            .map(|entries| entries.filter_map(Result::ok).map(|e| e.path()).filter(|p| p.is_dir()).collect())
            .unwrap_or_default();
        dirs.sort();
        dirs.reverse();
        dirs
    }
    let days: Vec<_> = sorted_dirs(sessions)
        .into_iter()
        .flat_map(|year| sorted_dirs(&year))
        .flat_map(|month| sorted_dirs(&month))
        .take(2)
        .collect();
    days.iter()
        .flat_map(|day| std::fs::read_dir(day).into_iter().flatten().filter_map(Result::ok))
        .filter(|e| e.file_name().to_string_lossy().ends_with(".jsonl"))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .max_by_key(|(modified, _)| *modified)
        .map(|(_, path)| path)
}

/// The last `max` bytes of a file, from the first whole line.
fn read_tail(path: &Path, max: u64) -> std::io::Result<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let start = len.saturating_sub(max);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(max).read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Ok(match (start > 0, text.find('\n')) {
        (true, Some(cut)) => text[cut + 1..].to_owned(),
        _ => text,
    })
}

/// The limits in one session-file line: a `token_count` event with `rate_limits`.
fn limits_in_line(line: &str) -> Option<CodexLimits> {
    let entry: serde_json::Value = serde_json::from_str(line).ok()?;
    let payload = entry.get("payload")?;
    if payload.get("type").and_then(serde_json::Value::as_str) != Some("token_count") {
        return None;
    }
    let limits = payload.get("rate_limits").filter(|l| l.is_object())?;
    let windows: Vec<_> = ["primary", "secondary"]
        .iter()
        .filter_map(|key| {
            let w = limits.get(key).filter(|w| w.is_object())?;
            let minutes = w.get("window_minutes").and_then(serde_json::Value::as_u64)?;
            let used = w.get("used_percent").and_then(serde_json::Value::as_f64).filter(|p| p.is_finite());
            Some(crate::usage::LimitWindow {
                window: goni_core::window_name(minutes),
                status: used.map(|p| if p >= 100.0 { "rejected" } else { "allowed" }.to_owned()),
                used_percent: used.map(|p| p.clamp(0.0, 100.0)),
                resets_at: w
                    .get("resets_at")
                    .and_then(serde_json::Value::as_i64)
                    .filter(|s| *s > 0)
                    .map(|s| s.saturating_mul(1000)),
            })
        })
        .collect();
    if windows.is_empty() {
        return None;
    }
    let plan = limits.get("plan_type").and_then(serde_json::Value::as_str).map(str::to_owned);
    Some(CodexLimits { windows, plan })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_limits_from_the_newest_session_file() {
        use crate::usage::LimitWindow;
        let home = std::env::temp_dir().join(format!("goni-codex-{}", uuid::Uuid::now_v7()));
        let day = |d: &str| {
            let dir = home.join("sessions/2026/12").join(d);
            std::fs::create_dir_all(&dir).unwrap();
            dir
        };
        let entry = |used: f64, plan: &str| {
            format!(
                r#"{{"timestamp":"2026-12-11T08:48:55.233Z","type":"event_msg","payload":{{"type":"token_count","info":{{}},"rate_limits":{{"limit_id":"codex","primary":{{"used_percent":{used},"window_minutes":300,"resets_at":1796996819}},"secondary":{{"used_percent":0.0,"window_minutes":10080,"resets_at":1797583619}},"credits":null,"plan_type":"{plan}","rate_limit_reached_type":null}}}}}}"#
            )
        };
        assert_eq!(latest_limits(&home), None);

        // Yesterday's file is older; today's has a later entry without limits after the one with them.
        std::fs::write(day("10").join("rollout-a.jsonl"), entry(90.0, "plus") + "\n").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        let today = day("11").join("rollout-b.jsonl");
        let lines = [
            r#"{"type":"session_meta","payload":{}}"#.to_owned(),
            entry(12.5, "plus"),
            r#"{"type":"event_msg","payload":{"type":"token_count","info":{},"rate_limits":null}}"#.to_owned(),
            "not json".to_owned(),
        ];
        std::fs::write(&today, lines.join("\n") + "\n").unwrap();
        assert_eq!(
            latest_limits(&home),
            Some(CodexLimits {
                windows: vec![
                    LimitWindow {
                        window: "five_hour".into(),
                        status: Some("allowed".into()),
                        used_percent: Some(12.5),
                        resets_at: Some(1_796_996_819_000),
                    },
                    LimitWindow {
                        window: "seven_day".into(),
                        status: Some("allowed".into()),
                        used_percent: Some(0.0),
                        resets_at: Some(1_797_583_619_000),
                    },
                ],
                plan: Some("plus".into()),
            })
        );

        // At 100% the window is at its limit.
        std::fs::write(&today, entry(100.0, "pro") + "\n").unwrap();
        let limits = latest_limits(&home).unwrap();
        assert_eq!((limits.windows[0].status.as_deref(), limits.plan.as_deref()), (Some("rejected"), Some("pro")));

        // Only the end of a long file is read, from its first whole line.
        let padding = "x".repeat(usize::try_from(SESSION_TAIL_BYTES).unwrap());
        std::fs::write(&today, format!("{padding}\n{}\n", entry(33.0, "plus"))).unwrap();
        assert_eq!(latest_limits(&home).unwrap().windows[0].used_percent, Some(33.0));
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn reads_login_status() {
        let status = parse_status(true, "Logged in using ChatGPT\n");
        assert!(status.logged_in);
        assert_eq!(status.method.as_deref(), Some("ChatGPT"));
        assert!(!parse_status(false, "Not logged in\n").logged_in);
        assert!(!parse_status(true, "").logged_in);
    }
}
