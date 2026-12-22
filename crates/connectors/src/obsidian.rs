//! Obsidian: a vault is a folder of Markdown files, so Goni works with the files themselves and
//! Obsidian doesn't need to be open. Nothing outside the vault, and nothing hidden in it
//! (`.obsidian`, `.trash`), can be read or changed.

use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use serde_json::{Value, json};

use crate::Tool;

const NOTE_MAX_BYTES: u64 = 2 * 1024 * 1024;
/// Notes looked through in one search, and entries shown in one list.
const SCAN_MAX: usize = 20_000;
const LIST_MAX: usize = 500;
const SEARCH_DEFAULT: usize = 20;
const SEARCH_MAX: usize = 100;

/// A vault Obsidian knows on this computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Vault {
    pub name: String,
    pub path: String,
}

/// The vaults in Obsidian's own list (`obsidian.json`) that still exist.
pub fn vaults(home: &Path) -> Vec<Vault> {
    let list = home.join("Library/Application Support/obsidian/obsidian.json");
    let Ok(text) = fs::read_to_string(list) else { return Vec::new() };
    let known: Value = serde_json::from_str(&text).unwrap_or_default();
    let mut vaults: Vec<Vault> = known["vaults"]
        .as_object()
        .into_iter()
        .flat_map(|map| map.values())
        .filter_map(|v| v["path"].as_str())
        .filter(|path| check_vault(path).is_ok())
        .map(|path| Vault { name: folder_name(Path::new(path)), path: path.to_owned() })
        .collect();
    vaults.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.path.cmp(&b.path)));
    vaults
}

fn folder_name(path: &Path) -> String {
    path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned()
}

/// A folder Goni accepts as a vault: one Obsidian has opened.
pub fn check_vault(path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path.trim());
    if !path.is_absolute() {
        return Err("Give the vault's full path.".into());
    }
    let root = path.canonicalize().map_err(|_| "That folder doesn't exist or can't be opened.".to_owned())?;
    if !root.join(".obsidian").is_dir() {
        return Err("That folder is not an Obsidian vault. Open it in Obsidian as a vault first.".into());
    }
    Ok(root)
}

pub fn tools() -> Vec<Tool> {
    let tool = |name: &str, writes: bool, description: &str, properties: Value, required: &[&str]| Tool {
        name: name.to_owned(),
        description: description.to_owned(),
        schema: json!({ "type": "object", "properties": properties, "required": required }),
        writes,
    };
    let text = |about: &str| json!({ "type": "string", "description": about });
    let note = || text("The note's path in the vault, for example \"Projects/Goni.md\".");
    vec![
        tool(
            "search_notes",
            false,
            "Find notes whose path or text contains all the words. Shows the matching lines.",
            json!({ "query": text("Words to look for."), "limit": { "type": "integer", "description": "Most notes to show (default 20, at most 100)." } }),
            &["query"],
        ),
        tool(
            "list_notes",
            false,
            "List the folders and notes in a folder of the vault.",
            json!({ "folder": text("The folder's path in the vault; leave out for the top.") }),
            &[],
        ),
        tool("read_note", false, "Read a note in full.", json!({ "path": note() }), &["path"]),
        tool(
            "create_note",
            true,
            "Create a new note. Fails if one is already there.",
            json!({ "path": note(), "content": text("The note's text, in Markdown.") }),
            &["path", "content"],
        ),
        tool(
            "append_to_note",
            true,
            "Add text at the end of an existing note.",
            json!({ "path": note(), "content": text("The text to add.") }),
            &["path", "content"],
        ),
        tool(
            "replace_in_note",
            true,
            "Replace one piece of text in an existing note. The old text must be in it exactly once.",
            json!({ "path": note(), "old_text": text("The exact text to replace."), "new_text": text("The text to put there.") }),
            &["path", "old_text", "new_text"],
        ),
    ]
}

/// Runs one tool in the vault. Both answers are for the agent.
pub fn call(vault: &Path, tool: &str, args: &Value) -> Result<String, String> {
    let root = vault.canonicalize().map_err(|_| "The vault's folder can't be opened.".to_owned())?;
    let text = |key: &str| args[key].as_str().ok_or_else(|| format!("\"{key}\" is missing."));
    match tool {
        "search_notes" => {
            let limit = args["limit"].as_u64().and_then(|n| usize::try_from(n).ok()).unwrap_or(SEARCH_DEFAULT);
            search(&root, text("query")?, limit.clamp(1, SEARCH_MAX))
        }
        "list_notes" => list(&root, args["folder"].as_str().unwrap_or_default()),
        "read_note" => read(&existing_note(&root, text("path")?)?),
        "create_note" => create(&root, text("path")?, text("content")?),
        "append_to_note" => {
            let path = existing_note(&root, text("path")?)?;
            let mut note = read(&path)?;
            if !note.is_empty() && !note.ends_with('\n') {
                note.push('\n');
            }
            note.push_str(text("content")?);
            replace_file(&path, &note).map(|()| "Added.".to_owned())
        }
        "replace_in_note" => {
            let path = existing_note(&root, text("path")?)?;
            let (note, old) = (read(&path)?, text("old_text")?);
            match if old.is_empty() { 0 } else { note.matches(old).count() } {
                1 => replace_file(&path, &note.replacen(old, text("new_text")?, 1)).map(|()| "Replaced.".to_owned()),
                0 => Err("That text is not in the note. Read it again and copy the text exactly.".to_owned()),
                n => Err(format!("That text is in the note {n} times. Give more of the text around it.")),
            }
        }
        _ => Err(format!("Obsidian has no tool called {tool}.")),
    }
}

/// `path` as plain steps inside the vault: no `..`, no absolute path, nothing hidden.
fn inside(path: &str) -> Result<PathBuf, String> {
    let mut clean = PathBuf::new();
    for part in Path::new(path.trim().trim_matches('/')).components() {
        match part {
            Component::Normal(name) if !name.to_string_lossy().starts_with('.') => clean.push(name),
            Component::CurDir => {}
            _ => return Err("Use a path inside the vault, without \"..\" or hidden folders.".into()),
        }
    }
    Ok(clean)
}

fn note_path(path: &str) -> Result<PathBuf, String> {
    let clean = inside(path)?;
    match clean.extension().and_then(|e| e.to_str()) {
        Some(e) if e.eq_ignore_ascii_case("md") => Ok(clean),
        _ => Err("Notes are .md files: end the path in .md.".into()),
    }
}

fn existing_note(root: &Path, path: &str) -> Result<PathBuf, String> {
    let full = root.join(note_path(path)?);
    let real = full.canonicalize().map_err(|_| format!("There is no note at {path}."))?;
    // A link in the vault may lead out of it.
    if !real.starts_with(root) || !real.is_file() {
        return Err(format!("There is no note at {path}."));
    }
    Ok(real)
}

fn read(path: &Path) -> Result<String, String> {
    let size = fs::metadata(path).map_err(|e| format!("Can't read the note: {e}"))?.len();
    if size > NOTE_MAX_BYTES {
        return Err("The note is too large.".into());
    }
    fs::read_to_string(path).map_err(|e| format!("Can't read the note: {e}"))
}

/// Writes next to the note and swaps it in, so a note is never left half written.
fn replace_file(path: &Path, text: &str) -> Result<(), String> {
    let failed = |e: std::io::Error| format!("Can't change the note: {e}");
    let temporary = path.with_file_name(format!(".goni-{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = fs::write(&temporary, text)
        .and_then(|()| fs::set_permissions(&temporary, fs::metadata(path)?.permissions()))
        .and_then(|()| fs::rename(&temporary, path));
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result.map_err(failed)
}

fn create(root: &Path, path: &str, content: &str) -> Result<String, String> {
    let clean = note_path(path)?;
    let failed = |e: std::io::Error| format!("Can't create the note: {e}");
    let folder = clean.parent().map(|p| root.join(p)).unwrap_or_else(|| root.to_owned());
    // The nearest folder that exists must really be in the vault before any is made in it.
    let nearest = folder.ancestors().find(|p| p.exists()).unwrap_or(root);
    if !nearest.canonicalize().map_err(failed)?.starts_with(root) {
        return Err("Use a path inside the vault.".into());
    }
    fs::create_dir_all(&folder).map_err(failed)?;
    let mut file = match fs::OpenOptions::new().write(true).create_new(true).open(root.join(&clean)) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(format!("There is already a note at {}.", clean.display()));
        }
        Err(e) => return Err(failed(e)),
    };
    file.write_all(content.as_bytes()).map_err(failed)?;
    Ok(format!("Created {}.", clean.display()))
}

fn list(root: &Path, folder: &str) -> Result<String, String> {
    let clean = inside(folder)?;
    let full = root.join(&clean).canonicalize().map_err(|_| "There is no such folder.".to_owned())?;
    if !full.starts_with(root) {
        return Err("There is no such folder.".into());
    }
    let mut lines: Vec<String> = fs::read_dir(&full)
        .map_err(|_| "There is no such folder.".to_owned())?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = clean.join(&name).display().to_string();
            let kind = entry.file_type().ok()?;
            let shown = !name.starts_with('.') && (kind.is_dir() || is_note(&entry.path()));
            shown.then(|| if kind.is_dir() { format!("{path}/") } else { path })
        })
        .collect();
    lines.sort();
    let total = lines.len();
    lines.truncate(LIST_MAX);
    if total > LIST_MAX {
        lines.push(format!("… and {} more", total - LIST_MAX));
    }
    Ok(if lines.is_empty() { "This folder has no notes.".to_owned() } else { lines.join("\n") })
}

fn is_note(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("md"))
}

/// Every note in the vault; links are not followed.
fn notes(root: &Path) -> Vec<PathBuf> {
    let (mut found, mut folders) = (Vec::new(), vec![root.to_owned()]);
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            if kind.is_dir() {
                folders.push(entry.path());
            } else if kind.is_file() && is_note(&entry.path()) {
                found.push(entry.path());
            }
            if found.len() >= SCAN_MAX {
                return found;
            }
        }
    }
    found
}

fn search(root: &Path, query: &str, limit: usize) -> Result<String, String> {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return Err("Give at least one word to look for.".into());
    }
    let mut hits: Vec<(usize, String, Vec<String>)> = Vec::new();
    for path in notes(root) {
        let name = path.strip_prefix(root).unwrap_or(&path).display().to_string();
        let (low_name, text) = (name.to_lowercase(), read(&path).unwrap_or_default());
        let low_text = text.to_lowercase();
        if !words.iter().all(|w| low_name.contains(w) || low_text.contains(w)) {
            continue;
        }
        let in_name = words.iter().filter(|w| low_name.contains(*w)).count();
        let lines = text
            .lines()
            .enumerate()
            .filter(|(_, line)| {
                let line = line.to_lowercase();
                words.iter().any(|w| line.contains(w))
            })
            .take(3)
            .map(|(n, line)| format!("  {}: {}", n + 1, line.trim().chars().take(200).collect::<String>()))
            .collect();
        hits.push((in_name, name, lines));
    }
    // Notes named after the words first.
    hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let total = hits.len();
    if total == 0 {
        return Ok("No notes match.".into());
    }
    let mut out = format!("{total} note(s) match");
    if total > limit {
        out.push_str(&format!("; the first {limit}"));
    }
    out.push(':');
    for (_, name, lines) in hits.into_iter().take(limit) {
        out.push_str(&format!("\n{name}"));
        for line in lines {
            out.push_str(&format!("\n{line}"));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vault(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("goni-vault-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join(".obsidian")).unwrap();
        fs::create_dir_all(dir.join("Projects")).unwrap();
        fs::write(dir.join("Inbox.md"), "# Inbox\nCall the bank about Goni\n").unwrap();
        fs::write(dir.join("Projects/Goni.md"), "Ship connectors").unwrap();
        fs::write(dir.join(".obsidian/Secret.md"), "goni hidden").unwrap();
        dir.canonicalize().unwrap()
    }

    #[test]
    fn notes_are_listed_searched_and_read() {
        let root = vault("read");
        assert_eq!(call(&root, "list_notes", &json!({})).unwrap(), "Inbox.md\nProjects/");
        let found = call(&root, "search_notes", &json!({ "query": "GONI" })).unwrap();
        assert_eq!(found, "2 note(s) match:\nProjects/Goni.md\nInbox.md\n  2: Call the bank about Goni");
        assert_eq!(call(&root, "search_notes", &json!({ "query": "goni pizza" })).unwrap(), "No notes match.");
        assert_eq!(call(&root, "read_note", &json!({ "path": "/Projects/Goni.md" })).unwrap(), "Ship connectors");
    }

    #[test]
    fn notes_are_created_and_changed() {
        let root = vault("write");
        let new = json!({ "path": "Daily/2026/Today.md", "content": "Hi" });
        assert!(call(&root, "create_note", &new).is_ok());
        assert!(call(&root, "create_note", &new).unwrap_err().contains("already"));
        call(&root, "append_to_note", &json!({ "path": "Projects/Goni.md", "content": "Then rest\n" })).unwrap();
        assert_eq!(fs::read_to_string(root.join("Projects/Goni.md")).unwrap(), "Ship connectors\nThen rest\n");
        let change = |old: &str| json!({ "path": "Projects/Goni.md", "old_text": old, "new_text": "Build" });
        call(&root, "replace_in_note", &change("Ship")).unwrap();
        assert!(call(&root, "replace_in_note", &change("Ship")).unwrap_err().contains("not in the note"));
        assert!(call(&root, "replace_in_note", &change("e")).unwrap_err().contains("times"));
        assert!(call(&root, "replace_in_note", &change("")).is_err());
        assert_eq!(fs::read_dir(root.join("Projects")).unwrap().count(), 1, "no temporary file left");
    }

    #[test]
    fn nothing_outside_or_hidden_is_reached() {
        let root = vault("edges");
        let outside = std::env::temp_dir().join(format!("goni-outside-{}", std::process::id()));
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("Out.md"), "secret").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("Link")).unwrap();
        std::os::unix::fs::symlink(outside.join("Out.md"), root.join("Linked.md")).unwrap();
        for path in ["../Out.md", ".obsidian/Secret.md", "Link/Out.md", "Linked.md", "Inbox.txt", "", "Projects"] {
            assert!(call(&root, "read_note", &json!({ "path": path })).is_err(), "{path}");
            let write = json!({ "path": path, "content": "x" });
            assert!(call(&root, "append_to_note", &write).is_err(), "{path}");
            assert!(call(&root, "create_note", &write).is_err(), "{path}");
        }
        assert!(call(&root, "create_note", &json!({ "path": "Link/New/A.md", "content": "x" })).is_err());
        assert!(!outside.join("New").exists());
        assert!(call(&root, "list_notes", &json!({ "folder": "Link" })).is_err());
        assert!(!call(&root, "search_notes", &json!({ "query": "secret" })).unwrap().contains("Out"));
    }

    #[test]
    fn vaults_come_from_obsidians_list() {
        let root = vault("known");
        let home = root.join("home");
        let dir = home.join("Library/Application Support/obsidian");
        fs::create_dir_all(&dir).unwrap();
        assert!(vaults(&home).is_empty());
        let list = json!({ "vaults": { "a": { "path": root }, "b": { "path": "/gone" }, "c": { "path": home } } });
        fs::write(dir.join("obsidian.json"), list.to_string()).unwrap();
        assert_eq!(vaults(&home).iter().map(|v| v.path.clone()).collect::<Vec<_>>(), [root.display().to_string()]);
        assert!(check_vault("notes").is_err());
    }
}
