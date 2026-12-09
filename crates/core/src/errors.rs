//! What a failed reply's error means for me, so the room can offer the fix.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::TimestampMs;

/// The fix a failed reply's card offers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ErrorAction {
    /// The agent's account is signed out.
    SignIn,
    /// The provider's adapter is not installed.
    Install,
    /// The account hit its plan's usage limit.
    UsageLimit,
    /// Anything else: trying again may help.
    Retry,
}

/// The fix for a failed reply's `error`.
pub fn error_action(error: &str) -> ErrorAction {
    let lower = error.to_lowercase();
    if is_usage_limit(&lower) {
        ErrorAction::UsageLimit
    } else if lower.contains("not installed") || lower.contains("choose install") {
        ErrorAction::Install
    } else if lower.contains("auth") || lower.contains("sign in") || lower.contains("log in") || lower.contains("login")
    {
        ErrorAction::SignIn
    } else {
        ErrorAction::Retry
    }
}

/// Whether an agent's error says its account hit a usage or rate limit.
pub fn is_usage_limit(error: &str) -> bool {
    let lower = error.to_lowercase();
    ["usage limit", "rate limit", "rate_limit", "too many requests", "429", "quota"].iter().any(|p| lower.contains(p))
}

/// When a usage limit ends, if the error says: Claude's `…limit reached|1767225600` (Unix
/// seconds), or "try again in 2 hours" / "resets in 45 minutes" / "in 3 days" style text.
pub fn usage_limit_reset(error: &str, now: TimestampMs) -> Option<TimestampMs> {
    if let Some((_, after)) = error.split_once('|') {
        let digits: String = after.trim().chars().take_while(char::is_ascii_digit).collect();
        if digits.len() == 10
            && let Ok(seconds) = digits.parse::<i64>()
        {
            return Some(seconds * 1000);
        }
    }
    let lower = error.to_lowercase();
    let start = ["try again in ", "resets in ", "reset in ", "available in "]
        .iter()
        .find_map(|p| lower.find(p).map(|i| i + p.len()))?;
    let mut total_ms: i64 = 0;
    let words: Vec<&str> =
        lower[start..].split(|c: char| c.is_whitespace() || c == ',').filter(|w| !w.is_empty()).collect();
    let mut i = 0;
    while i + 1 < words.len() {
        let Ok(n) = words[i].parse::<i64>() else { break };
        let unit = words[i + 1].trim_end_matches(['.', ';', ')']);
        let ms = match unit {
            u if u.starts_with("sec") => 1_000,
            u if u.starts_with("min") => 60_000,
            u if u.starts_with("hour") || u == "h" || u == "hr" || u == "hrs" => 3_600_000,
            u if u.starts_with("day") => 86_400_000,
            _ => break,
        };
        total_ms = total_ms.saturating_add(n.saturating_mul(ms));
        i += 2;
        if words.get(i) == Some(&"and") {
            i += 1;
        }
    }
    (total_ms > 0).then(|| now.saturating_add(total_ms))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_map_to_their_fix() {
        assert_eq!(error_action("Authentication required. Open Accounts and sign in."), ErrorAction::SignIn);
        assert_eq!(
            error_action("The ChatGPT adapter is not installed. Open Accounts and choose Install."),
            ErrorAction::Install
        );
        assert_eq!(error_action("Claude AI usage limit reached|1767225600"), ErrorAction::UsageLimit);
        assert_eq!(error_action("HTTP 429 Too Many Requests"), ErrorAction::UsageLimit);
        assert_eq!(error_action("the agent process exited"), ErrorAction::Retry);
    }

    #[test]
    fn reads_when_limits_reset() {
        assert_eq!(usage_limit_reset("Claude AI usage limit reached|1767225600", 0), Some(1_767_225_600_000));
        assert_eq!(
            usage_limit_reset("You've hit your usage limit. Try again in 2 hours.", 1_000),
            Some(1_000 + 7_200_000)
        );
        assert_eq!(
            usage_limit_reset("limit; resets in 1 day, 3 hours and 5 minutes", 0),
            Some(86_400_000 + 3 * 3_600_000 + 300_000)
        );
        assert_eq!(usage_limit_reset("usage limit reached", 0), None);
        assert_eq!(usage_limit_reset("try again in a bit", 0), None);
    }
}
