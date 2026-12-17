//! Mission Control's recent activity, built from what Goni already stores: messages, artifact
//! versions and memories. Nothing extra is recorded for it.

use goni_core::{
    ACTIVITY_PAGE_DEFAULT, ACTIVITY_PAGE_MAX, ACTIVITY_SUMMARY_CHARS, ActivityFilter, ActivityItem, ActivityKind,
    activity_cursor,
};
use rusqlite::params;

use crate::{Result, Store};

/// Every entry as one row: kind, at, key, agent, room, thread, message, target, summary, detail.
/// `?1` is how many characters of text a summary keeps.
const ENTRIES: &str = "
    SELECT CASE
             WHEN m.author_kind = 'me' THEN 'message'
             WHEN m.status = 'failed' THEN 'failed'
             WHEN m.status = 'cancelled' THEN 'stopped'
             WHEN m.hops > 0 THEN 'handoff'
             WHEN m.schedule_id IS NOT NULL OR m.schedule_title IS NOT NULL THEN 'job'
             ELSE 'reply'
           END AS kind,
           m.created_at AS at,
           'm:' || m.id AS key,
           CASE WHEN m.author_kind = 'agent' THEN m.author_id END AS agent_id,
           m.room_id AS room_id,
           m.thread_id AS thread_id,
           m.id AS message_id,
           NULL AS target_id,
           substr(CASE WHEN m.status IN ('failed', 'cancelled') AND m.error IS NOT NULL THEN m.error ELSE m.body END,
                  1, ?1) AS summary,
           CASE
             WHEN m.author_kind = 'me' THEN
               (SELECT CASE COUNT(*) WHEN 0 THEN NULL WHEN 1 THEN '1 file' ELSE COUNT(*) || ' files' END
                FROM attachments f WHERE f.message_id = m.id)
             ELSE m.schedule_title
           END AS detail
    FROM messages m
    WHERE m.status != 'streaming'
      -- A scheduled job's task, posted to start its chat: the job's reply is the news.
      AND NOT (m.author_kind = 'me' AND m.schedule_title IS NOT NULL)
    UNION ALL
    SELECT 'artifact',
           v.created_at,
           'a:' || v.artifact_id || ':' || v.version,
           CASE WHEN v.author_kind = 'agent' THEN v.author_id END,
           a.room_id,
           COALESCE(src.thread_id, a.thread_id),
           v.message_id,
           v.artifact_id,
           substr(v.title, 1, ?1),
           CASE WHEN v.restored_from IS NOT NULL THEN 'restored' WHEN v.version = 1 THEN 'created' ELSE 'updated' END
    FROM artifact_versions v
    JOIN artifacts a ON a.id = v.artifact_id
    LEFT JOIN messages src ON src.id = v.message_id
    UNION ALL
    SELECT 'memory',
           mem.created_at,
           'mem:' || mem.id,
           mem.source_agent_id,
           COALESCE(src.room_id, CASE WHEN mem.scope_kind = 'room' THEN mem.scope_id END),
           src.thread_id,
           mem.source_message_id,
           mem.id,
           substr(mem.text, 1, ?1),
           mem.status
    FROM memories mem
    LEFT JOIN messages src ON src.id = mem.source_message_id";

impl Store {
    /// What happened, newest first: agents' replies, failures, stops, hand-offs and job replies;
    /// my messages; artifacts created, changed or restored; memories suggested or saved.
    /// Filtered by room, agent and kind, a page at a time (pass the last entry's cursor as
    /// `before`). Entries of deleted agents stay, with their agent id; deleted rooms take theirs.
    pub fn list_activity(&self, filter: &ActivityFilter) -> Result<Vec<ActivityItem>> {
        let kinds = if filter.kinds.is_empty() { ActivityKind::ALL.to_vec() } else { filter.kinds.clone() };
        // The kinds are Goni's own fixed names, never text from the caller.
        let kinds = kinds.iter().map(|k| format!("'{}'", k.as_str())).collect::<Vec<_>>().join(", ");
        let (before_at, before_key) = match &filter.before {
            Some(cursor) => {
                let (at, key) = activity_cursor(cursor)?;
                (Some(at), Some(key))
            }
            None => (None, None),
        };
        let limit = match filter.limit {
            0 => ACTIVITY_PAGE_DEFAULT,
            n => n.min(ACTIVITY_PAGE_MAX),
        };
        let mut stmt = self.conn.prepare(&format!(
            "SELECT kind, at, key, agent_id, room_id, thread_id, message_id, target_id, summary, detail
             FROM ({ENTRIES})
             WHERE kind IN ({kinds})
               AND (?2 IS NULL OR room_id = ?2)
               AND (?3 IS NULL OR agent_id = ?3)
               AND (?4 IS NULL OR at < ?4 OR (at = ?4 AND key < ?5))
             ORDER BY at DESC, key DESC
             LIMIT ?6"
        ))?;
        let rows = stmt.query_map(
            params![ACTIVITY_SUMMARY_CHARS, filter.room_id, filter.agent_id, before_at, before_key, limit],
            |row| {
                let kind: String = row.get(0)?;
                Ok(ActivityItem {
                    kind: ActivityKind::parse(&kind).unwrap_or(ActivityKind::Reply),
                    at: row.get(1)?,
                    key: row.get(2)?,
                    agent_id: row.get(3)?,
                    room_id: row.get(4)?,
                    thread_id: row.get(5)?,
                    message_id: row.get(6)?,
                    target_id: row.get(7)?,
                    summary: row.get::<_, Option<String>>(8)?.unwrap_or_default(),
                    detail: row.get(9)?,
                })
            },
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
