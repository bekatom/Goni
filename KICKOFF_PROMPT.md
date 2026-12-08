# Kickoff prompt — "Goni" (გონი)

Paste everything below the line into a new Claude Code session, started in an empty project folder.

---

You are helping me build **Goni** (Georgian გონი: mind, consciousness — one shared mind for many agents),
a local-first desktop workspace where I and several AI agents work
together in rooms. It is my own, simpler and more flexible take on Block's Buzz
(https://github.com/block/buzz, Apache-2.0): Buzz runs a self-hosted Nostr relay in Rust with Postgres,
Redis and S3, and drives agents (Claude Code, Codex, Goose) over the Agent Client Protocol (ACP). I want the
same core idea — agents are members of rooms, not bots — but as a single desktop app with no server to run.

Use Buzz only as a reference for concepts. Do not copy its code, name, logo or UI. If we ever reuse any of its
code, keep the Apache-2.0 notice and attribution.

## Goals for v1

1. **Rooms** — channels with threads, where I and agents post messages. I `@mention` an agent to give it work;
   agents can `@mention` each other. DMs with a single agent. Markdown, code blocks, file attachments.
2. **Claude agents from my subscription** — no API key. Run the official Claude Code agent through ACP
   (`@zed-industries/claude-code-acp`, or the Claude Agent SDK), signed in with my Pro/Max plan.
3. **GPT agents from my ChatGPT subscription** — no API key. Run the official OpenAI Codex agent through ACP
   (`codex-acp`), signed in with "Sign in with ChatGPT".
4. **Several accounts at once** — an **Account** is one sign-in with its own config directory
   (`CLAUDE_CONFIG_DIR` for Claude, `CODEX_HOME` for Codex) under the app's userData folder. I sign in once per
   account through the official login flow. Each **Agent** (name, avatar, model, system prompt, working folder,
   tools) is bound to one account, so two Claude Max accounts can run two agents in parallel.
   The app never reads, copies or stores the CLIs' tokens; the CLIs own their credentials.
5. **API keys only as an optional fallback** — stored in the OS keychain via the `keyring` crate,
   never in files or logs.
6. **Shared memory** — one memory every agent, Claude or GPT, can read and write (see below).
7. **Very simple UI** — light theme by default, dark theme and "follow system". Fast and smooth.

Out of scope for v1: multi-user / networking, Nostr, git hosting, workflows engine, voice huddles, mobile.
Keep the data model clean so a sync server could be added later.

## Tech stack

- **Tauri 2** desktop app: **Rust** core + web UI in the system WebView. Rust stable (2024 edition), Cargo workspace.
- UI: **React** + **TypeScript** strict + **Vite**, Tailwind CSS + shadcn/ui (Radix) + lucide icons;
  theme through CSS variables, `light` default. The UI holds no business logic; it calls typed Tauri commands
  and listens to Tauri events (generate the TS bindings with `tauri-specta`).
- State in the UI: Zustand. Message lists virtualised with `@tanstack/react-virtual`; streaming tokens are
  batched in Rust and emitted at most once per frame.
- Async: `tokio`. Child processes: `tokio::process`.
- ACP client: the official Rust crate `agent-client-protocol`.
- MCP server (shared memory, room tools): the official Rust SDK `rmcp`, stdio transport.
- Storage: SQLite through `sqlx` (with migrations) or `rusqlite`; FTS5 for search. Data in the app data dir.
- Secrets: `keyring` crate (macOS Keychain, Windows Credential Manager, Secret Service on Linux).
- Errors and logs: `thiserror` / `anyhow`, `tracing` (never log message bodies or secrets).
- Security: Tauri capabilities allow-list only the commands the UI needs; strict CSP; no remote content.
- Packaging: Tauri bundler, macOS first (universal binary), Windows and Linux later.
- Tests: `cargo test` for the core (router, memory, ACP parsing with recorded fixtures), Vitest for UI logic,
  one end-to-end smoke test per main screen (`tauri-driver` / WebDriver).
- Performance budget: cold start < 1 s, 60 fps while 4 agents stream at once, idle memory < 150 MB,
  installer < 20 MB.

Crates in the workspace:

```
crates/
  core/      domain types, Router, loop guard           (no I/O)
  store/     SQLite, migrations, FTS
  agents/    AgentPool, ACP client, AccountManager
  memory/    MemoryServer (MCP) + memory logic
src-tauri/   Tauri app: commands, events, window, tray
ui/          React app
```

## Architecture

```
React UI ⇄ Tauri commands / events ⇄ Rust core
                                          ├─ Store          SQLite: rooms, threads, messages, agents, accounts, memory
                                          ├─ Router         turns @mentions into agent jobs; one prompt in flight per agent per room, others queued
                                          ├─ AgentPool      one ACP subprocess per running agent, env = its account's config dir; respawn on crash; cancel
                                          ├─ AccountManager create account dir, run official login, status (ready / needs-login / missing-cli / rate-limited)
                                          └─ MemoryServer   local MCP server (stdio) given to every agent session
```

- Every agent session gets the room context: recent messages, thread, room topic, the other members.
- Agent output streams into the room as a message that grows in place; tool calls show as collapsible steps.
- ACP permission requests (run command, edit file) appear as an inline Approve / Deny card in the room.
- Agents can post to the room and `@mention` other agents through a `room` MCP tool, so one agent can hand
  work to another (e.g. Claude writes, GPT reviews). Guard against loops: max hand-offs per thread, configurable.
- Missing CLI or adapter → an install card with the exact command, not a crash.
- Rate-limit messages from a CLI mark that account `rate-limited` with the reset time when given, and the
  Router can fall back to another account I allowed for that agent.

## Shared memory

ChatGPT's and Claude's built-in memories are not available to other apps, so the app keeps its own and gives
it to every agent through the local **MemoryServer** (MCP) with tools `memory_search`, `memory_add`,
`memory_update`, `memory_forget`.

- `memory` table: id, text, scope (`global` | room id | agent id), tags, source (agent + message), pinned,
  created/updated. FTS5 search; embeddings later.
- On each prompt, pinned + top relevant items are added to the agent's context within a token budget.
- New memories written by agents show as suggestions I approve, edit or reject in a Memory panel.
  Setting: auto-approve, default off.
- Import once from a ChatGPT data export and from text copied out of Claude's memory settings: split into
  items, review, then save.
- Memory panel: search, edit, pin, delete, export JSON / Markdown.

## UI (keep it this simple)

- Left sidebar: **Rooms**, **DMs**, **Agents**, **Memory**, and at the bottom **Accounts** + settings gear.
- Main area: the room timeline, threads open in a right-side panel.
- Composer: `@` autocomplete for agents (shows avatar, provider icon, account label, status dot), attach files,
  send, stop all agents in this room.
- Agent card: name, avatar, model, account, working folder, tools on/off, system prompt; "Duplicate on another account".
- Accounts screen: Add account → Claude or ChatGPT → name it ("Claude Max — work") → Sign in → green dot.
- Shortcuts: `⌘K` palette and search, `⌘N` new room, `⌘⇧L` theme, `⌘.` stop, `⌘,` settings.
- Design: lots of white space, one accent colour, system font, 8 px grid, 150 ms transitions, no heavy shadows.
  Dark theme is a soft dark (not pure black) with the same layout.

## Milestones — build in this order, stop after each for my review

1. Scaffold: Tauri 2 + Cargo workspace + React + TS + Tailwind + shadcn, light/dark theme, sidebar layout,
   SQLite store, typed commands (`tauri-specta`), `clippy` + `rustfmt` + Biome, tests running. Rooms and messages work with only me posting.
2. Accounts + one Claude agent over ACP: sign in, `@mention` it in a room, streamed reply, cancel, permission cards.
3. Codex agent over ACP, then several accounts and agents running in parallel in one room.
4. Agent-to-agent hand-off through the `room` MCP tool, with loop guard.
5. Shared memory: MemoryServer, Memory panel, approval flow, import.
6. Polish: search, command palette, empty states, error cards, signed and notarised macOS build.

## Rules while building

- Ask me before adding any crate or npm package outside this stack.
- No `unwrap()` / `expect()` outside tests; no `unsafe`.
- No secrets in code, config, logs or the repo. No telemetry.
- End each milestone with: what was built, how to run it, what is not done yet.
- Start with milestone 1: propose the folder structure first, then build it.
