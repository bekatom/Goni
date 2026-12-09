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

Also still to try in the app: a ChatGPT account end to end, and a Claude → GPT hand-off in a room.
