//! Links in messages open in my default browser or mail app, never inside Goni.

use crate::error::CommandError;

/// Longest link Goni will hand to the system.
const MAX_LINK_LEN: usize = 4096;

/// A link is safe to open when it is web or mail, with nothing that could reach the shell
/// as another argument.
pub fn checked_link(url: &str) -> Option<&str> {
    let url = url.trim();
    let lower = url.to_ascii_lowercase();
    let scheme_ok = lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:");
    let rest_ok = url.len() <= MAX_LINK_LEN && !url.chars().any(|c| c.is_whitespace() || c.is_control());
    let has_target = url.split_once(':').is_some_and(|(_, after)| !after.trim_start_matches('/').is_empty());
    (scheme_ok && rest_ok && has_target).then_some(url)
}

/// Opens a link from a message in the default browser (or mail app for mailto: links).
#[tauri::command]
#[specta::specta]
pub async fn open_message_link(url: String) -> Result<(), CommandError> {
    let url = checked_link(&url).ok_or_else(|| CommandError::invalid("Only web and email links can be opened."))?;
    std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| CommandError::internal(format!("could not open the link: {e}")))
}

#[cfg(test)]
mod tests {
    use super::checked_link;

    #[test]
    fn web_and_mail_links_are_allowed() {
        assert_eq!(checked_link("https://example.com/a?b=1"), Some("https://example.com/a?b=1"));
        assert_eq!(checked_link(" HTTP://example.com "), Some("HTTP://example.com"));
        assert_eq!(checked_link("mailto:someone@example.com"), Some("mailto:someone@example.com"));
    }

    #[test]
    fn other_links_are_refused() {
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "-a Calculator",
            "https://",
            "https://exa mple.com",
            "https://example.com/\nmore",
            "x-apple.systempreferences:com.apple",
            "",
        ] {
            assert_eq!(checked_link(url), None, "{url}");
        }
        assert_eq!(checked_link(&format!("https://e.com/{}", "a".repeat(5000))), None);
    }
}
