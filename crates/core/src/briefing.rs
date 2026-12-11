//! The daily briefing: what happened in a period and what needs me, gathered from what Goni
//! already stores.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{AccountLimit, TimestampMs, UsageTotals};

/// Characters of an item's text kept.
pub const BRIEFING_TEXT_CHARS: usize = 200;
/// How far back open questions are looked for, whatever the period.
pub const OPEN_QUESTIONS_MS: TimestampMs = 7 * 24 * 60 * 60 * 1000;
/// Most items in one section.
pub const BRIEFING_SECTION_MAX: u32 = 50;

/// One line of the briefing, and where it happened so it can be opened there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BriefingItem {
    /// Unique within its section.
    pub key: String,
    #[specta(type = specta_typescript::Number)]
    pub at: TimestampMs,
    pub agent_id: Option<String>,
    pub room_id: Option<String>,
    pub thread_id: Option<String>,
    pub message_id: Option<String>,
    /// The artifact, memory or scheduled job it is about.
    pub target_id: Option<String>,
    /// The latest reply's first line, an artifact's title, a memory, a question, an error.
    pub text: String,
    /// More about it: "created" or "updated" for an artifact, a job's title.
    pub detail: Option<String>,
    /// How many: replies in a conversation, versions of an artifact; 1 otherwise.
    pub count: u32,
}

/// What happened between `since` and `until`, and what needs me now.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Briefing {
    #[specta(type = specta_typescript::Number)]
    pub since: TimestampMs,
    #[specta(type = specta_typescript::Number)]
    pub until: TimestampMs,
    // Done.
    /// Finished replies by room and agent, busiest first.
    pub conversations: Vec<BriefingItem>,
    /// Artifacts created or changed.
    pub artifacts: Vec<BriefingItem>,
    /// Memories saved.
    pub memories: Vec<BriefingItem>,
    /// Scheduled jobs that ran.
    pub jobs_ran: Vec<BriefingItem>,
    // Problems.
    /// Failed replies no one has answered since, from the last 7 days, not dismissed.
    pub failures: Vec<BriefingItem>,
    /// Replies stopped in the period that no reply has followed.
    pub stopped: Vec<BriefingItem>,
    /// Jobs whose last run could not start.
    pub job_errors: Vec<BriefingItem>,
    // Coming up.
    /// Jobs due in the 24 hours after `until`.
    pub upcoming: Vec<BriefingItem>,
    pub paused_jobs: u32,
    // Needs me.
    /// Agents' questions I haven't answered, from the last 7 days.
    pub questions: Vec<BriefingItem>,
    // Usage.
    pub usage: UsageTotals,
    /// Every account's limit windows, as last seen.
    pub limits: Vec<AccountLimit>,
}

/// The first line of a text with Markdown marks taken off, at most `max` characters.
pub fn first_line(text: &str, max: usize) -> String {
    let line = text
        .lines()
        .map(|l| l.trim().trim_start_matches(['#', '>', '-', '*', ' ']).trim())
        .find(|l| !l.is_empty() && !l.starts_with("```"))
        .unwrap_or_default()
        .replace(['*', '`'], "");
    shorten(&line, max)
}

/// A reply's headline: its first Markdown heading, even one written straight after a sentence
/// (agents' progress notes run into the report: "…sending it now.# Report"); else its first line.
pub fn headline(text: &str, max: usize) -> String {
    let in_code = |upto: usize| text[..upto].matches("```").count() % 2 == 1;
    let heading = text.match_indices('#').map(|(i, _)| i).find(|&i| {
        let before = text[..i].chars().next_back();
        let at_start = before.is_none_or(|c| c == '\n') || (matches!(before, Some('.' | '!' | '?' | ':')));
        let marks = text[i..].chars().take_while(|c| *c == '#').count();
        at_start && marks <= 6 && text[i + marks..].starts_with(' ') && !in_code(i)
    });
    match heading {
        Some(i) => first_line(&text[i..], max),
        None => first_line(text, max),
    }
}

/// At most `max` characters of a text, on one line, with "…" when cut.
pub fn shorten_text(text: &str, max: usize) -> String {
    shorten(&text.split_whitespace().collect::<Vec<_>>().join(" "), max)
}

fn shorten(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut cut: String = text.chars().take(max.saturating_sub(1)).collect();
    cut = cut.trim_end().to_owned();
    cut.push('…');
    cut
}

/// The text without code blocks, inline code without its `?`s, and links reduced to their words:
/// what is left can be read for sentences without a URL's or code's `?` passing for a question.
fn prose(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_fence = false;
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let mut chars = line.chars().peekable();
        let mut in_code = false;
        while let Some(c) = chars.next() {
            match c {
                '`' => in_code = !in_code,
                '?' if in_code => {}
                _ if in_code => out.push(c),
                // `[words](url)` → `words`: the `(url)` right after `]` is dropped.
                ']' if chars.peek() == Some(&'(') => {
                    let mut depth = 0;
                    for c in chars.by_ref() {
                        match c {
                            '(' => depth += 1,
                            ')' => {
                                depth -= 1;
                                if depth == 0 {
                                    break;
                                }
                            }
                            _ => {}
                        }
                    }
                }
                '[' | ']' | '*' | '_' => {}
                _ => out.push(c),
            }
        }
        out.push('\n');
    }
    // Bare URLs.
    out.split_inclusive(char::is_whitespace)
        .filter(|w| !(w.starts_with("http://") || w.starts_with("https://") || w.starts_with("<http")))
        .collect()
}

/// Sentences of the text: split after `.`, `!` or `?` followed by a space, and at line ends.
fn sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        let mut current = String::new();
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            current.push(c);
            if matches!(c, '.' | '!' | '?') && chars.peek().is_none_or(|n| n.is_whitespace()) {
                out.push(current.trim().to_owned());
                current.clear();
            }
        }
        if !current.trim().is_empty() {
            out.push(current.trim().to_owned());
        }
    }
    out.retain(|s| !s.is_empty());
    out
}

/// Sentences at the end of a reply that are read for a question.
const QUESTION_TAIL: usize = 3;

/// The question an agent's reply ends by asking me, if any: one of its last few sentences
/// that ends with `?`. Links and code don't count.
pub fn open_question(body: &str) -> Option<String> {
    let sentences = sentences(&prose(body));
    let tail = sentences.len().saturating_sub(QUESTION_TAIL);
    let question = sentences[tail..].iter().rev().find(|s| s.ends_with('?') && s.chars().count() > 3)?;
    let question = question.trim_start_matches(['-', '>', '#', ' ']).split_whitespace().collect::<Vec<_>>().join(" ");
    Some(shorten(&question, BRIEFING_TEXT_CHARS))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_question_a_reply_ends_with() {
        assert_eq!(
            open_question("I've drafted it.\n\nShould I mark it as replaced by Goni, or drop it?").as_deref(),
            Some("Should I mark it as replaced by Goni, or drop it?")
        );
        // Not the last sentence, but one of the last few.
        assert_eq!(
            open_question(
                "Found one result. Want it under `Projects/` or as a bookmark with a task to check eligibility? I \
                 haven't saved anything yet."
            )
            .as_deref(),
            Some("Want it under Projects/ or as a bookmark with a task to check eligibility?")
        );
        assert_eq!(
            open_question("- **Do you want me to go ahead on those terms?**").as_deref(),
            Some("Do you want me to go ahead on those terms?")
        );
        // A question early on, then a report: answered by the reply itself.
        assert_eq!(
            open_question("Why did it fail? The cache was stale. I cleared it. Then I re-ran the build. All green."),
            None
        );
    }

    #[test]
    fn links_and_code_are_not_questions() {
        let sources = "Sources:\n- [IBKR: Shorting](https://ibkb.example.com/node?id=3419)\n- \
                       [Cartu Bank](https://www.cartubank.ge/index.php?m=397)\n- https://example.com/a?b=c";
        assert_eq!(open_question(sources), None);
        assert_eq!(open_question("Run this:\n```sh\nls ?\n```\nThat lists it."), None);
        assert_eq!(open_question("Use `a ?? b` there."), None);
        assert_eq!(open_question(""), None);
        assert_eq!(open_question("?"), None);
    }

    #[test]
    fn headlines_prefer_a_heading() {
        assert_eq!(
            headline("Research is done; sending the email now.# 🟢 GREEN: no need to leave\nDetails", 100),
            "🟢 GREEN: no need to leave"
        );
        assert_eq!(headline("Intro line\n\n## Market Brief\ntext", 100), "Market Brief");
        assert_eq!(headline("Just a reply.", 100), "Just a reply.");
        // Not headings: an issue number, a hash in code, a hashtag.
        assert_eq!(headline("Fixed #123 today.", 100), "Fixed #123 today.");
        assert_eq!(headline("Done.\n```sh\n# comment\n```", 100), "Done.");
        assert_eq!(headline("Tagged #goni", 100), "Tagged #goni");
    }

    #[test]
    fn first_lines_lose_markdown_and_length() {
        assert_eq!(first_line("\n## **Plan** for `today`\nmore", 50), "Plan for today");
        assert_eq!(first_line("```\ncode\n```\nAfter", 50), "code");
        assert_eq!(first_line("abcdefghij", 5), "abcd…");
        assert_eq!(first_line("", 5), "");
    }
}
