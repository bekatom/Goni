//! The daily briefing, gathered from messages, artifacts, memories, schedules, usage and limits.

use goni_core::{
    BRIEFING_SECTION_MAX, BRIEFING_TEXT_CHARS, Briefing, BriefingItem, FAILURES_SHOWN_MS, OPEN_QUESTIONS_MS,
    TimestampMs, headline, open_question, shorten_text,
};
use rusqlite::{Row, params};

use crate::{Result, Store};

const DAY_MS: TimestampMs = 24 * 60 * 60 * 1000;
/// Candidate replies read for an open question.
const QUESTION_CANDIDATES: u32 = 300;

fn item(key: String, at: TimestampMs, text: String) -> BriefingItem {
    BriefingItem {
        key,
        at,
        agent_id: None,
        room_id: None,
        thread_id: None,
        message_id: None,
        target_id: None,
        text,
        detail: None,
        count: 1,
    }
}

/// A reply as a briefing line: who, where, and its first line (or its error).
fn reply_item(row: &Row<'_>) -> rusqlite::Result<BriefingItem> {
    let id: String = row.get(0)?;
    let body: String = row.get(4)?;
    let error: Option<String> = row.get(6)?;
    let text = match error {
        Some(error) if body.trim().is_empty() || row.get::<_, String>(7)? == "failed" => {
            shorten_text(&error, BRIEFING_TEXT_CHARS)
        }
        _ => headline(&body, BRIEFING_TEXT_CHARS),
    };
    Ok(BriefingItem {
        key: format!("m:{id}"),
        at: row.get(5)?,
        agent_id: row.get(1)?,
        room_id: row.get(2)?,
        thread_id: row.get(3)?,
        message_id: Some(id),
        target_id: row.get(8)?,
        text,
        detail: row.get(9)?,
        count: 1,
    })
}

/// Columns `reply_item` reads, from messages `m`.
const REPLY: &str = "m.id, m.author_id, m.room_id, m.thread_id, m.body, m.created_at, m.error, m.status, \
                     m.schedule_id, m.schedule_title";

impl Store {
    /// What happened from `since` until before `until`, and what needs me as of `until`.
    pub fn briefing(&self, since: TimestampMs, until: TimestampMs) -> Result<Briefing> {
        let schedules = self.list_schedules()?;
        let job_errors = schedules
            .iter()
            .filter_map(|s| {
                let error = s.last_error.as_deref()?;
                let mut line = item(
                    format!("s:{}", s.id),
                    s.last_run_at.unwrap_or(s.created_at),
                    shorten_text(error, BRIEFING_TEXT_CHARS),
                );
                line.agent_id = Some(s.agent_id.clone());
                line.room_id = s.room_id.clone();
                line.target_id = Some(s.id.clone());
                line.detail = Some(s.title.clone());
                Some(line)
            })
            .collect();
        let upcoming = schedules
            .iter()
            .filter(|s| s.enabled && s.next_run_at.is_some_and(|at| at <= until.saturating_add(DAY_MS)))
            .map(|s| {
                let mut line = item(format!("s:{}", s.id), s.next_run_at.unwrap_or(until), s.title.clone());
                line.agent_id = Some(s.agent_id.clone());
                line.room_id = s.room_id.clone();
                line.target_id = Some(s.id.clone());
                line
            })
            .collect();
        let failures = self
            .list_failed_replies(until.saturating_sub(FAILURES_SHOWN_MS))?
            .into_iter()
            .filter(|m| m.created_at < until)
            .map(|m| {
                let mut line = item(
                    format!("m:{}", m.id),
                    m.created_at,
                    shorten_text(m.error.as_deref().unwrap_or("The reply failed."), BRIEFING_TEXT_CHARS),
                );
                if let goni_core::Author::Agent { id } = &m.author {
                    line.agent_id = Some(id.clone());
                }
                line.room_id = Some(m.room_id.clone());
                line.thread_id = m.thread_id.clone();
                line.message_id = Some(m.id);
                line
            })
            .collect();
        Ok(Briefing {
            since,
            until,
            conversations: self.briefing_conversations(since, until)?,
            artifacts: self.briefing_artifacts(since, until)?,
            memories: self.briefing_memories(since, until)?,
            jobs_ran: self.briefing_replies(
                "m.status = 'complete' AND m.schedule_title IS NOT NULL AND m.created_at >= ?1 AND m.created_at < ?2",
                since,
                until,
            )?,
            failures,
            // Stopped, and the agent hasn't replied in that conversation since.
            stopped: self.briefing_replies(
                "m.status = 'cancelled' AND m.created_at >= ?1 AND m.created_at < ?2
                 AND NOT EXISTS (SELECT 1 FROM messages later
                                 WHERE later.author_kind = 'agent' AND later.author_id = m.author_id
                                   AND later.room_id = m.room_id AND later.thread_id IS m.thread_id
                                   AND later.created_at >= m.created_at AND later.id != m.id)",
                since,
                until,
            )?,
            job_errors,
            upcoming,
            paused_jobs: u32::try_from(schedules.iter().filter(|s| !s.enabled).count()).unwrap_or(u32::MAX),
            questions: self.open_questions(until)?,
            usage: self.usage_between(since, until)?,
            limits: self.list_account_limits()?,
        })
    }

    /// Agent replies matching `condition` (over `m`, with `?1` since and `?2` until), newest first,
    /// in rooms that aren't archived.
    fn briefing_replies(&self, condition: &str, since: TimestampMs, until: TimestampMs) -> Result<Vec<BriefingItem>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {REPLY} FROM messages m JOIN rooms r ON r.id = m.room_id
             WHERE m.author_kind = 'agent' AND r.archived_at IS NULL AND {condition}
             ORDER BY m.created_at DESC, m.id DESC LIMIT {BRIEFING_SECTION_MAX}"
        ))?;
        let rows = stmt.query_map(params![since, until], reply_item)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Finished replies (jobs' aside) by room and agent: how many, and the latest one.
    fn briefing_conversations(&self, since: TimestampMs, until: TimestampMs) -> Result<Vec<BriefingItem>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {REPLY}, g.n FROM (
                 SELECT c.room_id, c.author_id, COUNT(*) AS n, MAX(c.created_at) AS last,
                        (SELECT x.id FROM messages x
                         WHERE x.room_id = c.room_id AND x.author_kind = 'agent' AND x.author_id = c.author_id
                           AND x.status = 'complete' AND x.schedule_title IS NULL
                           AND x.created_at >= ?1 AND x.created_at < ?2
                         ORDER BY x.created_at DESC, x.id DESC LIMIT 1) AS latest
                 FROM messages c JOIN rooms r ON r.id = c.room_id
                 WHERE c.author_kind = 'agent' AND c.status = 'complete' AND c.schedule_title IS NULL
                   AND c.created_at >= ?1 AND c.created_at < ?2 AND r.archived_at IS NULL
                 GROUP BY c.room_id, c.author_id
             ) g JOIN messages m ON m.id = g.latest
             ORDER BY g.n DESC, g.last DESC LIMIT {BRIEFING_SECTION_MAX}"
        ))?;
        let rows = stmt.query_map(params![since, until], |row| {
            let mut line = reply_item(row)?;
            line.key =
                format!("c:{}:{}", line.room_id.clone().unwrap_or_default(), line.agent_id.clone().unwrap_or_default());
            line.count = row.get(10)?;
            Ok(line)
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Artifacts with versions in the period: title, how many versions, created or updated, and
    /// who made the latest.
    fn briefing_artifacts(&self, since: TimestampMs, until: TimestampMs) -> Result<Vec<BriefingItem>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT a.id, a.room_id, COALESCE(src.thread_id, a.thread_id), a.title, g.n, g.last, g.first,
                    CASE WHEN l.author_kind = 'agent' THEN l.author_id END, l.message_id
             FROM (SELECT artifact_id, COUNT(*) AS n, MAX(created_at) AS last, MIN(version) AS first,
                          MAX(version) AS latest
                   FROM artifact_versions WHERE created_at >= ?1 AND created_at < ?2
                   GROUP BY artifact_id) g
             JOIN artifacts a ON a.id = g.artifact_id
             JOIN artifact_versions l ON l.artifact_id = g.artifact_id AND l.version = g.latest
             LEFT JOIN messages src ON src.id = l.message_id
             WHERE a.archived_at IS NULL
             ORDER BY g.last DESC LIMIT {BRIEFING_SECTION_MAX}"
        ))?;
        let rows = stmt.query_map(params![since, until], |row| {
            let id: String = row.get(0)?;
            let first: i64 = row.get(6)?;
            Ok(BriefingItem {
                key: format!("a:{id}"),
                at: row.get(5)?,
                agent_id: row.get(7)?,
                room_id: row.get(1)?,
                thread_id: row.get(2)?,
                message_id: row.get(8)?,
                target_id: Some(id),
                text: shorten_text(&row.get::<_, String>(3)?, BRIEFING_TEXT_CHARS),
                detail: Some(if first == 1 { "created" } else { "updated" }.to_owned()),
                count: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Memories saved in the period (approved, or added as saved).
    fn briefing_memories(&self, since: TimestampMs, until: TimestampMs) -> Result<Vec<BriefingItem>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT mem.id, mem.text, mem.updated_at, mem.source_agent_id, src.room_id, src.thread_id,
                    mem.source_message_id
             FROM memories mem LEFT JOIN messages src ON src.id = mem.source_message_id
             WHERE mem.status = 'approved' AND mem.updated_at >= ?1 AND mem.updated_at < ?2
             ORDER BY mem.updated_at DESC LIMIT {BRIEFING_SECTION_MAX}"
        ))?;
        let rows = stmt.query_map(params![since, until], |row| {
            let id: String = row.get(0)?;
            Ok(BriefingItem {
                key: format!("mem:{id}"),
                at: row.get(2)?,
                agent_id: row.get(3)?,
                room_id: row.get(4)?,
                thread_id: row.get(5)?,
                message_id: row.get(6)?,
                target_id: Some(id),
                text: shorten_text(&row.get::<_, String>(1)?, BRIEFING_TEXT_CHARS),
                detail: None,
                count: 1,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Questions agents asked in the 7 days before `until` that I haven't answered: a reply that
    /// ends by asking something, with no message from me after it in its conversation (or in its
    /// thread, for a reply in the room).
    fn open_questions(&self, until: TimestampMs) -> Result<Vec<BriefingItem>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {REPLY} FROM messages m JOIN rooms r ON r.id = m.room_id
             WHERE m.author_kind = 'agent' AND m.status = 'complete' AND r.archived_at IS NULL
               AND m.created_at >= ?1 AND m.created_at < ?2 AND instr(m.body, '?') > 0
               AND NOT EXISTS (SELECT 1 FROM messages me
                               WHERE me.author_kind = 'me' AND me.room_id = m.room_id
                                 AND me.created_at >= m.created_at AND me.id != m.id
                                 AND (me.thread_id IS m.thread_id OR me.thread_id = m.id))
             ORDER BY m.created_at DESC, m.id DESC LIMIT {QUESTION_CANDIDATES}"
        ))?;
        let rows = stmt.query_map(params![until.saturating_sub(OPEN_QUESTIONS_MS), until], |row| {
            let body: String = row.get(4)?;
            Ok((reply_item(row)?, body))
        })?;
        let mut questions = Vec::new();
        for row in rows {
            let (mut line, body) = row?;
            if let Some(question) = open_question(&body) {
                line.key = line.key.replacen("m:", "q:", 1);
                line.text = question;
                questions.push(line);
            }
            if questions.len() >= BRIEFING_SECTION_MAX as usize {
                break;
            }
        }
        Ok(questions)
    }
}
