//! Deletes what an agent's CLI recorded on disk about one session, for adapters that can only close
//! a session (ACP `session/close`): Grok and Gemini. Both keep it in the account's own folder.

use std::ffi::OsStr;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::Duration;

use goni_core::Provider;
use tokio::process::Command;

use crate::acp::ProcessSpec;

const CLI_WAIT: Duration = Duration::from_secs(10);

/// Session ids are UUIDs: anything else never becomes part of a path.
fn is_uuid(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn folder(spec: &ProcessSpec, variable: &str) -> Option<PathBuf> {
    spec.env.iter().find(|(name, _)| name == variable).map(|(_, value)| PathBuf::from(value))
}

/// Deletes the closed session's record. Says what went wrong, without the session's content.
pub async fn delete_record(provider: Provider, spec: &ProcessSpec, session_id: &str) -> Result<(), String> {
    if !is_uuid(session_id) {
        return Err("unexpected session id".into());
    }
    let id = session_id.to_owned();
    match provider {
        Provider::Grok => {
            let Some(home) = folder(spec, "GROK_HOME") else { return Ok(()) };
            let mut command = Command::new(&spec.program);
            command.args(["sessions", "delete", session_id]).envs(spec.env.iter().cloned()).current_dir(&spec.cwd);
            command.stdin(std::process::Stdio::null()).kill_on_drop(true);
            let output = tokio::time::timeout(CLI_WAIT, command.output())
                .await
                .map_err(|_| "grok sessions delete took too long".to_owned())?
                .map_err(|e| e.to_string())?;
            // Its list of past prompts is kept apart from the sessions.
            let scrubbed = tokio::task::spawn_blocking(move || scrub_grok_prompts(&home, &id)).await;
            if !output.status.success() {
                return Err(format!("grok sessions delete: {}", output.status));
            }
            scrubbed.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
        }
        Provider::Gemini => {
            let Some(home) = folder(spec, "GEMINI_CLI_HOME") else { return Ok(()) };
            tokio::task::spawn_blocking(move || remove_gemini_session(&home, &id))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())
        }
        Provider::Claude | Provider::Codex => Ok(()),
    }
}

fn folders_in(dir: &Path) -> std::io::Result<Vec<PathBuf>> {
    match std::fs::read_dir(dir) {
        Ok(entries) => Ok(entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

/// Takes the session's lines out of `sessions/<folder>/prompt_history.jsonl`.
fn scrub_grok_prompts(home: &Path, id: &str) -> std::io::Result<()> {
    for folder in folders_in(&home.join("sessions"))? {
        let path = folder.join("prompt_history.jsonl");
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let of_session = |line: &str| {
            serde_json::from_str::<serde_json::Value>(line)
                .is_ok_and(|v| v.get("session_id").and_then(serde_json::Value::as_str) == Some(id))
        };
        if !text.lines().any(of_session) {
            continue;
        }
        let kept: String = text.lines().filter(|l| !of_session(l)).map(|l| format!("{l}\n")).collect();
        let part = folder.join("prompt_history.jsonl.part");
        std::fs::write(&part, kept)?;
        std::fs::rename(part, path)?;
    }
    Ok(())
}

/// Deletes what Gemini CLI itself deletes for a session: its chat, log and tool output files.
fn remove_gemini_session(home: &Path, id: &str) -> std::io::Result<()> {
    let gone = |result: std::io::Result<()>| match result {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    };
    for project in folders_in(&home.join(".gemini").join("tmp"))? {
        let chats = project.join("chats");
        for file in std::fs::read_dir(&chats).into_iter().flatten().flatten().map(|e| e.path()) {
            if file.is_file() && is_gemini_chat(&file, id) {
                gone(std::fs::remove_file(&file))?;
            }
        }
        gone(std::fs::remove_file(project.join("logs").join(format!("session-{id}.jsonl"))))?;
        for folder in [chats.join(id), project.join("tool-outputs").join(format!("session-{id}")), project.join(id)] {
            gone(std::fs::remove_dir_all(folder))?;
        }
    }
    Ok(())
}

/// The file name ends in the id's first 8 characters; its first line has the whole id.
fn is_gemini_chat(file: &Path, id: &str) -> bool {
    let name = file.file_name().and_then(OsStr::to_str).unwrap_or_default();
    let short = &id[..8];
    if !name.starts_with("session-") || !name.contains(&format!("-{short}.json")) {
        return false;
    }
    let Ok(opened) = std::fs::File::open(file) else { return false };
    let mut first = String::new();
    BufReader::new(opened).read_line(&mut first).is_ok() && first.contains(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "1fd029c6-fef8-4b4b-ba23-7f5cebe48da9";
    const OTHER: &str = "1fd029c6-0000-4b4b-ba23-7f5cebe48da9";

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("goni-forget-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn only_uuids_are_session_ids() {
        assert!(is_uuid(ID));
        assert!(!is_uuid("../../../../../../../../etc/passwd/x"));
        assert!(!is_uuid(""));
    }

    #[test]
    fn a_gemini_session_goes_and_others_stay() {
        let home = temp("gemini");
        let project = home.join(".gemini/tmp/work");
        let chats = project.join("chats");
        std::fs::create_dir_all(&chats).unwrap();
        std::fs::create_dir_all(project.join("logs")).unwrap();
        std::fs::create_dir_all(project.join("tool-outputs").join(format!("session-{ID}"))).unwrap();
        let mine = chats.join("session-2026-12-16T10-16-1fd029c6.jsonl");
        let same_start = chats.join("session-2026-12-17T10-16-1fd029c6.jsonl");
        std::fs::write(&mine, format!("{{\"sessionId\":\"{ID}\"}}\n{{}}\n")).unwrap();
        std::fs::write(&same_start, format!("{{\"sessionId\":\"{OTHER}\"}}\n")).unwrap();
        let log = project.join("logs").join(format!("session-{ID}.jsonl"));
        std::fs::write(&log, "{}").unwrap();

        remove_gemini_session(&home, ID).unwrap();
        assert!(!mine.exists() && !log.exists());
        assert!(!project.join("tool-outputs").join(format!("session-{ID}")).exists());
        assert!(same_start.exists());
        // Nothing left, or no folder at all: fine.
        remove_gemini_session(&home, ID).unwrap();
        remove_gemini_session(&home.join("missing"), ID).unwrap();
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn grok_forgets_the_prompts_of_the_session() {
        let home = temp("grok");
        let folder = home.join("sessions/work");
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("prompt_history.jsonl");
        let line = |id: &str, prompt: &str| format!("{{\"session_id\":\"{id}\",\"prompt\":\"{prompt}\"}}\n");
        // Another session that only mentions the id keeps its line.
        let kept = line(OTHER, &format!("about {ID}"));
        std::fs::write(&path, format!("{}{kept}not json\n", line(ID, "secret"))).unwrap();
        scrub_grok_prompts(&home, ID).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), format!("{kept}not json\n"));
        std::fs::remove_dir_all(home).unwrap();
    }
}
