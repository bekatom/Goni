# Goni: what is left after milestones 1–6

Items from KICKOFF_PROMPT.md that are not built yet, in the order we agreed. Tick them off as they land.

1. [x] **Threads.** Reply to any message in a right-side panel. Thread replies stay out of the room timeline;
   the root message shows the reply count. @mentions in a thread start agents in that thread, with the
   thread as their context, and their replies and hand-offs stay in it.
2. [x] **DMs.** A Direct messages section in the sidebar for talking to one agent privately: every message
   goes to that agent without an @mention, and no other agent joins.
3. [x] **Attaching files in the composer.** Paperclip, paste or drop; up to 10 files of 20 MB each. Agents get
   images as images, small text files with their text, and other files as a path they can open.
4. [x] **Agent avatars** (an emoji on a colour) wherever agents appear, and **tools on/off** per agent: edit
   files, run commands, web, hand-offs and shared memory.
5. [x] **Room members.** Invite agents when creating a room and change them from its header; only members
   answer or get hand-offs, and an @mention of another agent invites it.
6. [x] **Schedule.** Jobs for an agent at a set time (once, daily, weekdays, weekly), posted in a room or its DM.
7. [ ] **End-to-end smoke tests,** one per main screen, through WebDriver (`tauri-driver`).
   Today there are Rust and UI unit tests only.
8. [ ] **Performance and packaging targets,** measured and met:
   - cold start under 1 s
   - 60 fps with 4 agents streaming at once
   - idle memory under 150 MB
   - installer under 20 MB
   - universal macOS binary

   None of these has been measured or set up yet.
9. [ ] **Signed, notarised macOS build** (needs an Apple Developer ID in the Keychain).

Tried in the app on 11 Dec 2026: a ChatGPT account end to end, and a Claude → GPT hand-off in a room.

## Next: Mission Control (watching agents)

One screen that shows what every agent is doing, in every room, and what is waiting on me. It only watches
and acts on what exists (allow, deny, stop, retry); giving agents goals ("missions") comes later and builds on it.

Placement: Workspace → Mission Control in the sidebar, shortcut ⌘⇧M, and in the ⌘K palette. A count badge in the
sidebar when something needs me. Updates live from the events Goni already sends; no polling.

### Panels, in order on the screen

1. **Needs you.** Everything blocking an agent, newest first, each with its room or thread and a link to it:
   - permission requests, with the request's own Allow and Deny buttons (`list_permissions`, `PermissionRequested`)
   - failed replies from the last 7 days, with the reason, the fix the error card already offers and Try again
   - memory suggestions waiting for approval (count, opens Memory → Suggestions)
   - agents whose account is at its usage limit with no fallback, and when the limit ends
   - scheduled jobs whose last run could not start (`Schedule.last_error`)
   Empty state: "Nothing needs you."
2. **Live now.** Each running reply: agent, room or thread, how long it has run, its latest tool step, and Stop.
   Stop all in the panel header. A reply started by a hand-off shows "Hand-off N".
3. **Agents.** A card per agent: status dot (idle, working, waiting, failed), account and model, last activity
   and where, replies today. Clicking opens its DM; the card's ⋯ has Edit agent.
4. **Coming up.** The next 5 scheduled jobs with time, agent and room, plus paused jobs; links to Schedule.
5. **Accounts.** Each account: signed in or not, at its limit until when, the fallback that answers instead.

### What already exists

Running replies (`list_active_runs` and its events), permission requests, agent status (`agentStatus`), account
status with `limitedUntil`, schedules with `next_run_at` and `last_error`, failed messages (`status = failed`
with `error`), memory suggestions (`list_memories` by status), the error card's fixes and Retry.

### What has to be added

- `ActiveRun.started_at`, for "running for 3 min".
- A store query and command for failed agent replies across rooms (last 7 days, still failed, with room and
  thread), and a way to dismiss one from Needs you without deleting the message (migration: `messages.dismissed_at`).
- A store query for each agent's last activity (time, room) and replies today, in one command
  (`agent_activity`), refreshed when a run ends.
- A "needs you" count for the sidebar badge, computed in the UI from the lists above.

### Steps

1. [x] Backend: `started_at` on runs, `list_failed_replies`, `dismiss_failure`, `agent_activity`, migration 18;
   Rust tests for each query.
2. [x] Mission Control page, sidebar entry, shortcut and palette action; Needs you and Live now panels.
3. [x] Agents, Coming up and Accounts panels.
4. [x] Sidebar badge; live updates from events; empty states.
5. [x] UI tests for each panel (allow from Needs you, stop from Live now, dismiss a failure, badge count, Open
   and Try again), README section.
6. [x] Check in the app with two agents running at once (one Claude, one ChatGPT): done 11 Dec 2026, with a
   Claude → ChatGPT hand-off. Not yet tried in the app: Stop from Live now, and a real failure in Needs you
   (both covered by UI tests).

## Next: Mission Control, part 2 (recent activity and usage)

### A. Recent activity

A feed of what happened, newest first, in a new Mission Control panel and on its own full page (Activity).
Filters: room, agent, kind. Each entry links to where it happened (message, thread, artifact, memory).

Built only from what Goni already stores, so it needs no new recording:
- replies finished, failed or stopped (`messages`, agents), with their running time once it is stored (see B)
- my messages and @mentions
- hand-offs (`messages.hops > 0`): "@news-opus handed work to @chatgpt-sol"
- artifacts created, updated or restored (`artifact_versions`, with the message that did it)
- memories suggested, saved or approved (`memories`, `source_agent_id`)
- scheduled job replies (`messages.schedule_title`)
- files I sent (`attachments`), as "+ 2 files" on my message's entry rather than entries of their own

One store query (`list_activity(before, limit, filters)`) unions these into `ActivityItem {kind, at, agent_id,
room_id, thread_id, message_id, target_id, summary}`, paged by time.

Steps:
1. [x] Store query, command and Rust tests (each kind, filters, paging, deleted rooms and agents).
2. [x] Recent activity panel (last 10) in Mission Control and an Activity page with filters and "Load more";
   live through the events Goni already sends. UI tests.
   - [x] Checked in the app: the panel, the Activity page, filters and opening entries.
   - [ ] Not yet seen in the app: a new entry arriving live (covered by a UI test).

### B. Usage

What the adapters really report, checked in their code on 11 Dec 2026:

| | Claude (claude-agent-acp 0.115) | ChatGPT (codex-acp 2.13) |
| --- | --- | --- |
| Tokens per reply (input, output, cached, reasoning) | yes, in the prompt response | yes, in the prompt response |
| Cost | yes, `usage_update.cost` in USD: what the same tokens would cost on the API, **not** money spent on a subscription | no |
| Subscription limits | yes, `_claude/rateLimit`: 5-hour and 7-day windows, % used, reset time, overage state | not sent over ACP; Codex writes them (5-hour and weekly % used, reset time, plan) to its own session files in `CODEX_HOME/sessions` |
| Running time | Goni measures it (start to end of each reply) | same |

So Goni can show tokens and running time for both, an **API-equivalent cost** for Claude (labelled as such,
never as spending), and subscription limits for both. Real API spending does not exist here: Goni only uses
subscriptions, never API keys.

What to build:
- Record per reply, in a new `run_usage` table (migration 19): message, agent, account, room, model, tokens
  by kind, API-equivalent cost (Claude, the difference in the session's cumulative cost over the reply),
  running time. Kept with the message; deleted with it.
- Record each account's latest limits in `account_limits`: window (5-hour, 7-day, weekly…), % used,
  resets at, plan, when Goni saw it. Claude: from `usage_update`. ChatGPT: read the last `token_count`
  entry of the newest session file after each reply; an undocumented format, so a file Goni can't read
  just leaves the last known values, marked with how old they are.
- Usage panel in Mission Control: today and the last 7 days by agent and by account (tokens, replies,
  running time, API-equivalent cost), and a bar per limit window with % used and when it resets.
  Accounts panel gains the same bars. Optional warning in Needs you at 80% of a window.
- Usage numbers on each reply's footer on hover (tokens, time, cost).

Steps:
3. [x] Agents crate: read `usage` from the prompt response and `usage_update` (tokens, cost, limits);
   tests with the fake adapter. Each reply ends with a `RunEvent::Usage` (tokens; for Claude, the
   reply's share of the session's running cost), and Claude's limits arrive as `RunEvent::Limits`
   while it works. Claude's `_claude/rateLimit` also lists every window in `unifiedWindows` (marked
   internal in the SDK; read when present, else the one window the update is about). Codex 2.13 now
   tracks limits from its app server but still only shows them in its own `/status`, not over ACP.
4. [x] Migration 19, `run_usage` and `account_limits`; runner records them; Codex limits from its session
   file; Rust tests. Every reply that ends gets a `run_usage` row (running time always; tokens and cost
   when reported); a retry replaces it. Codex windows are named like Claude's (`five_hour`, `seven_day`).
5. [x] Commands `usage_summary(since)`, `account_limits` and `get_run_usage`, and a `usageChanged` event;
   Usage panel (Today / Last 7 days, by agent and by account), limit bars in Mission Control's Accounts panel
   and on the Accounts page, a usage button in each finished reply's toolbar; UI tests.
   - [x] Checked in the app with Claude replies (two accounts) and a ChatGPT reply: tokens, cost, running
     time and limits saved for each; ChatGPT's limits and plan read from Codex's session file.
   - Not done: the optional warning in Needs you at 80% of a window.

Order: A first (all its data exists), then B.

## Next: Mission Control, part 3 (daily briefing)

One page that says what happened since I last looked and what needs me, so I don't have to read every room.
Built from what Goni already stores (messages, artifacts, memories, schedules, usage, limits): instant, free,
and never wrong about what happened. An agent can write it up in prose as a later, optional step.

### What it shows, for a period (since I last read it; or today, yesterday, the last 7 days)

- **Done:** finished replies by room and agent (how many, the latest line of each conversation), artifacts
  created or changed (titles), memories saved, scheduled jobs that ran (title and first line of the reply).
- **Problems:** failed replies still not answered (the error and the fix), stopped replies, jobs that could not
  start, accounts that hit a usage limit or are above 80% of a window.
- **Coming up:** jobs in the next 24 hours, paused jobs, limit windows that reset soon.
- **Needs your decision:** permission requests, memory suggestions, failures to retry or dismiss, and agents'
  questions I haven't answered: a reply whose last few sentences ask something (links and code ignored) with no
  message from me after it in that conversation.
- **Usage:** replies, tokens, running time and API-equivalent cost for the period.

Every item opens where it happened, like Recent activity.

### Steps

1. [x] Store: one `briefing(since, until)` query that gathers the sections, and the open-questions check;
   Rust tests (each section, the period, answered and unanswered questions, links that aren't questions,
   deleted rooms and agents). Archived rooms are left out. A reply's line is its first heading when it has
   one (agents' progress notes often run straight into the report), else its first line.
2. [x] Command, Briefing page (period picker, the sections, items that open), and a Briefing card at the top of
   Mission Control with "since you last read" and Mark as read (the read time kept in settings); UI tests.
3. [ ] Every morning: a briefing time in Settings (default 8:00); from then the card and the sidebar show that
   a new briefing is ready, covering the time since the last one I read.
4. [ ] Optional, later: "Write it up" asks an agent I pick to turn the briefing into a short note in my DM
   with it (uses that account's usage), and can run daily as a scheduled job.

## Next: Gemini accounts

A third kind of account next to Claude and ChatGPT, for light work (translation, summaries, second opinions).
Google AI Pro and Ultra stopped working in Gemini CLI on 18 June 2026, so a Gemini account runs on a **Gemini API
key** from Google AI Studio: every reply costs real money (AI Pro includes about $10 a month of Cloud credit).
Flash is the suggested model; 3.1 Pro costs roughly $0.10–0.50 a reply at Goni's usual sizes.

### How it works

- **Adapter:** Google's own Gemini CLI speaks ACP (`gemini --acp`). Goni installs a pinned copy
  (`@google/gemini-cli` 0.73.0) into its data folder, like the other two adapters.
- **Each account has its own folder** (`GEMINI_CLI_HOME`), with a `settings.json` Goni writes: API-key sign-in,
  and Gemini CLI's usage statistics to Google turned off.
- **The key** lives in the macOS Keychain, one entry per Goni account (Gemini CLI's own Keychain slot is shared,
  so two accounts would overwrite each other). Goni reads it when an agent starts and hands it over through
  ACP `authenticate` on the agent's stdin: never in the database, logs, settings files, environment or command
  line. Replace key and Remove key on the account; removing the account deletes its key.
- **Instructions:** Gemini CLI ignores a system prompt in `session/new`, so Goni puts the agent's instructions
  at the start of each new conversation's first message.
- **Usage:** Gemini reports tokens per reply in the usual fields; Goni shows them. Cost is worked out from
  Google's price list (marked as an estimate) since this one is real money. No limit bars: Gemini doesn't send
  them.

### Steps

1. [x] Core and agents: the Gemini provider, its adapter, the account folder and its settings, the Keychain
   key (save, check, delete), `authenticate` with the key, and instructions in the first message; Rust tests
   with the fake agent (the key is sent once, never logged; no key means a clear "Add an API key" error).
   The Keychain calls were checked once against the real `security` tool (save, replace, read, delete).
2. [x] App and UI: Add account → Gemini with an API key field (shown once, never read back), Replace key and
   Remove key, Gemini in the agent form (Flash suggested), the install of the adapter; UI tests; README.
3. [ ] Try it for real with your key: a reply in a room, then each tool (files, commands, web, hand-offs,
   memory, artifacts), and fix what Gemini does differently (watch Gemini CLI's folder trust: in a folder it
   doesn't trust it may turn tools off).
   Done so far: replies, models and file and command permissions work with a real key. Fixed: the model
   list (Gemini sends the older `models` list and switches with `session/set_model`), leftover processes
   (`GEMINI_CLI_NO_RELAUNCH`), tools switched off (a per-agent `--admin-policy`, since Gemini runs read-only
   commands without asking), and a reply that never starts (given up on after 2 minutes; Google's 3.8 Flash
   hung like this while overloaded). Hand-offs, shared memory and artifacts work too (each made a real room
   call). Gemini CLI starts MCP servers only in a folder it trusts, and trusting one also loads the folder's
   own `.gemini/` (hooks, MCP servers, a tool discovery command: all run commands). Its system settings can't
   outrank that (they're read only from an administrator's folder), so Goni trusts a folder for the session
   (`--skip-trust`) only when it has no `.gemini/`, and always allows no MCP server but its own. In a folder
   with a `.gemini/` the room tools are off and the agent is told why (checked with a folder whose settings
   would have run commands: none ran). Also: Gemini's own memory (`save_memory`) is always off so Goni's
   shared memory is used, a trusted folder's `.env` is never loaded, and web search and page reading use
   Flash Lite (Gemini CLI otherwise uses 3 Flash for them, whatever the agent's model).
   Still to try: web search. With the test key every Google Search request gets a quota error (free tier),
   so it fails at once with that error; it needs a key with search quota.
4. [x] Usage: tokens per reply, and an estimated cost from Google's prices, in Usage and the reply's usage
   button.

## Next: tick todos from chat

An agent working in a notes folder (an Obsidian vault, say) shows the todos it finds as a list under its
reply; ticking one marks it done in its file, without another agent turn.

### How it works

- **Tool:** `todos_show { title?, items: [{ file, line, text }] }`, with the artifact tools. Goni checks each
  item against its file (inside the agent's working folder after resolving links and `..`; `.md`,
  `.markdown` or `.txt`; at most 5 MB; a task line with that text, found by line or else by text) and keeps
  the file's own text, line and box. Items it can't find are left out and named in the tool's answer.
- **Ticking:** `set_todo_done(list, index, done)` reads the file again, finds the task the same way (exact
  text only), changes only the character in its box and saves the list. If the task changed or moved
  ambiguously, the list says so and the file is left alone.
- **Stored** in `todo_lists` (the reply, the agent, the folder checked in, the items), shown on the reply like
  artifact cards, live while it streams.

### Steps

1. [x] Core, store and tool: finding and ticking task lines, the `todo_lists` table, `todos_show` (checked
   against the files) and `set_todo_done`; tests. Claude and Gemini each called `todos_show` with the
   right files and lines in the smoke test (`handoff_smoke … todos`).
2. [x] Chat: the list under the reply, with open count, file names and an error line; UI tests; README.
3. [ ] Try it in the app on a real notes folder, with Claude, ChatGPT and Gemini agents.
4. [ ] Done dates for Obsidian's Tasks plugin (`✅ 2026-12-16` when ticked, removed when unticked), if used.
5. [ ] When a reply lists todos as plain text, offer to ask the agent to mark one done.

## Multi-threaded agents

A tick box on an agent makes its direct messages separate chats, like ChatGPT, instead of one conversation.

1. [x] **Storage.** `agents.threaded`; a chat is a thread in the DM plus a title (`chats`, keyed by the message
   that started it). Turning it on folds the DM so far into one chat, "Earlier messages".
2. [x] **Runs.** Each chat has its own session and runs; a new session is told the earlier messages (rooms,
   threads and DMs too); the longest-idle sessions are closed.
3. [x] **UI.** Chat page with its chats in a resizable column beside it (not in the sidebar); pin, rename and
   delete; Stop for the open chat only.
4. [x] Scheduled jobs and forwarded messages start a new chat.
5. [x] **Temporary chats**, in any direct message: in memory only (`src-tauri/src/temporary.rs`), without shared
   memory or room tools; ending one deletes the CLI's own record too (`crates/agents/src/forget.rs`).
6. [ ] Try a temporary chat in the app with each provider, and check its CLI's record is gone.
7. [ ] Try it in the app: two chats at once, a restart in the middle of a chat, switching an agent on and off.

## Next: Grok accounts

A fourth kind of account, for a SuperGrok or X Premium+ subscription, through xAI's own agent, Grok Build
(the `grok` command). It works like Claude and ChatGPT: the subscription signs in in the browser and pays for
the replies; nothing is billed per token.

### How it works

- **Adapter:** `grok agent --no-leader stdio` speaks ACP (`--no-leader`: no process shared with the person's
  own Grok). Goni installs a pinned copy into its data folder: the npm package `@xai-official/grok` (published
  by `security@x.ai`) ships each platform's binary in its own package, brotli-compressed
  (`@xai-official/grok-darwin-arm64` → `bin/grok.br`); Goni fetches the one for this Mac, checks npm's
  integrity hash, unpacks it and doesn't run the package's install script (it writes to `~/.grok/bin`). Pick the
  arm64 package explicitly: Node on this Mac runs as x64, so a plain `npm install` takes the Intel build.
- **Each account has its own folder** (`GROK_HOME`): sign-in (`auth.json`, owner-only), settings, sessions.
  `grok login --device-auth` signs in with a code shown in Goni; the browser sign-in (`grok login --oauth`,
  a callback on 127.0.0.1) never came back in the spike, so the code is the main way. Without a sign-in,
  `session/new` fails with "Authentication required"; with one, no `authenticate` call is needed.
- **The account's `config.toml`**, written by Goni:
  - `[compat.claude]`, `[compat.codex]`, `[compat.cursor]`: everything `false`, and `[claude_compat]
    imported = true`. Without these Grok loads the person's own `~/.claude.json` MCP servers, Claude plugins
    (`enabledPlugins`) with their MCP servers, Claude skills and `~/.claude/settings.json` permissions.
  - Telemetry off: `[features] telemetry = "off"`, `campaigns = false`, `[telemetry] trace_upload = false`,
    `[diagnostics] error_reporting = false`, `[experiments] enabled = false`, plus `GROK_TELEMETRY_ENABLED=false`
    in the environment (the log shows `telemetry_mode false`, from the environment).
  - `[cli] auto_update = false` (Goni pins the version), `[managed_mcps] enabled = false`, `[memory]
    enabled = false` (Goni's shared memory instead).
- **Folder trust:** a git repo is untrusted unless trusted in `$GROK_HOME/trusted_folders.toml`, which Goni
  never writes. In a hostile git folder and a hostile plain folder, neither `.mcp.json` nor
  `.grok/config.toml` started anything, and their `AGENTS.md` was not read. Goni's own MCP server still
  worked there. The catch: in an untrusted repo Grok doesn't read the project's `AGENTS.md` either.
- **Instructions:** `session/new` `_meta.rules` (added to Grok's system prompt; checked).
- **Models:** sent in `initialize` `_meta.modelState` with effort levels per model (Grok 4.7 once signed in;
  4.6 and 4.5 before).
- **Room tools:** Goni's MCP server in `session/new` works (hand-off, memory, todos all made real calls). Grok
  hides MCP tools behind its own `search_tool`/`use_tool`, and asks permission with the title
  `goni__<tool>`: Goni must approve those like `mcp__goni__…`. Once it answered "ok" without searching for
  the tool; the instructions should name the tools.
- **Permissions:** standard `session/request_permission` for edits and most commands. Grok runs read-only
  commands (`ls`, `cat`, `date`, `git status`…, also `mkdir` and `touch`) and its web tools without asking,
  and ignores per-process permission rules (`GROK_CONFIG`, `--disallowed-tools`, an `agentProfile` object).
  So the account's `config.toml` has a `PreToolUse` hook that turns down the tools named in the agent
  process's `GONI_DENIED_TOOLS` (a pattern of Grok tool names: `run_terminal_command`, `write`,
  `search_replace`, `web_fetch`…): one agent can have commands off while another of the same account has
  them on.
- **Usage:** each turn ends with tokens (input, output, cache read, reasoning) and `costUsdTicks` in the
  `session/prompt` result's `_meta.usage`, per model. No limit information seen yet.
- **Replies:** Grok sends a short "I'll …" message before tools and the answer after them; joined as they
  come they run together ("them.The"), so Goni should break between them.

### Steps

1. [x] Spike (16 Dec 2026, Grok 1.0.114, in a scratch folder): sign-in, a reply with instructions, a command
   with a permission prompt, Goni's MCP server (hand-off, memory, todos passed in `handoff_smoke` with a
   temporary override), hostile folders (nothing ran), usage fields. Not checked: what goes over the network
   (only Grok's own log says telemetry is off), limits, images, cancel, session resume.
2. [x] Core and agents: the Grok provider; its adapter (this Mac's package, integrity checked against the
   pinned hash, unpacked without its install script); the account's `config.toml` rewritten before every
   start, with the tools hook; `grok login --device-auth`, the sign-in check (`grok models`), `grok logout`;
   instructions in `_meta.rules`; usage from `_meta.usage`; a paragraph break when reply text follows tool
   steps (all providers). Rust tests. Tried for real through Goni's own code: install into a fresh folder,
   sign-in check, models and efforts, a reply with a command, commands switched off (blocked by the hook),
   and hand-off and todos in a hostile git folder (nothing of the folder's ran).
   Not tried: web switched off (Grok's `web_search` may run on xAI's side, out of the hook's reach).
3. [x] App and UI: Add account → Grok ("SuperGrok or X Premium+", no "this Mac's login"; needs the adapter
   first), the sign-in code shown large with Open sign-in page, the Grok adapter listed once there is a Grok
   account, `@grok` suggested for a new agent; UI tests; README.
4. [ ] Try it for real: a reply in a room, then files, commands, web, hand-offs, memory, artifacts and todos.
5. [ ] Usage: tokens per reply, and limit bars if Grok sends them.

## Connectors: Gmail, Google Calendar, Obsidian, Slack

### How it works

- `crates/connectors`: one hub for the four apps. Google and Slack through their own MCP servers
  (`gmailmcp.googleapis.com`, `calendarmcp.googleapis.com`, `mcp.slack.com`), signed in with OAuth and PKCE
  through a client I register myself; Obsidian straight from the vault's files.
- Agents get three tools in Goni's MCP server, whatever the app: `app_tools`, `app_call`, `app_wait`.
  (Google's tool descriptions are about 150 KB per server, too much to give every agent.)
- `src-tauri/src/apps.rs` checks the agent's access on every call and holds every change until I allow it. A call
  answers within 45 seconds (Codex gives a tool 60) and the agent waits on with `app_wait`.
- Sign-ins are in the Keychain through the system's own API, not the `security` program, so another program
  can't read them without macOS asking me.

### Steps

1. [x] Storage, per-agent access, the hub, sign-in, approvals, the Connectors page. Tests against a stand-in
   server: sign-in, renewing, a refused renewal, Google's approval round trip, Slack's session.
2. [x] Tried in the real app with a scripted agent and a scratch vault (17 Dec 2026): allow, deny, stop, allow after
   the reply ended, read only, off, a path outside the vault. Real Claude, ChatGPT, Gemini and Grok agents each
   called a pretend Slack and waited through a 45-second approval.
3. [x] Gmail and Google Calendar hidden until the milestone below is done: nobody should have to make their own
   Google client.
   Obsidian and Slack connected in the app (17 Dec 2026).
4. [ ] With real notes and a real workspace: read something and make one approved change in Obsidian and in Slack.
5. [ ] Gemini keys: move them from the `security` program to the same Keychain API.

## Milestone: Google app for Goni (one-click Gmail and Calendar)

Goal: click Connect Gmail, sign in with Google, done. No client ID to copy, as in Grok. One Google app,
registered for Goni, serves everyone; mail still goes straight from Google to the person's Mac.

Decided 22 Dec 2026: straight to the public client, no Personal mode first, since a Personal client can never be
made public. Gmail reads, drafts, labels and trashes, and sends only when I press Send. Calendar is read only.

1. [x] **Create the Google project** (me): steps in `google-client/README.md`. Audience External, in Testing, a
   *Desktop app* client for an AI-powered agent, saved as `google-client/google.json`.
2. [x] The client is built in from that file (`crates/core/build.rs`), which git ignores. Without it, or with
   `GONI_WITHOUT_GOOGLE=1`, Gmail and Calendar stay hidden.
3. [x] One-click sign-in. The dialog first says what Goni can do and that what an agent reads goes to its AI
   provider: Google's user data policy wants that right before its consent page.
4. [x] A fixed list of Google's tools (`remote.rs`): a tool Google adds later stays off, and none sends. Goni's own
   `send_draft` reads the draft from Gmail, shows all of it (both versions if they differ, link addresses,
   attachments) and sends it after Send, unless it changed meanwhile.
5. [ ] With my account: search, read, draft, reply, label, trash, send one to myself, calendar, renewing after an
   hour, Disconnect. See whether Google's own approval question comes on top of Goni's card too often.
6. [ ] A few friends as test users: at most 100, added by hand, who sign in again every 7 days.
7. [ ] Google's review, to open it to everyone: a website on my own domain with a privacy policy; it can take
   months, so start as soon as 5 works. Reading mail is a restricted permission: ask Google whether the yearly
   security assessment applies to an app with no server, and whether the person's AI provider counts as one.
   Calendar's permissions are lighter, so it could open first.
8. [ ] Until then, build public releases with `GONI_WITHOUT_GOOGLE=1`.
9. [ ] Watch the shared limit: 5,000 requests a day per app, and a mail search counts as 10 (about 500 searches a
   day for everyone). The bigger tier is paid from April 2027.

The same for Slack, later: its MCP server takes only internal or Marketplace apps, so one click for everyone
needs a Marketplace listing. Until then each person makes a Slack app from Goni's filled-in page.

## Milestone: Goni on the phone

Goal: read and answer my rooms and DMs from my phone, stop agents, and approve what they ask for.

Decided 22 Dec 2026: the phone is a **remote for Goni on my Mac**. Agents, files, sign-ins and connected apps stay on
the Mac, which must be on, awake and running Goni. React Native with Expo, in `mobile/` in this repo. iPhone first;
nothing in the design is iPhone only, so Android can follow.

### Where the code goes

- `crates/remote/`: pairing, encryption, the list of requests a phone may make, and their types. Knows nothing of Tauri.
- `src-tauri/src/phones.rs`: listens for phones, answers their requests with the functions the Mac screens already
  use, and passes events on. Off until I turn it on in Settings → Phones.
- `mobile/`: the app, with its own `package.json` and lockfile. Expo SDK 58 wants React 19.3.0 and React Native
  0.88.2 exactly, so it must not share the Mac app's packages.
- `mobile/src/protocol.ts`: generated from Rust, checked by a test as `bindings.ts` is. (`bindings.ts` itself calls
  Tauri, so the phone cannot use it.)
- `relay/`: step 6 only.

### How it works

**Pairing.** Settings → Phones → Add phone shows a QR code with the Mac's address, its public key and a one-time
secret, good for 2 minutes and one use. The phone scans it, the Mac shows the phone's name, and I confirm on the Mac.
Each phone has its own key. Removing a phone cuts its connection at once and its key never works again.

**Encryption.** The Noise protocol: `IKpsk2` to pair, `IK` afterwards. Both sides prove who they are, and
nothing about chats is sent before that. On the Mac the `snow` crate; on the phone a small implementation over the
`noble` libraries, tested against the published Noise test vectors and against `snow`. Private keys live in the
macOS Keychain and in the phone's secure storage, marked never to leave that device.

**Finding the Mac.** A WebSocket to the Mac's `.local` name and to the last addresses that worked, all at once; the
first to answer wins. No extra package.

**Messages.** JSON with a protocol version, so an old phone app gets "Update Goni" and not a crash. Every message I send
has an id made on the phone, so trying again after a dropped connection never posts it twice. While an agent
streams, only its newest text is sent, a few times a second. After a reconnect the phone loads the chat again.

**On the phone.** Chats are kept in memory only, not on its disk. Without the Mac it says so and shows no old data.

### What a phone may do

| May | May not (Mac only) |
|---|---|
| Read rooms, DMs, threads, chats, unread counts | Accounts, sign-ins, API keys |
| Post, attach, retry, mark read, stop | Create or change agents, their tools and folders |
| Answer approvals with **once** or **decline** | "Always allow" |
| See images, files and artifacts in chats | Connect or disconnect apps, change settings |
| Search, tick todos | Delete anything, add or remove phones |

The list is fixed in Rust and refuses everything else; a new Mac command is not reachable until it is added.

### Learned from the spike

- Listen on IPv4 and IPv6: the Mac's `.local` name gives both. Take the address from the active connection, since
  it may be a cable and not Wi-Fi.
- Try the name and the last addresses at the same time and keep whichever answers first.
- With `IKpsk2` the Mac knows that a phone has the pairing secret only when its first message after the handshake
  decrypts. Save the phone, and use up the code, only then.
- The markdown package fetches images by itself, and an image address can leak what an agent read. Always pass a
  `resolveImageSource` that never answers (tested: nothing is requested), and turn link previews, video, maths and
  code highlighting off; the last two also download files at install.
- `futures-util` is needed next to `tokio-tungstenite` (which already brings it in), and `specta-serde` to write
  `protocol.ts` (tests only; `tauri-specta` already brings it in).
- Goni answers only addresses of its own network: a home's IPv6 addresses are public, and not every router blocks them.

### Risks

- **A phone is as strong as what my agents may do.** An agent allowed to run commands without asking does so when
  the message comes from the phone too. So the app opens with Face ID, and approving asks for it again. The Mac
  cannot check that Face ID happened: if a phone is lost, remove it on the Mac.
- **The Mac opens a port** on my network while Phones is on. Strangers get no answer beyond the handshake; size, time
  and number of attempts are limited, and nothing they send is logged.
- **Apple's rule 4.2.7** says a remote app that mirrors specific software may connect only over the local network.
  Goni has its own screens and is not a remote desktop, so I think it does not apply, but a reviewer may disagree.
  That would hit step 6 in the App Store. Ask Apple before building the relay.
- **A sleeping Mac can't be reached.** An option in Settings keeps it awake while plugged in (macOS's own
  `caffeinate`). A closed lid can still put it to sleep.
- **No notifications before step 6.** iOS pauses the app in the background, and push needs a server and a paid Apple
  account. Until then the phone shows what is waiting when I open it.
- **Expo's command-line tool sends usage data** by default: all scripts set `EXPO_NO_TELEMETRY=1`. Builds are made on
  this Mac, not on Expo's servers.

### Packages to approve

- **Mac:** `snow` (Noise), `tokio-tungstenite` (WebSocket), `qrcode` (the QR picture), and tokio's `net` feature.
- **Phone, the base:** `expo`, `react-native`, `react`, `expo-router` with the packages Expo requires beside it
  (screens, safe area, linking, constants, status bar), `typescript`.
- **Phone, the features:** `expo-camera` (scan), `expo-secure-store` (keys), `expo-local-authentication` (Face ID),
  `expo-crypto` (secure random numbers), `@noble/curves`, `@noble/ciphers`, `@noble/hashes` (encryption), `zustand`
  (as on the Mac), `@shopify/flash-list` (long chats), and `react-native-enriched-markdown` (formatted replies; the
  spike checks that it copes with streaming and ignores remote images).
- **Step 5:** `expo-image-picker` (photos), `react-native-webview` (artifacts), patched: see step 5.
- **Later, asked for again then:** `expo-notifications`, `expo-document-picker` (files other than photos).

### Steps

1. [x] **Spike, thrown away afterwards.** An Expo app finds the Mac, completes the Noise handshake with `snow` and
   streams text. Tried on 22 Dec 2026 in the simulator and on an iPhone 15 with iOS 18.5 (release builds):
   - The phone's Noise code (about 120 lines) matches the published test vectors and works with `snow`, for `IK` and
     `IKpsk2`. A wrong pairing secret and a changed message are refused.
   - On the iPhone 15: handshake 59 ms, 1 MB decrypted in 231 ms and 5 MB in 1.2 s, under the limit of half a second
     per MB. Large files must be decrypted in pieces so the screen does not freeze.
   - 28 streamed updates of formatted text, the slowest 15 ms. Code blocks and tables look right.
   - Scanning the code and connecting over the home network work, both by address and by `.local` name. The address
     took 0.1 s and the name 2.6 s (it was tried first, so this may include the local network question).
   - Face ID works.
2. [x] **Mac side.** `crates/remote`, the listener, Settings → Phones (on/off, add, remove, last seen, keep awake).
   Tests: wrong key, used or cancelled code, replayed connection, removed phone, a request not on the list, oversized
   and broken messages, a repeated post. Also run against the real app with a pretend phone that uses the phone's own
   Noise code: scan the QR picture, pair, post, approve, files, temporary chats kept back, come back, removal.
   The real Keychain entry and a real phone were tried in step 3. The first message starts with the protocol
   version and the kind (0 pairs, 1 comes back), which are also the Noise prologue.
3. [x] **First app.** Pair, home (rooms and DMs with unread counts), chat with live replies, threads, post with
   @mentions, Stop, connection state, light and dark.
   Built, and tried on 22 Dec 2026 in the simulator against the real Mac app with a pretend agent: pairing (code
   typed), unread counts, @mentions, streamed replies, Stop, threads, separate chats, a long history, background and
   back, losing the Mac, a phone the Mac refuses, light and dark. Development builds skip Face ID and take the code as
   text; release builds do neither.
   Then on an iPhone 15 with the real Goni: paired, connected, and a message posted from the phone; the Mac's key is in
   the real Keychain. Not confirmed one by one there: Face ID after a minute away, and losing the Mac.
4. [x] **Approvals.** Everything waiting for me in one list and under its message, showing all the details the Mac
   shows, including the whole email before Send. Face ID to approve.
   Built, and tried on 22 Dec 2026 in the simulator against the real Mac app with a pretend agent: allow and decline
   from the list and from the chat, a request only the Mac may allow, a text of 700 lines shown whole, Stop taking a
   request back, light and dark. An answer lost with the connection is never sent again by itself, and a new card
   ignores taps for a moment, so that a double tap can't answer it unread.
   Approving with Face ID works on the iPhone 15. Not confirmed yet: sending a real email from the phone.
5. [x] **The rest of chat.** Photos and files both ways, artifacts in a locked-down web view (no network, no access to
   the app), search, todos.
   Built, and tried on 22 Dec 2026 in the simulator against the real Mac app with a pretend agent, then
   on the iPhone 15 with the real Goni. What it does and what I learned:
   - Photos: up to 10 with a message, made into new JPEGs without the place they were taken (checked with one that had
     it). iOS shows the library; Goni gets only what I choose. The picker leaves a copy in the app's cache, which iOS
     clears. Other files can't be sent from the phone yet.
   - Files: pictures and text up to 1 MB open on the phone. PDFs and the rest say "Open it on your Mac".
   - Artifacts: a page that tried fetch, sockets, workers, video calls, links, forms, downloads and redirects reached
     nothing and could not leave the screen. Two gaps in `react-native-webview` are closed by
     `mobile/patches`: hints such as `rel="preconnect"` ignore the page's rules and opened connections, so
     all its traffic goes to a proxy that isn't there (iOS 17 and later; the phone's own address is still reachable);
     and every page could send messages to the package. Check the patch again when updating the package.
   - 23 Dec 2026: the Mac app had the same gap, also in 0.2.0: hints, video calls and name lookups (`dns-prefetch`) got out
     of a website. Closed with three layers in `src-tauri/src/window.rs` and `crates/webview`: a WebKit content rule
     list that blocks every web address, a proxy that isn't there (macOS 14), and a script that removes video calls. A
     website is refused until the list is in place. The phone has the list too. Checked with a hostile page: nothing
     gets out on macOS 26 and iOS 27. The engine of iOS 18.3 doesn't hold hints against the list; the proxy stops
     those, except to the device itself. Not checked: name lookups on engines between.
   - After switching between a debug and a release build of the phone app, build twice: React Native and Expo swap
     their ready-made parts one build late, and the first app crashes at start.
   - `injectedJavaScript` runs only for pages with a bridge to the app, so diagrams start from the script that runs first.
   - Search opens the chat at the message. The list has to start there: once shown at its end it goes back to it.
   - A Mac that hangs up late was busy; only one that hangs up at once has removed the phone.
   Then made to feel like Slack's phone app, and tried on the iPhone: tabs (Home, DMs, Activity, More), closable sections, "Jump to or search",
   and a message menu on holding. Phone code only. Learned on the way:
   - The icons are the Mac app's Lucide ones as pictures (`node scripts/icons.mjs`), so no package was needed.
   - Hermes has no `toSorted`, though the types and the tests in Node do.
   - Live reload of the store leaves the old copy connected, and the two push each other off: restart the app.
6. [ ] **Away from home.** Ask Apple about 4.2.7 first. A small relay that passes on encrypted messages it cannot
   read, and push that says only "An agent needs you". The relay still sees addresses, times and sizes. It costs
   money every month and must be looked after; choose where it runs then.
7. [ ] **Release.** TestFlight, privacy policy, App Store. Needs the Apple Developer Program ($99 a year); steps 1–5
   run on my own iPhone with a free Apple ID, installed again every 7 days.

## Later

Hand-off chain view, usage charts over months, notifications or a menu-bar badge when something needs me, and
then missions.
