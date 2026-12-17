# Goni (გონი)

A local-first desktop workspace where you and your AI agents work together in rooms.
*Goni* is Georgian for "mind": one shared mind for many agents.

Inspired by Block's [Buzz](https://github.com/block/buzz), but a single desktop app with no server to run.
Claude and GPT agents run on your own subscriptions (several accounts at once) and share one memory.

## Status

Milestone 3 of 6, built and awaiting review: Claude and ChatGPT agents. Add Claude and ChatGPT accounts,
create agents on them with the model you pick (or duplicate one onto another account), and @mention one or
more agents in a room; they work in parallel, replies stream in with their tool steps and ask before running
commands or editing files. Each agent's dot shows idle, working or waiting for your permission, and `⌘.`
stops every agent in the room.

Milestone 4, built: agents hand work to each other. Every agent session gets Goni's `room` MCP tools
(`room_post`, `room_read`, `room_members`); a `room_post` that @mentions another agent starts it. A loop
guard stops a chain after 6 hand-offs in a row (Settings → Hand-offs between agents; 0 turns them off), and
your next message starts a new chain.

Milestone 5, built: shared memory. Claude and ChatGPT agents share one memory through the same MCP server
(`memory_search`, `memory_add`, `memory_update`, `memory_forget`). Each prompt gets the pinned memories and the
most relevant ones (about 1 000 tokens). What agents write waits in Memory → Suggestions for you to approve,
edit or reject (Settings can auto-approve). The Memory panel searches, edits, pins, deletes, imports text
pasted from ChatGPT or Claude (or a text, Markdown or JSON file) and exports JSON or Markdown to Downloads.
Claude Code's own memory files are turned off for Goni's agents so facts stay where every agent sees them.

Milestone 6, built except the signed build: polish. ⌘K (or the Search box) opens one palette for rooms, agents,
actions and a full-text search of every message; picking a message opens its room at that message, even an old
one. Start with `@` to list only agents (`@vault` finds agents whose name contains "vault") or `#` for only
rooms. A failed reply becomes a card that says what went wrong, offers the fix (Open Accounts, Choose a fallback
account) and Try again. When an account hits its usage limit, Accounts shows it until the limit ends, and an
agent with a fallback account (same provider) answers with that one instead. First-run screens walk through
account → agent → room. The signed, notarised macOS build is not done yet.

After milestone 6 (see PLAN.md): threads and DMs. Hover any message and choose Reply in thread: the thread opens
beside the room, its replies stay out of the timeline (the message shows how many there are), and agents
@mentioned there answer in the thread with the thread as their context; their hand-offs stay in it too. Direct
messages (sidebar → Direct messages → +, or Message on an agent) are a private conversation with one agent:
everything you write goes to it without an @mention, and no other agent joins.

Rooms have members: choose which agents to invite when you create a room, and change them from the avatars in
the room's header (or Edit room). Only members answer in a room, and only members can be handed work by other
agents. The `@` list offers only the room's agents; typing another agent's full @name still invites it. Rooms from before this change start with every
agent.
A room can also have **instructions for agents** (up to 32,000 characters, with a count as you type) and a
**working folder**, both in New room / Edit room. Every agent gets the room's instructions with each message there,
on top of its own; where they disagree, the room's win. In a room with a folder, agents read and edit files there
instead of in their own folder (created if missing; changing it starts their conversation there afresh). The
room header shows "Instructions" and the folder's name when a room has them; click to edit. Agent instructions
show the same count.
A room can have a **default agent**, picked from its members in New room / Edit room ("None" by default). It
answers your messages there that mention no one; mention someone and only they answer. In a thread, a message
that mentions no one goes to the agent that last spoke in it, and to the default only if none has. Agents' own
posts never start it. The composer names the default agent, and its avatar is ringed in the header. Removing it
from the room clears the default.
Write `@all` (first in the `@` list) to start every agent in the room at once; it invites no one new, only
works in your own messages (an agent writing `@all` starts nobody), and no agent can be named `all`.

Archive a room from its ⋯ menu (Archive room). It leaves the sidebar for **Archived** under Rooms, its
agents stop, and it is read-only: nothing can be posted there and its scheduled jobs don't run (they report that
the room is archived). Open it from Archived or the palette to read it, and Unarchive it to bring it back.
Direct messages can't be archived.

Schedule (sidebar → Schedule) gives an agent a task at a set time: once on a date, every day, on weekdays, or
weekly on one day, in your local time. Each job has a title. At that time Goni gives the task to the agent (in a room,
inviting it if needed, or in its direct messages) without posting it; only the agent's reply appears, labelled
with the job's title, and Retry on a failed reply does the job again. Jobs missed while Goni was closed run once when it
next opens. Run now, pause, edit and delete are on each job.

Star a room or an agent to keep it in Favorites at the top of the sidebar: hover it in the sidebar and click ☆,
use the star by a room's name, or the star on the Agents page. Starred rooms and agents move out of Rooms and
Direct messages into Favorites (a starred agent with no conversation yet opens one when clicked); unstar to put
them back. Favorites are kept on this Mac.

Mission Control (Workspace → Mission Control, ⌘⇧M, or "mission" in ⌘K) shows what every agent is doing, in every
room, and what is waiting on you. Click a section's heading to hide or show it; Goni remembers which are hidden.
The Agents section has a search box (name, account, model or status). **Briefing**, at the top, sums up what happened since you last marked it read
(or the last 24 hours) and how many decisions and problems wait for you, with Mark as read and Open briefing. The
Briefing page (or "briefing" in ⌘K) shows that, today, yesterday or the last 7 days in parts: Needs your decision
(questions agents ended a reply with that you haven't answered in the last 7 days, permission requests, memory
suggestions), Problems (failed and stopped replies, jobs that couldn't start, limits at 80% or more), Done
(conversations by room and agent, scheduled jobs that ran, artifacts, memories saved), Coming up (jobs in the next
24 hours, paused jobs) and Usage; click a line to open it where it happened. **Needs you** lists permission requests (Allow or Deny right there), failed
replies from the last 7 days (Try again, the fix, or Dismiss to hide one without deleting it; a failure the same
agent has since answered drops off), accounts at their usage limit with agents that have no fallback, scheduled
jobs that could not start, and memory suggestions waiting for approval. **Live now** lists every reply being
written: the agent, its room or thread, how long it has run, its current tool step (or that it waits for your
permission), its hand-off number, Open and Stop, with Stop all at the top. **Recent activity** lists the 10
newest things that happened: replies, failed and stopped replies, hand-offs, scheduled job replies, your messages
(with how many files), artifacts created, changed or restored, and memories suggested or saved. Click one to open
it where it happened. **See all** (or "activity" in ⌘K) opens the Activity page: everything, newest first, filtered
by room, agent and kind, 50 at a time with Load more. On any finished reply, the coins button in its toolbar shows
what it used: running time, tokens and, for Claude, the API-equivalent cost (what the tokens would cost on
Anthropic's API, not money spent). Gemini replies show an **estimated charge** instead, which you do pay: Google's
price for each model Gemini reports, with thinking billed as output and cache reads at the cache price, at the price
for prompts up to 200k tokens; your Google Cloud bill has the exact amount. The Accounts page shows the same limit
bars. **Agents** has a card per agent: its
status (idle, working, waiting for you, or last reply failed), replies finished today, account and model, and
where it last worked, with Message and Edit. **Usage** shows today or the last 7 days: replies, tokens,
running time and, for Claude, the API-equivalent cost, in all, by agent and by account. That cost is what the same
tokens would cost on Anthropic's API, not money spent: subscriptions don't charge per reply, and ChatGPT doesn't
report one. **Coming up** lists the next 5 scheduled jobs and how many are
paused; **Accounts** shows each account's sign-in state, a bar per usage-limit window (5-hour, 7-day: % used and
when it resets, as of when Goni last heard; Claude reports them while it works, and for ChatGPT Goni reads them from
Codex's own session files after each reply), its agents, and which fallback answers for
agents while an account is at its limit. The sidebar shows how many things need you next to Mission Control (and
on the Workspace header when it is folded). Everything updates as it happens; a usage limit clears by itself
when it ends, "replies today" starts again at midnight, and failures of a deleted room or agent drop off.

Your avatar: Settings → Your avatar → Upload photo. Goni crops a PNG, JPEG, WebP or
GIF to its centre square, shrinks it to 256 px and shows it next to your messages; Change photo and Remove are
beside it. It is kept in Goni's database on this Mac and never sent to agents.

Click Favorites, Rooms, Direct messages or Workspace in the sidebar to fold or unfold that section; a folded section still
shows the room or page you have open, and Goni remembers which are folded.

Pin important messages to their room: the 📌 count in the room header lists them and jumps to each one.
Select text in a message to copy just that part, quote it in the message's thread, or forward it.
Forward a message (or the selected part) to agents, into their direct messages, or to rooms, with an optional
note; it is posted as your message with a quote saying where it came from.
Copy a message as Markdown, or export it to a Markdown file in Downloads (shown in Finder).
Duplicate a scheduled job to run the same task with another agent, room or time.

Artifacts are things agents make for you to keep: Markdown documents, source files, interactive websites
(HTML, CSS and JavaScript) and Mermaid diagrams. An agent creates or updates one with Goni's `artifact_*`
tools; it shows as a card under its reply, and clicking the card opens it in a panel beside the room
(drag its edge to resize, ⤢ for full screen; it covers the room in a narrow window). The panel has
Preview, Source (highlighted), Edit (save a new version), and History (open any version, compare one with
the one before, restore it as a new version), plus copy, download (diagrams also as SVG or PNG), rename,
duplicate, archive, copy reference and go to message. Every change is a new version; older ones are never
changed. Saving sends the version the edit started from, so if an agent saved meanwhile Goni keeps your text
and says so instead of overwriting. The room header's Messages | Artifacts switch shows the room's library:
cards or rows, search, filters by type and author, sort, and archived ones. The Artifacts page (sidebar →
Artifacts, or "Open artifacts" in the palette) lists every artifact in Goni, newest change first, as rows or
cards: search by title, description or room, filter by type, where and by whom it was made, show archived
ones, open one in the panel beside the list, download it, or go to the message (or room) it was made in. Agents are told the room's
artifacts in their prompt, may only touch artifacts in their own room while answering there, and may make
at most 20 changes per reply; documents and code are limited to 512 KB, websites to 1 MB and diagrams to
128 KB. Websites run in an iframe sandboxed without same-origin access, served from their own
`goni-artifact://` origin with a policy that allows no network, so they cannot reach the internet, Goni's
data or its commands; diagrams are drawn by Mermaid in strict mode and shown as an image. The Agents page has
an Artifacts switch to turn the tools off for an agent.

Todo lists: when an agent lists todos from Markdown files in its working folder (task lines like
`- [ ] Call the bank`, in `.md`, `.markdown` or `.txt` files, an Obsidian vault for example), it shows them with
Goni's `todos_show` tool as a list under its reply. Tick a box and Goni marks the task done in its file (or
not done again); only that line's box changes, and no agent reply is needed. Goni checks each item when the
agent shows it (the file must be inside the agent's working folder, links and `..` included, and hold a task
line with that text) and again when you tick it: if the line changed or moved and can't be found by its text,
the list says so and leaves the file alone. The Artifacts switch turns this tool off too.

Delete any finished message (yours or an agent's) from its hover menu in a room, a thread or a DM; a message
that started a thread takes its replies with it. A reply still being written is stopped first, then deleted.

Also built: attachments, avatars and tools. Attach files with the paperclip, by pasting or by dropping them on
the composer (up to 10 per message, 20 MB each; a message can be files alone). Agents get images as images,
text files up to 256 KB with their text, and anything else as a path to open with their own tools. Files are
kept in Goni's data folder (`attachments/`); files you remove before sending are deleted, and so are those of
deleted messages when Goni next starts. The Files page (sidebar → Files, or "Open files" in the palette)
lists every file you sent in rooms, threads and DMs, newest first, as rows or cards with image thumbnails;
search by name or room, filter by type or where it was sent, and open a file, show it in Finder or jump to its
message. Each agent can have an emoji and a colour, shown in messages, direct
messages, the `@` list and the palette. The Agents page (sidebar → Agents) lists them as rows or cards, with a
search over name, account, model, folder and instructions; one dot on Agents in the sidebar shows when any is
working or waiting for you. Its Tools switches turn off editing files, running commands, the web,
hand-offs, shared memory or artifacts: Goni's own tools that are off are not offered, Claude's are disallowed, and any
permission request for a tool that is off is turned down without asking you.

| Milestone | What | State |
|---|---|---|
| 1 | Scaffold, rooms, messages, light/dark theme, SQLite store | done |
| 2 | Accounts + Claude agent over ACP | done |
| 3 | Codex agent, several accounts and agents in parallel | built; ChatGPT sign-in not yet tried |
| 4 | Agent-to-agent hand-off | built; to try in the app |
| 5 | Shared memory (MCP) | built; to try in the app |
| 6 | Search, command palette, signed macOS build | built, except the signed build |

## Requirements

- Rust stable (`rustup`), Node 22+ and pnpm 9+
- macOS 12+ (Windows and Linux later)
- For Claude agents: [Claude Code](https://claude.ai/install.sh) and a Claude Pro or Max plan
- For ChatGPT agents: a ChatGPT Plus, Pro or Team plan (the Codex CLI comes with Goni's adapter)
- For Gemini agents (optional): a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey).
  Each reply is billed to your Google Cloud account; Google AI Pro and Ultra plans no longer work in Gemini CLI.
- For Grok agents (optional): a SuperGrok or X Premium+ plan (xAI's Grok Build comes with Goni's adapter)

## Using agents

1. **Accounts → Install** sets up each provider's official ACP adapter, pinned, in Goni's data folder:
   `@agentclientprotocol/claude-agent-acp` for Claude, `@agentclientprotocol/codex-acp` (OpenAI Codex)
   for ChatGPT, Google's `@google/gemini-cli` (run with `--acp`) for Gemini, and xAI's Grok Build
   (`@xai-official/grok`, run as `grok agent --no-leader stdio`) for Grok, the last two listed once you add
   such an account. Grok is a native program: Goni installs this Mac's package without its install script,
   checks npm's integrity hash against the one it pins, and unpacks the program into its data folder.
2. **Add account**: choose Claude, ChatGPT or Grok, then sign in in the browser. Claude runs
   `claude auth login` with its own `CLAUDE_CONFIG_DIR`; ChatGPT runs `codex login` with its own
   `CODEX_HOME`. Or tick "Use this Mac's existing … login" to reuse `~/.claude` or `~/.codex`.
   Add more accounts to run agents on several plans at once. **Gemini** asks for an API key instead of a
   browser sign-in: paste it once (it's never shown again). Goni keeps it in the macOS Keychain, one entry
   per account, and hands it to Gemini CLI only when an agent starts; each account also gets its own
   `GEMINI_CLI_HOME` with Gemini CLI's usage statistics and update checks turned off. **Replace key** and
   **Remove key** are on the account; removing the account deletes its key. A new Gemini agent starts on a
   Flash model, which costs much less than Pro. A Gemini agent gets Goni's room tools (hand-offs, shared
   memory, artifacts) only in a working folder without a `.gemini` folder of its own: Gemini CLI loads such a
   folder's settings, hooks and MCP servers once trusted, so Goni doesn't trust it. Web search runs on Flash
   Lite and needs Google Search quota on your key. **Grok** signs in with a code: Goni runs
   `grok login --device-auth` with the account's own `GROK_HOME`, shows the code, and **Open sign-in page**
   opens grok.com, where you check the code and approve it. A Grok account always has its own folder: before
   every start Goni rewrites its `config.toml`, which turns off Grok's telemetry, trace upload, crash
   reports, experiments, auto-update and own memory, and keeps out your Claude Code, Codex and Cursor setup
   (MCP servers, plugins, skills, hooks, permission rules), which Grok otherwise reads. Grok leaves a git
   repo untrusted, so the repo's own `.mcp.json`, `.grok/config.toml` and `AGENTS.md` don't load; Goni's
   room tools still work. Grok runs read-only commands (`ls`, `cat`, `git status`…) and its web tools
   without asking, so a hook in that `config.toml` turns down the tools switched off for each agent.
3. **Agents → New agent**: a name (`@claude`, `@gpt`), an avatar, an account, a model, a working folder, the
   tools it may use and optional instructions. The model list comes from the account's adapter (what your plan offers); "Account
   default" leaves the choice to the provider. Changing the model restarts the agent on its next reply.
   **Effort** sets how long the agent reasons before answering, from the levels the account's adapter
   offers (Claude: low, medium, high, extra high, max; ChatGPT also ultra). "Account default" leaves it to
   the provider. Higher levels are slower and use more of your plan. If the chosen model doesn't offer the
   level, the agent runs at the model's default instead of failing.
   In a DM you can also pick an effort for your messages from the gauge beside the attach button. It
   applies to the agent's replies to them, stays chosen for that DM until you switch back to Default, and is
   shown on each message it was used for.
   **Multi-threaded** turns the agent's direct messages into separate chats, like ChatGPT. Your first message
   starts a chat and names it. The chats are in a column beside the open one, with New chat on top and Pin,
   Rename and Delete on each; pinned chats stay first. The agent can answer in several at once. Each chat has its own history; shared memory still
   reaches all of them. A scheduled job or a forwarded message to the agent starts a new chat. Rooms are not
   affected. Turning it on keeps the conversation so far as one chat, "Earlier messages"; turning it off
   leaves each chat as a thread in the one conversation.
4. In a room, write `@claude …`. One run per agent and room at a time; mention it again while it
   works and it runs once more afterwards. Stop with the reply's Stop link, the composer's stop
   button, or ⌘.

**Temporary** in a direct message's composer starts a chat that Goni doesn't save: it stays in memory, so it is
never in the chats, search, Mission Control or Files, and its tokens aren't on the Usage page. The agent gets no
shared memory or room tools there (its own tools, like editing files, still work). It ends with End chat, when you
open another conversation, or when Goni quits. Goni then also deletes the record the agent's CLI kept of it
(`session/delete` for Claude and ChatGPT; the session's files in the account's folder for Gemini and Grok). If Goni
crashes, or the agent restarts during the chat, that record stays. What the provider keeps on its servers is up to
the provider.

When an agent's session is new (Goni restarted, the model or account changed), Goni tells it what was said
before in that room, thread or chat: up to the newest 200 messages or 60,000 characters. An agent keeps its 8
latest idle sessions open and closes older ones, where its adapter supports that; they come back the same way.

Goni never reads or stores your Claude, ChatGPT or Grok credentials: the `claude`, `codex` and `grok` CLIs
keep them per account folder. A Gemini API key is kept only in the macOS Keychain.

## Run

```bash
pnpm install
pnpm dev          # starts Vite and the Tauri app
```

Data lives in `~/Library/Application Support/dev.goni.desktop/goni.db`.

## Develop

```bash
pnpm test         # Vitest (UI) + cargo test (core, store, bindings)
pnpm lint         # Biome + rustfmt + clippy (-D warnings)
pnpm format       # Biome + rustfmt, writing fixes
pnpm bindings     # regenerate ui/src/bindings.ts from the Rust commands
cargo run -p goni-agents --example smoke -- <runtime dir> <dir> [claude|codex] [model]   # one real prompt on your plan
pnpm build        # release .app and .dmg in target/release/bundle
```

## Layout

```
crates/core/     domain types + validation, @mention parsing (no I/O)
crates/store/    SQLite (bundled, WAL, FTS5), migrations, rooms, messages, accounts, agents
crates/agents/   ACP client over stdio, Claude and ChatGPT sign-in, adapter install, agent process pool
src-tauri/       Tauri 2 app: typed commands, capability allow-list, window
ui/              React 19 + TypeScript + Tailwind 4 (shadcn-style components)
```

### Adding a command

1. Write it in `src-tauri/src/commands.rs` with `#[tauri::command]` and `#[specta::specta]`.
2. Register it in `specta_builder()` in `src-tauri/src/lib.rs`.
3. Add it to `COMMANDS` in `src-tauri/build.rs` and allow it in `src-tauri/capabilities/default.json`
   (`allow-<name-with-dashes>`). Commands not allowed there are refused.
4. Run `pnpm bindings` and call it from the UI as `commands.<camelCaseName>()`.

## Shortcuts

| Keys | Action |
|---|---|
| ⌘N | New room |
| ⌘⇧M | Mission Control |
| ⌘⇧L | Toggle light/dark |
| ⌘, | Settings |
| ⌘. | Stop agents in this room |
| @ | Suggest agents |
| Enter / Shift+Enter | Send / new line |
