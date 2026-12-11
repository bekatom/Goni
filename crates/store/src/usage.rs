//! What replies used, and each account's usage-limit windows.

use goni_core::{AccountLimit, LimitWindowState, RunUsage, TimestampMs, TokenCounts, UsageSummary, UsageTotals};
use rusqlite::{OptionalExtension, Row, params};

use crate::{Result, Store};

const USAGE_COLUMNS: &str = "message_id, agent_id, account_id, room_id, model, input_tokens, output_tokens, \
                             cached_read_tokens, cached_write_tokens, reasoning_tokens, total_tokens, cost_usd, \
                             started_at, duration_ms, charge_usd";

fn tokens(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn count(row: &Row<'_>, index: usize) -> rusqlite::Result<u64> {
    Ok(row.get::<_, Option<i64>>(index)?.map_or(0, |n| u64::try_from(n).unwrap_or(0)))
}

fn usage_from_row(row: &Row<'_>) -> rusqlite::Result<RunUsage> {
    let reported: Option<i64> = row.get(10)?;
    let tokens = match reported {
        Some(_) => Some(TokenCounts {
            input: count(row, 5)?,
            output: count(row, 6)?,
            cached_read: count(row, 7)?,
            cached_write: count(row, 8)?,
            reasoning: count(row, 9)?,
            total: count(row, 10)?,
        }),
        None => None,
    };
    Ok(RunUsage {
        message_id: row.get(0)?,
        agent_id: row.get(1)?,
        account_id: row.get(2)?,
        room_id: row.get(3)?,
        model: row.get(4)?,
        tokens,
        cost_usd: row.get(11)?,
        started_at: row.get(12)?,
        duration_ms: row.get(13)?,
        charge_usd: row.get(14)?,
    })
}

/// Totals per `group` (an expression of run_usage: `agent_id`, `account_id`, or `''`).
const TOTALS: &str = "SELECT {group} AS key, COUNT(*), COUNT(total_tokens),
        SUM(COALESCE(input_tokens, 0)), SUM(COALESCE(output_tokens, 0)), SUM(COALESCE(cached_read_tokens, 0)),
        SUM(COALESCE(cached_write_tokens, 0)), SUM(COALESCE(reasoning_tokens, 0)), SUM(COALESCE(total_tokens, 0)),
        SUM(cost_usd), SUM(duration_ms), SUM(charge_usd)
    FROM run_usage WHERE started_at >= ?1 AND started_at < ?2 AND {group} IS NOT NULL
    GROUP BY key ORDER BY COUNT(*) DESC, SUM(duration_ms) DESC, key";

fn totals_from_row(row: &Row<'_>) -> rusqlite::Result<UsageTotals> {
    Ok(UsageTotals {
        key: row.get(0)?,
        replies: row.get(1)?,
        replies_with_tokens: row.get(2)?,
        tokens: TokenCounts {
            input: count(row, 3)?,
            output: count(row, 4)?,
            cached_read: count(row, 5)?,
            cached_write: count(row, 6)?,
            reasoning: count(row, 7)?,
            total: count(row, 8)?,
        },
        cost_usd: row.get(9)?,
        duration_ms: row.get::<_, Option<i64>>(10)?.unwrap_or(0),
        charge_usd: row.get(11)?,
    })
}

impl Store {
    /// What replies that started at or after `since` used: in all, by agent and by account.
    pub fn usage_summary(&self, since: TimestampMs) -> Result<UsageSummary> {
        Ok(UsageSummary {
            since,
            total: self.usage_between(since, TimestampMs::MAX)?,
            by_agent: self.usage_totals("agent_id", since, TimestampMs::MAX)?,
            by_account: self.usage_totals("account_id", since, TimestampMs::MAX)?,
        })
    }

    /// What replies that started from `since` until before `until` used, in all.
    pub fn usage_between(&self, since: TimestampMs, until: TimestampMs) -> Result<UsageTotals> {
        Ok(self.usage_totals("''", since, until)?.into_iter().next().unwrap_or_default())
    }

    fn usage_totals(&self, group: &str, since: TimestampMs, until: TimestampMs) -> Result<Vec<UsageTotals>> {
        let mut stmt = self.conn.prepare(&TOTALS.replace("{group}", group))?;
        let rows = stmt.query_map([since, until], totals_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Records what a reply used, replacing what an earlier try of the same reply recorded.
    pub fn record_run_usage(&self, usage: &RunUsage) -> Result<()> {
        let t = usage.tokens;
        self.conn.execute(
            &format!(
                "INSERT OR REPLACE INTO run_usage ({USAGE_COLUMNS})
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)"
            ),
            params![
                usage.message_id,
                usage.agent_id,
                usage.account_id,
                usage.room_id,
                usage.model,
                t.map(|t| tokens(t.input)),
                t.map(|t| tokens(t.output)),
                t.map(|t| tokens(t.cached_read)),
                t.map(|t| tokens(t.cached_write)),
                t.map(|t| tokens(t.reasoning)),
                t.map(|t| tokens(t.total)),
                usage.cost_usd.filter(|c| c.is_finite() && *c >= 0.0),
                usage.started_at,
                usage.duration_ms.max(0),
                usage.charge_usd.filter(|c| c.is_finite() && *c >= 0.0),
            ],
        )?;
        Ok(())
    }

    /// What a reply used, if Goni recorded it.
    pub fn run_usage(&self, message_id: &str) -> Result<Option<RunUsage>> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {USAGE_COLUMNS} FROM run_usage WHERE message_id = ?1"),
                [message_id],
                usage_from_row,
            )
            .optional()?)
    }

    /// Replies that started at or after `since`, oldest first.
    pub fn list_run_usage(&self, since: TimestampMs) -> Result<Vec<RunUsage>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {USAGE_COLUMNS} FROM run_usage WHERE started_at >= ?1 ORDER BY started_at, message_id"
        ))?;
        let rows = stmt.query_map([since], usage_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Saves the limit windows an account reported. Windows it didn't mention keep their last
    /// values; `plan`, when given, is set on all of the account's windows.
    pub fn set_account_limits(
        &self,
        account_id: &str,
        windows: &[LimitWindowState],
        plan: Option<&str>,
        seen_at: TimestampMs,
    ) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        for w in windows {
            tx.execute(
                "INSERT INTO account_limits (account_id, window, status, used_percent, resets_at, plan, seen_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT (account_id, window) DO UPDATE SET
                   status = COALESCE(excluded.status, status),
                   used_percent = COALESCE(excluded.used_percent, used_percent),
                   resets_at = COALESCE(excluded.resets_at, resets_at),
                   plan = COALESCE(excluded.plan, plan),
                   seen_at = excluded.seen_at",
                params![
                    account_id,
                    w.window,
                    w.status,
                    w.used_percent.filter(|p| p.is_finite()).map(|p| p.clamp(0.0, 100.0)),
                    w.resets_at,
                    plan,
                    seen_at
                ],
            )?;
        }
        if let Some(plan) = plan {
            tx.execute("UPDATE account_limits SET plan = ?2 WHERE account_id = ?1", params![account_id, plan])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Every account's limit windows, by account and then window.
    pub fn list_account_limits(&self) -> Result<Vec<AccountLimit>> {
        let mut stmt = self.conn.prepare(
            "SELECT account_id, window, status, used_percent, resets_at, plan, seen_at
             FROM account_limits ORDER BY account_id, window",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(AccountLimit {
                account_id: row.get(0)?,
                window: LimitWindowState {
                    window: row.get(1)?,
                    status: row.get(2)?,
                    used_percent: row.get(3)?,
                    resets_at: row.get(4)?,
                },
                plan: row.get(5)?,
                seen_at: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
