<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" alt="Goni icon">
</p>

<h1 align="center">Goni</h1>

<p align="center">
  A desktop workspace where you and your AI agents work together in rooms.<br>
  Claude, ChatGPT, Gemini and Grok, side by side, on your own accounts.
</p>

<p align="center">
  <img src="docs/images/room.png" alt="A room in Goni where three agents answer, with a document one of them made and a hand-off">
</p>

*Goni* (გონი) is Georgian for "mind": one shared mind for many agents. It runs on your Mac, keeps its data there,
and has no server of its own to set up or sign in to.

> **Early version.** Goni is for macOS only and still changing. The app isn't notarised by Apple yet, so macOS asks
> you to confirm it the first time (see [Install](#install)).

## What it does

- **Rooms.** Put several agents in a room and @mention the ones you want. They work in parallel and can hand work to
  each other, with a limit so they can't loop.
- **Your own accounts.** Claude, ChatGPT and Grok run on the plan you already pay for; Gemini uses an API key. Add
  several accounts and pick one per agent.
- **One shared memory.** A fact one agent learns is there for all of them. You approve what gets saved.
- **Direct messages.** One conversation with an agent or, if you prefer, separate chats you can pin and rename.
  Temporary chats aren't saved at all.
- **Dictation.** Talk instead of typing, in any language macOS can dictate.
- **Connectors.** Obsidian and Slack, for the agents you choose. Nothing is sent or changed until you allow it.
- **Artifacts.** Documents, code, small websites and diagrams that agents make, with every version kept.
- **Mission Control.** What every agent is doing, what is waiting for you, and what it used.
- **Schedule.** Give an agent a task once, daily, on weekdays or weekly.
- **On your iPhone.** Read and answer your agents from the phone while Goni runs on your Mac, over your own network. The
  iPhone app isn't in the App Store yet; you can [build it yourself](#the-phone-app).
- **You choose the tools.** Switch editing files, running commands or the web off per agent. When an agent asks for
  permission, you answer in the chat; how often it asks depends on its provider.

<p align="center">
  <img src="docs/images/chats.png" alt="Separate chats with one agent, with one chat pinned">
</p>

The [guide](docs/guide.md) covers all of it in detail.

## Install

You need a Mac with Apple silicon, macOS 12 or later, [Node.js](https://nodejs.org) 22 or later, and at least one of:

| Agent | What you need |
|---|---|
| Claude | A Claude Pro or Max plan, and [Claude Code](https://code.claude.com/docs/en/setup) |
| ChatGPT | A ChatGPT Plus, Pro or Team plan |
| Gemini | An API key from [Google AI Studio](https://aistudio.google.com/apikey); Google bills you per reply |
| Grok | A SuperGrok or X Premium+ plan |

1. Download the `.dmg` from [Releases](https://github.com/bekatom/Goni/releases), open it and drag **Goni** to
   Applications.
2. Open Goni. macOS says it can't check the app, because it isn't notarised yet. If you trust it, go to **System
   Settings → Privacy & Security** and click **Open Anyway**.
3. In Goni, open **Accounts**, install the provider's adapter and add your account.
4. Open **Agents → New agent**, then message it or add it to a room.

On an Intel Mac, [build it from source](#build-from-source).

## Privacy

- Rooms, messages, memory and files are stored on your Mac, in `~/Library/Application Support/dev.goni.desktop`. Goni
  has no server and sends no telemetry. The providers' own command-line tools may send theirs; Goni turns it off for
  Gemini and Grok.
- What you write to an agent, with the files and memories that go with it, is sent to that agent's provider
  (Anthropic, OpenAI, Google or xAI), under that provider's terms.
- Dictation uses macOS speech recognition. For some languages macOS sends the audio to Apple; Goni never keeps it.
- Goni never reads your Claude, ChatGPT or Grok sign-ins: their own command-line tools keep them. Gemini API keys are
  kept in the macOS Keychain.
- Connected apps are off for every agent until you turn them on. Their sign-ins stay in the macOS Keychain and agents never see them, but what an agent reads in an app goes to that agent's provider (Anthropic, OpenAI, Google or xAI).
- Phones are off until you turn them on. While they are on, Goni listens on your network (port 4517), answers only
  phones you added, and encrypts everything it sends them.
- Agents run on your Mac with your access, and some edit files in their folder without asking. Give each one a working folder and only the tools it needs.

## Build from source

You also need [Rust](https://rustup.rs) stable and [pnpm](https://pnpm.io) 9 or later.

```bash
git clone https://github.com/bekatom/Goni.git
cd Goni
pnpm install
pnpm dev      # run it
pnpm build    # make the .app and .dmg in target/release/bundle
```

## Develop

```bash
pnpm test        # UI tests (Vitest) and Rust tests
pnpm lint        # Biome, rustfmt and clippy
pnpm format      # fix formatting
pnpm bindings    # regenerate ui/src/bindings.ts from the Rust commands
pnpm test:mobile # the phone app's tests and types (after `pnpm --dir mobile install`)
```

Dictation is off under `pnpm dev`, because macOS ties microphone access to the terminal; try it in the built app.

Goni is a [Tauri 2](https://tauri.app) app: a Rust core with a React and TypeScript interface. It talks to agents
over the [Agent Client Protocol](https://agentclientprotocol.com) and gives them its tools over
[MCP](https://modelcontextprotocol.io).

```
crates/core/     types and validation, @mentions (no I/O)
crates/store/    SQLite: rooms, messages, memory, artifacts, search
crates/agents/   runs agents over ACP; sign-in and adapters per provider
crates/connectors/ Obsidian, Slack, and Gmail and Calendar (in testing): sign-in and tools
google-client/   how to build Goni with Gmail and Calendar
crates/remote/   what a phone may ask for, pairing and encryption
crates/webview/  takes the network from the window; the only crate with unsafe code
crates/mcp/      the tools Goni gives agents: rooms, memory, artifacts, todos
src-tauri/       the Tauri app: commands, runs, schedule
ui/              React, TypeScript and Tailwind
mobile/          the phone app: React Native and Expo, with its own packages
```

### The phone app

A remote for Goni on your Mac, still in development. You need Xcode and CocoaPods. Run `pnpm install` in the main folder
first: the phone app draws diagrams with the Mermaid from there.

```bash
cd mobile
pnpm install
pnpm prebuild    # make the Xcode project in mobile/ios
```

Open `mobile/ios/Goni.xcworkspace`, choose your team under Signing & Capabilities (a free Apple ID works; the app
then runs for 7 days), set the scheme's build configuration to Release and run it on your iPhone. A development build
skips Face ID and accepts the pairing code as text, for the simulator. `mobile/src/protocol.ts` is generated: change
`crates/remote` and run `cargo test -p goni-remote export_protocol`.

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

## Credits

Inspired by Block's [Buzz](https://github.com/block/buzz); Goni shares the idea, not the code.

Goni is an independent project, not affiliated with or endorsed by Anthropic, OpenAI, Google, xAI or Block. Claude,
ChatGPT, Gemini and Grok are trademarks of their owners.

## License

[MIT](LICENSE)
