//! Shared memory: what Goni remembers for every agent, Claude and ChatGPT alike.
//!
//! Items agents write start as suggestions I approve, edit or reject (unless I turn on
//! auto-approve). Approved items in an agent's scope go into its prompts: the pinned ones first,
//! then the ones most relevant to the conversation, within a size budget.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{TimestampMs, ValidationError, check};

/// Longest memory, in characters.
pub const MEMORY_TEXT_MAX: usize = 2_000;
/// Most tags on one memory, and the longest tag.
pub const MEMORY_TAGS_MAX: usize = 10;
pub const MEMORY_TAG_MAX: usize = 32;
/// How much memory text goes into one prompt (about 1 000 tokens).
pub const MEMORY_CONTEXT_CHARS: usize = 4_000;

/// Who a memory is for.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MemoryScope {
    /// Every agent, in every room.
    Global,
    /// Every agent, in one room.
    Room { id: String },
    /// One agent, in every room.
    Agent { id: String },
}

impl MemoryScope {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Global => "global",
            Self::Room { .. } => "room",
            Self::Agent { .. } => "agent",
        }
    }

    pub fn id(&self) -> Option<&str> {
        match self {
            Self::Global => None,
            Self::Room { id } | Self::Agent { id } => Some(id),
        }
    }

    pub fn from_parts(kind: &str, id: Option<String>) -> Self {
        match (kind, id) {
            ("room", Some(id)) => Self::Room { id },
            ("agent", Some(id)) => Self::Agent { id },
            _ => Self::Global,
        }
    }

    /// Whether `agent_id` working in `room_id` sees memories of this scope.
    pub fn visible_to(&self, agent_id: &str, room_id: &str) -> bool {
        match self {
            Self::Global => true,
            Self::Room { id } => id == room_id,
            Self::Agent { id } => id == agent_id,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MemoryStatus {
    /// In use: agents see it.
    Approved,
    /// Written by an agent, waiting for me.
    Suggested,
}

impl MemoryStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Approved => "approved",
            Self::Suggested => "suggested",
        }
    }

    pub fn parse(value: &str) -> Self {
        if value == "approved" { Self::Approved } else { Self::Suggested }
    }
}

/// What a suggestion does when I approve it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MemoryAction {
    /// Becomes a new memory.
    Add,
    /// Replaces the text and tags of `target_id`.
    Update,
    /// Deletes `target_id`.
    Forget,
}

impl MemoryAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Add => "add",
            Self::Update => "update",
            Self::Forget => "forget",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "update" => Self::Update,
            "forget" => Self::Forget,
            _ => Self::Add,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub id: String,
    pub text: String,
    pub scope: MemoryScope,
    pub tags: Vec<String>,
    /// The agent that wrote it, and the message it was writing then; `None` when I wrote it.
    pub source_agent_id: Option<String>,
    pub source_message_id: Option<String>,
    pub pinned: bool,
    pub status: MemoryStatus,
    pub action: MemoryAction,
    /// For update and forget suggestions: the memory they change.
    pub target_id: Option<String>,
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
    #[specta(type = specta_typescript::Number)]
    pub updated_at: TimestampMs,
}

/// Trims a memory and checks it is 1..=MEMORY_TEXT_MAX characters.
pub fn memory_text(value: &str) -> Result<String, ValidationError> {
    check("Memory", value, MEMORY_TEXT_MAX, false)
}

/// Trimmed, lowercased, without duplicates or blanks; at most MEMORY_TAGS_MAX of at most
/// MEMORY_TAG_MAX characters each.
pub fn memory_tags(values: &[String]) -> Result<Vec<String>, ValidationError> {
    let mut tags: Vec<String> = Vec::new();
    for value in values {
        let tag = value.trim().trim_start_matches('#').to_lowercase();
        if tag.is_empty() || tags.contains(&tag) {
            continue;
        }
        if tag.chars().count() > MEMORY_TAG_MAX {
            return Err(ValidationError::TooLong { field: "Tag", max: MEMORY_TAG_MAX });
        }
        tags.push(tag);
    }
    if tags.len() > MEMORY_TAGS_MAX {
        return Err(ValidationError::Format { field: "Tags", reason: "can be at most 10" });
    }
    Ok(tags)
}

const STOP_WORDS: &[&str] = &[
    "the", "and", "for", "are", "but", "not", "you", "your", "with", "this", "that", "from", "have", "has", "was",
    "were", "will", "would", "can", "could", "should", "what", "when", "where", "which", "who", "how", "why", "about",
    "into", "then", "than", "them", "they", "their", "there", "here", "just", "also", "please", "some", "any", "all",
    "our", "out", "its", "it's", "let", "lets", "get", "got", "use", "using", "make", "like", "need", "want",
];

/// Most words an FTS query uses.
const QUERY_WORDS: usize = 16;

/// An FTS5 query for `text`: its distinctive words, quoted (so no FTS syntax gets through) and
/// joined with OR. With `prefix`, each word also matches longer words (for search-as-you-type).
/// `None` when nothing is worth searching for.
pub fn fts_query(text: &str, prefix: bool) -> Option<String> {
    let mut words: Vec<String> = Vec::new();
    for word in text.split(|c: char| !c.is_alphanumeric()) {
        let word = word.to_lowercase();
        let long_enough = word.chars().count() >= if prefix { 1 } else { 3 };
        if long_enough && !STOP_WORDS.contains(&word.as_str()) && !words.contains(&word) {
            words.push(word);
        }
        if words.len() == QUERY_WORDS {
            break;
        }
    }
    if words.is_empty() {
        return None;
    }
    let star = if prefix { "*" } else { "" };
    Some(words.iter().map(|w| format!("\"{w}\"{star}")).collect::<Vec<_>>().join(" OR "))
}

/// What goes into a prompt: pinned memories first, then relevant ones, without repeats, while
/// they fit in `budget` characters.
pub fn pick_for_context(pinned: Vec<Memory>, relevant: Vec<Memory>, budget: usize) -> Vec<Memory> {
    let mut picked: Vec<Memory> = Vec::new();
    let mut used = 0;
    for memory in pinned.into_iter().chain(relevant) {
        if picked.iter().any(|m| m.id == memory.id) {
            continue;
        }
        let size = memory.text.chars().count();
        if used + size > budget {
            continue;
        }
        used += size;
        picked.push(memory);
    }
    picked
}

/// One item to import, with tags from the heading it was under.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportItem {
    pub text: String,
    pub tags: Vec<String>,
}

/// Paragraphs longer than this are split into sentences.
const PARAGRAPH_MAX: usize = 400;

/// Splits memories copied out of ChatGPT ("Manage memories") or Claude (memory settings), or a
/// text, Markdown or JSON file, into items to review.
///
/// JSON: an array of strings, or of objects with a `content`, `text`, `memory` or `value` field,
/// possibly under a top-level field. Text: one item per bullet or line in a list, one per
/// paragraph otherwise (long paragraphs by sentence). Headings become tags for what follows.
pub fn split_import(input: &str) -> Vec<ImportItem> {
    let trimmed = input.trim();
    let items = match serde_json::from_str::<serde_json::Value>(trimmed) {
        Ok(value) if value.is_array() || value.is_object() => {
            let mut texts = Vec::new();
            collect_json(&value, &mut texts);
            texts.into_iter().map(|text| ImportItem { text, tags: Vec::new() }).collect()
        }
        _ => split_text(trimmed),
    };
    let mut unique: Vec<ImportItem> = Vec::new();
    for mut item in items {
        item.text = item.text.trim().chars().take(MEMORY_TEXT_MAX).collect();
        if item.text.chars().count() >= 3 && !unique.iter().any(|u| u.text == item.text) {
            unique.push(item);
        }
    }
    unique
}

fn collect_json(value: &serde_json::Value, out: &mut Vec<String>) {
    use serde_json::Value;
    match value {
        Value::String(s) => out.push(s.clone()),
        Value::Array(items) => items.iter().for_each(|item| collect_json(item, out)),
        Value::Object(map) => {
            let text = ["content", "text", "memory", "value"].iter().find_map(|k| map.get(*k).and_then(Value::as_str));
            match text {
                Some(text) => out.push(text.to_owned()),
                // A wrapper object: look inside its lists.
                None => map.values().filter(|v| v.is_array()).for_each(|v| collect_json(v, out)),
            }
        }
        _ => {}
    }
}

fn split_text(text: &str) -> Vec<ImportItem> {
    let mut items = Vec::new();
    let mut tags: Vec<String> = Vec::new();
    let mut paragraph: Vec<String> = Vec::new();

    let flush = |paragraph: &mut Vec<String>, tags: &[String], items: &mut Vec<ImportItem>| {
        if paragraph.is_empty() {
            return;
        }
        let joined = paragraph.join(" ");
        paragraph.clear();
        let parts = if joined.chars().count() > PARAGRAPH_MAX { sentences(&joined) } else { vec![joined] };
        items.extend(parts.into_iter().map(|text| ImportItem { text, tags: tags.to_vec() }));
    };

    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            flush(&mut paragraph, &tags, &mut items);
            continue;
        }
        if let Some(heading) = heading(line) {
            flush(&mut paragraph, &tags, &mut items);
            tags = memory_tags(&[heading]).unwrap_or_default();
            continue;
        }
        if let Some(bullet) = bullet(line) {
            flush(&mut paragraph, &tags, &mut items);
            items.push(ImportItem { text: bullet.to_owned(), tags: tags.clone() });
        } else {
            paragraph.push(line.to_owned());
        }
    }
    flush(&mut paragraph, &tags, &mut items);
    items
}

/// `# Work`, `**Work context**` or `Work:` alone on a line → its text as a tag.
fn heading(line: &str) -> Option<String> {
    let text = if let Some(rest) = line.strip_prefix('#') {
        rest.trim_start_matches('#').trim()
    } else if let Some(inner) = line.strip_prefix("**").and_then(|l| l.strip_suffix("**")) {
        inner.trim()
    } else {
        line.strip_suffix(':')?.trim()
    };
    let words = text.split_whitespace().count();
    (!text.is_empty() && words <= 4 && text.chars().count() <= MEMORY_TAG_MAX).then(|| text.to_lowercase())
}

/// The text of a list item: `- x`, `* x`, `• x`, `1. x`, `1) x`.
fn bullet(line: &str) -> Option<&str> {
    for marker in ["- ", "* ", "• ", "– "] {
        if let Some(rest) = line.strip_prefix(marker) {
            return Some(rest.trim());
        }
    }
    let digits = line.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 && digits <= 3 {
        let rest = &line[digits..];
        if let Some(rest) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
            return Some(rest.trim());
        }
    }
    None
}

fn sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let chars: Vec<char> = text.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        current.push(*c);
        let ends = matches!(c, '.' | '!' | '?') && chars.get(i + 1).is_none_or(|n| n.is_whitespace());
        if ends {
            out.push(current.trim().to_owned());
            current.clear();
        }
    }
    if !current.trim().is_empty() {
        out.push(current.trim().to_owned());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory(id: &str, text: &str) -> Memory {
        Memory {
            id: id.into(),
            text: text.into(),
            scope: MemoryScope::Global,
            tags: vec![],
            source_agent_id: None,
            source_message_id: None,
            pinned: false,
            status: MemoryStatus::Approved,
            action: MemoryAction::Add,
            target_id: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn scopes_are_visible_to_the_right_agents() {
        assert!(MemoryScope::Global.visible_to("a", "r"));
        assert!(MemoryScope::Room { id: "r".into() }.visible_to("a", "r"));
        assert!(!MemoryScope::Room { id: "r2".into() }.visible_to("a", "r"));
        assert!(MemoryScope::Agent { id: "a".into() }.visible_to("a", "r"));
        assert!(!MemoryScope::Agent { id: "b".into() }.visible_to("a", "r"));
        assert_eq!(MemoryScope::from_parts("room", Some("r".into())), MemoryScope::Room { id: "r".into() });
        assert_eq!(MemoryScope::from_parts("room", None), MemoryScope::Global);
    }

    #[test]
    fn tags_are_cleaned() {
        let tags = memory_tags(&[" Work ".into(), "#work".into(), "".into(), "Rust".into()]).unwrap();
        assert_eq!(tags, ["work", "rust"]);
        assert!(memory_tags(&["x".repeat(33)]).is_err());
        assert!(memory_tags(&(0..11).map(|i| i.to_string()).collect::<Vec<_>>()).is_err());
        assert!(memory_text("  ").is_err());
    }

    #[test]
    fn fts_queries_keep_distinctive_words_and_no_syntax() {
        assert_eq!(
            fts_query("What is the deploy plan for Goni?", false).as_deref(),
            Some(r#""deploy" OR "plan" OR "goni""#)
        );
        assert_eq!(fts_query("ty", true).as_deref(), Some(r#""ty"*"#));
        assert_eq!(fts_query(r#"NEAR("a" b) OR *"#, false).as_deref(), Some(r#""near""#));
        assert_eq!(fts_query("is it ok?", false), None);
    }

    #[test]
    fn context_takes_pinned_first_within_budget() {
        let picked = pick_for_context(
            vec![memory("p", "pinned fact")],
            vec![memory("p", "pinned fact"), memory("big", &"x".repeat(100)), memory("r", "relevant")],
            30,
        );
        assert_eq!(picked.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["p", "r"]);
    }

    #[test]
    fn splits_chatgpt_style_lists() {
        let text = "Prefers TypeScript strict mode.\nLives in Tbilisi.\n\n- Works on Goni\n• Likes short answers";
        let items: Vec<String> = split_import(text).into_iter().map(|i| i.text).collect();
        // Plain lines in one paragraph join; a short paragraph stays one item.
        assert_eq!(
            items,
            ["Prefers TypeScript strict mode. Lives in Tbilisi.", "Works on Goni", "Likes short answers"]
        );
    }

    #[test]
    fn splits_claude_style_sections_with_headings_as_tags() {
        let long = "Beka builds Goni, a desktop app for AI agents. ".repeat(10);
        let text = format!("**Work context**\n{long}\n\n## Personal\n1. Speaks Georgian and English\n2) Drinks tea");
        let items = split_import(&text);
        assert_eq!(items[0].tags, ["work context"]);
        assert_eq!(items[0].text, "Beka builds Goni, a desktop app for AI agents.");
        assert_eq!(items.len(), 3, "the repeated sentence is kept once: {items:?}");
        assert_eq!(items[1], ImportItem { text: "Speaks Georgian and English".into(), tags: vec!["personal".into()] });
        assert_eq!(items[2].text, "Drinks tea");
    }

    #[test]
    fn splits_json_lists() {
        let items = split_import(r#"{"memories": [{"content": "Uses a Mac"}, "Likes Rust", {"id": 3}]}"#);
        assert_eq!(items.iter().map(|i| i.text.as_str()).collect::<Vec<_>>(), ["Uses a Mac", "Likes Rust"]);
        assert!(split_import("   ").is_empty());
    }
}
