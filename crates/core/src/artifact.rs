//! Artifacts: documents, source code, interactive websites and diagrams that people and agents
//! make in a room, kept with every version.
//!
//! Each kind is described once in [`ArtifactKind`] (its content format, size limit and default
//! file extension), so adding a kind means adding a variant there and a renderer in the UI.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{Author, TimestampMs, ValidationError};

pub const ARTIFACT_TITLE_MAX: usize = 120;
pub const ARTIFACT_DESCRIPTION_MAX: usize = 500;
pub const ARTIFACT_LANGUAGE_MAX: usize = 40;
pub const ARTIFACT_FILENAME_MAX: usize = 120;
/// Most metadata entries, and the longest key and value.
pub const ARTIFACT_METADATA_MAX: usize = 20;
pub const ARTIFACT_METADATA_VALUE_MAX: usize = 500;
/// Most artifact writes (creates, updates, restores) one agent run may make.
pub const ARTIFACT_WRITES_PER_RUN: u32 = 20;

/// What an artifact is, which decides how it is shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum ArtifactKind {
    /// Markdown, shown as a document.
    Document,
    /// Source code in one language.
    Code,
    /// A standalone HTML page (with its CSS and JavaScript), run in a sandbox.
    Website,
    /// A Mermaid diagram.
    Diagram,
}

impl ArtifactKind {
    pub const ALL: [Self; 4] = [Self::Document, Self::Code, Self::Website, Self::Diagram];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Document => "document",
            Self::Code => "code",
            Self::Website => "website",
            Self::Diagram => "diagram",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.as_str() == value.trim().to_ascii_lowercase())
    }

    /// The format its content is in.
    pub fn format(self) -> &'static str {
        match self {
            Self::Document => "markdown",
            Self::Code => "text",
            Self::Website => "html",
            Self::Diagram => "mermaid",
        }
    }

    /// Largest content, in bytes.
    pub fn max_bytes(self) -> usize {
        match self {
            Self::Document | Self::Code => 512 * 1024,
            Self::Website => 1024 * 1024,
            Self::Diagram => 128 * 1024,
        }
    }

    /// The file extension for downloads when no filename or language says otherwise.
    pub fn extension(self) -> &'static str {
        match self {
            Self::Document => "md",
            Self::Code => "txt",
            Self::Website => "html",
            Self::Diagram => "mmd",
        }
    }
}

/// An artifact as it is now, without its content (see [`ArtifactContent`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: ArtifactKind,
    pub format: String,
    pub title: String,
    pub description: String,
    /// The programming language, for code.
    pub language: Option<String>,
    /// The name to download it as.
    pub filename: Option<String>,
    pub room_id: String,
    /// The thread it was made in, if not the room's timeline.
    pub thread_id: Option<String>,
    /// The message it was made in (an agent's reply), if any.
    pub message_id: Option<String>,
    pub created_by: Author,
    pub updated_by: Author,
    pub current_version: u32,
    /// Size of the current version, in bytes.
    #[specta(type = specta_typescript::Number)]
    pub size: u64,
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
    #[specta(type = specta_typescript::Number)]
    pub updated_at: TimestampMs,
    #[specta(type = Option<specta_typescript::Number>)]
    pub archived_at: Option<TimestampMs>,
    /// Extra facts for future kinds and tools; Goni does not read them.
    pub metadata: BTreeMap<String, String>,
}

impl Artifact {
    /// The name to download it as: its filename, or its title with the kind's extension.
    pub fn download_name(&self) -> String {
        if let Some(name) = &self.filename {
            return name.clone();
        }
        let ext = match (self.kind, self.language.as_deref()) {
            (ArtifactKind::Code, Some(language)) => extension_for_language(language),
            _ => self.kind.extension(),
        };
        format!("{}.{ext}", self.title)
    }
}

/// One saved version of an artifact. Versions never change; restoring one adds a new version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactVersion {
    pub artifact_id: String,
    pub version: u32,
    pub title: String,
    pub author: Author,
    /// The message (an agent's reply) the version was made in.
    pub message_id: Option<String>,
    /// Set when this version brought back an older one.
    pub restored_from: Option<u32>,
    #[specta(type = specta_typescript::Number)]
    pub size: u64,
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
}

/// An artifact with the content of one of its versions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactContent {
    pub artifact: Artifact,
    pub version: u32,
    pub content: String,
}

/// What a message shows for an artifact made or changed in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactRef {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: ArtifactKind,
    pub title: String,
    pub description: String,
    /// The version made in the message.
    pub version: u32,
}

/// A new artifact, as an agent or I describe it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactInput {
    #[serde(rename = "type")]
    pub kind: ArtifactKind,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
    pub content: String,
}

/// Changes to an artifact; what is left out stays as it is.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct ArtifactChanges {
    pub title: Option<String>,
    pub description: Option<String>,
    pub language: Option<String>,
    pub filename: Option<String>,
    /// The complete new content; a new version is saved when it differs.
    pub content: Option<String>,
}

pub fn artifact_title(value: &str) -> Result<String, ValidationError> {
    let title = one_line(value);
    if title.is_empty() {
        return Err(ValidationError::Empty { field: "Title" });
    }
    if title.chars().count() > ARTIFACT_TITLE_MAX {
        return Err(ValidationError::TooLong { field: "Title", max: ARTIFACT_TITLE_MAX });
    }
    Ok(title)
}

pub fn artifact_description(value: &str) -> Result<String, ValidationError> {
    let description = one_line(value);
    if description.chars().count() > ARTIFACT_DESCRIPTION_MAX {
        return Err(ValidationError::TooLong { field: "Description", max: ARTIFACT_DESCRIPTION_MAX });
    }
    Ok(description)
}

/// A language name such as `typescript`, `c++` or `c#`; empty means none.
pub fn artifact_language(value: &str) -> Result<Option<String>, ValidationError> {
    let language = value.trim().to_ascii_lowercase();
    if language.is_empty() {
        return Ok(None);
    }
    if language.len() > ARTIFACT_LANGUAGE_MAX
        || !language.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '#' | '-' | '_' | '.' | ' '))
    {
        return Err(ValidationError::Format { field: "Language", reason: "must be a language name such as python" });
    }
    Ok(Some(language))
}

/// A file name to download as: no folders, no characters Finder or Windows refuse; empty means none.
pub fn artifact_filename(value: &str) -> Result<Option<String>, ValidationError> {
    let name: String = value
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    let name = name.trim().trim_start_matches('.').trim().to_owned();
    if name.is_empty() {
        return Ok(None);
    }
    if name.chars().count() > ARTIFACT_FILENAME_MAX {
        return Err(ValidationError::TooLong { field: "Filename", max: ARTIFACT_FILENAME_MAX });
    }
    Ok(Some(name))
}

/// Content for an artifact of `kind`: not empty, within its size limit, without NUL characters.
pub fn artifact_content(kind: ArtifactKind, value: &str) -> Result<String, ValidationError> {
    let content = value.replace('\0', "");
    if content.trim().is_empty() {
        return Err(ValidationError::Empty { field: "Content" });
    }
    if content.len() > kind.max_bytes() {
        return Err(ValidationError::Format {
            field: "Content",
            reason: match kind {
                ArtifactKind::Website => "must be at most 1 MB",
                ArtifactKind::Diagram => "must be at most 128 KB",
                ArtifactKind::Document | ArtifactKind::Code => "must be at most 512 KB",
            },
        });
    }
    Ok(content)
}

/// Checked metadata: at most [`ARTIFACT_METADATA_MAX`] short entries.
pub fn artifact_metadata(value: BTreeMap<String, String>) -> Result<BTreeMap<String, String>, ValidationError> {
    if value.len() > ARTIFACT_METADATA_MAX
        || value.iter().any(|(k, v)| k.is_empty() || k.len() > 64 || v.len() > ARTIFACT_METADATA_VALUE_MAX)
    {
        return Err(ValidationError::Format { field: "Metadata", reason: "must be at most 20 short entries" });
    }
    Ok(value)
}

/// The usual file extension for a language, or `txt`.
pub fn extension_for_language(language: &str) -> &'static str {
    match language.trim().to_ascii_lowercase().as_str() {
        "javascript" | "js" => "js",
        "typescript" | "ts" => "ts",
        "tsx" => "tsx",
        "jsx" => "jsx",
        "python" | "py" => "py",
        "rust" | "rs" => "rs",
        "go" | "golang" => "go",
        "java" => "java",
        "kotlin" => "kt",
        "swift" => "swift",
        "c" => "c",
        "c++" | "cpp" => "cpp",
        "c#" | "csharp" => "cs",
        "ruby" | "rb" => "rb",
        "php" => "php",
        "shell" | "bash" | "sh" | "zsh" => "sh",
        "sql" => "sql",
        "html" => "html",
        "css" => "css",
        "json" => "json",
        "yaml" | "yml" => "yaml",
        "toml" => "toml",
        "markdown" | "md" => "md",
        "xml" => "xml",
        _ => "txt",
    }
}

fn one_line(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_have_a_format_and_parse_from_their_name() {
        for kind in ArtifactKind::ALL {
            assert_eq!(ArtifactKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(ArtifactKind::parse(" Website "), Some(ArtifactKind::Website));
        assert_eq!(ArtifactKind::parse("spreadsheet"), None);
        assert_eq!(ArtifactKind::Diagram.format(), "mermaid");
    }

    #[test]
    fn inputs_are_checked() {
        assert_eq!(artifact_title("  Q4\n  plan ").unwrap(), "Q4 plan");
        assert!(artifact_title("   ").is_err());
        assert!(artifact_title(&"x".repeat(121)).is_err());
        assert_eq!(artifact_language(" Python ").unwrap().as_deref(), Some("python"));
        assert_eq!(artifact_language("C#").unwrap().as_deref(), Some("c#"));
        assert!(artifact_language("<script>").is_err());
        assert_eq!(artifact_filename("../../etc/passwd").unwrap().as_deref(), Some("passwd"));
        assert_eq!(artifact_filename("a:b?.md").unwrap().as_deref(), Some("ab.md"));
        assert_eq!(artifact_filename(" .. ").unwrap(), None);
        assert_eq!(artifact_content(ArtifactKind::Code, "a\0b").unwrap(), "ab");
        assert!(artifact_content(ArtifactKind::Document, " \n ").is_err());
        assert!(artifact_content(ArtifactKind::Diagram, &"x".repeat(129 * 1024)).is_err());
        let many: BTreeMap<_, _> = (0..21).map(|i| (i.to_string(), String::new())).collect();
        assert!(artifact_metadata(many).is_err());
    }

    #[test]
    fn download_names_follow_the_language() {
        let artifact = Artifact {
            id: "a".into(),
            kind: ArtifactKind::Code,
            format: "text".into(),
            title: "Fetch users".into(),
            description: String::new(),
            language: Some("typescript".into()),
            filename: None,
            room_id: "r".into(),
            thread_id: None,
            message_id: None,
            created_by: Author::Me,
            updated_by: Author::Me,
            current_version: 1,
            size: 1,
            created_at: 0,
            updated_at: 0,
            archived_at: None,
            metadata: BTreeMap::new(),
        };
        assert_eq!(artifact.download_name(), "Fetch users.ts");
        let named = Artifact { filename: Some("users.ts".into()), ..artifact };
        assert_eq!(named.download_name(), "users.ts");
    }
}
