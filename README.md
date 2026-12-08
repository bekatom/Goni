# Goni (გონი)

A local-first desktop workspace where you and your AI agents work together in rooms.
*Goni* is Georgian for "mind": one shared mind for many agents.

Inspired by Block's [Buzz](https://github.com/block/buzz), but a single desktop app with no server to run.
Claude and GPT agents run on your own subscriptions (several accounts at once) and share one memory.

## Status

Milestone 2 of 6: Claude agents. Add Claude accounts, create agents on them, and @mention
agents in rooms; replies stream in with their tool steps and ask before running commands or editing files.

| Milestone | What | State |
|---|---|---|
| 1 | Scaffold, rooms, messages, light/dark theme, SQLite store | done |
| 2 | Accounts + Claude agent over ACP | done |
| 3 | Codex agent, several accounts and agents in parallel | next |
| 4 | Agent-to-agent hand-off | |
| 5 | Shared memory (MCP) | |
| 6 | Search, command palette, signed macOS build | |

## Requirements

- Rust stable (`rustup`), Node 22+ and pnpm 9+
- macOS 12+ (Windows and Linux later)
- [Claude Code](https://claude.ai/install.sh) and a Claude Pro or Max plan, for agents

## Using agents

1. **Accounts → Install** sets up the official Claude ACP adapter
   (`@agentclientprotocol/claude-agent-acp`, pinned) in Goni's data folder.
2. **Add account**: sign in with a Claude plan (`claude auth login` runs with its own
   `CLAUDE_CONFIG_DIR`), or tick "Use this Mac's existing Claude Code login".
   Add more accounts to run agents on several plans at once.
3. **Agents → New agent**: a name (`@claude`), an account, a working folder, optional instructions.
4. In a room, write `@claude …`. One run per agent and room at a time; mention it again while it
   works and it runs once more afterwards. Stop with the reply's Stop link, the composer's stop
   button, or ⌘.

Goni never reads or stores your Claude credentials: the `claude` CLI keeps them per account folder.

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
cargo run -p goni-agents --example smoke -- <runtime dir> <dir>   # one real prompt, uses your Claude plan
pnpm build        # release .app and .dmg in target/release/bundle
```

## Layout

```
crates/core/     domain types + validation, @mention parsing (no I/O)
crates/store/    SQLite (bundled, WAL, FTS5), migrations, rooms, messages, accounts, agents
crates/agents/   ACP client over stdio, Claude sign-in, adapter install, agent process pool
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
