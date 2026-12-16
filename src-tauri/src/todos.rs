//! Todo lists: an agent shows task lines from Markdown files in its working folder, and I tick
//! them in Goni. Goni changes only that line's box, and only in a file inside the folder the list
//! was checked in.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use goni_core::{Message, TODO_EXTENSIONS, TODO_FILE_MAX_BYTES, TODO_ITEMS_MAX, TodoItem};
use goni_mcp::{Session, TodoArg};
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

use crate::error::CommandError;
use crate::events::MessageChanged;
use crate::runner::Conv;
use crate::state::{AppState, expand_home, with_store};

/// Longest list title kept.
const TITLE_MAX_CHARS: usize = 200;

/// `file` (relative to `root`, or absolute) if it is a todo file inside `root`; `root` must be
/// canonical. Returns the file's canonical path and its path relative to `root`.
fn resolve(root: &Path, file: &str) -> Result<(PathBuf, String), String> {
    let file = file.trim();
    let candidate = if Path::new(file).is_absolute() { PathBuf::from(file) } else { root.join(file) };
    // Canonical: `..` and links are resolved before the check, so neither leads outside.
    let path = candidate.canonicalize().map_err(|_| "no such file in your working folder".to_owned())?;
    let relative = path
        .strip_prefix(root)
        .map_err(|_| "it is outside your working folder".to_owned())?
        .to_string_lossy()
        .into_owned();
    let extension = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
    if !TODO_EXTENSIONS.contains(&extension.as_str()) {
        return Err(format!("only {} files hold todos", TODO_EXTENSIONS.join(", ")));
    }
    let meta = std::fs::metadata(&path).map_err(|e| format!("can't read it: {e}"))?;
    if !meta.is_file() {
        return Err("it is not a file".to_owned());
    }
    if meta.len() > TODO_FILE_MAX_BYTES {
        return Err("the file is too large".to_owned());
    }
    Ok((path, relative))
}

fn read(path: &Path) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|e| format!("can't read it: {e}"))
}

/// Checks each item against its file under `root`: the items found (with the file's own text,
/// line and box), and a note for each one that wasn't.
fn check_items(root: &Path, items: &[TodoArg]) -> (Vec<TodoItem>, Vec<String>) {
    let mut files: HashMap<String, Result<(String, String), String>> = HashMap::new();
    let (mut found, mut missing) = (Vec::new(), Vec::new());
    for item in items {
        let file = files
            .entry(item.file.clone())
            .or_insert_with(|| resolve(root, &item.file).and_then(|(path, rel)| Ok((rel, read(&path)?))));
        let result = match file {
            Ok((rel, content)) => goni_core::find_task(content, item.line, &item.text, true)
                .map(|task| TodoItem { file: rel.clone(), line: task.line, text: task.text, done: task.done })
                .ok_or_else(|| "no task line with that text (or more than one)".to_owned()),
            Err(why) => Err(why.clone()),
        };
        match result {
            Ok(todo) if !found.contains(&todo) => found.push(todo),
            Ok(_) => {}
            Err(why) => missing.push(format!("{}:{} \"{}\": {why}", item.file, item.line, item.text)),
        }
    }
    (found, missing)
}

/// The agent's `todos_show`: checks the items and shows those found under its reply.
pub async fn agent_show(
    app: &AppHandle,
    session: &Session,
    title: Option<String>,
    items: Vec<TodoArg>,
) -> Result<String, String> {
    crate::artifacts::check_member(app, session).await?;
    let state = app.state::<AppState>();
    let conv = Conv::new(&session.room_id, session.thread_id.as_deref());
    let message_id = state
        .runs
        .message_id(&session.agent_id, &conv)
        .ok_or("You can show todos only while you are replying to a request in this room.")?;
    if items.is_empty() {
        return Err("Name at least one todo.".to_owned());
    }
    if items.len() > TODO_ITEMS_MAX {
        return Err(format!("Show at most {TODO_ITEMS_MAX} todos at a time."));
    }
    let agent_id = session.agent_id.clone();
    let agent = with_store(&state.store, move |s| s.get_agent(&agent_id)).await.map_err(|e| e.message)?;
    let root = expand_home(&agent.working_dir)
        .canonicalize()
        .map_err(|e| format!("Your working folder can't be opened: {e}"))?;
    let (found, missing) = {
        let root = root.clone();
        tauri::async_runtime::spawn_blocking(move || check_items(&root, &items))
            .await
            .map_err(|e| format!("Could not read the files: {e}"))?
    };
    if found.is_empty() {
        return Err(format!("None of these is a task line in your working folder: {}", missing.join("; ")));
    }
    let title = title.map(|t| t.trim().chars().take(TITLE_MAX_CHARS).collect::<String>()).filter(|t| !t.is_empty());
    let (agent_id, root_text, shown) = (session.agent_id.clone(), root.to_string_lossy().into_owned(), found.len());
    let list = with_store(&state.store, move |s| {
        s.create_todo_list(&message_id, &agent_id, &root_text, title.as_deref(), &found)
    })
    .await
    .map_err(|e| e.message)?;
    state.runs.note_todos(&session.agent_id, &conv, list);
    let mut answer = format!(
        "Showing {shown} todo(s) under your reply. The person ticks them there and Goni marks them in their \
         files, so don't list them again in your reply."
    );
    if !missing.is_empty() {
        answer.push_str(&format!(" Left out: {}.", missing.join("; ")));
    }
    Ok(answer)
}

/// Ticks or clears a todo in its file (only its box changes) and returns the reply it is on.
#[tauri::command]
#[specta::specta]
pub async fn set_todo_done(
    app: AppHandle,
    state: State<'_, AppState>,
    list_id: String,
    index: u32,
    done: bool,
) -> Result<Message, CommandError> {
    let stored = with_store(&state.store, move |s| s.get_todo_list(&list_id)).await?;
    let mut items = stored.list.items.clone();
    let item = items.get(index as usize).cloned().ok_or_else(|| CommandError::invalid("No such todo."))?;
    let root = PathBuf::from(&stored.root);
    let task = tauri::async_runtime::spawn_blocking(move || -> Result<goni_core::FoundTask, String> {
        let (path, _) = resolve(&root, &item.file).map_err(|why| format!("Can't change {}: {why}.", item.file))?;
        let content = read(&path)?;
        let task = goni_core::find_task(&content, item.line, &item.text, false).ok_or_else(|| {
            format!(
                "\"{}\" is no longer a todo in {}: the file changed. Ask the agent to show the list again.",
                item.text, item.file
            )
        })?;
        if task.done != done {
            std::fs::write(&path, goni_core::set_done(&content, &task, done))
                .map_err(|e| format!("Can't change {}: {e}", item.file))?;
        }
        Ok(task)
    })
    .await
    .map_err(|e| CommandError::internal(e.to_string()))?
    .map_err(CommandError::invalid)?;
    if let Some(item) = items.get_mut(index as usize) {
        item.line = task.line;
        item.done = done;
    }
    let (list_id, message_id) = (stored.list.id.clone(), stored.message_id.clone());
    let message = with_store(&state.store, move |s| {
        s.save_todo_items(&list_id, &items)?;
        s.get_message(&message_id)
    })
    .await?;
    let _ = MessageChanged(message.clone()).emit(&app);
    Ok(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("goni-todos-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("Projects")).unwrap();
        dir.canonicalize().unwrap()
    }

    fn arg(file: &str, line: u32, text: &str) -> TodoArg {
        TodoArg { file: file.into(), line, text: text.into() }
    }

    #[test]
    fn keeps_only_task_lines_inside_the_folder() {
        let root = folder("check");
        std::fs::write(root.join("Inbox.md"), "# Inbox\n- [ ] Call the bank\n- [x] Pay rent #home\n").unwrap();
        std::fs::write(root.join("Projects/Goni.md"), "- [ ] Ship todos\n").unwrap();
        std::fs::write(root.join("notes.json"), "- [ ] Not markdown\n").unwrap();
        let outside = folder("outside");
        std::fs::write(outside.join("Secret.md"), "- [ ] Outside\n").unwrap();

        let (found, missing) = check_items(
            &root,
            &[
                arg("Inbox.md", 2, "Call the bank"),
                arg("Inbox.md", 7, "Pay rent"),
                arg("Projects/Goni.md", 1, "Ship todos"),
                arg("Inbox.md", 2, "Call the bank"),
                arg("Inbox.md", 1, "Walk the dog"),
                arg("notes.json", 1, "Not markdown"),
                arg("../goni-todos-outside-x/Secret.md", 1, "Outside"),
                arg(&outside.join("Secret.md").to_string_lossy(), 1, "Outside"),
                arg("Missing.md", 1, "Anything"),
            ],
        );
        let shown: Vec<_> = found.iter().map(|t| (t.file.as_str(), t.line, t.text.as_str(), t.done)).collect();
        assert_eq!(
            shown,
            [
                ("Inbox.md", 2, "Call the bank", false),
                ("Inbox.md", 3, "Pay rent #home", true),
                ("Projects/Goni.md", 1, "Ship todos", false)
            ]
        );
        assert_eq!(missing.len(), 5, "{missing:?}");
        assert!(missing[2].contains("outside your working folder") || missing[2].contains("no such file"));
        assert!(missing[3].contains("outside your working folder"), "{missing:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_folder_is_refused() {
        let root = folder("link");
        let outside = folder("link-target");
        std::fs::write(outside.join("Secret.md"), "- [ ] Outside\n").unwrap();
        std::os::unix::fs::symlink(outside.join("Secret.md"), root.join("Linked.md")).unwrap();
        let (found, missing) = check_items(&root, &[arg("Linked.md", 1, "Outside")]);
        assert!(found.is_empty());
        assert!(missing[0].contains("outside your working folder"), "{missing:?}");
    }
}
