//! What a reply used, as the ACP adapters report it.
//!
//! - Tokens: both adapters put the turn's `usage` in the `session/prompt` response.
//! - Cost: Claude's `usage_update` carries `cost.amount` in USD, the session's running total of
//!   what the same tokens would cost on the API. It is not money spent on a subscription.
//! - Limits: Claude's `usage_update` carries `_meta["_claude/rateLimit"]` (resets in Unix
//!   seconds, utilization from 0 to 1). Codex doesn't send limits over ACP.

use serde_json::Value;

/// Tokens and API-equivalent cost of one reply.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ReplyUsage {
    /// Input not read from the cache.
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_read_tokens: u64,
    pub cached_write_tokens: u64,
    /// Thinking (Codex reports it; Claude counts it in output).
    pub reasoning_tokens: u64,
    pub total_tokens: u64,
    /// What the reply would cost on the API, in USD (Claude only). Not money spent.
    pub cost_usd: Option<f64>,
    /// What the reply is estimated to be charged, in USD, from the provider's prices (Gemini,
    /// billed per token).
    pub charge_usd: Option<f64>,
}

/// One usage-limit window of an account, as last reported.
#[derive(Debug, Clone, PartialEq)]
pub struct LimitWindow {
    /// The provider's name for it: `five_hour`, `seven_day`, `seven_day_opus`, …
    pub window: String,
    /// `allowed`, `allowed_warning` or `rejected`, when known.
    pub status: Option<String>,
    /// How much of the window is used, 0 to 100, when known.
    pub used_percent: Option<f64>,
    /// When the window starts again, in Unix milliseconds, when known.
    pub resets_at: Option<i64>,
}

fn count(value: Option<&Value>) -> u64 {
    value.and_then(Value::as_u64).unwrap_or(0)
}

/// The tokens in a `session/prompt` response; `None` when it has no usage.
pub fn prompt_usage(response: &Value) -> Option<ReplyUsage> {
    // Grok puts the turn's usage in `_meta`.
    let usage = response
        .get("usage")
        .or_else(|| response.get("_meta").and_then(|m| m.get("usage")))
        .filter(|u| u.is_object())?;
    let mut reply = ReplyUsage {
        input_tokens: count(usage.get("inputTokens")),
        output_tokens: count(usage.get("outputTokens")),
        cached_read_tokens: count(usage.get("cachedReadTokens")),
        cached_write_tokens: count(usage.get("cachedWriteTokens")),
        reasoning_tokens: count(usage.get("thoughtTokens").or_else(|| usage.get("reasoningTokens"))),
        total_tokens: count(usage.get("totalTokens")),
        cost_usd: None,
        charge_usd: None,
    };
    if reply.total_tokens == 0 {
        reply.total_tokens =
            reply.input_tokens + reply.output_tokens + reply.cached_read_tokens + reply.cached_write_tokens;
    }
    Some(reply)
}

/// The session's running API-equivalent cost in a `usage_update`, in USD.
pub fn session_cost(update: &Value) -> Option<f64> {
    if update.get("sessionUpdate").and_then(Value::as_str) != Some("usage_update") {
        return None;
    }
    let cost = update.get("cost")?;
    if cost.get("currency").and_then(Value::as_str).is_some_and(|c| c != "USD") {
        return None;
    }
    cost.get("amount").and_then(Value::as_f64).filter(|a| a.is_finite() && *a >= 0.0)
}

/// What one reply cost: the session total at its end less the total at its start. A total
/// that went down means the session started its count again, so the end total is the reply's.
pub fn cost_of_reply(before: Option<f64>, after: Option<f64>) -> Option<f64> {
    let after = after?;
    Some(match before {
        Some(before) if after >= before => after - before,
        _ => after,
    })
}

fn percent(utilization: Option<&Value>) -> Option<f64> {
    utilization.and_then(Value::as_f64).filter(|u| u.is_finite()).map(|u| (u * 100.0).clamp(0.0, 100.0))
}

fn reset_ms(seconds: Option<&Value>) -> Option<i64> {
    let seconds = seconds?;
    let seconds = seconds.as_i64().or_else(|| seconds.as_f64().filter(|s| s.is_finite()).map(|s| s as i64))?;
    (seconds > 0).then(|| seconds.saturating_mul(1000))
}

fn text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_owned)
}

/// The limit windows in a Claude `usage_update`: every window it lists, or else the one window
/// the update is about. Empty when it says nothing about limits.
pub fn claude_limits(update: &Value) -> Vec<LimitWindow> {
    let Some(info) = update.get("_meta").and_then(|m| m.get("_claude/rateLimit")).filter(|i| i.is_object()) else {
        return Vec::new();
    };
    let mut windows: Vec<LimitWindow> = info
        .get("unifiedWindows")
        .and_then(Value::as_object)
        .map(|all| {
            all.iter()
                .filter(|(_, w)| w.is_object())
                .map(|(name, w)| LimitWindow {
                    window: name.clone(),
                    status: text(w.get("status")),
                    used_percent: percent(w.get("utilization")),
                    resets_at: reset_ms(w.get("resetsAt")),
                })
                .collect()
        })
        .unwrap_or_default();
    // The window the update is about has the freshest status, even when it is also listed.
    if let Some(name) = text(info.get("rateLimitType")) {
        let single = LimitWindow {
            window: name,
            status: text(info.get("status")),
            used_percent: percent(info.get("utilization")),
            resets_at: reset_ms(info.get("resetsAt")),
        };
        match windows.iter_mut().find(|w| w.window == single.window) {
            Some(listed) => {
                listed.status = single.status.or(listed.status.take());
                listed.used_percent = single.used_percent.or(listed.used_percent);
                listed.resets_at = single.resets_at.or(listed.resets_at);
            }
            None => windows.push(single),
        }
    }
    windows
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn reads_tokens_from_both_adapters() {
        // claude-agent-acp: no thought tokens; totalTokens is the four counters together.
        let claude = json!({ "stopReason": "end_turn", "usage": {
            "inputTokens": 12, "outputTokens": 340, "cachedReadTokens": 20000, "cachedWriteTokens": 1500,
            "totalTokens": 21852 } });
        assert_eq!(
            prompt_usage(&claude),
            Some(ReplyUsage {
                input_tokens: 12,
                output_tokens: 340,
                cached_read_tokens: 20000,
                cached_write_tokens: 1500,
                reasoning_tokens: 0,
                total_tokens: 21852,
                cost_usd: None,
                charge_usd: None,
            })
        );
        // codex-acp: thought tokens; cache counters may be missing or null.
        let codex = json!({ "stopReason": "end_turn", "usage": {
            "inputTokens": 900, "outputTokens": 80, "thoughtTokens": 64, "cachedReadTokens": null, "totalTokens": 980 } });
        let usage = prompt_usage(&codex).unwrap();
        assert_eq!((usage.reasoning_tokens, usage.cached_read_tokens, usage.total_tokens), (64, 0, 980));
        // No total: Goni adds the counters up.
        let bare = json!({ "usage": { "inputTokens": 5, "outputTokens": 7 } });
        assert_eq!(prompt_usage(&bare).unwrap().total_tokens, 12);
        assert_eq!(prompt_usage(&json!({ "stopReason": "end_turn" })), None);
        assert_eq!(prompt_usage(&json!({ "usage": null })), None);
        // Grok: the turn's usage in `_meta`, reasoning as `reasoningTokens`.
        let grok = json!({ "stopReason": "end_turn", "_meta": { "inputTokens": 16911, "usage": {
            "inputTokens": 31453, "outputTokens": 119, "totalTokens": 31572, "cachedReadTokens": 16128,
            "cacheCreationTokens": 0, "reasoningTokens": 76, "costUsdTicks": 134_055_200 } } });
        let usage = prompt_usage(&grok).unwrap();
        assert_eq!(
            (
                usage.input_tokens,
                usage.output_tokens,
                usage.cached_read_tokens,
                usage.reasoning_tokens,
                usage.total_tokens
            ),
            (31453, 119, 16128, 76, 31572)
        );
    }

    #[test]
    fn reads_the_session_cost_and_works_out_a_replys() {
        let update = json!({ "sessionUpdate": "usage_update", "used": 21852, "size": 1000000,
            "cost": { "amount": 0.4182, "currency": "USD" } });
        assert_eq!(session_cost(&update), Some(0.4182));
        // Codex: context only, no cost.
        assert_eq!(session_cost(&json!({ "sessionUpdate": "usage_update", "used": 980, "size": 272000 })), None);
        assert_eq!(
            session_cost(&json!({ "sessionUpdate": "usage_update", "cost": { "amount": 1.0, "currency": "EUR" } })),
            None
        );
        assert_eq!(session_cost(&json!({ "sessionUpdate": "agent_message_chunk", "cost": { "amount": 1.0 } })), None);

        assert_eq!(cost_of_reply(Some(0.25), Some(0.75)), Some(0.5));
        assert_eq!(cost_of_reply(None, Some(0.75)), Some(0.75));
        // The session's count started again (a /clear): the end total is this reply's.
        assert_eq!(cost_of_reply(Some(2.0), Some(0.1)), Some(0.1));
        assert_eq!(cost_of_reply(Some(0.25), None), None);
    }

    #[test]
    fn reads_claude_limit_windows() {
        let update = json!({ "sessionUpdate": "usage_update", "used": 1, "size": 1, "_meta": {
            "_claude/model": "claude-opus-5",
            "_claude/rateLimit": {
                "status": "allowed_warning", "rateLimitType": "five_hour", "utilization": 0.82, "resetsAt": 1765465200,
                "unifiedWindows": {
                    "five_hour": { "utilization": 0.8, "resetsAt": 1765465200 },
                    "seven_day": { "utilization": 0.31, "resetsAt": 1765900000, "status": "allowed" }
                }
            }
        } });
        let windows = claude_limits(&update);
        assert_eq!(
            windows,
            [
                LimitWindow {
                    window: "five_hour".into(),
                    status: Some("allowed_warning".into()),
                    used_percent: Some(82.0),
                    resets_at: Some(1_765_465_200_000),
                },
                LimitWindow {
                    window: "seven_day".into(),
                    status: Some("allowed".into()),
                    used_percent: Some(31.0),
                    resets_at: Some(1_765_900_000_000),
                },
            ]
        );

        // Only the one window, with just a status.
        let single =
            json!({ "_meta": { "_claude/rateLimit": { "status": "rejected", "rateLimitType": "seven_day_opus" } } });
        assert_eq!(
            claude_limits(&single),
            [LimitWindow {
                window: "seven_day_opus".into(),
                status: Some("rejected".into()),
                used_percent: None,
                resets_at: None
            }]
        );
        assert!(claude_limits(&json!({ "sessionUpdate": "usage_update", "used": 1 })).is_empty());
        assert!(claude_limits(&json!({ "_meta": { "_claude/rateLimit": null } })).is_empty());
        // Out-of-range numbers are held to 0–100.
        let odd = json!({ "_meta": { "_claude/rateLimit": { "rateLimitType": "five_hour", "utilization": 1.7 } } });
        assert_eq!(claude_limits(&odd)[0].used_percent, Some(100.0));
    }
}
