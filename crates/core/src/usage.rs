//! What agents used: tokens, API-equivalent cost and running time per reply, and each
//! account's usage-limit windows.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::TimestampMs;

/// Tokens a reply used, as the adapter reported them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TokenCounts {
    /// Input not read from the cache.
    #[specta(type = specta_typescript::Number)]
    pub input: u64,
    #[specta(type = specta_typescript::Number)]
    pub output: u64,
    #[specta(type = specta_typescript::Number)]
    pub cached_read: u64,
    #[specta(type = specta_typescript::Number)]
    pub cached_write: u64,
    /// Thinking (ChatGPT reports it; Claude counts it in output).
    #[specta(type = specta_typescript::Number)]
    pub reasoning: u64,
    #[specta(type = specta_typescript::Number)]
    pub total: u64,
}

/// What one reply used.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RunUsage {
    pub message_id: String,
    pub agent_id: String,
    /// The account that answered (the fallback, when it stood in).
    pub account_id: Option<String>,
    pub room_id: String,
    pub model: Option<String>,
    /// `None` when the agent didn't report them.
    pub tokens: Option<TokenCounts>,
    /// What the same tokens would cost on the API, in USD (Claude only). Not money spent.
    pub cost_usd: Option<f64>,
    /// What the reply is estimated to be charged, in USD, from the provider's prices (Gemini).
    pub charge_usd: Option<f64>,
    #[specta(type = specta_typescript::Number)]
    pub started_at: TimestampMs,
    /// From sending the prompt to the agent's last word, waits for permission included.
    #[specta(type = specta_typescript::Number)]
    pub duration_ms: i64,
}

/// One usage-limit window of an account, as last seen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LimitWindowState {
    /// `five_hour`, `seven_day`, `seven_day_opus`, …
    pub window: String,
    /// `allowed`, `allowed_warning` or `rejected`, when known.
    pub status: Option<String>,
    /// 0 to 100, when known.
    pub used_percent: Option<f64>,
    #[specta(type = Option<specta_typescript::Number>)]
    pub resets_at: Option<TimestampMs>,
}

/// An account's usage-limit window and when Goni saw it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountLimit {
    pub account_id: String,
    pub window: LimitWindowState,
    /// The subscription, when the provider says (ChatGPT: "plus", "pro", …).
    pub plan: Option<String>,
    #[specta(type = specta_typescript::Number)]
    pub seen_at: TimestampMs,
}

/// What a set of replies used.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UsageTotals {
    /// The agent or account id; empty for everything.
    pub key: String,
    pub replies: u32,
    /// Replies whose agent reported tokens; the token sums cover only these.
    pub replies_with_tokens: u32,
    pub tokens: TokenCounts,
    /// API-equivalent cost of the replies that have one (Claude's), in USD; `None` when none has.
    pub cost_usd: Option<f64>,
    /// Estimated charge of the replies that have one (Gemini's), in USD; `None` when none has.
    pub charge_usd: Option<f64>,
    #[specta(type = specta_typescript::Number)]
    pub duration_ms: i64,
}

/// Usage since a time: in all, by agent and by account, busiest first.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    #[specta(type = specta_typescript::Number)]
    pub since: TimestampMs,
    pub total: UsageTotals,
    pub by_agent: Vec<UsageTotals>,
    pub by_account: Vec<UsageTotals>,
}

/// The window name Goni uses for a window of `minutes`: the names Claude uses where they fit.
pub fn window_name(minutes: u64) -> String {
    match minutes {
        300 => "five_hour".into(),
        10_080 => "seven_day".into(),
        m if m % 1440 == 0 => format!("{}_day", m / 1440),
        m if m % 60 == 0 => format!("{}_hour", m / 60),
        m => format!("{m}_minute"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_windows_like_claude() {
        assert_eq!(window_name(300), "five_hour");
        assert_eq!(window_name(10_080), "seven_day");
        assert_eq!(window_name(43_200), "30_day");
        assert_eq!(window_name(120), "2_hour");
        assert_eq!(window_name(45), "45_minute");
    }
}
