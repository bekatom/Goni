# Goni: what is left after milestones 1–6

Items from KICKOFF_PROMPT.md that are not built yet, in the order we agreed. Tick them off as they land.

1. [x] **Threads.** Reply to any message in a right-side panel. Thread replies stay out of the room timeline;
   the root message shows the reply count. @mentions in a thread start agents in that thread, with the
   thread as their context, and their replies and hand-offs stay in it.
2. [x] **DMs.** A Direct messages section in the sidebar for talking to one agent privately: every message
   goes to that agent without an @mention, and no other agent joins.
3. [ ] **Attaching files in the composer.**
4. [ ] **Agent avatars** in the agent card and the `@` autocomplete, and **tools on/off** per agent.
5. [ ] **End-to-end smoke tests,** one per main screen, through WebDriver (`tauri-driver`).
6. [ ] **Performance and packaging targets,** measured and met:
   - cold start under 1 s
   - 60 fps with 4 agents streaming at once
   - idle memory under 150 MB
   - installer under 20 MB
   - universal macOS binary
7. [ ] **Signed, notarised macOS build** (needs an Apple Developer ID in the Keychain).

Also still to try in the app: a ChatGPT account end to end, and a Claude → GPT hand-off in a room.
