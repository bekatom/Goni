//! Program lookup. Apps started from Finder get a minimal PATH, so we ask the user's login
//! shell for theirs once, and fall back to the usual install folders.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

/// The PATH child processes get: the login shell's, plus common install folders.
pub fn search_path() -> &'static OsString {
    static PATH: OnceLock<OsString> = OnceLock::new();
    PATH.get_or_init(build_search_path)
}

fn build_search_path() -> OsString {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(shell_path) = login_shell_path() {
        dirs.extend(std::env::split_paths(&shell_path));
    }
    if let Some(current) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&current));
    }
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        for sub in [".local/bin", ".asdf/shims", ".volta/bin", ".bun/bin", ".npm-global/bin", ".cargo/bin"] {
            dirs.push(home.join(sub));
        }
    }
    for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
        dirs.push(PathBuf::from(dir));
    }
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|d| seen.insert(d.clone()));
    std::env::join_paths(dirs).unwrap_or_default()
}

/// `$SHELL -ilc 'printf %s "$PATH"'`, with a timeout so a slow shell profile cannot hang start-up.
fn login_shell_path() -> Option<OsString> {
    let shell = std::env::var_os("SHELL").unwrap_or_else(|| "/bin/zsh".into());
    let mut child = std::process::Command::new(shell)
        .args(["-ilc", "printf '__GONI_PATH__%s' \"$PATH\""])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let deadline = std::time::Instant::now() + Duration::from_secs(4);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                return None;
            }
        }
    }
    let output = child.wait_with_output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let path = text.rsplit("__GONI_PATH__").next()?.trim();
    (!path.is_empty()).then(|| OsString::from(path))
}

/// The first executable called `name` on [`search_path`].
pub fn find_program(name: &str) -> Option<PathBuf> {
    find_in(name, search_path())
}

fn find_in(name: &str, path: &OsString) -> Option<PathBuf> {
    std::env::split_paths(path).map(|dir| dir.join(name)).find(|p| is_executable(p))
}

fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata().map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_sh() {
        assert!(find_program("sh").is_some());
        assert!(find_program("definitely-not-a-program-goni").is_none());
    }

    #[test]
    fn search_path_has_no_duplicates() {
        let dirs: Vec<_> = std::env::split_paths(search_path()).collect();
        let unique: std::collections::HashSet<_> = dirs.iter().collect();
        assert_eq!(dirs.len(), unique.len());
    }
}
