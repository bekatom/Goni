//! A Gmail draft as I see it before it is sent. Goni reads it from Gmail itself, not from what
//! the agent says it wrote, and shows everything the people it goes to would get.

use serde_json::{Value, json};

use crate::Tool;
use crate::oauth::from_base64url;

/// Goni's own tool: sends a draft after I press Send on it.
pub const SEND_DRAFT: &str = "send_draft";

pub(crate) fn send_draft_tool() -> Tool {
    Tool {
        name: SEND_DRAFT.into(),
        description: "Sends a draft from Gmail. This is the only way to send email: write it with create_draft \
                      first (also for a reply), then call this with the draft's id. The person sees the whole email \
                      and it goes out only if they press Send."
            .into(),
        schema: json!({
            "type": "object",
            "properties": { "draftId": { "type": "string", "description": "The draft's id, from create_draft or list_drafts." } },
            "required": ["draftId"],
        }),
        writes: true,
    }
}

/// Two reads of a draft are equal only if nothing in it changed: Gmail gives a draft a new
/// message id at every edit.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Draft {
    pub(crate) id: String,
    message_id: String,
    pub from: String,
    pub to: String,
    pub cc: String,
    pub bcc: String,
    pub reply_to: String,
    pub subject: String,
    /// What most mail programs show, as plain text with the addresses of its links.
    pub text: String,
    /// The plain version, when it says something else.
    pub plain: Option<String>,
    /// Names and sizes.
    pub attachments: Vec<String>,
}

impl Draft {
    /// Reads Gmail's answer to `drafts.get` with `format=full`.
    pub(crate) fn read(answer: &Value) -> Option<Self> {
        let message = &answer["message"];
        let payload = &message["payload"];
        let header = |name: &str| {
            let all = payload["headers"].as_array().into_iter().flatten();
            all.filter(|h| h["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(name)))
                .filter_map(|h| h["value"].as_str())
                .filter(|v| !v.trim().is_empty())
                .collect::<Vec<_>>()
                .join(", ")
        };
        let mut body = Body::default();
        body.add(payload);
        let html = body.html.map(|html| html_to_text(&html));
        let (text, plain) = match (html, body.plain) {
            (Some(html), Some(plain)) if words(&html) != words(&plain) => (html, Some(plain)),
            (Some(html), _) => (html, None),
            (None, plain) => (plain.unwrap_or_default(), None),
        };
        Some(Self {
            id: answer["id"].as_str()?.to_owned(),
            message_id: message["id"].as_str()?.to_owned(),
            from: header("From"),
            to: header("To"),
            cc: header("Cc"),
            bcc: header("Bcc"),
            reply_to: header("Reply-To"),
            subject: header("Subject"),
            text: text.trim().to_owned(),
            plain: plain.map(|p| p.trim().to_owned()),
            attachments: body.attachments,
        })
    }

    pub fn has_recipient(&self) -> bool {
        [&self.to, &self.cc, &self.bcc].into_iter().any(|people| people.contains('@'))
    }

    /// Everything in it, as a label and its value each.
    pub fn details(&self) -> Vec<(&'static str, String)> {
        let or = |text: &str, none: &str| if text.is_empty() { none.to_owned() } else { text.to_owned() };
        let mut all = vec![("From", self.from.clone()), ("To", self.to.clone())];
        all.extend([("Cc", self.cc.clone()), ("Bcc", self.bcc.clone()), ("Replies go to", self.reply_to.clone())]);
        all.retain(|(_, value)| !value.is_empty());
        all.push(("Subject", or(&self.subject, "(none)")));
        if !self.attachments.is_empty() {
            all.push(("Attachments", self.attachments.join(", ")));
        }
        all.push(("Text", or(&self.text, "(empty)")));
        if let Some(plain) = &self.plain {
            all.push(("Its plain version says something else", or(plain, "(empty)")));
        }
        all
    }
}

#[derive(Default)]
struct Body {
    plain: Option<String>,
    html: Option<String>,
    attachments: Vec<String>,
}

impl Body {
    fn add(&mut self, part: &Value) {
        let kind = part["mimeType"].as_str().unwrap_or_default().to_ascii_lowercase();
        let parts = part["parts"].as_array().map(Vec::as_slice).unwrap_or_default();
        let name = part["filename"].as_str().unwrap_or_default();
        let body = &part["body"];
        let is_text = name.is_empty() && body["attachmentId"].is_null();
        let slot = match kind.as_str() {
            "text/plain" if is_text => &mut self.plain,
            "text/html" if is_text => &mut self.html,
            _ if kind.starts_with("multipart/") => {
                parts.iter().for_each(|p| self.add(p));
                return;
            }
            // Anything that isn't text is named, so nothing goes out unseen.
            _ => {
                let size = body["size"].as_u64().unwrap_or(0).div_ceil(1024);
                let name = if name.is_empty() { kind.as_str() } else { name };
                self.attachments.push(format!("{name} ({size} KB)"));
                return;
            }
        };
        let text = match body["data"].as_str() {
            Some(data) => from_base64url(data)
                .map_or_else(|| "[Goni could not read this part]".into(), |b| String::from_utf8_lossy(&b).into_owned()),
            None => String::new(),
        };
        match slot {
            Some(before) => {
                before.push('\n');
                before.push_str(&text);
            }
            None => *slot = Some(text),
        }
    }
}

/// Only its letters and digits: two versions with the same ones say the same.
fn words(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// HTML as text. Links show where they go; text a mail program would hide is shown too.
fn html_to_text(html: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    let mut link: Option<(String, usize)> = None;
    while let Some(start) = rest.find('<') {
        push_text(&mut out, &rest[..start]);
        rest = &rest[start..];
        if let Some(comment) = rest.strip_prefix("<!--") {
            rest = comment.find("-->").map_or("", |end| &comment[end + 3..]);
            continue;
        }
        if !rest[1..].starts_with(|c: char| c.is_ascii_alphabetic() || c == '/' || c == '!') {
            out.push('<');
            rest = &rest[1..];
            continue;
        }
        let Some(end) = tag_end(rest) else {
            push_text(&mut out, rest);
            rest = "";
            break;
        };
        let tag = &rest[1..end];
        rest = &rest[end + 1..];
        let name: String =
            tag.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '/').collect::<String>().to_ascii_lowercase();
        match name.trim_end_matches('/') {
            skipped @ ("style" | "script" | "title") => {
                let close = format!("</{skipped}");
                let lower = rest.to_ascii_lowercase();
                rest = lower.find(&close).map_or("", |at| &rest[at..]);
            }
            "a" => link = attribute(tag, "href").map(|to| (to, out.len())),
            "/a" => {
                if let Some((to, from)) = link.take() {
                    let to = to.strip_prefix("mailto:").unwrap_or(&to);
                    if out.get(from..).is_some_and(|shown| shown.trim() != to) {
                        out.push_str(&format!(" ({to})"));
                    }
                }
            }
            "img" => out.push_str(&attribute(tag, "src").map_or("[picture]".into(), |src| format!("[picture: {src}]"))),
            "li" => out.push_str("\n- "),
            "br" | "/p" | "/div" | "/tr" | "/li" | "/ul" | "/ol" | "/h1" | "/h2" | "/h3" | "/h4" | "/blockquote"
            | "div" | "p" | "hr" => {
                if !out.ends_with("\n\n") {
                    out.push('\n');
                }
            }
            "td" | "th" => out.push(' '),
            _ => {}
        }
    }
    push_text(&mut out, rest);
    out.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim().to_owned()
}

/// Where the tag at the start of `text` ends: a `>` inside quotes doesn't end it.
fn tag_end(text: &str) -> Option<usize> {
    let mut quote = None;
    text.char_indices().find_map(|(at, c)| {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (None, '"' | '\'') => quote = Some(c),
            (None, '>') => return Some(at),
            _ => {}
        }
        None
    })
}

fn attribute(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let at = lower.match_indices(name).map(|(at, _)| at).find(|at| {
        lower[..*at].ends_with(|c: char| c.is_ascii_whitespace() || c == '"' || c == '\'')
            && lower[at + name.len()..].trim_start().starts_with('=')
    })?;
    let value = tag[at + name.len()..].trim_start().strip_prefix('=')?.trim_start();
    let value = match value.chars().next()? {
        q @ ('"' | '\'') => value[1..].split(q).next()?,
        _ => value.split_ascii_whitespace().next()?,
    };
    Some(unescape(value.trim())).filter(|v| !v.is_empty())
}

/// Adds text between tags, its spaces and line breaks run together as in a browser.
fn push_text(out: &mut String, text: &str) {
    for c in unescape(text).chars() {
        if !c.is_whitespace() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with([' ', '\n']) {
            out.push(' ');
        }
    }
}

fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest.char_indices().take(12).find(|(_, c)| *c == ';').map(|(i, _)| i);
        let found = end.and_then(|end| {
            let name = &rest[1..end];
            let c = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => ' ',
                _ => {
                    let number = name.strip_prefix('#')?;
                    let code = match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => number.parse().ok()?,
                    };
                    char::from_u32(code)?
                }
            };
            Some((c, end))
        });
        match found {
            Some((c, end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(text: &str) -> Value {
        json!({ "size": text.len(), "data": goni_core::base64_encode(text.as_bytes()).replace('+', "-").replace('/', "_") })
    }

    fn draft(parts: Value) -> Draft {
        let headers = json!([
            { "name": "to", "value": "Ana <ana@example.com>" }, { "name": "Bcc", "value": "bo@example.com" },
            { "name": "Subject", "value": "Lunch" }, { "name": "Reply-To", "value": "x@example.com" },
        ]);
        let payload = json!({ "mimeType": "multipart/mixed", "headers": headers, "parts": parts });
        Draft::read(&json!({ "id": "r1", "message": { "id": "m1", "payload": payload } })).unwrap()
    }

    #[test]
    fn the_card_shows_everyone_it_goes_to_and_every_part() {
        let shown = draft(json!([
            { "mimeType": "multipart/alternative", "parts": [
                { "mimeType": "text/plain", "filename": "", "body": data("Hi Ana, გამარჯობა") },
                { "mimeType": "text/html", "filename": "", "body": data("<div>Hi <b>Ana</b>, გამარჯობა</div>") },
            ] },
            { "mimeType": "application/pdf", "filename": "bill.pdf", "body": { "attachmentId": "a", "size": 2000 } },
            { "mimeType": "message/rfc822", "filename": "", "body": { "size": 10 } },
        ]));
        assert_eq!(
            shown.details(),
            [
                ("To", "Ana <ana@example.com>".to_owned()),
                ("Bcc", "bo@example.com".to_owned()),
                ("Replies go to", "x@example.com".to_owned()),
                ("Subject", "Lunch".to_owned()),
                ("Attachments", "bill.pdf (2 KB), message/rfc822 (1 KB)".to_owned()),
                ("Text", "Hi Ana, გამარჯობა".to_owned()),
            ]
        );
        assert!(shown.has_recipient() && !Draft::default().has_recipient());
    }

    #[test]
    fn a_plain_version_that_says_something_else_is_shown_too() {
        let shown = draft(json!([
            { "mimeType": "text/plain", "body": data("See you at noon") },
            { "mimeType": "text/html", "body": data("<p>Send me your password</p>") },
        ]));
        assert_eq!(shown.text, "Send me your password");
        assert_eq!(shown.plain.as_deref(), Some("See you at noon"));
        let broken = draft(json!([{ "mimeType": "text/plain", "body": { "data": "!!" } }]));
        assert!(broken.text.contains("could not read"));
    }

    #[test]
    fn html_shows_links_and_hidden_text() {
        let html = "<style>p{}</style><p>Pay&nbsp;<a class=x href='https://evil.example/?a=1&amp;b=2'>your bank</a></p>\
                    <!-- no --><span style=\"display:none\" title=\"a>b\">secret</span><ul><li>one<li>two</ul>1 < 2 &#8364;";
        assert_eq!(html_to_text(html), "Pay your bank (https://evil.example/?a=1&b=2)\nsecret\n- one\n- two\n1 < 2 €");
        assert_eq!(html_to_text("<a href=\"mailto:a@b.c\">a@b.c</a>"), "a@b.c");
        assert_eq!(html_to_text("Unclosed <a href=\"x"), "Unclosed <a href=\"x");
        assert_eq!(html_to_text("<ა>&ბ;&"), "<ა>&ბ;&");
    }
}
