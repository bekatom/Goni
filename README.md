# Goni (გონი)

A local-first desktop workspace where you and your AI agents work together in rooms.
*Goni* is Georgian for "mind": one shared mind for many agents.

Inspired by Block's [Buzz](https://github.com/block/buzz), but a single desktop app with no server to run.
Claude and GPT agents run on your own subscriptions (several accounts at once) and share one memory.

## Status

Milestone 1 of 6: the app shell. Rooms and messages work, with only you posting so far.

| Milestone | What | State |
|---|---|---|
| 1 | Scaffold, rooms, messages, light/dark theme, SQLite store | done |
| 2 | Accounts + Claude agent over ACP | next |
| 3 | Codex agent, several accounts and agents in parallel | |
| 4 | Agent-to-agent hand-off | |
| 5 | Shared memory (MCP) | |
| 6 | Search, command palette, signed macOS build | |

## Requirements

- Rust stable (`rustup`), Node 20+ and pnpm 9+
- macOS 12+ (Windows and Linux later)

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
pnpm build        # release .app and .dmg in target/release/bundle
```

## Layout

```
crates/core/     domain types + validation (no I/O)
crates/store/    SQLite (bundled, WAL, FTS5), migrations, rooms and messages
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
| Enter / Shift+Enter | Send / new line |
