//! Files attached to messages, agents' avatars and the tools each agent may use.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::ValidationError;

/// Most files on one message.
pub const ATTACHMENTS_PER_MESSAGE: usize = 10;
/// Largest file I can attach.
pub const ATTACHMENT_MAX_BYTES: usize = 20 * 1024 * 1024;
/// Longest file name kept.
pub const ATTACHMENT_NAME_MAX: usize = 120;
/// Images up to this size go to agents as images.
pub const IMAGE_FOR_AGENT_MAX_BYTES: usize = 5 * 1024 * 1024;
/// Text files up to this size go to agents with their contents.
pub const TEXT_FOR_AGENT_MAX_BYTES: usize = 256 * 1024;

/// A file attached to a message. Its bytes stay on disk in Goni's data folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub mime: String,
    #[specta(type = specta_typescript::Number)]
    pub size: u64,
}

/// A file I sent in a room or a direct message, for the Files page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SentFile {
    pub attachment: Attachment,
    pub message_id: String,
    pub room_id: String,
    /// The thread it was sent in, if not the room's timeline.
    pub thread_id: Option<String>,
    #[specta(type = specta_typescript::Number)]
    pub sent_at: crate::TimestampMs,
    /// False when the file was removed from Goni's data folder.
    pub on_disk: bool,
}

impl Attachment {
    pub fn is_image(&self) -> bool {
        is_agent_image(&self.mime)
    }
}

/// The image type a file's first bytes show (PNG, JPEG, GIF or WebP), whatever it is called.
pub fn sniff_image(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// Image types agents read.
pub fn is_agent_image(mime: &str) -> bool {
    matches!(mime, "image/png" | "image/jpeg" | "image/gif" | "image/webp")
}

/// A safe file name: no folders, no control characters, not empty, at most
/// [`ATTACHMENT_NAME_MAX`] characters (keeping the extension).
pub fn attachment_name(name: &str) -> Result<String, ValidationError> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = base.chars().filter(|c| !c.is_control()).collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_owned();
    if cleaned.is_empty() {
        return Err(ValidationError::Empty { field: "File name" });
    }
    if cleaned.chars().count() <= ATTACHMENT_NAME_MAX {
        return Ok(cleaned);
    }
    let (stem, ext) = match cleaned.rsplit_once('.') {
        Some((stem, ext)) if ext.chars().count() <= 10 => (stem.to_owned(), format!(".{ext}")),
        _ => (cleaned.clone(), String::new()),
    };
    let keep = ATTACHMENT_NAME_MAX - ext.chars().count();
    Ok(stem.chars().take(keep).collect::<String>() + &ext)
}

/// The type of a file from its name, when the UI did not say.
pub fn mime_for(name: &str, given: &str) -> String {
    let given = given.trim().to_ascii_lowercase();
    if !given.is_empty() && given != "application/octet-stream" && given.len() <= 100 {
        return given;
    }
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        "txt" | "log" | "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "go" | "java" | "c" | "h" | "cpp" | "toml"
        | "yaml" | "yml" | "sh" | "css" | "sql" | "xml" => "text/plain",
        _ => "application/octet-stream",
    }
    .to_owned()
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with padding.
pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(char::from(ALPHABET[((n >> (18 - 6 * i)) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// Standard base64, padding optional, whitespace ignored. `None` if it is not base64.
pub fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in text.bytes().filter(|c| !c.is_ascii_whitespace()) {
        if c == b'=' {
            break;
        }
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((acc >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

/// What an agent may use. Everything but the connected apps is on for a new agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentTools {
    /// Create, edit and delete files in its working folder.
    pub edit_files: bool,
    /// Run terminal commands.
    pub run_commands: bool,
    /// Search and read the web.
    pub web: bool,
    /// Post in the room and hand work to other agents (Goni's room tools).
    pub handoffs: bool,
    /// Read and write Goni's shared memory.
    pub memory: bool,
    /// Create and update artifacts (documents, code, websites, diagrams) in the room.
    pub artifacts: bool,
    /// The connected apps it may use.
    pub apps: crate::AppAccess,
}

impl Default for AgentTools {
    fn default() -> Self {
        Self {
            edit_files: true,
            run_commands: true,
            web: true,
            handoffs: true,
            memory: true,
            artifacts: true,
            apps: crate::AppAccess::default(),
        }
    }
}

impl AgentTools {
    /// ACP tool-call kinds whose permission requests Goni turns down for this agent.
    pub fn denied_kinds(&self) -> Vec<String> {
        let mut kinds = Vec::new();
        if !self.edit_files {
            kinds.extend(["edit", "delete", "move"]);
        }
        if !self.run_commands {
            kinds.push("execute");
        }
        if !self.web {
            kinds.push("fetch");
        }
        kinds.into_iter().map(str::to_owned).collect()
    }

    /// Whether any of the agent's own tools (files, commands, web) is off.
    pub fn restricts_own_tools(&self) -> bool {
        !(self.edit_files && self.run_commands && self.web)
    }

    /// Plain words for the system prompt: what the agent must not do. Empty when all is on.
    pub fn off_sentence(&self) -> String {
        let mut off = Vec::new();
        if !self.edit_files {
            off.push("create, edit or delete files");
        }
        if !self.run_commands {
            off.push("run terminal commands");
        }
        if !self.web {
            off.push("search or fetch the web");
        }
        if off.is_empty() {
            return String::new();
        }
        let list = match off.as_slice() {
            [one] => (*one).to_owned(),
            [rest @ .., last] => format!("{} or {last}", rest.join(", ")),
            [] => String::new(),
        };
        format!(
            "The person has turned some of your tools off: do not {list}. If the task needs that, say so instead \
             of trying."
        )
    }
}

/// Colours an agent's avatar can have.
pub const AVATAR_COLORS: [&str; 12] =
    ["blue", "green", "amber", "rose", "violet", "teal", "orange", "slate", "indigo", "sky", "pink", "lime"];

/// An avatar is one emoji (or a short symbol): at most 8 characters, no spaces or letters.
pub fn agent_avatar(value: &str) -> Result<Option<String>, ValidationError> {
    let avatar = value.trim();
    if avatar.is_empty() {
        return Ok(None);
    }
    let ok = avatar.chars().count() <= 8 && !avatar.chars().any(|c| c.is_whitespace() || c.is_ascii_alphanumeric());
    if !ok {
        return Err(ValidationError::Format { field: "Avatar", reason: "must be one emoji" });
    }
    Ok(Some(avatar.to_owned()))
}

pub fn agent_color(value: &str) -> Result<Option<String>, ValidationError> {
    let color = value.trim();
    if color.is_empty() {
        return Ok(None);
    }
    if !AVATAR_COLORS.contains(&color) {
        return Err(ValidationError::Format { field: "Colour", reason: "is not one of Goni's colours" });
    }
    Ok(Some(color.to_owned()))
}

/// Largest photo I can use as my avatar, after the app shrinks it.
pub const MY_AVATAR_MAX_BYTES: usize = 256 * 1024;

/// My avatar: a PNG, JPEG or WebP image as a `data:` URL, at most [`MY_AVATAR_MAX_BYTES`].
/// The bytes must really be that kind of image; the URL is returned in one standard form.
pub fn my_avatar(data_url: &str) -> Result<String, ValidationError> {
    const FIELD: &str = "Avatar";
    let bad = |reason| ValidationError::Format { field: FIELD, reason };
    let rest = data_url.trim().strip_prefix("data:").ok_or(bad("must be an image"))?;
    let (mime, data) = rest.split_once(";base64,").ok_or(bad("must be an image"))?;
    let mime = mime.to_ascii_lowercase();
    if !matches!(mime.as_str(), "image/png" | "image/jpeg" | "image/webp") {
        return Err(bad("must be a PNG, JPEG or WebP image"));
    }
    // Base64 is 4 characters per 3 bytes: refuse a huge string before decoding it.
    if data.len() > MY_AVATAR_MAX_BYTES / 3 * 4 + 8 {
        return Err(bad("must be at most 256 KB"));
    }
    let bytes = base64_decode(data).ok_or(bad("must be an image"))?;
    if bytes.is_empty() {
        return Err(ValidationError::Empty { field: FIELD });
    }
    if bytes.len() > MY_AVATAR_MAX_BYTES {
        return Err(bad("must be at most 256 KB"));
    }
    let real = match mime.as_str() {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        _ => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
    };
    if !real {
        return Err(bad("is not the image it claims to be"));
    }
    Ok(format!("data:{mime};base64,{}", base64_encode(&bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn my_avatar_is_a_real_small_image() {
        let png = [b"\x89PNG\r\n\x1a\n".as_slice(), b"rest"].concat();
        let url = format!("data:image/png;base64,{}", base64_encode(&png));
        assert_eq!(my_avatar(&url).unwrap(), url);
        assert_eq!(my_avatar(&format!(" data:IMAGE/PNG;base64,{} ", base64_encode(&png))).unwrap(), url);
        let jpeg = format!("data:image/jpeg;base64,{}", base64_encode(&[0xff, 0xd8, 0xff, 0xe0]));
        assert!(my_avatar(&jpeg).is_ok());
        let webp = format!("data:image/webp;base64,{}", base64_encode(b"RIFF\0\0\0\0WEBPVP8 "));
        assert!(my_avatar(&webp).is_ok());
        // Wrong type, lying bytes, not base64, empty and too big are refused.
        assert!(my_avatar(&format!("data:image/svg+xml;base64,{}", base64_encode(b"<svg/>"))).is_err());
        assert!(my_avatar(&format!("data:image/png;base64,{}", base64_encode(b"<html>"))).is_err());
        assert!(my_avatar("data:image/png;base64,***").is_err());
        assert!(my_avatar("data:image/png;base64,").is_err());
        assert!(my_avatar("https://example.com/me.png").is_err());
        let big = [png.clone(), vec![0; MY_AVATAR_MAX_BYTES]].concat();
        assert!(my_avatar(&format!("data:image/png;base64,{}", base64_encode(&big))).is_err());
    }

    #[test]
    fn base64_round_trips() {
        for bytes in [&b""[..], b"f", b"fo", b"foo", b"foob", b"fooba", b"foobar", &[0, 255, 128, 7]] {
            let text = base64_encode(bytes);
            assert_eq!(base64_decode(&text).as_deref(), Some(bytes), "{text}");
        }
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_decode("Zm9v\nYmFy").as_deref(), Some(&b"foobar"[..]));
        assert!(base64_decode("not base64!").is_none());
    }

    #[test]
    fn file_names_are_made_safe() {
        assert_eq!(attachment_name("../../etc/passwd").unwrap(), "passwd");
        assert_eq!(attachment_name("C:\\Users\\me\\notes.txt").unwrap(), "notes.txt");
        assert_eq!(attachment_name(".env").unwrap(), "env");
        assert!(attachment_name("  ").is_err());
        let long = format!("{}.pdf", "a".repeat(300));
        let name = attachment_name(&long).unwrap();
        assert_eq!(name.chars().count(), ATTACHMENT_NAME_MAX);
        assert!(name.ends_with(".pdf"));
        assert_eq!(mime_for("photo.JPG", ""), "image/jpeg");
        assert_eq!(mime_for("x.bin", "application/octet-stream"), "application/octet-stream");
        assert_eq!(mime_for("x", "Text/Plain"), "text/plain");
    }

    #[test]
    fn tools_say_what_is_off() {
        let all = AgentTools::default();
        assert!(all.denied_kinds().is_empty());
        assert!(all.off_sentence().is_empty());
        let tools = AgentTools { edit_files: false, web: false, ..all };
        assert_eq!(tools.denied_kinds(), ["edit", "delete", "move", "fetch"]);
        assert!(tools.off_sentence().contains("create, edit or delete files or search or fetch the web"));
        // Old rows without some fields keep them on.
        let parsed: AgentTools = serde_json::from_str(r#"{"web":false}"#).unwrap();
        assert!(parsed.edit_files && !parsed.web);
    }

    #[test]
    fn avatars_are_one_emoji_and_known_colours() {
        assert_eq!(agent_avatar("🦊").unwrap().as_deref(), Some("🦊"));
        assert_eq!(agent_avatar(" ").unwrap(), None);
        assert!(agent_avatar("fox").is_err());
        // Emoji built from several characters, as the dialog offers them.
        for emoji in ["🧑‍💻", "👩‍🔬", "🕵️", "🧑‍⚖️", "☀️", "❄️", "🛠️", "🗝️"]
        {
            assert_eq!(agent_avatar(emoji).unwrap().as_deref(), Some(emoji));
        }
        assert!(agent_color("teal").is_ok());
        assert!(agent_color("lime").is_ok());
        assert!(agent_color("hotpink").is_err());
    }
}
