//! Schema migrations, tracked with SQLite's `user_version`. Append only: never edit a shipped step.

use rusqlite::Connection;

const STEPS: &[&str] = &[
    // 1: rooms and messages, with an FTS5 index over message bodies.
    "CREATE TABLE rooms (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        topic       TEXT NOT NULL DEFAULT '',
        created_at  INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE messages (
        id          TEXT PRIMARY KEY,           -- UUIDv7, sorts by time
        room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        author_kind TEXT NOT NULL CHECK (author_kind IN ('me', 'agent')),
        author_id   TEXT,
        body        TEXT NOT NULL,
        created_at  INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX messages_room_id ON messages (room_id, id);

    CREATE VIRTUAL TABLE messages_fts USING fts5 (
        body, content = 'messages', content_rowid = 'rowid', tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts (rowid, body) VALUES (new.rowid, new.body);
    END;
    CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
    END;
    CREATE TRIGGER messages_au AFTER UPDATE OF body ON messages BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
        INSERT INTO messages_fts (rowid, body) VALUES (new.rowid, new.body);
    END;",
    // 2: accounts, agents, and agent message state.
    "ALTER TABLE messages ADD COLUMN status TEXT NOT NULL DEFAULT 'complete'
        CHECK (status IN ('complete', 'streaming', 'cancelled', 'failed'));
    ALTER TABLE messages ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE messages ADD COLUMN error TEXT;

    CREATE TABLE accounts (
        id            TEXT PRIMARY KEY,
        provider      TEXT NOT NULL,
        label         TEXT NOT NULL,
        config_dir    TEXT NOT NULL,
        shared_config INTEGER NOT NULL DEFAULT 0,
        created_at    INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE agents (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL UNIQUE,
        account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        instructions TEXT NOT NULL DEFAULT '',
        working_dir  TEXT NOT NULL,
        created_at   INTEGER NOT NULL
    ) STRICT;",
    // 3: the model each agent asks for (NULL: the account's default).
    "ALTER TABLE agents ADD COLUMN model TEXT;",
    // 4: hand-off depth of messages agents post with the room tool, and app settings.
    "ALTER TABLE messages ADD COLUMN hops INTEGER NOT NULL DEFAULT 0;

    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    ) STRICT;",
    // 5: shared memory, with FTS5 over text and tags. Scoped memories go with their room or agent.
    "CREATE TABLE memories (
        id                TEXT PRIMARY KEY,           -- UUIDv7
        text              TEXT NOT NULL,
        scope_kind        TEXT NOT NULL CHECK (scope_kind IN ('global', 'room', 'agent')),
        scope_id          TEXT,
        tags              TEXT NOT NULL DEFAULT '[]', -- JSON array
        source_agent_id   TEXT,
        source_message_id TEXT,
        pinned            INTEGER NOT NULL DEFAULT 0,
        status            TEXT NOT NULL CHECK (status IN ('approved', 'suggested')),
        action            TEXT NOT NULL DEFAULT 'add' CHECK (action IN ('add', 'update', 'forget')),
        target_id         TEXT,
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX memories_status ON memories (status, updated_at);

    CREATE VIRTUAL TABLE memories_fts USING fts5 (
        text, tags, content = 'memories', content_rowid = 'rowid', tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts (rowid, text, tags) VALUES (new.rowid, new.text, new.tags);
    END;
    CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
        INSERT INTO memories_fts (memories_fts, rowid, text, tags) VALUES ('delete', old.rowid, old.text, old.tags);
    END;
    CREATE TRIGGER memories_au AFTER UPDATE OF text, tags ON memories BEGIN
        INSERT INTO memories_fts (memories_fts, rowid, text, tags) VALUES ('delete', old.rowid, old.text, old.tags);
        INSERT INTO memories_fts (rowid, text, tags) VALUES (new.rowid, new.text, new.tags);
    END;

    CREATE TRIGGER rooms_ad_memories AFTER DELETE ON rooms BEGIN
        DELETE FROM memories WHERE scope_kind = 'room' AND scope_id = old.id;
    END;
    CREATE TRIGGER agents_ad_memories AFTER DELETE ON agents BEGIN
        DELETE FROM memories WHERE scope_kind = 'agent' AND scope_id = old.id;
    END;",
    // 6: the account an agent switches to while its own is at its usage limit.
    "ALTER TABLE agents ADD COLUMN fallback_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL;",
    // 7: threads (replies point at the message that started them) and direct-message rooms
    // (one per agent, gone with the agent).
    "ALTER TABLE messages ADD COLUMN thread_id TEXT REFERENCES messages(id) ON DELETE CASCADE;
    CREATE INDEX messages_thread ON messages (thread_id, id) WHERE thread_id IS NOT NULL;
    ALTER TABLE rooms ADD COLUMN dm_agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE;
    CREATE UNIQUE INDEX rooms_dm_agent ON rooms (dm_agent_id) WHERE dm_agent_id IS NOT NULL;",
    // 8: files attached to messages (staged with no message until it is sent), and agents'
    // avatars and tool switches.
    "CREATE TABLE attachments (
        id          TEXT PRIMARY KEY,
        message_id  TEXT REFERENCES messages(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        mime        TEXT NOT NULL,
        size        INTEGER NOT NULL,
        path        TEXT NOT NULL,
        created_at  INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX attachments_message ON attachments (message_id);
    ALTER TABLE agents ADD COLUMN avatar TEXT;
    ALTER TABLE agents ADD COLUMN color TEXT;
    ALTER TABLE agents ADD COLUMN tools TEXT NOT NULL DEFAULT '{}';",
    // 9: the agents invited to each room (every existing room starts with every agent, as
    // before), and scheduled jobs.
    "CREATE TABLE room_members (
        room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        added_at    INTEGER NOT NULL,
        PRIMARY KEY (room_id, agent_id)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX room_members_agent ON room_members (agent_id);
    INSERT INTO room_members (room_id, agent_id, added_at)
        SELECT r.id, a.id, r.created_at FROM rooms r, agents a WHERE r.dm_agent_id IS NULL;
    CREATE TABLE schedules (
        id          TEXT PRIMARY KEY,
        agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        room_id     TEXT REFERENCES rooms(id) ON DELETE CASCADE,
        task        TEXT NOT NULL,
        repeat      TEXT NOT NULL CHECK (repeat IN ('once', 'daily', 'weekdays', 'weekly')),
        time        TEXT NOT NULL,
        date        TEXT,
        weekday     INTEGER,
        enabled     INTEGER NOT NULL DEFAULT 1,
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_error  TEXT,
        created_at  INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX schedules_next_run ON schedules (next_run_at) WHERE enabled = 1;",
    // 10: job titles (jobs from before take their task's start), and which job an agent's reply
    // answers, with the job's title then.
    "ALTER TABLE schedules ADD COLUMN title TEXT NOT NULL DEFAULT '';
    UPDATE schedules SET title = substr(
        CASE WHEN instr(task, char(10)) > 0 THEN substr(task, 1, instr(task, char(10)) - 1) ELSE task END, 1, 80);
    ALTER TABLE messages ADD COLUMN schedule_id TEXT REFERENCES schedules(id) ON DELETE SET NULL;
    ALTER TABLE messages ADD COLUMN schedule_title TEXT;",
    // 11: pinned messages, with when they were pinned.
    "ALTER TABLE messages ADD COLUMN pinned_at INTEGER;
    CREATE INDEX messages_pinned ON messages (room_id, pinned_at) WHERE pinned_at IS NOT NULL;",
    // 12: archived rooms, with when they were archived.
    "ALTER TABLE rooms ADD COLUMN archived_at INTEGER;",
    // 13: artifacts (documents, code, websites, diagrams) and their versions, which hold the
    // content and never change.
    "CREATE TABLE artifacts (
        id               TEXT PRIMARY KEY,
        room_id          TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        thread_id        TEXT REFERENCES messages(id) ON DELETE SET NULL,
        message_id       TEXT REFERENCES messages(id) ON DELETE SET NULL,
        kind             TEXT NOT NULL,
        format           TEXT NOT NULL,
        title            TEXT NOT NULL,
        description      TEXT NOT NULL DEFAULT '',
        language         TEXT,
        filename         TEXT,
        created_by_kind  TEXT NOT NULL,
        created_by_id    TEXT,
        updated_by_kind  TEXT NOT NULL,
        updated_by_id    TEXT,
        current_version  INTEGER NOT NULL,
        metadata         TEXT NOT NULL DEFAULT '{}',
        created_at       INTEGER NOT NULL,
        updated_at       INTEGER NOT NULL,
        archived_at      INTEGER
    ) STRICT;
    CREATE INDEX artifacts_room ON artifacts (room_id, updated_at);
    CREATE TABLE artifact_versions (
        artifact_id    TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        version        INTEGER NOT NULL,
        title          TEXT NOT NULL,
        content        TEXT NOT NULL,
        author_kind    TEXT NOT NULL,
        author_id      TEXT,
        message_id     TEXT REFERENCES messages(id) ON DELETE SET NULL,
        restored_from  INTEGER,
        created_at     INTEGER NOT NULL,
        PRIMARY KEY (artifact_id, version)
    ) STRICT;
    CREATE INDEX artifact_versions_message ON artifact_versions (message_id) WHERE message_id IS NOT NULL;",
    // 14: each agent's reasoning effort (NULL for the account's default).
    "ALTER TABLE agents ADD COLUMN effort TEXT;",
    // 15: the effort level I asked an agent to reply to my message with (NULL for its default).
    "ALTER TABLE messages ADD COLUMN effort TEXT;",
    // 16: each room's instructions for its agents and the folder they work in there.
    "ALTER TABLE rooms ADD COLUMN instructions TEXT NOT NULL DEFAULT '';
    ALTER TABLE rooms ADD COLUMN working_dir TEXT;",
    // 17: the agent that answers my messages in a room that mention no one.
    "ALTER TABLE rooms ADD COLUMN default_agent_id TEXT;",
    // 18: Mission Control. When I dismissed a failed reply from "Needs you", and indexes for
    // the failed replies still to show and for each agent's latest messages.
    "ALTER TABLE messages ADD COLUMN dismissed_at INTEGER;
    CREATE INDEX messages_failed ON messages (id) WHERE status = 'failed' AND dismissed_at IS NULL;
    CREATE INDEX messages_by_agent ON messages (author_id, id) WHERE author_kind = 'agent';",
    // 19: what each reply used, kept with its message, and each account's usage-limit windows.
    // A reply's usage keeps its agent and account ids after they are deleted, for the totals.
    "CREATE TABLE run_usage (
        message_id          TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        agent_id            TEXT NOT NULL,
        account_id          TEXT,
        room_id             TEXT NOT NULL,
        model               TEXT,
        input_tokens        INTEGER,
        output_tokens       INTEGER,
        cached_read_tokens  INTEGER,
        cached_write_tokens INTEGER,
        reasoning_tokens    INTEGER,
        total_tokens        INTEGER,
        cost_usd            REAL,
        started_at          INTEGER NOT NULL,
        duration_ms         INTEGER NOT NULL
    );
    CREATE INDEX run_usage_by_time ON run_usage (started_at);
    CREATE TABLE account_limits (
        account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        window       TEXT NOT NULL,
        status       TEXT,
        used_percent REAL,
        resets_at    INTEGER,
        plan         TEXT,
        seen_at      INTEGER NOT NULL,
        PRIMARY KEY (account_id, window)
    );",
    // Gemini: what a reply is estimated to be charged, from Google's prices.
    "ALTER TABLE run_usage ADD COLUMN charge_usd REAL;",
    // Todo lists agents show under replies from Markdown files in their working folder.
    "CREATE TABLE todo_lists (
        id          TEXT PRIMARY KEY,
        message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        agent_id    TEXT NOT NULL,
        root        TEXT NOT NULL,
        title       TEXT,
        items       TEXT NOT NULL,
        created_at  INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX todo_lists_message_id ON todo_lists (message_id);",
    // Multi-threaded agents: their direct messages are chats, each a thread with a title.
    "ALTER TABLE agents ADD COLUMN threaded INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE chats (
        id     TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        title  TEXT NOT NULL
    ) STRICT;",
    // Chats I pin stay at the top of their list.
    "ALTER TABLE chats ADD COLUMN pinned_at INTEGER;",
    // Apps I connected. Keys and tokens are in the Keychain, never here.
    "CREATE TABLE connectors (
        app           TEXT PRIMARY KEY,
        label         TEXT,
        -- Obsidian: the vault's folder.
        folder        TEXT,
        client_id     TEXT,
        connected     INTEGER NOT NULL DEFAULT 0,
        needs_sign_in INTEGER NOT NULL DEFAULT 0
    ) STRICT;",
    // Agent messages I haven't seen. Everything from before this counts as seen.
    "ALTER TABLE messages ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX messages_unread ON messages (id) WHERE unread = 1;",
    // Phones I paired, by their public key, and what they posted (so nothing is posted twice).
    "CREATE TABLE phones (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        public_key    TEXT NOT NULL UNIQUE,
        added_at      INTEGER NOT NULL,
        last_seen_at  INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE phone_posts (
        phone_id    TEXT NOT NULL REFERENCES phones(id) ON DELETE CASCADE,
        post_id     TEXT NOT NULL,
        message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        PRIMARY KEY (phone_id, post_id)
    ) STRICT;
    CREATE INDEX phone_posts_message_id ON phone_posts (message_id);",
];

pub(crate) fn run(conn: &mut Connection) -> rusqlite::Result<()> {
    let current: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    for (index, sql) in STEPS.iter().enumerate().skip(usize::try_from(current).unwrap_or(usize::MAX)) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", i64::try_from(index + 1).unwrap_or(i64::MAX))?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_are_idempotent() {
        let mut conn = Connection::open_in_memory().unwrap();
        run(&mut conn).unwrap();
        run(&mut conn).unwrap();
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(version, STEPS.len() as i64);
    }
}
