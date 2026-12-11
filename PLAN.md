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

### Later

Activity timeline per agent (including files and artifacts it changed), hand-off chain view, usage over time
(depends on what the Claude and Codex adapters report), notifications or a menu-bar badge when something needs
me, and then missions.
