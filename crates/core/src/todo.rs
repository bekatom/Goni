//! Todo lists an agent shows from Markdown files in its working folder (`- [ ] Call the bank`),
//! which I tick in Goni. Goni then changes only the box of that line in the file.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Most items in one list.
pub const TODO_ITEMS_MAX: usize = 200;
/// Largest file Goni reads or changes for a todo.
pub const TODO_FILE_MAX_BYTES: u64 = 5 * 1024 * 1024;
/// Files a todo may live in.
pub const TODO_EXTENSIONS: &[&str] = &["md", "markdown", "txt"];

/// One todo: a task line in a file under the agent's working folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TodoItem {
    /// The file, relative to the folder the list was made in.
    pub file: String,
    /// Its line, counted from 1, when it was last seen.
    pub line: u32,
    /// The task's text as it is in the file, without the box.
    pub text: String,
    pub done: bool,
}

/// A list of todos an agent showed under a reply.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TodoList {
    pub id: String,
    pub title: Option<String>,
    pub items: Vec<TodoItem>,
}

/// A task line: `- [ ] text`, `* [x] text`, `1. [ ] text`, indented or not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskLine<'a> {
    /// Byte offset of the mark inside the box (the space or the `x`).
    pub mark: usize,
    pub done: bool,
    pub text: &'a str,
}

/// The task on `line` (one line, without its line break), if it is one.
pub fn task_line(line: &str) -> Option<TaskLine<'_>> {
    let start = line.len() - line.trim_start_matches([' ', '\t']).len();
    let rest = &line[start..];
    let marker = if rest.starts_with(['-', '*', '+']) {
        1
    } else {
        let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        if digits == 0 || digits > 9 || !rest[digits..].starts_with(['.', ')']) {
            return None;
        }
        digits + 1
    };
    let after = &rest[marker..];
    let box_at = after.len() - after.trim_start_matches(' ').len();
    if box_at == 0 {
        return None;
    }
    let boxed = &after[box_at..];
    let done = match boxed.as_bytes() {
        [b'[', b' ', b']', ..] => false,
        [b'[', b'x' | b'X', b']', ..] => true,
        _ => return None,
    };
    let text = &boxed[3..];
    if !(text.is_empty() || text.starts_with([' ', '\t'])) {
        return None;
    }
    Some(TaskLine { mark: start + marker + box_at + 1, done, text: text.trim() })
}

/// Whitespace runs as one space, so a reflowed or re-indented task still matches.
fn squash(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The lines of `content` without their line breaks, with the byte offset each starts at.
fn lines_with_offsets(content: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut offset = 0;
    content.split_inclusive('\n').map(move |raw| {
        let start = offset;
        offset += raw.len();
        (start, raw.trim_end_matches(['\n', '\r']))
    })
}

/// A task found in a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundTask {
    /// Counted from 1.
    pub line: u32,
    pub text: String,
    pub done: bool,
    /// Byte offset of the mark in the whole file.
    mark: usize,
}

/// Finds the task an item names: on `line` if that line still holds it, else the one task line
/// in the file with that text. With `loose`, a task line whose text contains `text` also counts
/// (an agent may leave out a task's tags or dates). `None` when there is no such task or more
/// than one would match.
pub fn find_task(content: &str, line: u32, text: &str, loose: bool) -> Option<FoundTask> {
    let wanted = squash(text);
    if wanted.is_empty() {
        return None;
    }
    let matches = |task: &TaskLine<'_>, loose: bool| {
        let have = squash(task.text);
        have == wanted || (loose && have.contains(&wanted))
    };
    let tasks: Vec<(u32, usize, TaskLine<'_>)> = lines_with_offsets(content)
        .enumerate()
        .filter_map(|(i, (start, l))| task_line(l).map(|t| (i as u32 + 1, start, t)))
        .collect();
    let found = |(n, start, task): &(u32, usize, TaskLine<'_>)| FoundTask {
        line: *n,
        text: task.text.to_owned(),
        done: task.done,
        mark: start + task.mark,
    };
    for pass_loose in if loose { [false, true].as_slice() } else { [false].as_slice() } {
        if let Some(at_line) = tasks.iter().find(|(n, _, t)| *n == line && matches(t, *pass_loose)) {
            return Some(found(at_line));
        }
        let mut same = tasks.iter().filter(|(_, _, t)| matches(t, *pass_loose));
        if let (Some(only), None) = (same.next(), same.next()) {
            return Some(found(only));
        }
    }
    None
}

/// `content` with `task`'s box ticked or cleared; nothing else changes.
pub fn set_done(content: &str, task: &FoundTask, done: bool) -> String {
    let mut out = content.to_owned();
    if out.is_char_boundary(task.mark) && out.is_char_boundary(task.mark + 1) {
        out.replace_range(task.mark..task.mark + 1, if done { "x" } else { " " });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_task_lines() {
        let t = task_line("- [ ] Call the bank").unwrap();
        assert_eq!((t.done, t.text, t.mark), (false, "Call the bank", 3));
        let t = task_line("    * [x] Pay rent  ").unwrap();
        assert_eq!((t.done, t.text), (true, "Pay rent"));
        assert_eq!(task_line("12. [X] Ship it").map(|t| t.done), Some(true));
        assert_eq!(task_line("+ [ ]").map(|t| t.text), Some(""));
        for not_a_task in ["- [] x", "-[ ] x", "- [/] half", "- [ ]x", "[ ] x", "text - [ ] x", "- item", "1 [ ] x"] {
            assert!(task_line(not_a_task).is_none(), "{not_a_task}");
        }
    }

    const NOTE: &str = "# Inbox\r\n\r\n- [ ] Call the bank\r\n  - [x] Pay rent #home 📅 2026-12-20\r\n- [ ] Call the bank\n- [ ] Email Ana\n";

    #[test]
    fn finds_a_task_by_line_then_by_text() {
        assert_eq!(find_task(NOTE, 6, "Email Ana", false).map(|t| t.line), Some(6));
        // Moved: found by its text when it is the only one.
        assert_eq!(find_task(NOTE, 2, "Email  Ana", false).map(|t| t.line), Some(6));
        // Two tasks with that text: only the line names it.
        assert_eq!(find_task(NOTE, 5, "Call the bank", false).map(|t| t.line), Some(5));
        assert!(find_task(NOTE, 1, "Call the bank", false).is_none());
        // Loose: the agent left out the tags and the date; the file's text is kept.
        assert!(find_task(NOTE, 4, "Pay rent", false).is_none());
        let rent = find_task(NOTE, 9, "Pay rent", true).unwrap();
        assert_eq!((rent.line, rent.done, rent.text.as_str()), (4, true, "Pay rent #home 📅 2026-12-20"));
        assert!(find_task(NOTE, 1, "Walk the dog", true).is_none());
        assert!(find_task(NOTE, 1, "  ", true).is_none());
    }

    #[test]
    fn changes_only_the_box() {
        let bank = find_task(NOTE, 3, "Call the bank", false).unwrap();
        let ticked = set_done(NOTE, &bank, true);
        assert_eq!(ticked, NOTE.replacen("- [ ] Call the bank\r\n", "- [x] Call the bank\r\n", 1));
        let rent = find_task(&ticked, 4, "Pay rent #home 📅 2026-12-20", false).unwrap();
        let cleared = set_done(&ticked, &rent, false);
        assert!(cleared.contains("  - [ ] Pay rent #home 📅 2026-12-20\r\n"));
        assert_eq!(cleared.len(), NOTE.len());
    }
}
