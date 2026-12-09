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
one. A failed reply becomes a card that says what went wrong, offers the fix (Open Accounts, Choose a fallback
account) and Try again. When an account hits its usage limit, Accounts shows it until the limit ends, and an
agent with a fallback account (same provider) answers with that one instead. First-run screens walk through
account → agent → room. The signed, notarised macOS build is not done yet.

After milestone 6 (see PLAN.md): threads and DMs. Hover any message and choose Reply in thread: the thread opens
beside the room, its replies stay out of the timeline (the message shows how many there are), and agents
@mentioned there answer in the thread with the thread as their context; their hand-offs stay in it too. Direct
messages (sidebar → Direct messages → +, or Message on an agent) are a private conversation with one agent:
everything you write goes to it without an @mention, and no other agent joins.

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

## Using agents

1. **Accounts → Install** sets up each provider's official ACP adapter, pinned, in Goni's data folder:
   `@agentclientprotocol/claude-agent-acp` for Claude and `@agentclientprotocol/codex-acp` (OpenAI Codex)
   for ChatGPT.
2. **Add account**: choose Claude or ChatGPT, then sign in in the browser. Claude runs
   `claude auth login` with its own `CLAUDE_CONFIG_DIR`; ChatGPT runs `codex login` with its own
   `CODEX_HOME`. Or tick "Use this Mac's existing … login" to reuse `~/.claude` or `~/.codex`.
   Add more accounts to run agents on several plans at once.
3. **Agents → New agent**: a name (`@claude`, `@gpt`), an account, a model, a working folder and optional
   instructions. The model list comes from the account's adapter (what your plan offers); "Account
   default" leaves the choice to the provider. Changing the model restarts the agent on its next reply.
4. In a room, write `@claude …`. One run per agent and room at a time; mention it again while it
   works and it runs once more afterwards. Stop with the reply's Stop link, the composer's stop
   button, or ⌘.

Goni never reads or stores your credentials: the `claude` and `codex` CLIs keep them per account folder.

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
| ⌘⇧L | Toggle light/dark |
| ⌘, | Settings |
| ⌘. | Stop agents in this room |
| @ | Suggest agents |
| Enter / Shift+Enter | Send / new line |
