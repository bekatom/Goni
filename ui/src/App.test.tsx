import { EditorView } from "@codemirror/view";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App, shortcutKey } from "@/App";
import type { AgentForm_Deserialize, ScheduleForm_Deserialize } from "@/bindings";
import { copyName, flashModel } from "@/components/AgentsPage";
import { type ArtifactFilters, filterArtifacts } from "@/components/ArtifactsPage";
import { mentionAt, quoteMarkdown } from "@/components/Composer";
import { fileKind, filterFiles } from "@/components/FilesPage";
import { forwardBody } from "@/components/ForwardDialog";
import { CharacterCount, charCount } from "@/components/MarkdownEditor";
import { useMissionLayout } from "@/components/MissionControlPage";
import { describeWhen, taskPreview } from "@/components/SchedulePage";
import { readableLinks, TodoLists } from "@/components/TodoLists";
import { ANY_TIME, type DateRange } from "@/lib/dateRange";
import { dictationLanguage, insertSpoken, type Recognition } from "@/lib/dictation";
import type {
  Account,
  AccountLimit,
  ActiveRun,
  ActivityItem,
  Agent,
  AgentActivity,
  Artifact,
  Attachment,
  Briefing,
  BriefingItem,
  Chat,
  Connector,
  Memory,
  Message,
  PermissionRequest,
  PhonesState,
  Room,
  RoomForm,
  RunUsage,
  Schedule,
  UnreadMessage,
  UsageSummary,
  UsageTotals,
} from "@/lib/types";
import { agentStatus, useApp } from "@/state/app";
import { useArtifacts } from "@/state/artifacts";
import { periodRange, useBriefing } from "@/state/briefing";
import { useChats } from "@/state/chats";
import { useConnectors } from "@/state/connectors";
import { useFavorites } from "@/state/favorites";
import { useMemory } from "@/state/memory";
import { usePhones } from "@/state/phones";
import { useSchedules } from "@/state/schedules";
import { useUnread } from "@/state/unread";
import { useUsage } from "@/state/usage";
import { useWorkspace } from "@/state/workspace";

// Mermaid needs a real browser to lay out; the tests only check what Goni does with its SVG.
// jsdom has no canvas: the cropped avatar is a fixed tiny PNG.
const TINY_PNG = "data:image/png;base64,iVBORw0KGgo=";
vi.mock("@/lib/avatarImage", async (actual) => ({
  ...(await actual<typeof import("@/lib/avatarImage")>()),
  squareAvatar: vi.fn(async (file: File) => {
    if (file.type === "image/svg+xml") throw new Error("Pick a PNG, JPEG, WebP or GIF image.");
    return TINY_PNG;
  }),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    parse: vi.fn(async (source: string) => {
      if (source.includes("oops")) throw new Error("Parse error on line 2: unexpected oops");
      return true;
    }),
    render: vi.fn(async () => ({ svg: '<svg viewBox="0 0 120 40" width="100%"><text>A</text></svg>' })),
  },
}));

/** Usage totals: nothing, unless given. */
const totals = (key: string, extra: Partial<UsageTotals> = {}): UsageTotals => ({
  key,
  replies: 0,
  repliesWithTokens: 0,
  tokens: { input: 0, output: 0, cachedRead: 0, cachedWrite: 0, reasoning: 0, total: 0 },
  costUsd: null,
  chargeUsd: null,
  durationMs: 0,
  ...extra,
});

type Backend = {
  rooms: Room[];
  messages: Message[];
  accounts: Account[];
  agents: Agent[];
  /** Whether the ChatGPT adapter is installed. */
  codexAdapter: boolean;
  geminiAdapter: boolean;
  grokAdapter: boolean;
  /** Titles given to chats; others are named after their first message. */
  chatTitles: Record<string, string>;
  /** When chats were pinned. */
  chatPins: Record<string, number>;
  /** Messages in temporary chats, and the chats that were ended (null: all). */
  temporary: Message[];
  endedTemporary: (string | null)[];
  /** Gemini accounts that have a key in the (pretend) Keychain. */
  geminiKeys: string[];
  maxHandoffs: number;
  autoApprove: boolean;
  myAvatar: string | null;
  /** Failed replies Mission Control lists (dismissed ones are removed). */
  failures: Message[];
  /** What agent_activity returns. */
  activity: AgentActivity[];
  /** What list_activity pages through, newest first. */
  feed: ActivityItem[];
  /** What usage_summary returns, by its `since`. */
  usage: (since: number) => UsageSummary;
  limits: AccountLimit[];
  runUsage: Record<string, RunUsage>;
  /** What the briefing command returns for a period. */
  briefing: (since: number, until: number) => Briefing;
  briefingReadAt: number | null;
  memories: Memory[];
  limited: string[];
  /** When the limits in `limited` end; null when the provider didn't say. */
  limitedUntil: number | null;
  calls: { cmd: string; args: Record<string, unknown> }[];
  /** Files attached in the composer (sent or not). */
  staged: Attachment[];
  schedules: Schedule[];
  /** Agent messages I haven't seen. */
  unread: UnreadMessage[];
  /** Ids of sent files no longer on disk. */
  missing: string[];
  connectors: Connector[];
  phones: PhonesState;
  /** Artifacts with every version's content, oldest first. */
  artifacts: { artifact: Artifact; versions: string[] }[];
};

/** The agent the mock saves from the dialog's form. */
const fromForm = (f: AgentForm_Deserialize): Omit<Agent, "id" | "createdAt"> => ({
  name: f.name,
  accountId: f.accountId,
  instructions: f.instructions,
  workingDir: f.workingDir,
  model: f.model || null,
  effort: f.effort || null,
  fallbackAccountId: f.fallbackAccountId || null,
  avatar: f.avatar || null,
  color: f.color || null,
  threaded: f.threaded,
  tools: {
    editFiles: true,
    runCommands: true,
    web: true,
    handoffs: true,
    memory: true,
    artifacts: true,
    ...f.tools,
    apps: { gmail: "off", calendar: "off", obsidian: "off", slack: "off", ...f.tools?.apps },
  },
});

const chatOf = (db: Backend, m: Message): Chat => ({
  id: m.id,
  roomId: m.roomId,
  title: db.chatTitles[m.id] ?? m.body,
  pinnedAt: db.chatPins[m.id] ?? null,
  createdAt: m.createdAt,
  lastActivityAt: Math.max(
    m.createdAt,
    ...db.messages.filter((r) => r.threadId === m.id).map((r) => r.createdAt),
  ),
});

const noConnector = (app: Connector["app"]): Connector => ({
  app,
  connected: false,
  label: null,
  needsSignIn: false,
  clientId: null,
});

/** A small in-memory stand-in for the Rust commands. */
function mockBackend(seed: Partial<Backend> = {}): Backend {
  const db: Backend = {
    rooms: [],
    messages: [],
    accounts: [],
    agents: [],
    connectors: (["gmail", "calendar", "obsidian", "slack"] as const).map(noConnector),
    phones: { on: false, keepAwake: false, error: null, phones: [], asking: null },
    codexAdapter: true,
    geminiAdapter: true,
    grokAdapter: true,
    chatTitles: {},
    chatPins: {},
    temporary: [],
    endedTemporary: [],
    geminiKeys: [],
    maxHandoffs: 6,
    autoApprove: false,
    myAvatar: null,
    failures: [],
    activity: [],
    feed: [],
    usage: (since) => ({ since, total: totals(""), byAgent: [], byAccount: [] }),
    limits: [],
    runUsage: {},
    briefing: (since, until) => emptyBriefing(since, until),
    briefingReadAt: null,
    memories: [],
    limited: [],
    limitedUntil: null,
    calls: [],
    staged: [],
    schedules: [],
    unread: [],
    missing: [],
    artifacts: [],
    ...seed,
  };
  const findArtifact = (artifactId: unknown) => {
    const found = db.artifacts.find((x) => x.artifact.id === artifactId);
    if (!found) throw { kind: "notFound", message: "No such artifact" };
    return found;
  };
  const newVersion = (entry: Backend["artifacts"][number], content: string) => {
    entry.versions.push(content);
    entry.artifact.currentVersion = entry.versions.length;
    entry.artifact.updatedBy = { kind: "me" };
    entry.artifact.updatedAt = Date.now();
    entry.artifact.size = content.length;
  };
  let seq = 0;
  const id = () => `id-${String(++seq).padStart(4, "0")}`;
  const message = (roomId: string, body: string): Message => ({
    id: id(),
    roomId,
    author: { kind: "me" },
    body,
    createdAt: Date.now(),
    status: "complete",
    steps: [],
    error: null,
    hops: 0,
    errorAction: null,
    threadId: null,
    replyCount: 0,
    lastReplyAt: null,
    attachments: [],
    scheduleId: null,
    scheduleTitle: null,
    pinnedAt: null,
    effort: null,
    artifacts: [],
    todos: [],
  });

  mockIPC(
    (cmd, args) => {
      const a = (args ?? {}) as Record<string, unknown>;
      db.calls.push({ cmd, args: a });
      switch (cmd) {
        case "list_rooms":
          return structuredClone(db.rooms);
        case "create_room": {
          const form = a.room as RoomForm;
          const name = form.name.trim();
          if (!name) throw { kind: "invalid", message: "Room name cannot be empty" };
          const room: Room = {
            id: id(),
            name,
            topic: form.topic,
            instructions: form.instructions.trim(),
            workingDir: form.workingDir.trim() || null,
            defaultAgentId: form.defaultAgentId || null,
            createdAt: Date.now(),
            lastActivityAt: Date.now(),
            dmAgentId: null,
            agentIds: (a.agentIds as string[] | undefined) ?? [],
            archivedAt: null,
          };
          db.rooms.push(room);
          return room;
        }
        case "update_room": {
          const room = db.rooms.find((r) => r.id === a.id) as Room;
          const form = a.room as RoomForm;
          room.name = form.name;
          room.topic = form.topic;
          room.instructions = form.instructions.trim();
          room.workingDir = form.workingDir.trim() || null;
          room.defaultAgentId = form.defaultAgentId || null;
          return structuredClone(room);
        }
        case "delete_message": {
          const m = db.messages.find((x) => x.id === a.id);
          if (m?.status === "streaming")
            throw { kind: "invalid", message: "An agent is still writing this message." };
          db.messages = db.messages.filter((x) => x.id !== a.id && x.threadId !== a.id);
          return null;
        }
        case "set_todo_done": {
          const m = db.messages.find((x) => x.todos.some((l) => l.id === a.listId)) as Message;
          const item = m.todos.find((l) => l.id === a.listId)?.items[a.index as number];
          if (!item) throw { kind: "invalid", message: "No such todo." };
          if (item.text.includes("moved"))
            throw {
              kind: "invalid",
              message: `"${item.text}" is no longer a todo in ${item.file}: the file changed.`,
            };
          item.done = a.done as boolean;
          return structuredClone(m);
        }
        case "pin_message": {
          const m = db.messages.find((x) => x.id === a.id) as Message;
          m.pinnedAt = a.pinned ? (m.pinnedAt ?? Date.now()) : null;
          return structuredClone(m);
        }
        case "list_files":
          return db.messages
            .slice()
            .reverse()
            .flatMap((m) =>
              m.attachments.map((file) => ({
                attachment: file,
                messageId: m.id,
                roomId: m.roomId,
                threadId: m.threadId,
                sentAt: m.createdAt,
                onDisk: !db.missing.includes(file.id),
              })),
            );
        case "delete_file":
          for (const m of db.messages) m.attachments = m.attachments.filter((f) => f.id !== a.id);
          return null;
        case "reveal_attachment":
          return null;
        case "list_unread":
          return [...db.unread];
        case "mark_read":
          db.unread = db.unread.filter((m) => !(a.messageIds as string[]).includes(m.messageId));
          return null;
        case "list_pinned":
          return db.messages
            .filter((m) => m.roomId === a.roomId && m.pinnedAt !== null)
            .sort((x, y) => (y.pinnedAt ?? 0) - (x.pinnedAt ?? 0));
        case "export_message":
          return "/Users/me/Downloads/a typo here.md";
        case "set_room_agents": {
          const room = db.rooms.find((r) => r.id === a.id) as Room;
          room.agentIds = a.agentIds as string[];
          return structuredClone(room);
        }
        case "list_schedules":
          return structuredClone(db.schedules);
        case "create_schedule":
        case "update_schedule": {
          const form = a.schedule as ScheduleForm_Deserialize;
          if (!form.task.trim()) throw { kind: "invalid", message: "Task cannot be empty" };
          const existing = db.schedules.find((j) => j.id === a.id);
          const job: Schedule = {
            id: existing?.id ?? id(),
            agentId: form.agentId,
            roomId: form.roomId ?? null,
            title: form.title.trim(),
            task: form.task.trim(),
            when: {
              repeat: form.when.repeat,
              time: form.when.time,
              date: form.when.date ?? null,
              weekday: form.when.weekday ?? null,
            },
            enabled: form.enabled,
            nextRunAt: form.enabled ? Date.now() + 3_600_000 : null,
            lastRunAt: existing?.lastRunAt ?? null,
            lastError: null,
            createdAt: existing?.createdAt ?? Date.now(),
          };
          db.schedules = [...db.schedules.filter((j) => j.id !== job.id), job];
          const room = db.rooms.find((r) => r.id === job.roomId);
          if (room && !room.agentIds.includes(job.agentId)) room.agentIds.push(job.agentId);
          return job;
        }
        case "delete_schedule":
          db.schedules = db.schedules.filter((j) => j.id !== a.id);
          return null;
        case "run_schedule_now": {
          const job = db.schedules.find((j) => j.id === a.id) as Schedule;
          job.lastRunAt = Date.now();
          return job;
        }
        case "list_messages":
          return structuredClone(
            db.messages
              .filter((m) => m.roomId === a.roomId && !m.threadId && (!a.before || m.id < String(a.before)))
              .map((m) => {
                const replies = db.messages.filter((r) => r.threadId === m.id);
                return { ...m, replyCount: replies.length, lastReplyAt: replies.at(-1)?.createdAt ?? null };
              })
              .slice(-Number(a.limit)),
          );
        case "post_message": {
          const ids = (a.attachmentIds as string[] | undefined) ?? [];
          const m = {
            ...message(String(a.roomId), String(a.body)),
            threadId: (a.threadId as string | null) ?? null,
            attachments: db.staged.filter((f) => ids.includes(f.id)),
            effort: (a.effort as string | null) ?? null,
          };
          db.messages.push(m);
          return m;
        }
        case "post_temporary_message": {
          const m = {
            ...message(String(a.roomId), String(a.body)),
            threadId: String(a.chatId),
            effort: (a.effort as string | null) ?? null,
          };
          db.temporary.push(m);
          return m;
        }
        case "end_temporary_chat":
          db.endedTemporary.push(a.chatId as string | null);
          return null;
        case "list_thread": {
          const root = db.messages.find((m) => m.id === a.threadId);
          return structuredClone([root, ...db.messages.filter((m) => m.threadId === a.threadId)]);
        }
        case "list_chats":
          return db.messages
            .filter((m) => m.roomId === a.roomId && !m.threadId)
            .map((m) => chatOf(db, m))
            .sort((x, y) => y.lastActivityAt - x.lastActivityAt);
        case "rename_chat": {
          const m = db.messages.find((x) => x.id === a.id) as Message;
          db.chatTitles[m.id] = String(a.title).trim();
          return chatOf(db, m);
        }
        case "pin_chat": {
          if (a.pinned) db.chatPins[String(a.id)] = Date.now();
          else delete db.chatPins[String(a.id)];
          return chatOf(db, db.messages.find((x) => x.id === a.id) as Message);
        }
        case "open_dm": {
          const existing = db.rooms.find((r) => r.dmAgentId === a.agentId);
          if (existing) return existing;
          const agent = db.agents.find((x) => x.id === a.agentId) as Agent;
          const dm: Room = {
            id: id(),
            name: agent.name,
            topic: "",
            createdAt: Date.now(),
            lastActivityAt: Date.now(),
            dmAgentId: agent.id,
            agentIds: [],
            archivedAt: null,
            instructions: "",
            workingDir: null,
            defaultAgentId: null,
          };
          db.rooms.push(dm);
          return dm;
        }
        case "archive_room": {
          const room = db.rooms.find((r) => r.id === a.id) as Room;
          room.archivedAt = a.archived ? Date.now() : null;
          return structuredClone(room);
        }
        case "delete_room":
          db.rooms = db.rooms.filter((r) => r.id !== a.id);
          return null;
        case "list_accounts":
          return structuredClone(db.accounts);
        case "list_agents":
          return structuredClone(db.agents);
        case "account_status":
          if (db.accounts.find((x) => x.id === a.id)?.provider === "gemini") {
            const ready = db.geminiKeys.includes(String(a.id));
            return {
              accountId: a.id,
              state: ready ? "ready" : "signedOut",
              email: null,
              plan: null,
              method: "API key",
              detail: null,
              limitedUntil: null,
            };
          }
          return db.limited.includes(String(a.id))
            ? {
                accountId: a.id,
                state: "limited",
                email: null,
                plan: "max",
                method: null,
                detail: null,
                limitedUntil: db.limitedUntil,
              }
            : {
                accountId: a.id,
                state: "ready",
                email: null,
                plan: "max",
                method: null,
                detail: null,
                limitedUntil: null,
              };
        case "update_agent": {
          const index = db.agents.findIndex((x) => x.id === a.id);
          const current = db.agents[index] as Agent;
          const updated: Agent = { ...current, ...fromForm(a.agent as AgentForm_Deserialize) };
          db.agents[index] = updated;
          return updated;
        }
        case "search_messages": {
          const words = String(a.query).toLowerCase().split(/\s+/);
          return db.messages
            .filter((m) => words.every((w) => m.body.toLowerCase().includes(w)))
            .map((m) => ({
              message: m,
              snippet: m.body.replace(new RegExp(`(${words[0]})`, "i"), "\uE000$1\uE001"),
            }));
        }
        case "retry_message":
          return null;
        case "runtime_status":
          return {
            claudeCli: true,
            nodeProblem: null,
            adapters: [
              { provider: "claude", installed: true, version: "0.115.1", installing: false },
              { provider: "codex", installed: db.codexAdapter, version: "2.13.0", installing: false },
              { provider: "gemini", installed: db.geminiAdapter, version: "0.73.0", installing: false },
              { provider: "grok", installed: db.grokAdapter, version: "1.0.114", installing: false },
            ],
          };
        case "set_api_key":
          if (String(a.key).trim().length < 20) {
            throw {
              kind: "invalid",
              message: "Paste a Gemini API key: it's about 40 letters, numbers, dashes and underscores.",
            };
          }
          if (!db.geminiKeys.includes(String(a.id))) db.geminiKeys.push(String(a.id));
          return null;
        case "sign_out_account":
          db.geminiKeys = db.geminiKeys.filter((k) => k !== a.id);
          return null;
        case "list_models":
          if (db.accounts.find((x) => x.id === a.accountId)?.provider === "gemini") {
            return {
              models: [
                { id: "gemini-3.1-pro", name: "Gemini 3.1 Pro", description: null },
                { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite", description: null },
                { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash", description: null },
              ],
              efforts: [],
            };
          }
          return db.accounts.find((x) => x.id === a.accountId)?.provider === "codex"
            ? {
                models: [
                  { id: "gpt-5.5", name: "GPT-5.5", description: "Frontier model" },
                  { id: "gpt-5.5-mini", name: "GPT-5.5 mini", description: null },
                ],
                efforts: ["low", "medium", "high", "xhigh", "max", "ultra"].map((id) => ({
                  id,
                  name: id,
                  description: null,
                })),
              }
            : {
                models: [
                  { id: "default", name: "Default (recommended)", description: "Opus 5.5" },
                  { id: "sonnet", name: "Sonnet", description: "Fast everyday work" },
                ],
                efforts: ["low", "medium", "high", "xhigh", "max"].map((id) => ({
                  id,
                  name: id,
                  description: null,
                })),
              };
        case "default_working_dir":
          return "~/Goni";
        case "create_agent": {
          const created: Agent = {
            id: id(),
            ...fromForm(a.agent as AgentForm_Deserialize),
            createdAt: Date.now(),
          };
          db.agents.push(created);
          return created;
        }
        case "stage_attachment": {
          const staged = {
            id: id(),
            name: String(a.name),
            mime: String(a.mime) || "application/octet-stream",
            size: Math.floor((String(a.data).length * 3) / 4),
          };
          db.staged.push(staged);
          return staged;
        }
        case "discard_attachment":
          db.staged = db.staged.filter((f) => f.id !== a.id);
          return null;
        case "attachment_preview":
          return "data:image/png;base64,iVBORw0KGgo=";
        case "open_attachment":
          return null;
        case "list_phones":
          return db.phones;
        case "set_phones":
          db.phones = { ...db.phones, on: a.on === true, keepAwake: a.keepAwake === true };
          return db.phones;
        case "pair_phone":
          return { id: "c1", svg: "<svg/>", until: Date.now() + 120_000 };
        case "cancel_pairing":
          return null;
        case "answer_phone":
          db.phones = { ...db.phones, asking: null };
          return true;
        case "remove_phone":
          db.phones = { ...db.phones, phones: db.phones.phones.filter((p) => p.id !== a.id) };
          return db.phones;
        case "list_connectors":
          return db.connectors;
        case "list_vaults":
          return [{ name: "Notes", path: "/Users/me/Notes" }];
        case "connect_obsidian":
        case "connect_app": {
          const app = cmd === "connect_app" ? (a.which as Connector["app"]) : "obsidian";
          const label = cmd === "connect_app" ? null : String(a.path);
          const done = {
            ...noConnector(app),
            connected: true,
            label,
            clientId: (a.clientId as string) ?? null,
          };
          db.connectors = db.connectors.map((c) => (c.app === app ? done : c));
          return done;
        }
        case "disconnect_app":
          db.connectors = db.connectors.map((c) => (c.app === a.which ? noConnector(c.app) : c));
          return null;
        case "cancel_connect":
        case "open_connector_page":
          return null;
        case "list_active_runs":
        case "list_permissions":
          return [];
        case "respond_permission":
        case "stop_room":
        case "stop_message":
          return true;
        case "create_account": {
          const account: Account = {
            id: id(),
            provider: a.provider as Account["provider"],
            label: String(a.label),
            configDir: "/tmp/x",
            sharedConfig: Boolean(a.shared),
            createdAt: Date.now(),
          };
          db.accounts.push(account);
          return account;
        }
        case "start_login":
          return null;
        case "usage_summary":
          return structuredClone(db.usage(a.since as number));
        case "account_limits":
          return structuredClone(db.limits);
        case "get_run_usage":
          return structuredClone(db.runUsage[a.messageId as string] ?? null);
        case "briefing":
          return structuredClone(db.briefing(a.since as number, a.until as number));
        case "briefing_read_at":
          return db.briefingReadAt;
        case "mark_briefing_read":
          db.briefingReadAt = Math.max(db.briefingReadAt ?? 0, a.at as number);
          return db.briefingReadAt;
        case "list_activity": {
          const f = a.filter as {
            roomId?: string | null;
            agentId?: string | null;
            kinds?: string[];
            before?: string | null;
            limit?: number;
          };
          const after = f.before ? db.feed.findIndex((i) => `${i.at}|${i.key}` === f.before) + 1 : 0;
          return structuredClone(
            db.feed
              .slice(after)
              .filter(
                (i) =>
                  (!f.roomId || i.roomId === f.roomId) &&
                  (!f.agentId || i.agentId === f.agentId) &&
                  (!f.kinds?.length || f.kinds.includes(i.kind)),
              )
              .slice(0, f.limit || 50),
          );
        }
        case "agent_activity":
          return structuredClone(db.activity);
        case "list_failed_replies":
          return structuredClone(db.failures);
        case "dismiss_failure":
          db.failures = db.failures.filter((m) => m.id !== a.id);
          return null;
        case "get_my_avatar":
          return db.myAvatar;
        case "set_my_avatar":
          db.myAvatar = (a.avatar as string | null) ?? null;
          return db.myAvatar;
        case "get_settings":
          return { maxHandoffs: db.maxHandoffs, autoApproveMemories: db.autoApprove };
        case "save_settings": {
          const next = a.settings as { maxHandoffs: number; autoApproveMemories: boolean };
          db.maxHandoffs = next.maxHandoffs;
          db.autoApprove = next.autoApproveMemories;
          return next;
        }
        case "list_memories": {
          const q = a.query ? String(a.query).toLowerCase() : null;
          return structuredClone(
            db.memories.filter(
              (m) => (!a.status || m.status === a.status) && (!q || m.text.toLowerCase().includes(q)),
            ),
          );
        }
        case "create_memory": {
          const m: Memory = {
            ...memory(id(), String(a.text)),
            scope: a.scope as Memory["scope"],
            tags: a.tags as string[],
          };
          db.memories.unshift(m);
          return m;
        }
        case "set_memory_pinned": {
          const m = db.memories.find((x) => x.id === a.id);
          if (m) m.pinned = Boolean(a.pinned);
          return m;
        }
        case "approve_memory": {
          const m = db.memories.find((x) => x.id === a.id);
          if (m) m.status = "approved";
          return m ?? null;
        }
        case "reject_memory":
        case "delete_memory":
          db.memories = db.memories.filter((x) => x.id !== a.id);
          return null;
        case "split_memory_import":
          return String(a.text)
            .split("\n")
            .map((line) => line.replace(/^- /, "").trim())
            .filter(Boolean)
            .map((text) => ({ text, tags: [] }));
        case "import_memories": {
          const items = a.items as { text: string; tags: string[] }[];
          for (const item of items) db.memories.push({ ...memory(id(), item.text), tags: item.tags });
          return items.length;
        }
        case "export_memories":
          return `/Users/me/Downloads/goni-memory-2026-12-09.${a.format === "json" ? "json" : "md"}`;
        case "list_artifacts":
          return structuredClone(
            db.artifacts
              .map((x) => x.artifact)
              .filter((x) => x.roomId === a.roomId && (a.includeArchived || x.archivedAt === null)),
          );
        case "list_all_artifacts":
          return structuredClone(db.artifacts.map((x) => x.artifact));
        case "get_artifact":
          return structuredClone(findArtifact(a.id).artifact);
        case "artifact_content": {
          const entry = findArtifact(a.id);
          const version = (a.version as number | null) ?? entry.artifact.currentVersion;
          return structuredClone({ artifact: entry.artifact, version, content: entry.versions[version - 1] });
        }
        case "list_artifact_versions": {
          const entry = findArtifact(a.id);
          return entry.versions
            .map((content, i) => ({
              artifactId: entry.artifact.id,
              version: i + 1,
              title: entry.artifact.title,
              author: i === 0 ? entry.artifact.createdBy : { kind: "me" },
              messageId: null,
              restoredFrom: null,
              size: content.length,
              createdAt: 1000 + i,
            }))
            .reverse();
        }
        case "update_artifact": {
          const entry = findArtifact(a.id);
          if (a.baseVersion !== entry.artifact.currentVersion)
            throw {
              kind: "invalid",
              message: `This artifact changed since version ${a.baseVersion}. Read the current version and apply your change to it.`,
            };
          const changes = a.changes as { title?: string; content?: string };
          if (changes.title) entry.artifact.title = changes.title;
          if (changes.content !== undefined && changes.content !== entry.versions.at(-1))
            newVersion(entry, changes.content);
          return structuredClone(entry.artifact);
        }
        case "restore_artifact_version": {
          const entry = findArtifact(a.id);
          newVersion(entry, entry.versions[Number(a.version) - 1] ?? "");
          return structuredClone(entry.artifact);
        }
        case "duplicate_artifact": {
          const entry = findArtifact(a.id);
          const copy = {
            artifact: {
              ...structuredClone(entry.artifact),
              id: id(),
              title: `${entry.artifact.title} (copy)`,
              currentVersion: 1,
            },
            versions: [entry.versions.at(-1) ?? ""],
          };
          db.artifacts.push(copy);
          return structuredClone(copy.artifact);
        }
        case "archive_artifact": {
          const entry = findArtifact(a.id);
          entry.artifact.archivedAt = a.archived ? Date.now() : null;
          return structuredClone(entry.artifact);
        }
        case "delete_artifact": {
          const { artifact } = findArtifact(a.id);
          const reply = db.messages.find((m) => m.id === artifact.messageId);
          if (reply?.status === "streaming")
            throw { kind: "conflict", message: "An agent is still working on this artifact. Stop it first." };
          db.artifacts = db.artifacts.filter((x) => x.artifact.id !== a.id);
          return null;
        }
        case "save_download":
          return `/Users/me/Downloads/${a.name}`;
        default:
          throw new Error(`unexpected command ${cmd}`);
      }
    },
    { shouldMockEvents: true },
  );
  return db;
}

function memory(id: string, text: string, extra: Partial<Memory> = {}): Memory {
  return {
    id,
    text,
    scope: { kind: "global" },
    tags: [],
    sourceAgentId: null,
    sourceMessageId: null,
    pinned: false,
    status: "approved",
    action: "add",
    targetId: null,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
}

const account: Account = {
  id: "acc-1",
  provider: "claude",
  label: "Claude Max — work",
  configDir: "/tmp/acc",
  sharedConfig: false,
  createdAt: 1,
};
const agent = (id: string, name: string): Agent => ({
  id,
  name,
  accountId: account.id,
  instructions: "",
  workingDir: "~/Goni",
  model: null,
  effort: null,
  fallbackAccountId: null,
  avatar: null,
  color: null,
  tools: {
    editFiles: true,
    runCommands: true,
    web: true,
    handoffs: true,
    memory: true,
    artifacts: true,
    apps: { gmail: "off", calendar: "off", obsidian: "off", slack: "off" },
  },
  threaded: false,
  createdAt: 1,
});

function emptyBriefing(since: number, until: number): Briefing {
  return {
    since,
    until,
    conversations: [],
    artifacts: [],
    memories: [],
    jobsRan: [],
    failures: [],
    stopped: [],
    jobErrors: [],
    upcoming: [],
    pausedJobs: 0,
    questions: [],
    usage: totals(""),
    limits: [],
  };
}

beforeEach(() => {
  useFavorites.getState().reload();
  useChats.setState({ byRoom: {} });
  useUsage.setState({ range: "today", summary: null, limits: {} });
  useBriefing.setState({ readAt: null, readLoaded: false, unread: null });
  localStorage.removeItem("goni.missionHidden");
  useMissionLayout.getState().reload();
  useApp.setState({
    rooms: [],
    roomsLoaded: false,
    selectedRoomId: null,
    view: "room",
    messages: {},
    activeRuns: [],
    permissions: {},
    error: null,
    paletteOpen: false,
    openThreadId: null,
    threads: {},
    threadRoot: null,
    focus: null,
    agentsRequest: null,
  });
  useWorkspace.setState({
    accounts: [],
    agents: [],
    statuses: {},
    logins: {},
    runtime: null,
    models: {},
    loaded: false,
  });
  useConnectors.setState({ items: [], signingIn: {} });
  usePhones.setState({ state: null });
  useUnread.setState({ items: [] });
  useMemory.setState({ items: [], loaded: false, suggestions: 0, error: null });
  useSchedules.setState({ items: [], loaded: false, error: null });
});

/** Invites an agent in the room dialog: search, then pick it. */
async function inviteAgent(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, agentName: string) {
  await user.type(within(dialog).getByRole("combobox", { name: "Invite an agent" }), agentName);
  await user.click(await within(dialog).findByRole("option", { name: new RegExp(`^@${agentName}(,|$)`) }));
}

async function createRoom(user: ReturnType<typeof userEvent.setup>, name: string, invite: string[] = []) {
  await user.click((await screen.findAllByRole("button", { name: "New room" }))[0] as HTMLElement);
  const dialog = await screen.findByRole("dialog");
  for (const agentName of invite) await inviteAgent(user, dialog, agentName);
  await user.type(within(dialog).getByLabelText("Name"), `${name}{Enter}`);
  return (await screen.findByLabelText(`Message #${name}`)) as HTMLTextAreaElement;
}

describe("rooms and messages", () => {
  beforeEach(() => {
    mockBackend();
  });

  it("gives a room instructions, with a character count, and a working folder", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click((await screen.findAllByRole("button", { name: "New room" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "backend");
    const instructions = within(dialog).getByLabelText(
      "Instructions for agents (optional)",
    ) as HTMLTextAreaElement;
    expect(within(dialog).getByText("0 / 32,000")).toBeTruthy();
    expect(instructions.maxLength).toBe(32_000);
    await user.type(instructions, "Run the tests first.");
    expect(within(dialog).getByText("20 / 32,000")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Working folder (optional)"), "~/Code/api");
    await user.click(within(dialog).getByRole("button", { name: "Create room" }));
    await screen.findByLabelText("Message #backend");

    // The header says the room has both, and opens them for editing.
    const setup = screen.getByRole("button", { name: "Room instructions and folder" });
    expect(within(setup).getByText("Instructions")).toBeTruthy();
    expect(within(setup).getByText("api")).toBeTruthy();
    await user.click(setup);
    const edit = await screen.findByRole("dialog", { name: "Edit room" });
    const folder = within(edit).getByLabelText("Working folder (optional)") as HTMLInputElement;
    expect(folder.value).toBe("~/Code/api");
    await user.clear(within(edit).getByLabelText("Instructions for agents (optional)"));
    await user.clear(folder);
    await user.click(within(edit).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Room instructions and folder" })).toBeNull(),
    );
  });

  it("creates a room, posts a message and deletes the room", async () => {
    const user = userEvent.setup();
    render(<App />);
    const composer = await createRoom(user, "release-planning");

    expect(screen.getByRole("heading", { name: "release-planning", level: 1 })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Workspace" });
    expect(within(nav).getByRole("button", { name: "release-planning" }).getAttribute("aria-current")).toBe(
      "page",
    );

    await user.type(composer, "Ship Goni v0.1{Enter}");
    expect(await screen.findByText("Ship Goni v0.1")).toBeTruthy();
    expect(composer.value).toBe("");

    await user.click(screen.getByRole("button", { name: "Room options" }));
    await user.click(await screen.findByRole("menuitem", { name: /Delete room/ }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete room" }));
    expect(await screen.findByText("Create your first room")).toBeTruthy();
  });

  it("keeps Shift+Enter as a new line", async () => {
    const user = userEvent.setup();
    render(<App />);
    const composer = await createRoom(user, "general");
    await user.type(composer, "line one{Shift>}{Enter}{/Shift}line two");
    expect(composer.value).toBe("line one\nline two");
  });

  it("does not ask the backend to create a blank room", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click((await screen.findAllByRole("button", { name: "New room" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Create room" }).hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(useApp.getState().rooms).toHaveLength(0));
  });
});

describe("agents in rooms", () => {
  it("suggests agents after @ and inserts the chosen one", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "reviewer")] });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().agents).toHaveLength(2));
    const composer = await createRoom(user, "general", ["reviewer"]);

    // Only the room's agents are offered.
    await user.type(composer, "hey @");
    const all = within(await screen.findByRole("listbox", { name: "Agents" })).getAllByRole("option");
    expect(all.map((o) => o.textContent)).toEqual([
      "@allThe agent in this room",
      "@reviewerClaudeClaude Max — work",
    ]);
    await user.type(composer, "cl");
    expect(screen.queryByRole("listbox", { name: "Agents" })).toBeNull();
    await user.keyboard("{Backspace}{Backspace}");
    await user.type(composer, "re");
    const listbox = await screen.findByRole("listbox", { name: "Agents" });
    const options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(1);
    // Each suggestion says what the agent is doing and which subscription it runs on.
    const option = options[0] as HTMLElement;
    expect(option.textContent).toBe("@reviewerClaudeClaude Max — work");
    expect(within(option).getByRole("img", { name: "Idle" })).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(composer.value).toBe("hey @reviewer ");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("streams an agent reply, shows its permission card and answers it", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    const roomId = useApp.getState().selectedRoomId as string;

    const reply: Message = {
      id: "id-9000",
      roomId,
      author: { kind: "agent", id: "a1" },
      body: "",
      createdAt: Date.now(),
      status: "streaming",
      steps: [],
      error: null,
      hops: 0,
      errorAction: null,
      threadId: null,
      replyCount: 0,
      lastReplyAt: null,
      attachments: [],
      scheduleId: null,
      scheduleTitle: null,
      pinnedAt: null,
      effort: null,
      artifacts: [],
      todos: [],
    };
    await act(() => emit("message-changed", reply));
    expect(await screen.findByText("Thinking…")).toBeTruthy();
    expect(screen.getByText("@claude")).toBeTruthy();

    await act(() =>
      emit("message-changed", {
        ...reply,
        body: "Running the tests",
        steps: [{ id: "t1", title: "npm test", kind: "execute", status: "inProgress" }],
      }),
    );
    expect(await screen.findByText("Running the tests")).toBeTruthy();
    expect(screen.getByText("npm test")).toBeTruthy();

    const request: PermissionRequest = {
      id: "p1",
      messageId: reply.id,
      roomId,
      agentId: null,
      threadId: null,
      title: "Run `npm test`",
      details: [],
      options: [
        { id: "no", name: "Reject", kind: "reject_once" },
        { id: "yes", name: "Allow", kind: "allow_once" },
      ],
    };
    await act(() => emit("permission-requested", request));
    const card = await screen.findByRole("region", { name: "Permission request" });
    const buttons = within(card)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(buttons).toEqual(["Allow", "Reject"]);
    await user.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Permission request" })).toBeNull());
    expect(db.calls.find((c) => c.cmd === "respond_permission")?.args).toEqual({
      permissionId: "p1",
      optionId: "yes",
    });

    await act(() =>
      emit("message-changed", {
        ...reply,
        body: "All 12 tests pass.",
        status: "complete",
        steps: [{ id: "t1", title: "npm test", kind: "execute", status: "completed" }],
      }),
    );
    expect(await screen.findByText("All 12 tests pass.")).toBeTruthy();
    expect(screen.queryByText("Writing…")).toBeNull();
    expect(screen.getByRole("button", { name: /1 step/ })).toBeTruthy();
  });

  it("shows why an agent failed", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    const roomId = useApp.getState().selectedRoomId as string;
    await act(() =>
      emit("message-changed", {
        id: "id-9001",
        roomId,
        author: { kind: "agent", id: "a1" },
        body: "",
        createdAt: Date.now(),
        status: "failed",
        steps: [],
        error: "Authentication required. Open Accounts and sign in to this agent's account.",
        hops: 0,
        errorAction: "signIn",
        threadId: null,
        replyCount: 0,
        lastReplyAt: null,
        attachments: [],
        scheduleId: null,
        scheduleTitle: null,
        pinnedAt: null,
        effort: null,
        artifacts: [],
        todos: [],
      } satisfies Message),
    );
    const card = await screen.findByRole("region", { name: "Reply failed" });
    expect(within(card).getByText("This agent's account is signed out")).toBeTruthy();
    expect(within(card).getByText(/Open Accounts and sign in/)).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Open Accounts" }));
    expect(useApp.getState().view).toBe("accounts");
  });
});

describe("error cards and usage limits", () => {
  const spare: Account = { ...account, id: "acc-2", label: "Claude Pro — spare" };
  const failed = (roomId: string, extra: Partial<Message> = {}): Message => ({
    id: "id-9001",
    roomId,
    author: { kind: "agent", id: "a1" },
    body: "",
    createdAt: Date.now(),
    status: "failed",
    steps: [],
    error: "Claude AI usage limit reached. This account has hit its usage limit.",
    hops: 0,
    errorAction: "usageLimit",
    threadId: null,
    replyCount: 0,
    lastReplyAt: null,
    attachments: [],
    scheduleId: null,
    scheduleTitle: null,
    pinnedAt: null,
    effort: null,
    artifacts: [],
    todos: [],
    ...extra,
  });

  it("tries a failed reply again", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    const roomId = useApp.getState().selectedRoomId as string;
    await act(() =>
      emit("message-changed", failed(roomId, { error: "the agent process exited", errorAction: "retry" })),
    );
    const card = await screen.findByRole("region", { name: "Reply failed" });
    expect(within(card).getByText("The reply failed")).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Try again" }));
    expect(db.calls.find((c) => c.cmd === "retry_message")?.args).toEqual({ id: "id-9001" });
    await act(() => emit("message-deleted", { id: "id-9001", roomId }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Reply failed" })).toBeNull());
  });

  it("offers a fallback account when an account hits its usage limit", async () => {
    const db = mockBackend({
      accounts: [account, spare],
      agents: [agent("a1", "claude")],
      limited: [account.id],
    });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    const roomId = useApp.getState().selectedRoomId as string;
    await act(() => emit("message-changed", failed(roomId)));
    const card = await screen.findByRole("region", { name: "Reply failed" });
    expect(await within(card).findByText(/At its usage limit\./)).toBeTruthy();

    await user.click(within(card).getByRole("button", { name: "Choose a fallback account" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit @claude" });
    await user.selectOptions(
      within(dialog).getByLabelText("When this account hits its usage limit"),
      "Switch to Claude Pro — spare",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(db.agents[0]?.fallbackAccountId).toBe("acc-2"));
  });

  it("shows limited accounts on the Accounts page", async () => {
    mockBackend({ accounts: [account], limited: [account.id] });
    render(<App />);
    useApp.setState({ view: "accounts" });
    expect((await screen.findAllByText(/At its usage limit/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Sign out/ })).toBeTruthy();
  });
});

describe("threads", () => {
  it("replies in a thread beside the room, and agents answer there", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    const input = await createRoom(user, "general");
    await user.type(input, "Plan the launch{Enter}");
    const root = (await screen.findByText("Plan the launch")).closest("article") as HTMLElement;
    await user.click(within(root).getByRole("button", { name: "Reply in thread" }));

    const panel = await screen.findByRole("complementary", { name: "Thread" });
    expect(await within(panel).findByText("No replies yet")).toBeTruthy();
    await user.type(within(panel).getByLabelText("Reply in thread"), "@claude draft the email{Enter}");
    const rootId = db.messages[0]?.id as string;
    expect(db.calls.find((c) => c.cmd === "post_message" && c.args.threadId)?.args).toEqual({
      roomId: db.messages[0]?.roomId,
      body: "@claude draft the email",
      threadId: rootId,
      attachmentIds: [],
      effort: null,
    });
    expect(await within(panel).findByText(/draft the email/)).toBeTruthy();
    // The room shows the count, not the reply.
    expect(await within(root).findByRole("button", { name: /1 reply/ })).toBeTruthy();
    expect(within(screen.getByTestId("message-list")).queryByText(/draft the email/)).toBeNull();

    // An agent's reply in the thread streams into the panel.
    await act(() =>
      emit("message-changed", {
        id: "id-9100",
        roomId: db.messages[0]?.roomId as string,
        author: { kind: "agent", id: "a1" },
        body: "Here is a draft.",
        createdAt: Date.now(),
        status: "complete",
        steps: [],
        error: null,
        hops: 0,
        errorAction: null,
        threadId: rootId,
        replyCount: 0,
        lastReplyAt: null,
        attachments: [],
        scheduleId: null,
        scheduleTitle: null,
        pinnedAt: null,
        effort: null,
        artifacts: [],
        todos: [],
      } satisfies Message),
    );
    expect(await within(panel).findByText("Here is a draft.")).toBeTruthy();
    expect(await within(root).findByRole("button", { name: /2 replies/ })).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Close thread" }));
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  });

  it("resizes the thread panel by its edge and remembers the width", async () => {
    mockBackend();
    const user = userEvent.setup();
    render(<App />);
    const input = await createRoom(user, "general");
    await user.type(input, "Plan the launch{Enter}");
    const root = (await screen.findByText("Plan the launch")).closest("article") as HTMLElement;
    await user.click(within(root).getByRole("button", { name: "Reply in thread" }));
    const panel = await screen.findByRole("complementary", { name: "Thread" });
    const edge = within(panel).getByRole("separator", { name: "Resize thread" });
    expect(edge.getAttribute("aria-valuenow")).toBe("400");
    expect(panel.style.width).toContain("400px");

    edge.focus();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(edge.getAttribute("aria-valuenow")).toBe("480");
    expect(panel.style.width).toContain("480px");
    expect(localStorage.getItem("goni.threadPanelWidth")).toBe("480");
    // Never narrower than the minimum.
    for (let i = 0; i < 10; i++) await user.keyboard("{ArrowRight}");
    expect(edge.getAttribute("aria-valuenow")).toBe("320");
  });
});

describe("multi-threaded agents", () => {
  const dm = (agentId: string, name: string): Room => ({
    id: "dm1",
    name,
    topic: "",
    createdAt: 1,
    lastActivityAt: 1,
    dmAgentId: agentId,
    agentIds: [],
    archivedAt: null,
    instructions: "",
    workingDir: null,
    defaultAgentId: null,
  });
  const said = (
    id: string,
    body: string,
    threadId: string | null = null,
    by: string | null = null,
  ): Message => ({
    id,
    roomId: "dm1",
    author: by ? { kind: "agent", id: by } : { kind: "me" },
    body,
    createdAt: 1_700_000_000_000 + Number(id.slice(-2)),
    status: "complete",
    steps: [],
    error: null,
    errorAction: null,
    hops: 0,
    threadId,
    replyCount: 0,
    lastReplyAt: null,
    attachments: [],
    scheduleId: null,
    scheduleTitle: null,
    pinnedAt: null,
    artifacts: [],
    effort: null,
    todos: [],
  });
  const threaded = { ...agent("a1", "claude"), threaded: true };
  const seeded = () =>
    mockBackend({
      accounts: [account],
      agents: [threaded],
      rooms: [dm("a1", "claude")],
      messages: [
        said("id-9001", "Plan a trip"),
        said("id-9002", "Rome is lovely", "id-9001", "a1"),
        said("id-9003", "Fix the bug"),
        said("id-9004", "Fixed it", "id-9003", "a1"),
      ],
    });
  const chatList = () => screen.findByRole("navigation", { name: "Chats with @claude" });

  it("starts a chat with the first message and keeps writing in it", async () => {
    const db = mockBackend({ accounts: [account], agents: [threaded] });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Message an agent" }));
    await user.click(await screen.findByRole("menuitem", { name: "@claude" }));
    expect(await screen.findByRole("heading", { name: "New chat with @claude" })).toBeTruthy();

    await user.type(await screen.findByLabelText("Message @claude"), "Plan a trip{Enter}");
    expect(await within(await chatList()).findByRole("button", { name: "Plan a trip" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "New chat with @claude" })).toBeNull());
    expect(await screen.findByRole("article", { name: "You" })).toBeTruthy();
    // The chat fills the page: there is no thread panel.
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();

    await user.type(screen.getByLabelText("Message @claude"), "To Rome{Enter}");
    const posts = () => db.calls.filter((c) => c.cmd === "post_message");
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[0]?.args.threadId).toBeNull();
    expect(posts()[1]?.args.threadId).toBe(db.messages[0]?.id);

    await user.click(within(await chatList()).getByRole("button", { name: "New chat" }));
    expect(await screen.findByRole("heading", { name: "New chat with @claude" })).toBeTruthy();
  });

  it("shows one chat at a time, and stops only the open one", async () => {
    const db = seeded();
    const user = userEvent.setup();
    render(<App />);
    const list = await chatList();
    await user.click(await within(list).findByRole("button", { name: "Plan a trip" }));
    expect(await screen.findByText("Rome is lovely")).toBeTruthy();
    expect(screen.queryByText("Fixed it")).toBeNull();

    const run = (messageId: string, threadId: string): ActiveRun => ({
      messageId,
      agentId: "a1",
      roomId: "dm1",
      threadId,
      startedAt: 0,
      hops: 0,
    });
    // Working in the other chat: marked there, with nothing to stop here.
    await act(() => emit("runs-changed", { active: [run("id-9010", "id-9003")] }));
    expect(within(list).getByRole("img", { name: "Replying" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop this reply" })).toBeNull();
    await act(() => emit("runs-changed", { active: [run("id-9010", "id-9003"), run("id-9011", "id-9001")] }));
    await user.click(await screen.findByRole("button", { name: "Stop this reply" }));
    await waitFor(() =>
      expect(db.calls.filter((c) => c.cmd === "stop_message").map((c) => c.args.messageId)).toEqual([
        "id-9011",
      ]),
    );
    expect(db.calls.some((c) => c.cmd === "stop_room")).toBe(false);
  });

  it("renames and deletes a chat", async () => {
    const db = seeded();
    const user = userEvent.setup();
    render(<App />);
    const list = await chatList();
    await user.click(await within(list).findByRole("button", { name: "Plan a trip" }));
    await user.click(within(list).getByRole("button", { name: "Options for Plan a trip" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename chat" }));
    const title = await screen.findByLabelText("Chat title");
    await user.clear(title);
    await user.type(title, "Italy{Enter}");
    expect(await within(list).findByRole("button", { name: "Italy" })).toBeTruthy();

    await user.click(within(list).getByRole("button", { name: "Options for Italy" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete chat" }));
    await user.click(await screen.findByRole("button", { name: "Delete chat" }));
    await waitFor(() => expect(within(list).queryByRole("button", { name: "Italy" })).toBeNull());
    expect(db.messages.map((m) => m.id)).toEqual(["id-9003", "id-9004"]);
    // It was open, so a new chat takes its place.
    expect(await screen.findByRole("heading", { name: "New chat with @claude" })).toBeTruthy();
  });

  it("pins a chat to the top of the column, and unpins it", async () => {
    const db = seeded();
    const user = userEvent.setup();
    render(<App />);
    const list = await chatList();
    // The chats are on the agent's page, not in the sidebar.
    const sidebar = screen.getByRole("navigation", { name: "Workspace" });
    expect(within(sidebar).queryByRole("button", { name: "Plan a trip" })).toBeNull();

    expect(within(list).queryByText("Pinned")).toBeNull();
    await user.click(await within(list).findByRole("button", { name: "Options for Plan a trip" }));
    await user.click(await screen.findByRole("menuitem", { name: "Pin chat" }));
    const pinned = await within(list).findByRole("list", { name: "Pinned chats" });
    expect(within(pinned).getByRole("button", { name: "Plan a trip" })).toBeTruthy();
    expect(within(pinned).queryByRole("button", { name: "Fix the bug" })).toBeNull();
    expect(Object.keys(db.chatPins)).toEqual(["id-9001"]);

    await user.click(within(list).getByRole("button", { name: "Options for Plan a trip" }));
    await user.click(await screen.findByRole("menuitem", { name: "Unpin chat" }));
    await waitFor(() => expect(within(list).queryByRole("list", { name: "Pinned chats" })).toBeNull());
  });

  it("keeps a temporary chat out of the chats, and ends it when I open another", async () => {
    const db = seeded();
    const user = userEvent.setup();
    render(<App />);
    const list = await chatList();
    const box = await screen.findByLabelText("Message @claude");
    await user.type(box, "A secret");
    await user.click(screen.getByRole("button", { name: "Temporary" }));
    expect(await screen.findByRole("heading", { name: "Temporary chat with @claude" })).toBeTruthy();
    // What I had typed came along.
    expect((screen.getByLabelText("Message @claude") as HTMLTextAreaElement).value).toBe("A secret");
    await user.type(screen.getByLabelText("Message @claude"), "{Enter}");

    expect(await screen.findByRole("button", { name: "End chat" })).toBeTruthy();
    expect(await screen.findByRole("article", { name: "You" })).toBeTruthy();
    expect(db.temporary.map((m) => m.body)).toEqual(["A secret"]);
    expect(db.messages.some((m) => m.body === "A secret")).toBe(false);
    expect(within(list).queryByText("A secret")).toBeNull();
    expect(screen.queryByTitle("Delete message")).toBeNull();

    const id = db.temporary[0]?.threadId as string;
    await user.click(within(list).getByRole("button", { name: "Plan a trip" }));
    await waitFor(() => expect(db.endedTemporary).toContain(id));
    expect(screen.queryByText("A secret")).toBeNull();
    // A reply that comes in late shows nowhere.
    act(() => useApp.getState().upsertMessage({ ...(db.temporary[0] as Message), id: "late", body: "Late" }));
    expect(useApp.getState().threads[id]).toBeUndefined();
  });

  it("opens a message found elsewhere in its chat", async () => {
    seeded();
    render(<App />);
    await chatList();
    await act(() => useApp.getState().openMessage("dm1", "id-9004", "id-9003"));
    expect(await screen.findByText("Fixed it")).toBeTruthy();
    expect(screen.queryByText("Rome is lovely")).toBeNull();
    // A message that started a chat opens that chat.
    await act(() => useApp.getState().openMessage("dm1", "id-9001"));
    expect(await screen.findByText("Rome is lovely")).toBeTruthy();
  });

  it("is a tick box on the agent, off by default", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Agents" }));
    await user.click((await screen.findAllByRole("button", { name: "Edit @claude" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    const box = within(dialog).getByRole("checkbox", { name: /Multi-threaded/ }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    await user.click(box);
    expect(within(dialog).getByText(/kept as one chat, "Earlier messages"/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(db.agents[0]?.threaded).toBe(true));
  });
});

/** A microphone the test speaks into. */
class FakeRecognition implements Recognition {
  static all: FakeRecognition[] = [];
  lang = "";
  continuous = false;
  interimResults = false;
  onstart: Recognition["onstart"] = null;
  onresult: Recognition["onresult"] = null;
  onerror: Recognition["onerror"] = null;
  onend: Recognition["onend"] = null;
  state = "new";
  constructor() {
    FakeRecognition.all.push(this);
  }
  start() {
    this.state = "listening";
  }
  stop() {
    this.state = "stopped";
  }
  abort() {
    this.state = "aborted";
  }
  begin() {
    act(() => this.onstart?.());
  }
  hear(...parts: string[]) {
    act(() =>
      this.onresult?.({ results: parts.map((transcript) => ({ isFinal: false, 0: { transcript } })) }),
    );
  }
  end() {
    act(() => this.onend?.());
  }
}

describe("dictation", () => {
  beforeEach(() => {
    FakeRecognition.all = [];
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    return () => vi.unstubAllGlobals();
  });

  async function openDm() {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Message an agent" }));
    await user.click(await screen.findByRole("menuitem", { name: "@claude" }));
    const field = (await screen.findByLabelText("Message @claude")) as HTMLTextAreaElement;
    const button = screen.getByRole("button", { name: "Dictate" });
    const mic = () => FakeRecognition.all[FakeRecognition.all.length - 1] as FakeRecognition;
    return { db, user, nav, field, button, mic };
  }

  it("types what I say at the caret and keeps the last words when I stop", async () => {
    const { user, field, button, mic } = await openDm();
    await user.type(field, "Hello team");
    field.setSelectionRange(5, 5);
    await user.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    mic().hear("dear");
    mic().hear("dear old");
    expect(field.value).toBe("Hello dear old team");

    // macOS ended it by itself: it goes on listening and keeps what it heard.
    mic().end();
    expect(FakeRecognition.all).toHaveLength(2);
    mic().hear("and new");
    expect(field.value).toBe("Hello dear old and new team");

    await user.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    mic().hear("and newest");
    mic().end();
    expect(field.value).toBe("Hello dear old and newest team");
    expect(FakeRecognition.all).toHaveLength(2);
  });

  it("stops when I type, send or leave, and drops words that arrive late", async () => {
    const { db, user, nav, field, button, mic } = await openDm();
    await user.click(button);
    mic().hear("First");
    await user.type(field, "!");
    expect(mic().state).toBe("aborted");
    mic().hear("First late");
    expect(field.value).toBe("First!");

    await user.click(button);
    mic().hear("Second");
    await user.type(field, "{Enter}");
    expect(mic().state).toBe("aborted");
    mic().hear("Second late");
    await waitFor(() =>
      expect(db.calls.find((c) => c.cmd === "post_message")?.args.body).toBe("First! Second"),
    );
    await waitFor(() => expect(field.value).toBe(""));

    await user.click(button);
    expect(mic().state).toBe("listening");
    await user.click(within(nav).getByRole("button", { name: "Memory" }));
    expect(mic().state).toBe("aborted");
  });

  it("shows a wave as words arrive, without opening the microphone itself", async () => {
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    const { user, button, mic } = await openDm();
    const wave = () => screen.queryByRole("img", { name: "Listening" });
    const last = () => (wave()?.lastElementChild as HTMLElement | null | undefined)?.style.height;

    // Not before macOS listens: it may still be asking for permission.
    await user.click(button);
    expect(wave()).toBeNull();
    mic().begin();
    expect(last()).toBe("2px");
    mic().hear("a");
    await waitFor(() => expect(last()).not.toBe("2px"));
    await waitFor(() => expect(last()).toBe("2px"));

    await user.click(button);
    expect(wave()).toBeNull();
    expect(mic().state).toBe("stopped");
    expect(getUserMedia).not.toHaveBeenCalled();
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it("says how to allow the microphone, and listens in the language from Settings", async () => {
    const { user, nav, button, mic } = await openDm();
    await user.click(button);
    expect(mic().lang).toBe("en-US");
    act(() => mic().onerror?.({ error: "not-allowed" }));
    mic().end();
    expect(await screen.findByText(/allow Goni under Microphone/)).toBeTruthy();
    expect(button.getAttribute("aria-pressed")).toBe("false");

    act(() => useApp.setState({ view: "settings" }));
    await user.selectOptions(await screen.findByLabelText("Dictation language"), "ru-RU");
    await user.click(within(nav).getByRole("button", { name: "@claude" }));
    await user.click(await screen.findByRole("button", { name: "Dictate" }));
    expect(mic().lang).toBe("ru-RU");
  });

  it("starts in the Mac's language when it can, else in English", () => {
    const none = { getItem: () => null };
    expect(dictationLanguage(none, "de-DE")).toBe("de-DE");
    expect(dictationLanguage(none, "fr-LU")).toBe("fr-FR");
    expect(dictationLanguage(none, "ka-GE")).toBe("en-US");
    expect(insertSpoken("", "Hi", "").text).toBe("Hi");
    expect(insertSpoken("Yes", "sure", ", go").text).toBe("Yes sure, go");
  });
});

describe("direct messages", () => {
  it("has a temporary chat beside the one conversation, kept while I visit a page", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Message an agent" }));
    await user.click(await screen.findByRole("menuitem", { name: "@claude" }));
    await user.type(await screen.findByLabelText("Message @claude"), "Draft");
    const toggle = () => screen.getByRole("button", { name: "Temporary" });
    const text = () => (screen.getByLabelText("Message @claude") as HTMLTextAreaElement).value;

    // On and off again before sending: back in the conversation with my draft, and nothing to end.
    await user.click(toggle());
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    await user.click(toggle());
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(text()).toBe("Draft");
    expect(db.endedTemporary.filter((id) => id !== null)).toEqual([]);

    await user.click(toggle());
    await user.type(screen.getByLabelText("Message @claude"), "{Enter}");
    await screen.findByRole("button", { name: "End chat" });
    expect(toggle().hasAttribute("disabled")).toBe(true);
    await user.click(within(nav).getByRole("button", { name: "Memory" }));
    await user.click(within(nav).getByRole("button", { name: "@claude" }));
    await user.click(await screen.findByRole("button", { name: "End chat" }));
    expect(db.endedTemporary.filter((id) => id !== null)).toHaveLength(1);
    expect(screen.queryByText("Draft")).toBeNull();
    expect(db.messages).toEqual([]);
  });

  it("asks the agent for an effort, kept for the DM until changed", async () => {
    const db = mockBackend({ accounts: [account], agents: [{ ...agent("a1", "claude"), effort: "high" }] });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Message an agent" }));
    await user.click(await screen.findByRole("menuitem", { name: "@claude" }));
    const composer = await screen.findByLabelText("Message @claude");

    // The agent's own effort is the default; the account's levels follow.
    const effort = (await screen.findByLabelText("Effort")) as HTMLSelectElement;
    expect([...effort.options].map((o) => o.textContent)).toEqual([
      "Default (High)",
      "Low",
      "Medium",
      "High",
      "Extra high",
      "Max",
    ]);
    await user.selectOptions(effort, "max");
    await user.type(composer, "Prove it{Enter}");
    const posts = () => db.calls.filter((c) => c.cmd === "post_message");
    await waitFor(() => expect(posts()[0]?.args.effort).toBe("max"));
    expect(await screen.findByText("Max effort")).toBeTruthy();

    // Still Max for the next message, until I pick the default again.
    await user.type(composer, "And this{Enter}");
    await waitFor(() => expect(posts()[1]?.args.effort).toBe("max"));
    await user.selectOptions(effort, "");
    await user.type(composer, "Thanks{Enter}");
    await waitFor(() => expect(posts()[2]?.args.effort).toBeNull());
  });

  it("opens a private conversation with an agent that needs no mention", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "gpt")] });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Message an agent" }));
    await user.click(await screen.findByRole("menuitem", { name: "@claude" }));

    const composer = (await screen.findByLabelText("Message @claude")) as HTMLTextAreaElement;
    expect(screen.getByText(/Your private conversation with @claude/)).toBeTruthy();
    expect(within(nav).getByRole("button", { name: /^@claude/ })).toBeTruthy();
    // A DM is not listed with the rooms.
    expect(within(nav).queryByText("No rooms yet")).toBeTruthy();

    await user.type(composer, "@g");
    expect(screen.queryByRole("listbox", { name: "Agents" })).toBeNull();
    await user.clear(composer);
    await user.type(composer, "What changed today?{Enter}");
    const dm = db.rooms.find((r) => r.dmAgentId === "a1");
    expect(db.calls.find((c) => c.cmd === "post_message")?.args).toEqual({
      roomId: dm?.id,
      body: "What changed today?",
      threadId: null,
      attachmentIds: [],
      effort: null,
    });

    // Opening it again goes to the same conversation, also from the Agents page.
    useApp.setState({ view: "agents" });
    await user.click(await screen.findByRole("button", { name: "Message @claude" }));
    expect(await screen.findByLabelText("Message @claude")).toBeTruthy();
    expect(db.rooms.filter((r) => r.dmAgentId === "a1")).toHaveLength(1);
  });
});

describe("search and the command palette", () => {
  const room = (id: string, name: string): Room => ({
    id,
    name,
    topic: "",
    createdAt: 1,
    lastActivityAt: 1,
    dmAgentId: null,
    agentIds: [],
    archivedAt: null,
    instructions: "",
    workingDir: null,
    defaultAgentId: null,
  });
  const old = (n: number, roomId: string, body: string): Message => ({
    id: `m-${String(n).padStart(4, "0")}`,
    roomId,
    author: { kind: "me" },
    body,
    createdAt: 1_700_000_000_000 + n,
    status: "complete",
    steps: [],
    error: null,
    hops: 0,
    errorAction: null,
    threadId: null,
    replyCount: 0,
    lastReplyAt: null,
    attachments: [],
    scheduleId: null,
    scheduleTitle: null,
    pinnedAt: null,
    effort: null,
    artifacts: [],
    todos: [],
  });

  async function openPalette(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("button", { name: /Search/ }));
    return screen.findByRole("combobox", { name: /Search messages/ });
  }

  it("lists only agents after @ and only rooms after #, by name", async () => {
    const db = mockBackend({
      accounts: [account],
      agents: [
        agent("a1", "vault-keeper"),
        agent("a2", "claude"),
        { ...agent("a3", "gpt"), instructions: "vault" },
      ],
      rooms: [room("r1", "vault-ops"), room("r2", "general"), { ...room("r3", "random"), topic: "vault" }],
    });
    const user = userEvent.setup();
    render(<App />);
    const input = await openPalette(user);
    const options = () => screen.getAllByRole("option").map((o) => o.textContent);

    await user.type(input, "@vault");
    expect(options()).toEqual(["Message @vault-keeper", "Edit @vault-keeper"]);
    await user.clear(input);
    await user.type(input, "@");
    expect(options()).toHaveLength(6);
    await user.clear(input);
    await user.type(input, "#vault");
    expect(options()).toEqual(["vault-ops"]);
    await user.clear(input);
    await user.type(input, "#nothing");
    expect(screen.getByText("No room matches “#nothing”.")).toBeTruthy();
    // Neither looks through messages.
    expect(db.calls.some((c) => c.cmd === "search_messages")).toBe(false);

    await user.clear(input);
    await user.type(input, "#vault{Enter}");
    await waitFor(() => expect(useApp.getState().selectedRoomId).toBe("r1"));
  });

  it("finds an old message in another room and jumps to it", async () => {
    const messages = [old(1, "r2", "We deploy on Fridays")];
    for (let n = 2; n <= 130; n++) messages.push(old(n, "r2", `filler ${n}`));
    const db = mockBackend({ rooms: [room("r1", "general"), room("r2", "ops")], messages });
    const user = userEvent.setup();
    render(<App />);
    const input = await openPalette(user);
    await user.type(input, "deploy");
    const option = await screen.findByRole("option", { name: /deploy on Fridays/ });
    expect(within(option).getByText("deploy").tagName).toBe("MARK");
    expect(within(option).getByText(/#ops · You/)).toBeTruthy();
    await user.keyboard("{Enter}");

    await waitFor(() => expect(useApp.getState().selectedRoomId).toBe("r2"));
    // Older pages load until the message is there, then the list scrolls to it.
    await waitFor(() => expect(useApp.getState().messages.r2?.some((m) => m.id === "m-0001")).toBe(true));
    expect(db.calls.filter((c) => c.cmd === "list_messages" && c.args.before).length).toBeGreaterThan(0);
    await waitFor(() => expect(useApp.getState().focus).toBeNull());
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("runs actions and jumps to rooms from the keyboard", async () => {
    mockBackend({ rooms: [room("r1", "general"), room("r2", "design")], accounts: [account] });
    const user = userEvent.setup();
    render(<App />);
    let input = await openPalette(user);
    await user.type(input, "desi");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(useApp.getState().selectedRoomId).toBe("r2"));

    input = await openPalette(user);
    await user.type(input, "new agent");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "New agent" })).toBeTruthy();
  });

  it("opens with the keyboard shortcut and says when nothing matches", async () => {
    mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /Search/ });
    await user.keyboard("{Control>}k{/Control}");
    const input = await screen.findByRole("combobox");
    await user.type(input, "zzzz");
    expect(await screen.findByText("Nothing matches “zzzz”.")).toBeTruthy();
  });
});

describe("accounts", () => {
  it("adds an account and starts signing in", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Accounts" }));
    await user.click((await screen.findAllByRole("button", { name: "Add account" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Claude Max — personal");
    await user.click(within(dialog).getByRole("button", { name: "Add and sign in" }));

    expect(await screen.findByText("Claude Max — personal")).toBeTruthy();
    await waitFor(() => expect(db.calls.some((c) => c.cmd === "start_login")).toBe(true));
    expect(await screen.findByText(/Finish signing in in your browser/)).toBeTruthy();
    expect(db.calls.find((c) => c.cmd === "create_account")?.args.provider).toBe("claude");
  });

  it("adds a ChatGPT account", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Accounts" }));
    await user.click((await screen.findAllByRole("button", { name: "Add account" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: /ChatGPT/ }));
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("ChatGPT");
    expect(within(dialog).getByText("Use this Mac's existing Codex login")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Add and sign in" }));

    await waitFor(() => expect(db.calls.some((c) => c.cmd === "start_login")).toBe(true));
    expect(db.calls.find((c) => c.cmd === "create_account")?.args).toMatchObject({
      provider: "codex",
      label: "ChatGPT",
      shared: false,
    });
    expect(await screen.findByText(/Choose the ChatGPT account this sign-in is for/)).toBeTruthy();
  });

  it("asks to install the ChatGPT adapter before adding a ChatGPT account", async () => {
    const db = mockBackend({ codexAdapter: false });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Accounts" }));
    expect(await screen.findByRole("button", { name: "Install the ChatGPT adapter" })).toBeTruthy();
    await user.click((await screen.findAllByRole("button", { name: "Add account" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: /ChatGPT/ }));
    expect(within(dialog).getByText("ChatGPT accounts need the ChatGPT adapter first.")).toBeTruthy();
    expect(
      (within(dialog).getByRole("button", { name: "Add and sign in" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(db.calls.some((c) => c.cmd === "create_account")).toBe(false);
  });
});

describe("grok accounts", () => {
  it("adds a Grok account with its own sign-in and shows the code to confirm", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Accounts" }));
    await user.click((await screen.findAllByRole("button", { name: "Add account" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: /Grok/ }));
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("Grok");
    expect(within(dialog).getByText("SuperGrok or X Premium+")).toBeTruthy();
    // Goni writes a Grok account's settings, so it never shares this Mac's own Grok login.
    expect(within(dialog).queryByText(/Use this Mac's existing/)).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Add and sign in" }));

    await waitFor(() => expect(db.calls.some((c) => c.cmd === "start_login")).toBe(true));
    expect(db.calls.find((c) => c.cmd === "create_account")?.args).toMatchObject({
      provider: "grok",
      label: "Grok",
      shared: false,
    });
    const accountId = db.accounts[0]?.id as string;
    for (const line of [
      "To sign in, open this URL in your browser:",
      "  https://accounts.x.ai/oauth2/device?user_code=4M3T-DCC5",
      "Confirm this code in your browser:",
      "  4M3T-DCC5",
      "Waiting for authorization...",
    ]) {
      await act(() => emit("login-progress", { accountId, line, finished: false }));
    }
    expect(await screen.findByText("4M3T-DCC5")).toBeTruthy();
    expect(screen.getByText(/check it shows this code/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open sign-in page" })).toBeTruthy();
    // The code is confirmed in the browser, not pasted here.
    expect(screen.queryByLabelText("Sign-in code")).toBeNull();
  });

  it("asks to install the Grok adapter before adding a Grok account", async () => {
    const db = mockBackend({ grokAdapter: false });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Accounts" }));
    // Optional, like Gemini: not listed until there is a Grok account.
    expect(screen.queryByRole("button", { name: "Install the Grok adapter" })).toBeNull();
    await user.click((await screen.findAllByRole("button", { name: "Add account" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: /Grok/ }));
    expect(within(dialog).getByText("Grok accounts need the Grok adapter first.")).toBeTruthy();
    expect(
      (within(dialog).getByRole("button", { name: "Add and sign in" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(db.calls.some((c) => c.cmd === "create_account")).toBe(false);
  });
});

describe("gemini accounts", () => {
  const KEY = "AIzaSyFakeKeyForTests-0123456789abcdef";

  it("adds a Gemini account with an API key and never shows the key again", async () => {
    const db = mockBackend({ geminiAdapter: false });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Accounts" }));
    // No Gemini account yet: its adapter isn't listed as missing.
    await screen.findByText("Your accounts");
    expect(screen.queryByRole("button", { name: "Install the Gemini adapter" })).toBeNull();

    await user.click((await screen.findAllByRole("button", { name: "Add account" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: /Gemini/ }));
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("Gemini");
    // An API key, not a browser sign-in or this Mac's login.
    expect(within(dialog).queryByText(/existing/)).toBeNull();
    expect(within(dialog).getByText(/Install it now or later/)).toBeTruthy();
    const keyField = within(dialog).getByLabelText("Gemini API key") as HTMLInputElement;
    expect(keyField.type).toBe("password");
    const add = within(dialog).getByRole("button", { name: "Add account" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await user.type(keyField, KEY);
    await user.click(add);

    await waitFor(() => expect(db.calls.some((c) => c.cmd === "set_api_key")).toBe(true));
    expect(db.calls.find((c) => c.cmd === "create_account")?.args).toMatchObject({
      provider: "gemini",
      shared: false,
    });
    expect(db.calls.find((c) => c.cmd === "set_api_key")?.args.key).toBe(KEY);
    expect(db.calls.some((c) => c.cmd === "start_login")).toBe(false);
    const card = (await screen.findByText("API key saved · paid per reply")).closest(
      "article",
    ) as HTMLElement;
    expect(card.textContent).not.toContain(KEY);
    expect(within(card).getByRole("button", { name: "Replace key" })).toBeTruthy();
    // Now there is a Gemini account, its adapter shows up to install.
    expect(await screen.findByRole("button", { name: "Install the Gemini adapter" })).toBeTruthy();
  });

  it("adds, replaces and removes a key on the account", async () => {
    const gemini: Account = { ...account, id: "acc-g", provider: "gemini", label: "Gemini" };
    const db = mockBackend({ accounts: [gemini] });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Accounts" }));
    const card = (await screen.findByText(/No API key yet/)).closest("article") as HTMLElement;

    await user.click(within(card).getByRole("button", { name: "Add API key" }));
    await user.type(within(card).getByLabelText("Gemini API key"), "too short");
    await user.click(within(card).getByRole("button", { name: "Save key" }));
    expect((await within(card).findByRole("alert")).textContent).toContain("Paste a Gemini API key");
    await user.clear(within(card).getByLabelText("Gemini API key"));
    await user.type(within(card).getByLabelText("Gemini API key"), KEY);
    await user.click(within(card).getByRole("button", { name: "Save key" }));
    expect(await within(card).findByText(/API key saved/)).toBeTruthy();
    expect(within(card).queryByLabelText("Gemini API key")).toBeNull();

    await user.click(within(card).getByRole("button", { name: "Replace key" }));
    await user.type(within(card).getByLabelText("Gemini API key"), KEY.replace("Fake", "Next"));
    await user.click(within(card).getAllByRole("button", { name: "Replace key" }).at(-1) as HTMLElement);
    await waitFor(() => expect(db.calls.filter((c) => c.cmd === "set_api_key")).toHaveLength(3));

    await user.click(within(card).getByRole("button", { name: "Remove key" }));
    expect(await within(card).findByText(/No API key yet/)).toBeTruthy();
    expect(db.geminiKeys).toEqual([]);
  });

  it("starts a new Gemini agent on a Flash model, and Account default sticks", async () => {
    const gemini: Account = { ...account, id: "acc-g", provider: "gemini", label: "Gemini" };
    mockBackend({ accounts: [gemini], geminiKeys: ["acc-g"] });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Agents" }));
    await user.click(await screen.findByRole("button", { name: "New agent" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("gemini");
    const model = within(dialog).getByLabelText("Model") as HTMLSelectElement;
    await waitFor(() => expect(model.value).toBe("gemini-3.5-flash"));
    expect(dialog.textContent).toContain("Flash costs much less than Pro");
    await user.selectOptions(model, "");
    await new Promise((r) => setTimeout(r, 50));
    expect(model.value).toBe("");
  });

  it("picks the full Flash model before Flash Lite", () => {
    expect(flashModel(["gemini-3.1-pro", "gemini-3.5-flash-lite", "gemini-3.5-flash"])).toBe(
      "gemini-3.5-flash",
    );
    expect(flashModel(["gemini-3.5-flash-lite"])).toBe("gemini-3.5-flash-lite");
    expect(flashModel(["gemini-3.1-pro"])).toBeUndefined();
  });
});

describe("agents", () => {
  it("creates an agent with a model from its account", async () => {
    const codex: Account = { ...account, id: "acc-2", provider: "codex", label: "ChatGPT Pro" };
    const db = mockBackend({ accounts: [account, codex] });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Agents" }));
    await user.click(await screen.findByRole("button", { name: "New agent" }));
    const dialog = await screen.findByRole("dialog");

    // Claude models first; "default" is what "Account default" already means.
    const modelSelect = (await within(dialog).findByLabelText("Model")) as HTMLSelectElement;
    await waitFor(() => expect(modelSelect.disabled).toBe(false));
    expect([...modelSelect.options].map((o) => o.value)).toEqual(["", "sonnet"]);
    expect(modelSelect.options[0]?.textContent).toBe("Account default (Opus 5.5)");

    // Switching to the ChatGPT account lists its models.
    await user.selectOptions(within(dialog).getByLabelText("Account"), "acc-2");
    await waitFor(() =>
      expect([...modelSelect.options].map((o) => o.value)).toEqual(["", "gpt-5.5", "gpt-5.5-mini"]),
    );
    await user.selectOptions(modelSelect, "gpt-5.5");
    const name = within(dialog).getByLabelText("Name");
    // Effort: the account default, or a level its adapter offers.
    const effortSelect = within(dialog).getByLabelText("Effort") as HTMLSelectElement;
    expect([...effortSelect.options].map((o) => o.textContent)).toEqual([
      "Account default",
      "Low",
      "Medium",
      "High",
      "Extra high",
      "Max",
      "Ultra",
    ]);
    await user.selectOptions(effortSelect, "xhigh");
    await user.clear(name);
    await user.type(name, "gpt");
    await user.click(within(dialog).getByRole("button", { name: "Create agent" }));

    await waitFor(() => expect(db.calls.some((c) => c.cmd === "create_agent")).toBe(true));
    expect(db.calls.find((c) => c.cmd === "create_agent")?.args.agent).toMatchObject({
      name: "gpt",
      accountId: "acc-2",
      model: "gpt-5.5",
      effort: "xhigh",
    });
    expect(await screen.findByText(/ChatGPT Pro \(ChatGPT\) · gpt-5.5/)).toBeTruthy();
  });

  it("keeps an agent's effort when editing and resets it with the account", async () => {
    const codex: Account = { ...account, id: "acc-2", provider: "codex", label: "ChatGPT Pro" };
    const db = mockBackend({
      accounts: [account, codex],
      agents: [{ ...agent("a1", "claude"), effort: "max" }],
    });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Agents" }));
    await user.click(await screen.findByRole("button", { name: /Edit @claude/ }));
    const dialog = await screen.findByRole("dialog");
    const effortSelect = (await within(dialog).findByLabelText("Effort")) as HTMLSelectElement;
    await waitFor(() => expect(effortSelect.disabled).toBe(false));
    expect(effortSelect.value).toBe("max");

    // Another provider has other levels: the effort goes back to the default.
    await user.selectOptions(within(dialog).getByLabelText("Account"), "acc-2");
    await waitFor(() => expect(effortSelect.value).toBe(""));
    await user.selectOptions(within(dialog).getByLabelText("Account"), "acc-1");
    await user.selectOptions(effortSelect, "low");
    await user.click(within(dialog).getByRole("button", { name: /Save/ }));
    await waitFor(() =>
      expect(db.calls.find((c) => c.cmd === "update_agent")?.args.agent).toMatchObject({ effort: "low" }),
    );
  });
});

describe("hand-offs", () => {
  it("labels an agent's hand-off post and shows when the limit stopped it", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "gpt")] });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    const roomId = useApp.getState().selectedRoomId as string;
    const post = (id: string, body: string, hops: number, error: string | null): Message => ({
      id,
      roomId,
      author: { kind: "agent", id: "a1" },
      body,
      createdAt: Date.now(),
      status: "complete",
      steps: [],
      error,
      hops,
      errorAction: null,
      threadId: null,
      replyCount: 0,
      lastReplyAt: null,
      attachments: [],
      scheduleId: null,
      scheduleTitle: null,
      pinnedAt: null,
      effort: null,
      artifacts: [],
      todos: [],
    });
    await act(() => emit("message-changed", post("id-9100", "Plain reply", 0, null)));
    await act(() => emit("message-changed", post("id-9101", "@gpt please review", 1, null)));
    await act(() =>
      emit(
        "message-changed",
        post(
          "id-9102",
          "@gpt once more",
          7,
          "Stopped after 6 hand-offs in a row. Mention an agent yourself to continue.",
        ),
      ),
    );

    expect(await screen.findByText("Hand-off 1")).toBeTruthy();
    expect(screen.getByText("Hand-off 7")).toBeTruthy();
    expect(screen.getByText(/Stopped after 6 hand-offs/)).toBeTruthy();
    // Each post gets its own header even right after the same agent's reply.
    expect(screen.getAllByText("@claude", { selector: "span" })).toHaveLength(3);
  });

  it("changes the hand-off limit in Settings", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    useApp.setState({ view: "settings" });
    const input = (await screen.findByLabelText("Hand-offs between agents")) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe("6"));

    await user.clear(input);
    await user.type(input, "99{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain("0 to 50");
    expect(db.calls.some((c) => c.cmd === "save_settings")).toBe(false);

    await user.clear(input);
    await user.type(input, "3{Enter}");
    await waitFor(() => expect(db.maxHandoffs).toBe(3));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("shared memory", () => {
  async function openMemory() {
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await userEvent.setup().click(within(nav).getByRole("button", { name: /Memory/ }));
  }

  it("adds a memory and pins it", async () => {
    const db = mockBackend({ agents: [], accounts: [] });
    const user = userEvent.setup();
    render(<App />);
    await openMemory();
    await user.click((await screen.findAllByRole("button", { name: "Add memory" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog", { name: "Add memory" });
    await user.type(within(dialog).getByLabelText("Memory"), "I prefer TypeScript strict mode.");
    await user.type(within(dialog).getByLabelText("Tags (optional)"), "coding, #TS");
    await user.click(within(dialog).getByRole("button", { name: "Add memory" }));

    expect(await screen.findByText("I prefer TypeScript strict mode.")).toBeTruthy();
    expect(db.calls.find((c) => c.cmd === "create_memory")?.args).toEqual({
      text: "I prefer TypeScript strict mode.",
      scope: { kind: "global" },
      tags: ["coding", "TS"],
    });
    await user.click(screen.getByRole("button", { name: "Pin" }));
    await waitFor(() => expect(db.memories[0]?.pinned).toBe(true));
  });

  it("shows agents' suggestions with a badge, and approves or rejects them", async () => {
    const db = mockBackend({
      accounts: [account],
      agents: [agent("a1", "claude")],
      memories: [
        memory("m1", "Uses VS Code"),
        memory("s1", "Lives in Tbilisi", { status: "suggested", sourceAgentId: "a1" }),
        memory("s2", "Uses Zed", {
          status: "suggested",
          action: "update",
          targetId: "m1",
          sourceAgentId: "a1",
        }),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    expect(await within(nav).findByTitle("2 suggestion(s) to review")).toBeTruthy();

    await openMemory();
    await user.click(await screen.findByRole("tab", { name: /Suggestions/ }));
    expect(await screen.findByText("Lives in Tbilisi")).toBeTruthy();
    expect(screen.getAllByText("from @claude")).toHaveLength(2);
    // An update shows what it replaces.
    expect(screen.getByText("Change")).toBeTruthy();
    expect(screen.getByText("Uses VS Code").className).toContain("line-through");

    const row = screen.getByText("Lives in Tbilisi").closest("li") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: /Approve/ }));
    await waitFor(() => expect(db.memories.find((m) => m.id === "s1")?.status).toBe("approved"));
    await user.click(await screen.findByRole("button", { name: "Reject suggestion" }));
    await waitFor(() => expect(db.memories.some((m) => m.id === "s2")).toBe(false));
    await waitFor(() => expect(within(nav).queryByTitle(/suggestion/)).toBeNull());
  });

  it("imports pasted memories after review", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await openMemory();
    await user.click(await screen.findByRole("button", { name: "Import from ChatGPT or Claude" }));
    const dialog = await screen.findByRole("dialog", { name: "Import memories" });
    await user.type(
      within(dialog).getByLabelText("Memories to import"),
      "- Likes tea{Enter}- Secret plan{Enter}- Uses a Mac",
    );
    await user.click(within(dialog).getByRole("button", { name: "Next" }));
    await user.click(await within(dialog).findByRole("checkbox", { name: "Secret plan" }));
    await user.click(within(dialog).getByRole("button", { name: "Import 2 memories" }));

    expect(await screen.findByText("Imported 2 memories.")).toBeTruthy();
    expect(db.calls.find((c) => c.cmd === "import_memories")?.args).toEqual({
      items: [
        { text: "Likes tea", tags: [] },
        { text: "Uses a Mac", tags: [] },
      ],
    });
    expect(screen.getByText("Likes tea")).toBeTruthy();
  });

  it("exports to Downloads and searches", async () => {
    mockBackend({ memories: [memory("m1", "Uses pnpm"), memory("m2", "Drinks tea")] });
    const user = userEvent.setup();
    render(<App />);
    await openMemory();
    await user.click(await screen.findByRole("button", { name: /Export/ }));
    await user.click(await screen.findByRole("menuitem", { name: "As Markdown" }));
    expect((await screen.findByRole("status")).textContent).toBe(
      "Saved to /Users/me/Downloads/goni-memory-2026-12-09.md",
    );

    await user.type(screen.getByLabelText("Search memory"), "pnpm");
    await waitFor(() => expect(screen.queryByText("Drinks tea")).toBeNull());
    expect(screen.getByText("Uses pnpm")).toBeTruthy();
  });

  it("turns on auto-approve in Settings", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    useApp.setState({ view: "settings" });
    const box = (await screen.findByRole("checkbox", { name: /without asking me/ })) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    await user.click(box);
    await waitFor(() => expect(db.autoApprove).toBe(true));
    expect(db.maxHandoffs).toBe(6);
  });
});

describe("my avatar", () => {
  it("uploads a photo in Settings, shows it on my messages and removes it", async () => {
    const db = mockBackend();
    const user = userEvent.setup({ applyAccept: false });
    const { container } = render(<App />);
    useApp.setState({ view: "settings" });
    await user.click(await screen.findByRole("button", { name: "Upload photo" }));
    await user.upload(
      screen.getByLabelText("Avatar image"),
      new File(["x"], "me.png", { type: "image/png" }),
    );
    await waitFor(() => expect(db.myAvatar).toBe(TINY_PNG));
    expect(container.querySelector(`img[src="${TINY_PNG}"]`)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Change photo" })).toBeDefined();

    // A type Goni can't use is refused with a reason, and the photo stays.
    await user.upload(
      screen.getByLabelText("Avatar image"),
      new File(["<svg/>"], "x.svg", { type: "image/svg+xml" }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(/PNG, JPEG, WebP or GIF/);
    expect(db.myAvatar).toBe(TINY_PNG);

    await user.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(db.myAvatar).toBeNull());
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("button", { name: "Upload photo" })).toBeDefined();
  });

  it("is loaded at start and shown next to my messages", async () => {
    const db = mockBackend();
    db.myAvatar = TINY_PNG;
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    await user.type(screen.getByRole("textbox", { name: /message/i }), "hello{Enter}");
    const mine = await screen.findByRole("article", { name: "You" });
    expect(mine.querySelector(`img[src="${TINY_PNG}"]`)).not.toBeNull();
  });
});

describe("mission control", () => {
  const roomFor = (id: string, name: string): Room => ({
    id,
    name,
    topic: "",
    createdAt: 1,
    lastActivityAt: 1,
    dmAgentId: null,
    agentIds: ["a1", "a2"],
    archivedAt: null,
    instructions: "",
    workingDir: null,
    defaultAgentId: null,
  });
  const reply = (id: string, roomId: string, agentId: string, extra: Partial<Message> = {}): Message => ({
    id,
    roomId,
    author: { kind: "agent", id: agentId },
    body: "",
    createdAt: Date.now(),
    status: "streaming",
    steps: [],
    error: null,
    hops: 0,
    errorAction: null,
    threadId: null,
    replyCount: 0,
    lastReplyAt: null,
    attachments: [],
    scheduleId: null,
    scheduleTitle: null,
    pinnedAt: null,
    effort: null,
    artifacts: [],
    todos: [],
    ...extra,
  });
  const run = (
    messageId: string,
    agentId: string,
    roomId: string,
    extra: Partial<ActiveRun> = {},
  ): ActiveRun => ({
    messageId,
    agentId,
    roomId,
    threadId: null,
    startedAt: Date.now() - 3 * 60_000,
    hops: 0,
    ...extra,
  });

  it("opens from the sidebar, the palette and ⌘⇧M, and says when nothing needs me", async () => {
    mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Mission Control" }));
    expect(await screen.findByRole("heading", { name: "Mission Control" })).toBeTruthy();
    expect(screen.getByText("Nothing needs you.")).toBeTruthy();
    expect(screen.getByText("No agent is working right now.")).toBeTruthy();

    act(() => useApp.setState({ view: "settings" }));
    fireEvent.keyDown(window, { key: "m", code: "KeyM", metaKey: true, ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole("heading", { name: "Mission Control" })).toBeTruthy();

    act(() => useApp.setState({ view: "settings" }));
    await user.click(await screen.findByRole("button", { name: /Search/ }));
    await user.type(await screen.findByRole("combobox", { name: /Search messages/ }), "mission");
    await user.click(await screen.findByRole("option", { name: /Open Mission Control/ }));
    expect(await screen.findByRole("heading", { name: "Mission Control" })).toBeTruthy();
  });

  it("lists what needs me across rooms and settles it there", async () => {
    const room = roomFor("r-dev", "dev");
    const db = mockBackend({
      rooms: [room],
      accounts: [account],
      agents: [agent("a1", "claude"), { ...agent("a2", "reviewer"), fallbackAccountId: "acc-2" }],
      limited: [account.id],
      memories: [memory("s1", "Lives in Tbilisi", { status: "suggested", sourceAgentId: "a1" })],
      failures: [
        reply("id-f1", room.id, "a1", {
          status: "failed",
          error: "the agent process exited",
          errorAction: "retry",
        }),
      ],
      schedules: [
        {
          id: "job-1",
          agentId: "a1",
          roomId: room.id,
          title: "Morning brief",
          task: "Summarise",
          when: { repeat: "daily", time: "09:00", date: null, weekday: null },
          enabled: true,
          nextRunAt: null,
          lastRunAt: Date.now(),
          lastError: "The room is archived",
          createdAt: 1,
        },
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const needs = await screen.findByRole("region", { name: "Needs you" });

    // A permission request from a running reply, answered right here.
    await act(() => emit("runs-changed", { active: [run("id-r1", "a2", room.id)] }));
    await act(() =>
      emit("permission-requested", {
        id: "p1",
        messageId: "id-r1",
        roomId: room.id,
        agentId: null,
        threadId: null,
        title: "Run `npm test`",
        details: [],
        options: [{ id: "yes", name: "Allow", kind: "allow_once" }],
      }),
    );
    const ask = await within(needs).findByRole("listitem", { name: "@reviewer asks for permission" });
    expect(ask.textContent).toContain("in #dev");
    await user.click(within(ask).getByRole("button", { name: "Allow" }));
    expect(db.calls.find((c) => c.cmd === "respond_permission")?.args).toEqual({
      permissionId: "p1",
      optionId: "yes",
    });

    // The failed reply, with Try again and Dismiss.
    const failure = await within(needs).findByRole("listitem", { name: "@claude's reply failed" });
    expect(within(failure).getByText("the agent process exited")).toBeTruthy();
    expect(within(failure).getByRole("button", { name: "Try again" })).toBeTruthy();

    // claude's account is at its limit and claude has no fallback; reviewer has one, so isn't listed.
    const limit = await within(needs).findByRole("listitem", {
      name: "Claude Max — work is at its usage limit",
    });
    expect(limit.textContent).toContain("@claude has no fallback");
    expect(within(limit).getByRole("button", { name: "Choose a fallback for @claude" })).toBeTruthy();
    expect(within(limit).queryByRole("button", { name: /@reviewer/ })).toBeNull();

    const job = within(needs).getByRole("listitem", { name: "Scheduled job Morning brief could not start" });
    expect(job.textContent).toContain("The room is archived");
    expect(await within(needs).findByRole("listitem", { name: "Memory suggestions to review" })).toBeTruthy();

    await user.click(within(failure).getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(within(needs).queryByRole("listitem", { name: "@claude's reply failed" })).toBeNull(),
    );
    expect(db.failures).toEqual([]);
    expect(db.calls.find((c) => c.cmd === "dismiss_failure")?.args).toEqual({ id: "id-f1" });

    await user.click(within(needs).getByRole("button", { name: "Review" }));
    expect(useApp.getState().view).toBe("memory");
  });

  it("shows each agent, the next jobs and every account", async () => {
    const dev = roomFor("r-dev", "dev");
    const spare: Account = { ...account, id: "acc-2", label: "Claude Pro — personal" };
    const job = (id: string, title: string, nextRunAt: number | null, enabled = true): Schedule => ({
      id,
      agentId: "a1",
      roomId: id === "j-dm" ? null : dev.id,
      title,
      task: "x",
      when: { repeat: "daily", time: "09:00", date: null, weekday: null },
      enabled,
      nextRunAt,
      lastRunAt: null,
      lastError: null,
      createdAt: 1,
    });
    const hour = 3_600_000;
    const db = mockBackend({
      rooms: [dev],
      accounts: [account, spare],
      limited: [account.id],
      agents: [agent("a1", "claude"), { ...agent("a2", "reviewer"), fallbackAccountId: "acc-2" }],
      activity: [
        { agentId: "a1", lastActiveAt: Date.now(), lastRoomId: dev.id, lastThreadId: null, repliesToday: 3 },
        { agentId: "a2", lastActiveAt: null, lastRoomId: null, lastThreadId: null, repliesToday: 0 },
      ],
      failures: [reply("id-f1", dev.id, "a1", { status: "failed", error: "boom", errorAction: "retry" })],
      schedules: [
        job("j-late", "Weekly report", Date.now() + 48 * hour),
        job("j-dm", "Inbox sweep", Date.now() + hour),
        job("j-off", "Old job", null, false),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));

    const agents = await screen.findByRole("region", { name: "Agents" });
    const claude = await within(agents).findByRole("listitem", { name: "@claude" });
    await waitFor(() => expect(claude.textContent).toContain("3 replies today"));
    expect(claude.textContent).toContain("in #dev");
    expect(within(claude).getByRole("img", { name: "Its last reply failed" })).toBeTruthy();
    const reviewer = within(agents).getByRole("listitem", { name: "@reviewer" });
    expect(reviewer.textContent).toContain("Idle · 0 replies today");
    expect(reviewer.textContent).toContain("Claude Max — work · Default model");
    expect(reviewer.textContent).toContain("Hasn't worked yet");
    expect(db.calls.find((c) => c.cmd === "agent_activity")?.args.since).toBe(
      new Date().setHours(0, 0, 0, 0),
    );

    const coming = screen.getByRole("region", { name: "Coming up" });
    const titles = within(coming)
      .getAllByRole("listitem")
      .map((li) => li.getAttribute("aria-label"));
    expect(titles).toEqual(["Inbox sweep", "Weekly report"]);
    expect(within(coming).getByRole("listitem", { name: "Inbox sweep" }).textContent).toContain(
      "@claude in its DM",
    );
    expect(coming.textContent).toContain("1 job is paused.");

    const accounts = screen.getByRole("region", { name: "Accounts" });
    const work = await within(accounts).findByRole("listitem", { name: "Claude Max — work" });
    await waitFor(() => expect(work.textContent).toContain("At its usage limit"));
    expect(work.textContent).toContain("Claude · 2 agents");
    expect(work.textContent).toContain("@reviewer answers with Claude Pro — personal");

    await user.click(within(reviewer).getByRole("button", { name: "Edit @reviewer" }));
    expect(await screen.findByRole("dialog", { name: "Edit @reviewer" })).toBeTruthy();
  });

  it("hides and shows sections, and remembers which", async () => {
    mockBackend({
      rooms: [roomFor("r-dev", "dev")],
      accounts: [account],
      agents: [agent("a1", "claude"), agent("a2", "reviewer")],
    });
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const agents = await screen.findByRole("region", { name: "Agents" });
    const toggle = within(agents).getByRole("button", { name: "Agents" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await within(agents).findByRole("listitem", { name: "@claude" });

    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(agents).queryByRole("listitem")).toBeNull();
    // The count stays; the search goes with the list.
    expect(agents.textContent).toContain("2");
    expect(within(agents).queryByRole("searchbox")).toBeNull();
    const activity = screen.getByRole("region", { name: "Recent activity" });
    await user.click(within(activity).getByRole("button", { name: "Recent activity" }));
    expect(within(activity).queryByRole("button", { name: /See all/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem("goni.missionHidden") ?? "[]")).toEqual([
      "Agents",
      "Recent activity",
    ]);

    // Still hidden after a restart, until shown again.
    unmount();
    useMissionLayout.getState().reload();
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const again = await screen.findByRole("region", { name: "Agents" });
    expect(within(again).getByRole("button", { name: "Agents" }).getAttribute("aria-expanded")).toBe("false");
    await user.click(within(again).getByRole("button", { name: "Agents" }));
    expect(await within(again).findByRole("listitem", { name: "@reviewer" })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("goni.missionHidden") ?? "[]")).toEqual(["Recent activity"]);
  });

  it("searches agents by name, account, model and status", async () => {
    const spare: Account = { ...account, id: "acc-2", label: "ChatGPT Plus", provider: "codex" };
    mockBackend({
      rooms: [roomFor("r-dev", "dev")],
      accounts: [account, spare],
      agents: [agent("a1", "claude"), agent("a2", "reviewer"), { ...agent("a3", "sol"), accountId: "acc-2" }],
    });
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const agents = await screen.findByRole("region", { name: "Agents" });
    const names = () =>
      within(agents)
        .queryAllByRole("listitem")
        .map((li) => li.getAttribute("aria-label"));
    await waitFor(() => expect(names()).toHaveLength(3));
    const search = within(agents).getByRole("searchbox", { name: "Search agents" });

    await user.type(search, "rev");
    expect(names()).toEqual(["@reviewer"]);
    await user.clear(search);
    await user.type(search, "chatgpt");
    expect(names()).toEqual(["@sol"]);
    await user.clear(search);
    await user.type(search, "idle claude max");
    expect(names()).toEqual(["@claude", "@reviewer"]);
    await user.clear(search);
    await user.type(search, "nobody");
    expect(within(agents).getByText(/No agents match "nobody"/)).toBeTruthy();
    await user.click(within(agents).getByRole("button", { name: "Clear search" }));
    expect(names()).toHaveLength(3);
    await user.type(search, "sol{Escape}");
    expect((search as HTMLInputElement).value).toBe("");
  });

  it("counts what needs me in the sidebar and keeps the count current", async () => {
    const dev = roomFor("r-dev", "dev");
    mockBackend({
      rooms: [dev],
      accounts: [account],
      agents: [agent("a1", "claude"), agent("a2", "reviewer")],
      failures: [
        reply("id-f1", dev.id, "a1", { status: "failed", error: "boom", errorAction: "retry" }),
        reply("id-f2", dev.id, "a2", { status: "failed", error: "bang", errorAction: "retry" }),
      ],
    });
    render(<App />);
    expect(await screen.findByLabelText("2 things need you")).toBeTruthy();

    await act(() => emit("runs-changed", { active: [run("id-r1", "a1", dev.id)] }));
    await act(() =>
      emit("permission-requested", {
        id: "p1",
        messageId: "id-r1",
        roomId: dev.id,
        agentId: null,
        threadId: null,
        title: "Run ls",
        details: [],
        options: [],
      }),
    );
    expect(await screen.findByLabelText("3 things need you")).toBeTruthy();
    await act(() => emit("permission-closed", { id: "p1" }));
    expect(await screen.findByLabelText("2 things need you")).toBeTruthy();

    // A deleted agent can't try again, so its failure leaves the list and the count.
    act(() => useWorkspace.setState((s) => ({ agents: s.agents.filter((a) => a.id !== "a2") })));
    expect(await screen.findByLabelText("1 thing needs you")).toBeTruthy();
    act(() => useApp.setState({ view: "mission" }));
    const needs = await screen.findByRole("region", { name: "Needs you" });
    expect(within(needs).getAllByRole("listitem")).toHaveLength(1);

    // Trying the last one again deletes it: nothing needs me, and the badge goes away.
    await act(() => emit("message-deleted", { id: "id-f1", roomId: dev.id, threadId: null }));
    expect(await within(needs).findByText("Nothing needs you.")).toBeTruthy();
    expect(screen.queryByLabelText(/needs? you$/)).toBeNull();
  });

  it("clears a usage limit by itself when it ends", async () => {
    const db = mockBackend({
      accounts: [account],
      agents: [agent("a1", "claude")],
      limited: [account.id],
      limitedUntil: Date.now() + 50,
    });
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const needs = await screen.findByRole("region", { name: "Needs you" });
    expect(
      await within(needs).findByRole("listitem", { name: "Claude Max — work is at its usage limit" }),
    ).toBeTruthy();
    db.limited = [];
    // Checked again a second after the limit's end, with no event from Rust.
    await waitFor(() => expect(within(needs).queryByRole("listitem")).toBeNull(), { timeout: 3000 });
    expect(within(needs).getByText("Nothing needs you.")).toBeTruthy();
  });

  it("opens the reply in its room or thread, tries again and shows who waits for me", async () => {
    const dev = roomFor("r-dev", "dev");
    const ops = roomFor("r-ops", "ops");
    const root: Message = {
      ...reply("id-root", ops.id, "a1", { status: "complete", body: "Deploy plan" }),
      author: { kind: "me" },
      replyCount: 1,
    };
    const failure = reply("id-f1", dev.id, "a1", { status: "failed", error: "boom", errorAction: "retry" });
    const db = mockBackend({
      rooms: [dev, ops],
      accounts: [account],
      agents: [agent("a1", "claude"), agent("a2", "reviewer")],
      messages: [failure, root, reply("id-r2", ops.id, "a2", { threadId: "id-root" })],
      failures: [failure],
    });
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));

    const live = await screen.findByRole("region", { name: "Live now" });
    // A run in a thread, waiting for my permission: Live now says so, and Open opens the thread.
    await act(() => emit("runs-changed", { active: [run("id-r2", "a2", ops.id, { threadId: "id-root" })] }));
    await act(() =>
      emit("permission-requested", {
        id: "p1",
        messageId: "id-r2",
        roomId: ops.id,
        agentId: null,
        threadId: null,
        title: "Run ls",
        details: [],
        options: [],
      }),
    );
    const row = await within(live).findByRole("listitem", { name: "@reviewer working" });
    expect(await within(row).findByText("Waiting for your permission")).toBeTruthy();
    await user.click(within(row).getByRole("button", { name: "Open @reviewer's reply" }));
    await waitFor(() => expect(useApp.getState().view).toBe("room"));
    expect(useApp.getState().selectedRoomId).toBe(ops.id);
    expect(useApp.getState().openThreadId).toBe("id-root");

    // Back in Mission Control: Try again on the failure, then Open takes me to its room.
    act(() => useApp.setState({ view: "mission" }));
    const needs = await screen.findByRole("region", { name: "Needs you" });
    const card = await within(needs).findByRole("listitem", { name: "@claude's reply failed" });
    await user.click(within(card).getByRole("button", { name: "Try again" }));
    expect(db.calls.find((c) => c.cmd === "retry_message")?.args).toEqual({ id: "id-f1" });
    await user.click(within(card).getByRole("button", { name: /^Open/ }));
    await waitFor(() => expect(useApp.getState().selectedRoomId).toBe(dev.id));
    expect(useApp.getState().view).toBe("room");
  });

  it("shows each running reply live, with its step, time and Stop", async () => {
    const dev = roomFor("r-dev", "dev");
    const db = mockBackend({
      rooms: [dev],
      accounts: [account],
      agents: [agent("a1", "claude"), agent("a2", "reviewer")],
    });
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const live = await screen.findByRole("region", { name: "Live now" });

    await act(() =>
      emit("runs-changed", {
        active: [run("id-r1", "a1", dev.id), run("id-r2", "a2", dev.id, { threadId: "id-root", hops: 2 })],
      }),
    );
    const claude = await within(live).findByRole("listitem", { name: "@claude working" });
    expect(claude.textContent).toContain("in #dev");
    expect(claude.textContent).toContain("3 min");
    expect(claude.textContent).toContain("Thinking…");
    const reviewer = within(live).getByRole("listitem", { name: "@reviewer working" });
    expect(reviewer.textContent).toContain("in a thread in #dev");
    expect(reviewer.textContent).toContain("Hand-off 2");

    await act(() =>
      emit(
        "message-changed",
        reply("id-r1", dev.id, "a1", {
          body: "Checking",
          steps: [{ id: "t1", title: "npm test", kind: "execute", status: "inProgress" }],
        }),
      ),
    );
    expect(await within(claude).findByText("npm test")).toBeTruthy();

    await user.click(within(claude).getByRole("button", { name: "Stop @claude" }));
    expect(db.calls.filter((c) => c.cmd === "stop_message").map((c) => c.args)).toEqual([
      { messageId: "id-r1" },
    ]);
    await user.click(within(live).getByRole("button", { name: "Stop all" }));
    expect(db.calls.filter((c) => c.cmd === "stop_message")).toHaveLength(3);

    await act(() => emit("runs-changed", { active: [] }));
    expect(await within(live).findByText("No agent is working right now.")).toBeTruthy();
  });
});

describe("usage", () => {
  const claude = { ...account, id: "acc-1", label: "Claude Max" };
  const chatgpt: Account = { ...account, id: "acc-2", provider: "codex", label: "ChatGPT Plus" };
  const tokens = (total: number) => ({
    input: 10,
    output: 40,
    cachedRead: total - 60,
    cachedWrite: 10,
    reasoning: 0,
    total,
  });
  const seed = () =>
    mockBackend({
      accounts: [claude, chatgpt],
      agents: [agent("a1", "claude"), { ...agent("a2", "sol"), accountId: "acc-2" }],
      usage: (since) => {
        const week = since < Date.now() - 2 * 86_400_000;
        const n = week ? 10 : 1;
        return {
          since,
          total: totals("", {
            replies: 3 * n,
            repliesWithTokens: 3 * n,
            tokens: tokens(30_000 * n),
            costUsd: 0.5 * n,
            chargeUsd: 0.0123 * n,
            durationMs: 95_000 * n,
          }),
          byAgent: [
            totals("a1", {
              replies: 2 * n,
              repliesWithTokens: 2 * n,
              tokens: tokens(25_000 * n),
              costUsd: 0.5 * n,
              durationMs: 80_000,
            }),
            // A Gemini agent: no API-equivalent, an estimated charge.
            totals("a2", {
              replies: n,
              repliesWithTokens: n,
              tokens: tokens(5_000 * n),
              chargeUsd: 0.0123 * n,
              durationMs: 15_000,
            }),
            totals("a-gone", { replies: 1, durationMs: 3_000 }),
          ],
          byAccount: [
            totals("acc-1", {
              replies: 2 * n,
              repliesWithTokens: 2 * n,
              tokens: tokens(25_000 * n),
              costUsd: 0.5 * n,
            }),
          ],
        };
      },
      limits: [
        {
          accountId: "acc-1",
          window: {
            window: "five_hour",
            status: "allowed_warning",
            usedPercent: 82,
            resetsAt: Date.now() + 3_600_000,
          },
          plan: null,
          seenAt: Date.now() - 60_000,
        },
        {
          accountId: "acc-1",
          window: {
            window: "seven_day",
            status: "allowed",
            usedPercent: 31,
            resetsAt: Date.now() + 86_400_000 * 3,
          },
          plan: null,
          seenAt: Date.now() - 60_000,
        },
        // A window that has started again since Goni heard about it.
        {
          accountId: "acc-2",
          window: {
            window: "five_hour",
            status: "rejected",
            usedPercent: 100,
            resetsAt: Date.now() - 60_000,
          },
          plan: "plus",
          seenAt: Date.now() - 3_600_000,
        },
      ],
    });

  it("shows usage today and over 7 days, by agent and by account", async () => {
    const db = seed();
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const panel = await screen.findByRole("region", { name: "Usage" });
    expect(await within(panel).findByText(/3 replies · 30k tokens · 1 min 35 s running/)).toBeTruthy();
    expect(within(panel).getByText(/\$0\.50 API-equivalent/)).toBeTruthy();
    expect(within(panel).getByText(/\$0\.01 est\. charge/)).toBeTruthy();
    const byAgent = within(panel).getByRole("table", { name: "Agent" });
    const rows = within(byAgent)
      .getAllByRole("row")
      .slice(1)
      .map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent));
    expect(rows).toEqual([
      ["@claude", "2", "25k", "1 min 20 s", "$0.50", "—"],
      ["@sol", "1", "5k", "15 s", "—", "$0.01"],
      ["Deleted agent", "1", "—", "3 s", "—", "—"],
    ]);
    expect(
      within(within(panel).getByRole("table", { name: "Account" })).getByText("Claude Max"),
    ).toBeTruthy();

    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    expect(db.calls.find((c) => c.cmd === "usage_summary")?.args.since).toBe(midnight.getTime());
    await user.click(within(panel).getByRole("button", { name: "Last 7 days" }));
    expect(await within(panel).findByText(/30 replies · 300k tokens/)).toBeTruthy();
    expect(db.calls.filter((c) => c.cmd === "usage_summary").at(-1)?.args.since).toBe(
      midnight.getTime() - 6 * 86_400_000,
    );
    expect(within(panel).getByRole("button", { name: "Last 7 days" }).getAttribute("aria-pressed")).toBe(
      "true",
    );

    // A recorded reply reloads it.
    db.usage = (since) => ({
      since,
      total: totals("", { replies: 31, durationMs: 1000 }),
      byAgent: [],
      byAccount: [],
    });
    await act(() => emit("usage-changed", null));
    expect(await within(panel).findByText(/31 replies/)).toBeTruthy();
  });

  it("says when there is nothing yet", async () => {
    mockBackend({ accounts: [claude], agents: [agent("a1", "claude")] });
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const panel = await screen.findByRole("region", { name: "Usage" });
    expect(await within(panel).findByText(/No replies yet today/)).toBeTruthy();
  });

  it("shows each account's limit windows in Mission Control and on Accounts", async () => {
    seed();
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const accounts = await screen.findByRole("region", { name: "Accounts" });
    const claudeRow = within(accounts).getByRole("listitem", { name: "Claude Max" });
    const five = await within(claudeRow).findByRole("meter", { name: "5-hour limit" });
    expect(five.getAttribute("aria-valuetext")).toBe("82% used");
    expect(claudeRow.textContent).toMatch(/82% used · resets/);
    expect(within(claudeRow).getByRole("meter", { name: "7-day limit" }).getAttribute("aria-valuetext")).toBe(
      "31% used",
    );
    // Past its reset, a window is back to 0% and doesn't say when it resets.
    const chatgptRow = within(accounts).getByRole("listitem", { name: "ChatGPT Plus" });
    expect(
      within(chatgptRow).getByRole("meter", { name: "5-hour limit" }).getAttribute("aria-valuetext"),
    ).toBe("0% used");
    expect(chatgptRow.textContent).toContain("Plus plan · As of");
    expect(chatgptRow.textContent).not.toContain("resets");

    act(() => useApp.setState({ view: "accounts" }));
    expect((await screen.findAllByRole("meter", { name: "5-hour limit" })).length).toBe(2);
  });

  it("shows a finished reply's usage from its toolbar", async () => {
    const db = seed();
    const user = userEvent.setup();
    db.rooms = [
      {
        id: "r1",
        name: "general",
        topic: "",
        createdAt: 1,
        lastActivityAt: 1,
        dmAgentId: null,
        agentIds: ["a1"],
        archivedAt: null,
        instructions: "",
        workingDir: null,
        defaultAgentId: null,
      },
    ];
    const reply: Message = {
      id: "m-done",
      roomId: "r1",
      author: { kind: "agent", id: "a1" },
      body: "Done",
      createdAt: Date.now(),
      status: "complete",
      steps: [],
      error: null,
      hops: 0,
      errorAction: null,
      threadId: null,
      replyCount: 0,
      lastReplyAt: null,
      attachments: [],
      scheduleId: null,
      scheduleTitle: null,
      pinnedAt: null,
      effort: null,
      artifacts: [],
      todos: [],
    };
    // Two replies in a row from one agent: the second has no header, but it has the button too.
    db.messages = [{ ...reply, id: "m-a-old", body: "Old" }, reply];
    db.runUsage["m-done"] = {
      messageId: "m-done",
      agentId: "a1",
      accountId: "acc-1",
      roomId: "r1",
      model: null,
      tokens: { input: 12, output: 340, cachedRead: 20_000, cachedWrite: 1500, reasoning: 0, total: 21_852 },
      costUsd: 0.4182,
      chargeUsd: null,
      startedAt: Date.now() - 10_000,
      durationMs: 9_400,
    };
    render(<App />);
    act(() => useApp.setState({ view: "room", selectedRoomId: "r1" }));
    const [old, done] = await screen.findAllByRole("button", { name: "Usage" });
    await user.hover(done as HTMLElement);
    const note = await screen.findByRole("note");
    expect(note.textContent).toContain("Running time: 9 s");
    expect(note.textContent).toContain("Tokens: 21,852");
    expect(note.textContent).toContain("API-equivalent: $0.42");
    await user.unhover(done as HTMLElement);
    expect(screen.queryByRole("note")).toBeNull();
    await user.hover(old as HTMLElement);
    expect((await screen.findByRole("note")).textContent).toContain("before Goni counted usage");
  });
});

describe("recent activity", () => {
  const room = (id: string, name: string): Room => ({
    id,
    name,
    topic: "",
    createdAt: 1,
    lastActivityAt: 1,
    dmAgentId: null,
    agentIds: ["a1", "a2"],
    archivedAt: null,
    instructions: "",
    workingDir: null,
    defaultAgentId: null,
  });
  const entry = (n: number, extra: Partial<ActivityItem>): ActivityItem => ({
    key: `m:id-${String(n).padStart(4, "0")}`,
    kind: "reply",
    at: Date.now() - n * 60_000,
    agentId: "a1",
    roomId: "r-dev",
    threadId: null,
    messageId: `id-${String(n).padStart(4, "0")}`,
    targetId: null,
    summary: `Entry ${n}`,
    detail: null,
    ...extra,
  });
  const seed = () =>
    mockBackend({
      rooms: [room("r-dev", "dev"), room("r-ops", "ops")],
      accounts: [account],
      agents: [agent("a1", "claude"), agent("a2", "reviewer")],
      feed: [
        entry(1, { kind: "message", agentId: null, summary: "@claude plan the launch", detail: "1 file" }),
        entry(2, { summary: "Here is the plan" }),
        entry(3, { kind: "handoff", summary: "@reviewer check it" }),
        entry(4, {
          kind: "failed",
          agentId: "a2",
          roomId: "r-ops",
          threadId: "id-0001",
          summary: "Usage limit",
        }),
        entry(5, {
          kind: "artifact",
          key: "a:art-1:2",
          messageId: null,
          targetId: "art-1",
          summary: "Launch plan",
          detail: "updated",
        }),
        entry(6, {
          kind: "memory",
          key: "mem:m1",
          agentId: "a2",
          messageId: null,
          targetId: "m1",
          summary: "Ships on Fridays",
          detail: "approved",
        }),
        entry(7, { kind: "job", summary: "Morning news", detail: "Morning brief" }),
        entry(8, { agentId: "a-gone", summary: "Old reply" }),
      ],
    });

  it("shows the newest entries in Mission Control and opens the full page", async () => {
    seed();
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const list = await screen.findByRole("list", { name: "Recent activity" });
    const labels = within(list)
      .getAllByRole("listitem")
      .map((li) => li.getAttribute("aria-label"));
    expect(labels).toEqual([
      "You wrote",
      "@claude replied",
      "@claude handed work on",
      "@reviewer couldn't finish a reply",
      '@claude updated "Launch plan"',
      "@reviewer saved a memory",
      '@claude did the job "Morning brief"',
      "Deleted agent replied",
    ]);
    const mine = within(list).getByRole("listitem", { name: "You wrote" });
    expect(mine.textContent).toContain("in #dev · 1 file");
    expect(mine.textContent).toContain("@claude plan the launch");
    const failed = within(list).getByRole("listitem", { name: "@reviewer couldn't finish a reply" });
    expect(failed.textContent).toContain("in a thread in #ops");
    expect(failed.textContent).toContain("Usage limit");

    await user.click(screen.getByRole("button", { name: /See all/ }));
    expect(await screen.findByRole("heading", { name: "Activity" })).toBeTruthy();
    expect(await screen.findByRole("list", { name: "Activity" })).toBeTruthy();
  });

  it("filters by room, agent and kind, and loads more", async () => {
    const db = seed();
    for (let n = 9; n <= 60; n++) db.feed.push(entry(n, { summary: `Filler ${n}` }));
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "activity" }));
    const list = await screen.findByRole("list", { name: "Activity" });
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(50));
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(60));
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    const lastCall = () => db.calls.filter((c) => c.cmd === "list_activity").at(-1)?.args.filter;
    await user.selectOptions(screen.getByRole("combobox", { name: "Room" }), "r-ops");
    await waitFor(() => expect(lastCall()).toMatchObject({ roomId: "r-ops", agentId: null, kinds: [] }));
    expect(
      await within(screen.getByRole("list", { name: "Activity" })).findAllByRole("listitem"),
    ).toHaveLength(1);

    await user.selectOptions(screen.getByRole("combobox", { name: "Room" }), "all");
    await user.selectOptions(screen.getByRole("combobox", { name: "Agent" }), "a2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Kind" }), "memory");
    await waitFor(() => expect(lastCall()).toMatchObject({ roomId: null, agentId: "a2", kinds: ["memory"] }));
    const only = await screen.findByRole("listitem", { name: "@reviewer saved a memory" });
    expect(only).toBeTruthy();

    await user.selectOptions(screen.getByRole("combobox", { name: "Kind" }), "stopped");
    expect(await screen.findByText("Nothing matches")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(lastCall()).toMatchObject({ roomId: null, agentId: null, kinds: [] }));
  });

  it("opens an entry where it happened and reloads when something new happens", async () => {
    const db = seed();
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "activity" }));
    const list = await screen.findByRole("list", { name: "Activity" });

    await user.click(within(list).getByRole("button", { name: /Launch plan/ }));
    expect(useApp.getState().view).toBe("artifacts");
    expect(useArtifacts.getState().open).toMatchObject({ id: "art-1", version: 2 });

    act(() => useApp.setState({ view: "activity" }));
    await user.click(await screen.findByRole("button", { name: /saved a memory/ }));
    expect(useApp.getState().view).toBe("memory");

    act(() => useApp.setState({ view: "activity" }));
    await user.click(await screen.findByRole("button", { name: /couldn't finish a reply/ }));
    await waitFor(() => expect(useApp.getState().selectedRoomId).toBe("r-ops"));
    expect(useApp.getState().openThreadId).toBe("id-0001");

    // A finished reply reloads the list; a reply still being written doesn't.
    act(() => useApp.setState({ view: "activity" }));
    await screen.findByRole("list", { name: "Activity" });
    const calls = () => db.calls.filter((c) => c.cmd === "list_activity").length;
    await waitFor(() => expect(calls()).toBeGreaterThan(0));
    const before = calls();
    db.feed.unshift(entry(0, { summary: "Brand new reply" }));
    const message: Message = {
      id: "id-0000",
      roomId: "r-dev",
      author: { kind: "agent", id: "a1" },
      body: "Brand new reply",
      createdAt: Date.now(),
      status: "complete",
      steps: [],
      error: null,
      hops: 0,
      errorAction: null,
      threadId: null,
      replyCount: 0,
      lastReplyAt: null,
      attachments: [],
      scheduleId: null,
      scheduleTitle: null,
      pinnedAt: null,
      effort: null,
      artifacts: [],
      todos: [],
    };
    await act(() => emit("message-changed", { ...message, status: "streaming" }));
    await new Promise((r) => setTimeout(r, 500));
    expect(calls()).toBe(before);
    await act(() => emit("message-changed", message));
    expect(await screen.findByText("Brand new reply")).toBeTruthy();
  });
});

describe("agent status", () => {
  const run = (agentId: string, messageId: string, roomId = "r1"): ActiveRun => ({
    agentId,
    messageId,
    roomId,
    threadId: null,
    startedAt: 0,
    hops: 0,
  });
  const ask = (messageId: string): PermissionRequest => ({
    id: `p-${messageId}`,
    messageId,
    roomId: "r1",
    agentId: null,
    threadId: null,
    title: "Run ls",
    details: [],
    options: [],
  });

  it("is idle, working, or waiting for my permission", () => {
    expect(agentStatus("a1", [], {}).state).toBe("idle");
    expect(agentStatus("a1", [run("a2", "m1")], {}).state).toBe("idle");
    expect(agentStatus("a1", [run("a1", "m1")], {})).toEqual({ state: "working", label: "Working" });
    expect(agentStatus("a1", [run("a1", "m1"), run("a1", "m2", "r2")], {}).label).toBe("Working in 2 rooms");
    // Another agent's permission card does not make this one wait.
    expect(agentStatus("a1", [run("a1", "m1"), run("a2", "m2")], { p: ask("m2") }).state).toBe("working");
    expect(agentStatus("a1", [run("a1", "m1")], { p: ask("m1") }).state).toBe("waiting");
  });

  it("shows one dot on Agents in the sidebar: waiting beats working", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "reviewer")] });
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await within(nav).findByRole("button", { name: "Agents" });
    // Agents are not listed one by one, and idle agents show no dot.
    expect(within(nav).queryByRole("button", { name: /reviewer/ })).toBeNull();
    expect(within(nav).queryByRole("img")).toBeNull();

    act(() => useApp.setState({ activeRuns: [run("a1", "m1"), run("a2", "m2")], permissions: {} }));
    expect(within(nav).getByRole("img", { name: "2 agents working" })).toBeTruthy();

    act(() => useApp.setState({ permissions: { p: ask("m1") } }));
    expect(within(nav).getByRole("img", { name: "An agent is waiting for your permission" })).toBeTruthy();
    expect(within(nav).queryByRole("img", { name: /working/ })).toBeNull();
  });
});

describe("agents page", () => {
  it("searches agents and switches between list and cards", async () => {
    const codex: Account = { ...account, id: "acc-2", provider: "codex", label: "ChatGPT Pro" };
    const reviewer = { ...agent("a2", "reviewer"), accountId: "acc-2", instructions: "Review code." };
    mockBackend({ accounts: [account, codex], agents: [agent("a1", "claude"), reviewer] });
    const user = userEvent.setup();
    render(<App />);
    useApp.setState({ view: "agents" });
    const list = await screen.findByRole("list", { name: "Agent list" });
    await within(list).findByText("@reviewer");
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);

    const search = screen.getByRole("searchbox", { name: "Search agents" });
    await user.type(search, "chatgpt review");
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).getByText("@reviewer")).toBeTruthy();

    await user.clear(search);
    await user.type(search, "nobody");
    expect(screen.getByText("No agents match “nobody”.")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(within(screen.getByRole("list", { name: "Agent list" })).getAllByRole("listitem")).toHaveLength(2);

    // Card view is remembered, and a card opens the agent for editing.
    await user.click(screen.getByRole("button", { name: "Card view" }));
    expect(screen.getByRole("button", { name: "Card view" }).getAttribute("aria-pressed")).toBe("true");
    expect(localStorage.getItem("goni.agentsLayout")).toBe("cards");
    const cards = screen.getByRole("list", { name: "Agent list" });
    expect(within(cards).getByText("Review code.")).toBeTruthy();
    await user.click(within(cards).getByText("Review code."));
    expect(await screen.findByRole("dialog", { name: "Edit @reviewer" })).toBeTruthy();
    localStorage.removeItem("goni.agentsLayout");
  });
});

describe("duplicating agents", () => {
  it("copies an agent onto another account", async () => {
    const codex: Account = { ...account, id: "acc-2", provider: "codex", label: "ChatGPT Pro" };
    const reviewer = { ...agent("a1", "reviewer"), instructions: "Review code.", model: "sonnet" };
    const db = mockBackend({ accounts: [account, codex], agents: [reviewer] });
    const user = userEvent.setup();
    render(<App />);
    useApp.setState({ view: "agents" });
    await user.click(await screen.findByRole("button", { name: "Duplicate @reviewer on another account" }));
    const dialog = await screen.findByRole("dialog", { name: "Duplicate @reviewer" });

    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("reviewer-2");
    expect((within(dialog).getByLabelText("Account") as HTMLSelectElement).value).toBe("acc-2");
    expect((within(dialog).getByLabelText("Instructions (optional)") as HTMLTextAreaElement).value).toBe(
      "Review code.",
    );
    // A Claude model means nothing to ChatGPT, so the copy starts on the account default.
    const modelSelect = (await within(dialog).findByLabelText("Model")) as HTMLSelectElement;
    await waitFor(() => expect(modelSelect.disabled).toBe(false));
    expect(modelSelect.value).toBe("");

    await user.click(within(dialog).getByRole("button", { name: "Create agent" }));
    await waitFor(() => expect(db.calls.some((c) => c.cmd === "create_agent")).toBe(true));
    expect(db.calls.find((c) => c.cmd === "create_agent")?.args.agent).toMatchObject({
      name: "reviewer-2",
      accountId: "acc-2",
      instructions: "Review code.",
      model: "",
    });
  });

  it("cannot duplicate with only one account", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "reviewer")] });
    render(<App />);
    useApp.setState({ view: "agents" });
    const button = await screen.findByRole("button", { name: "Duplicate @reviewer on another account" });
    expect(button.hasAttribute("disabled")).toBe(true);
  });

  it("picks a free name for the copy", () => {
    expect(copyName("reviewer", ["reviewer"])).toBe("reviewer-2");
    expect(copyName("reviewer-2", ["reviewer", "reviewer-2"])).toBe("reviewer-3");
    expect(copyName("a".repeat(32), [])).toBe(`${"a".repeat(30)}-2`);
  });
});

describe("mentionAt", () => {
  it("finds the handle being typed", () => {
    expect(mentionAt("hi @cla", 7)).toEqual({ start: 3, query: "cla" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt("(@Rev", 5)).toEqual({ start: 1, query: "rev" });
  });

  it("ignores emails and text after a space", () => {
    expect(mentionAt("me@claude", 9)).toBeNull();
    expect(mentionAt("@claude hi", 10)).toBeNull();
  });
});

describe("attachments", () => {
  it("attaches files, removes one and sends the rest", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    const composer = await createRoom(user, "design");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const shot = new File(["png-bytes"], "shot.png", { type: "image/png" });
    const notes = new File(["# notes"], "notes.md", { type: "text/markdown" });
    await user.upload(input, [shot, notes]);

    const draft = await screen.findByRole("list", { name: "Files to send" });
    await waitFor(() => expect(within(draft).getAllByRole("button", { name: /^Remove/ })).toHaveLength(2));
    await user.click(within(draft).getByRole("button", { name: "Remove notes.md" }));
    expect(db.calls.some((c) => c.cmd === "discard_attachment")).toBe(true);

    // Files alone can be sent.
    expect(composer.value).toBe("");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const sent = db.calls.find((c) => c.cmd === "post_message")?.args;
    expect(sent?.body).toBe("");
    expect(sent?.attachmentIds).toEqual([db.staged.find((f) => f.name === "shot.png")?.id]);
    expect(screen.queryByRole("list", { name: "Files to send" })).toBeNull();

    // The message shows the image; clicking it opens the file.
    const list = await screen.findByRole("list", { name: "Attachments" });
    const image = await within(list).findByRole("img", { name: "shot.png" });
    await user.click(image);
    await waitFor(() => expect(db.calls.some((c) => c.cmd === "open_attachment")).toBe(true));
  });

  it("refuses files over the size limit", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "design");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const huge = new File(["x"], "huge.bin");
    Object.defineProperty(huge, "size", { value: 21 * 1024 * 1024 });
    await user.upload(input, huge);
    await waitFor(() => expect(useApp.getState().error).toMatch(/huge.bin is larger than 20 MB/));
    expect(db.calls.some((c) => c.cmd === "stage_attachment")).toBe(false);
  });
});

describe("avatars and tools", () => {
  it("saves an agent's avatar and tools and shows the avatar when mentioning", async () => {
    const db = mockBackend({ accounts: [account] });
    const user = userEvent.setup();
    render(<App />);
    useApp.setState({ view: "agents" });
    await user.click(await screen.findByRole("button", { name: "New agent" }));
    const dialog = await screen.findByRole("dialog");
    // Typing any emoji works; a pick from a group replaces it.
    await user.type(within(dialog).getByRole("textbox", { name: "Any emoji" }), "🦩");
    expect((within(dialog).getByRole("textbox", { name: "Any emoji" }) as HTMLInputElement).value).toBe("🦩");
    await user.click(within(dialog).getByRole("tab", { name: "Animals" }));
    await user.click(within(dialog).getByRole("radio", { name: "🦊" }));
    expect((within(dialog).getByRole("textbox", { name: "Any emoji" }) as HTMLInputElement).value).toBe("");
    await user.click(within(dialog).getByRole("radio", { name: "teal" }));
    await user.click(within(dialog).getByRole("checkbox", { name: /Run commands/ }));
    await user.click(within(dialog).getByRole("checkbox", { name: /Shared memory/ }));
    await user.click(within(dialog).getByRole("button", { name: "Create agent" }));

    await waitFor(() => expect(db.calls.some((c) => c.cmd === "create_agent")).toBe(true));
    expect(db.calls.find((c) => c.cmd === "create_agent")?.args.agent).toMatchObject({
      avatar: "🦊",
      color: "teal",
      tools: { editFiles: true, runCommands: false, web: true, handoffs: true, memory: false },
    });

    useApp.setState({ view: "room" });
    const composer = await createRoom(user, "general", ["claude"]);
    await user.type(composer, "@cl");
    const option = await screen.findByRole("option", { name: /@claude/ });
    expect(within(option).getByText("🦊")).toBeTruthy();
  });

  it("opens an existing agent with its tools", async () => {
    const limited = {
      ...agent("a1", "reviewer"),
      avatar: "🔍",
      tools: { ...agent("a1", "x").tools, web: false },
    };
    mockBackend({ accounts: [account], agents: [limited] });
    const user = userEvent.setup();
    render(<App />);
    useApp.setState({ view: "agents" });
    await user.click(await screen.findByRole("button", { name: "Edit @reviewer" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByRole("checkbox", { name: /Web/ }) as HTMLInputElement).checked).toBe(false);
    expect((within(dialog).getByRole("checkbox", { name: /Edit files/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect((within(dialog).getByRole("radio", { name: "🔍" }) as HTMLInputElement).checked).toBe(true);
  });
});

describe("room members", () => {
  it("invites agents when creating a room and changes them from the header", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "reviewer")] });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().agents).toHaveLength(2));
    await createRoom(user, "general", ["claude"]);
    expect(db.calls.find((c) => c.cmd === "create_room")?.args.agentIds).toEqual(["a1"]);

    const header = screen.getByRole("button", { name: "Agents in this room: @claude" });
    await user.click(header);
    const dialog = await screen.findByRole("dialog", { name: "Edit room" });
    await inviteAgent(user, dialog, "reviewer");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(db.calls.find((c) => c.cmd === "set_room_agents")?.args.agentIds).toEqual(["a1", "a2"]),
    );
    expect(
      await screen.findByRole("button", { name: "Agents in this room: @claude, @reviewer" }),
    ).toBeTruthy();

    // An agent invited by a mention shows up when the backend says so.
    const roomId = useApp.getState().selectedRoomId as string;
    const room = { ...(db.rooms.find((r) => r.id === roomId) as Room), agentIds: ["a2"] };
    await act(() => emit("room-changed", room));
    expect(await screen.findByRole("button", { name: "Agents in this room: @reviewer" })).toBeTruthy();
  });

  it("searches agents to invite and lists only the room's own", async () => {
    mockBackend({
      accounts: [account],
      agents: [agent("a1", "claude"), agent("a2", "reviewer"), agent("a3", "vault-keeper")],
    });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().agents).toHaveLength(3));
    await user.click((await screen.findAllByRole("button", { name: "New room" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    // Nobody is listed until invited.
    expect(within(dialog).queryByRole("list", { name: "Agents in this room" })).toBeNull();

    const search = within(dialog).getByRole("combobox", { name: "Invite an agent" });
    await user.type(search, "@va");
    const offered = () =>
      within(within(dialog).getByRole("listbox", { name: "Agents to invite" }))
        .getAllByRole("option")
        .map((o) => o.getAttribute("aria-label"));
    expect(offered()).toEqual(["@vault-keeper, Claude Max — work (Claude)"]);
    // Enter invites the highlighted one without submitting the dialog.
    await user.keyboard("{Enter}");
    const members = within(dialog).getByRole("list", { name: "Agents in this room" });
    expect(within(members).getByText("@vault-keeper")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();

    // Invited agents leave the search; Escape closes the list, not the dialog.
    await user.click(search);
    expect(offered()).toEqual([
      "@claude, Claude Max — work (Claude)",
      "@reviewer, Claude Max — work (Claude)",
    ]);
    await user.keyboard("{Escape}");
    expect(within(dialog).queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.type(search, "zzz");
    expect(within(dialog).getByText("No agent outside this room matches “zzz”.")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Remove @vault-keeper" }));
    expect(within(dialog).queryByRole("list", { name: "Agents in this room" })).toBeNull();
  });

  it("sets a default agent from the room's members, shown where I type", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "reviewer")] });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().agents).toHaveLength(2));
    await user.click((await screen.findAllByRole("button", { name: "New room" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    const pick = within(dialog).getByLabelText("Default agent") as HTMLSelectElement;
    // Only members can be the default.
    expect(pick.disabled).toBe(true);
    await inviteAgent(user, dialog, "reviewer");
    expect([...pick.options].map((o) => o.textContent)).toEqual([
      "None: only the agents I mention answer",
      "@reviewer",
    ]);
    await user.selectOptions(pick, "a2");
    await user.type(within(dialog).getByLabelText("Name"), "review{Enter}");

    const composer = await screen.findByLabelText("Message #review");
    expect(db.calls.find((c) => c.cmd === "create_room")?.args.room).toMatchObject({ defaultAgentId: "a2" });
    expect(composer.getAttribute("placeholder")).toBe(
      "Message #review — @reviewer answers unless you @mention someone",
    );
    expect(
      screen.getByRole("button", {
        name: "Agents in this room: @reviewer. @reviewer answers messages that mention no one.",
      }),
    ).toBeTruthy();

    // Unpicking the member clears the default too.
    await user.click(screen.getByRole("button", { name: /Agents in this room/ }));
    const edit = await screen.findByRole("dialog", { name: "Edit room" });
    await user.click(within(edit).getByRole("button", { name: "Remove @reviewer" }));
    await user.click(within(edit).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(db.calls.find((c) => c.cmd === "update_room")?.args.room).toMatchObject({ defaultAgentId: "" }),
    );
  });

  it("offers to invite agents to an empty room", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    await user.click(screen.getByRole("button", { name: /Invite agents/ }));
    expect(await screen.findByRole("dialog", { name: "Edit room" })).toBeTruthy();
  });
});

describe("schedule", () => {
  it("schedules a weekly job in a room, runs it now and deletes it", async () => {
    const general: Room = {
      id: "r1",
      name: "general",
      topic: "",
      createdAt: 1,
      lastActivityAt: 1,
      dmAgentId: null,
      agentIds: [],
      archivedAt: null,
      instructions: "",
      workingDir: null,
      defaultAgentId: null,
    };
    const db = mockBackend({
      accounts: [account],
      agents: [agent("a1", "claude"), agent("a2", "reviewer")],
      rooms: [general],
    });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Schedule" }));
    await waitFor(() => expect(useWorkspace.getState().agents).toHaveLength(2));
    await user.click(await screen.findByRole("button", { name: "New job" }));
    const dialog = await screen.findByRole("dialog", { name: "New scheduled job" });

    await user.type(within(dialog).getByLabelText("Title"), "Morning PR review");
    await user.selectOptions(within(dialog).getByLabelText("Agent"), "a2");
    await user.type(within(dialog).getByLabelText("Task"), "Review the open pull requests.");
    await user.click(within(dialog).getByRole("radio", { name: "Weekly" }));
    await user.selectOptions(within(dialog).getByLabelText("Day"), "2");
    const time = within(dialog).getByLabelText("Time");
    await user.clear(time);
    await user.type(time, "09:30");
    await user.click(within(dialog).getByRole("radio", { name: /A room/ }));
    expect(within(dialog).getByText("@reviewer is not in #general yet; saving invites it.")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Schedule" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const form = db.calls.find((c) => c.cmd === "create_schedule")?.args.schedule as ScheduleForm_Deserialize;
    expect(form).toMatchObject({
      title: "Morning PR review",
      agentId: "a2",
      roomId: "r1",
      task: "Review the open pull requests.",
      enabled: true,
      when: { repeat: "weekly", time: "09:30", weekday: 2 },
    });
    const list = await screen.findByRole("list", { name: "Scheduled jobs" });
    expect(within(list).getByRole("heading", { name: "Morning PR review" })).toBeTruthy();
    expect(within(list).getByText(/@reviewer · #general · Every Wednesday at 09:30/)).toBeTruthy();

    // Card view shows the task as plain text; search narrows the list.
    await user.click(screen.getByRole("button", { name: "Card view" }));
    expect(within(list).getByText("Review the open pull requests.")).toBeTruthy();
    await user.type(screen.getByLabelText("Search jobs"), "deploy");
    expect(await screen.findByText("No jobs match “deploy”.")).toBeTruthy();
    await user.clear(screen.getByLabelText("Search jobs"));
    await user.click(screen.getByRole("button", { name: "List view" }));

    await user.click(
      within(screen.getByRole("list", { name: "Scheduled jobs" })).getByRole("button", {
        name: "Run Morning PR review now",
      }),
    );
    await waitFor(() => expect(db.calls.some((c) => c.cmd === "run_schedule_now")).toBe(true));
    expect(await screen.findByText(/Last run Today/)).toBeTruthy();
    // Duplicate: a new job with the same task, titled as a copy.
    await user.click(screen.getByRole("button", { name: "Duplicate Morning PR review" }));
    const copy = await screen.findByRole("dialog", { name: "Duplicate job" });
    expect((within(copy).getByLabelText("Title") as HTMLInputElement).value).toBe("Morning PR review (copy)");
    expect((within(copy).getByLabelText("Task") as HTMLTextAreaElement).value).toBe(
      "Review the open pull requests.",
    );
    await user.click(within(copy).getByRole("button", { name: "Schedule" }));
    expect(await screen.findByRole("heading", { name: "Morning PR review (copy)" })).toBeTruthy();
    expect(db.calls.filter((c) => c.cmd === "create_schedule")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Delete Morning PR review (copy)" }));
    await user.click(await screen.findByRole("button", { name: "Delete job" }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Morning PR review (copy)" })).toBeNull(),
    );

    await user.click(
      within(screen.getByRole("list", { name: "Scheduled jobs" })).getByRole("button", {
        name: "Delete Morning PR review",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Delete job" }));
    expect(await screen.findByText("No scheduled jobs")).toBeTruthy();
  });
});

describe("task editor", () => {
  it("previews the task as Markdown and edits it in a large view", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    useApp.setState({ view: "schedule" });
    await waitFor(() => expect(useWorkspace.getState().agents).toHaveLength(1));
    await user.click(await screen.findByRole("button", { name: "New job" }));
    const dialog = await screen.findByRole("dialog", { name: "New scheduled job" });
    await user.type(within(dialog).getByLabelText("Task"), "# Brief{Enter}{Enter}Find **news**");

    await user.click(within(dialog).getByRole("tab", { name: "Preview" }));
    const preview = within(dialog).getByRole("region", { name: "Preview" });
    expect(within(preview).getByRole("heading", { name: "Brief" })).toBeTruthy();
    expect(preview.querySelector("strong")?.textContent).toBe("news");

    await user.click(within(dialog).getByRole("button", { name: "Open task larger" }));
    const large = await screen.findByRole("dialog", { name: "Task" });
    const field = within(large).getByLabelText("Task (large)") as HTMLTextAreaElement;
    expect(field.value).toBe("# Brief\n\nFind **news**");
    await user.type(field, " today");
    await user.click(within(large).getByRole("button", { name: "Done" }));
    await user.click(within(dialog).getByRole("tab", { name: "Write" }));
    expect((within(dialog).getByLabelText("Task") as HTMLTextAreaElement).value).toBe(
      "# Brief\n\nFind **news** today",
    );
  });
});

describe("shortcuts and summaries", () => {
  it("reads ⌘K by physical key on a non-Latin layout", () => {
    expect(shortcutKey({ key: "k", code: "KeyK" })).toBe("k");
    expect(shortcutKey({ key: "კ", code: "KeyK" })).toBe("k");
    expect(shortcutKey({ key: "л", code: "KeyK" })).toBe("k");
    expect(shortcutKey({ key: "ბ", code: "Comma" })).toBe(",");
  });

  it("opens the palette with ⌘K on a Georgian layout", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    render(<App />);
    await screen.findByRole("navigation", { name: "Workspace" });
    await act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "კ", code: "KeyK", metaKey: true, ctrlKey: true }),
      );
    });
    expect(useApp.getState().paletteOpen).toBe(true);
  });

  it("summarises a Markdown task as plain text", () => {
    expect(
      taskPreview("# Daily AI Brief\n\nAct as my **analyst**.\n\n- Models\n- [Funding](https://x.y)"),
    ).toBe("Daily AI Brief · Act as my analyst. · Models · Funding");
  });
});

describe("character count", () => {
  it("counts like Rust and warns past the limit instead of cutting the text", () => {
    expect(charCount("a😀b")).toBe(3);
    const { rerender } = render(<CharacterCount value={"x".repeat(1234)} limit={50_000} />);
    expect(screen.getByText("1,234 / 50,000 characters")).toBeTruthy();
    rerender(<CharacterCount value={"x".repeat(50_010)} limit={50_000} />);
    expect(screen.getByText("50,010 / 50,000 characters · 10 too many")).toBeTruthy();
  });
});

describe("scheduled replies", () => {
  it("shows the job's title on the agent's reply, and nothing of mine", async () => {
    const general: Room = {
      id: "r1",
      name: "general",
      topic: "",
      createdAt: 1,
      lastActivityAt: 1,
      dmAgentId: null,
      agentIds: ["a1"],
      archivedAt: null,
      instructions: "",
      workingDir: null,
      defaultAgentId: null,
    };
    const reply: Message = {
      id: "m-0001",
      roomId: "r1",
      author: { kind: "agent", id: "a1" },
      body: "Two PRs are open; #12 changes the login flow.",
      createdAt: Date.now(),
      status: "complete",
      steps: [],
      error: null,
      hops: 0,
      errorAction: null,
      threadId: null,
      replyCount: 0,
      lastReplyAt: null,
      attachments: [],
      scheduleId: "s1",
      scheduleTitle: "Morning PR review",
      pinnedAt: null,
      effort: null,
      artifacts: [],
      todos: [],
    };
    mockBackend({
      accounts: [account],
      agents: [agent("a1", "claude")],
      rooms: [general],
      messages: [reply],
    });
    render(<App />);
    const chip = await screen.findByTitle("Scheduled job: Morning PR review");
    expect(chip.textContent).toBe("Morning PR review");
    expect(screen.queryByText(/Scheduled task/)).toBeNull();
  });

  it("adds a DM that a scheduled job opened", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    const dm: Room = {
      id: "d1",
      name: "claude",
      topic: "",
      createdAt: 2,
      lastActivityAt: 2,
      dmAgentId: "a1",
      agentIds: [],
      archivedAt: null,
      instructions: "",
      workingDir: null,
      defaultAgentId: null,
    };
    await act(() => emit("room-changed", dm));
    expect(await within(nav).findByRole("button", { name: /^@claude/ })).toBeTruthy();
  });
});

describe("deleting messages", () => {
  it("deletes a message after asking, but not a reply still being written", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    const composer = await createRoom(user, "general");
    await user.type(composer, "a typo here{Enter}");
    await screen.findByText("a typo here");
    const roomId = useApp.getState().selectedRoomId as string;

    const writing: Message = {
      id: "id-9500",
      roomId,
      author: { kind: "agent", id: "a1" },
      body: "Working on it",
      createdAt: Date.now(),
      status: "streaming",
      steps: [],
      error: null,
      hops: 0,
      errorAction: null,
      threadId: null,
      replyCount: 0,
      lastReplyAt: null,
      attachments: [],
      scheduleId: null,
      scheduleTitle: null,
      pinnedAt: null,
      effort: null,
      artifacts: [],
      todos: [],
    };
    await act(() => emit("message-changed", writing));
    await screen.findByText("Working on it");
    // Only my finished message can be deleted.
    expect(screen.getAllByRole("button", { name: "Delete message" })).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Delete message" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete this message?" });
    expect(within(dialog).getByText(/can't be undone/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("a typo here")).toBeNull());
    expect(db.calls.some((c) => c.cmd === "delete_message")).toBe(true);
    expect(screen.getByText("Working on it")).toBeTruthy();
  });
});

describe("pinning, copying and exporting", () => {
  it("pins a message, lists it in the header, jumps to it and unpins it", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    const composer = await createRoom(user, "general");
    await user.type(composer, "Deploy on Friday{Enter}");
    await screen.findByText("Deploy on Friday");
    expect(screen.queryByRole("button", { name: /pinned message/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Pin to room" }));
    expect(await screen.findByTitle("Pinned to this room")).toBeTruthy();
    const pins = await screen.findByRole("button", { name: "1 pinned message" });
    await user.click(pins);
    const list = await screen.findByRole("dialog", { name: "Pinned messages" });
    expect(within(list).getByText("Deploy on Friday")).toBeTruthy();
    const openMessage = vi.spyOn(useApp.getState(), "openMessage");
    await user.click(within(list).getByText("Deploy on Friday"));
    expect(openMessage).toHaveBeenCalledWith(expect.any(String), expect.any(String), null);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Pinned messages" })).toBeNull());
    openMessage.mockRestore();

    await user.click(screen.getByRole("button", { name: "Unpin" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /pinned message/ })).toBeNull());
    expect(screen.queryByTitle("Pinned to this room")).toBeNull();
  });

  it("copies a message as Markdown and exports it to Downloads", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    const writeText = vi.fn(async (_: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<App />);
    const composer = await createRoom(user, "general");
    await user.type(composer, "**bold** plan{Enter}");
    await screen.findByText("bold");

    await user.click(screen.getByRole("button", { name: "Copy as Markdown" }));
    expect(writeText).toHaveBeenCalledWith("**bold** plan");
    expect(await screen.findByText("Copied as Markdown")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Export to a file" }));
    expect(await screen.findByText("Saved to Downloads: a typo here.md")).toBeTruthy();
    expect(db.calls.some((c) => c.cmd === "export_message")).toBe(true);
  });
});

describe("selected text", () => {
  it("turns text into a Markdown quote", () => {
    expect(quoteMarkdown("  Only 2.9% paid.\r\n\nRetention is 20–45%.  ")).toBe(
      "> Only 2.9% paid.\n>\n> Retention is 20–45%.\n\n",
    );
  });

  async function selectIn(text: string) {
    const node = (await screen.findByText(text)).firstChild as Text;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, node.length);
    const selection = window.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent.mouseUp(document);
  }

  it("copies a selection, or quotes it in the message's thread", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    const writeText = vi.fn(async (_: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<App />);
    const composer = await createRoom(user, "general");
    await user.type(composer, "Annual retention is 20–45%{Enter}");

    await selectIn("Annual retention is 20–45%");
    const bar = await screen.findByRole("toolbar", { name: "Selected text" });
    fireEvent.click(within(bar).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("Annual retention is 20–45%");
    expect(screen.queryByRole("toolbar", { name: "Selected text" })).toBeNull();

    await selectIn("Annual retention is 20–45%");
    fireEvent.click(
      within(await screen.findByRole("toolbar")).getByRole("button", { name: "Quote in thread" }),
    );
    const thread = await screen.findByRole("complementary", { name: /Thread/ });
    const reply = (await within(thread).findByRole("textbox")) as HTMLTextAreaElement;
    await waitFor(() => expect(reply.value).toBe("> Annual retention is 20–45%\n\n"));
  });

  it("shows nothing for a selection outside messages", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    render(<App />);
    await selectIn("Rooms");
    expect(screen.queryByRole("toolbar", { name: "Selected text" })).toBeNull();
  });
});

describe("forwarding", () => {
  it("writes the forward as my note over a quote saying where it came from", () => {
    expect(forwardBody("  Look at this  ", "Line one\n\nLine two", "@news in #tech · Today 9:27 PM")).toBe(
      "Look at this\n\n> ↪ **Forwarded** from @news in #tech · Today 9:27 PM\n>\n> Line one\n>\n> Line two",
    );
    expect(forwardBody("", "Hi", "You in #a · Today 1:00 PM")).toBe(
      "> ↪ **Forwarded** from You in #a · Today 1:00 PM\n>\n> Hi",
    );
  });

  it("forwards a message to an agent's DM and a room, with a note", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "vault")] });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "social");
    const composer = await createRoom(user, "general");
    await user.type(composer, "Post something on LinkedIn{Enter}");
    await screen.findByText("Post something on LinkedIn");

    await user.click(screen.getByRole("button", { name: "Forward" }));
    const dialog = await screen.findByRole("dialog", { name: "Forward message" });
    expect(within(dialog).getByRole("button", { name: "Forward" })).toHaveProperty("disabled", true);
    const to = within(dialog).getByRole("combobox", { name: "Forward to" });
    await user.type(to, "vau{Enter}");
    await user.type(to, "#soc");
    await user.click(within(dialog).getByRole("option", { name: /social/ }));
    await user.type(within(dialog).getByLabelText("Note (optional)"), "Can you draft this?");
    expect(within(dialog).getByText(/@vault, #social will be able to read this/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Forward to 2 places" }));

    expect(await screen.findByText("Forwarded to @vault, #social")).toBeTruthy();
    const posts = db.calls.filter((c) => c.cmd === "post_message").slice(1);
    expect(posts).toHaveLength(2);
    const dm = db.rooms.find((r) => r.dmAgentId === "a2") as Room;
    const social = db.rooms.find((r) => r.name === "social") as Room;
    expect(posts.map((c) => c.args.roomId)).toEqual([dm.id, social.id]);
    expect(String(posts[0]?.args.body)).toMatch(
      /^Can you draft this\?\n\n> ↪ \*\*Forwarded\*\* from You in #general · Today .+\n>\n> Post something on LinkedIn$/,
    );
    expect(screen.queryByRole("dialog", { name: "Forward message" })).toBeNull();
  });

  it("forwards only the selected text", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    const composer = await createRoom(user, "general");
    await user.type(composer, "Only 2.9% paid{Enter}");
    const node = (await screen.findByText("Only 2.9% paid")).firstChild as Text;
    const range = document.createRange();
    range.setStart(node, 5);
    range.setEnd(node, 9);
    const selection = window.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent.mouseUp(document);
    fireEvent.click(within(await screen.findByRole("toolbar")).getByRole("button", { name: "Forward" }));

    const dialog = await screen.findByRole("dialog", { name: "Forward message" });
    expect(within(dialog).getByText("· selected text")).toBeTruthy();
    await user.type(within(dialog).getByRole("combobox", { name: "Forward to" }), "claude{Enter}");
    await user.click(within(dialog).getByRole("button", { name: "Forward to @claude" }));
    await screen.findByText("Forwarded to @claude");
    expect(String(db.calls.filter((c) => c.cmd === "post_message").at(-1)?.args.body)).toMatch(/\n> 2\.9%$/);
  });
});

describe("describeWhen", () => {
  it("says when a job runs", () => {
    expect(describeWhen({ repeat: "daily", time: "09:00", date: null, weekday: null })).toBe(
      "Every day at 09:00",
    );
    expect(describeWhen({ repeat: "weekdays", time: "08:15", date: null, weekday: null })).toBe(
      "Weekdays at 08:15",
    );
    expect(describeWhen({ repeat: "weekly", time: "18:00", date: null, weekday: 6 })).toBe(
      "Every Sunday at 18:00",
    );
    expect(describeWhen({ repeat: "once", time: "07:00", date: "2026-12-24", weekday: null })).toMatch(
      /^Once on .*2026 at 07:00$/,
    );
  });
});

describe("files", () => {
  const room = (id: string, name: string, dmAgentId: string | null = null): Room => ({
    id,
    name,
    topic: "",
    createdAt: 1,
    lastActivityAt: 1,
    dmAgentId,
    agentIds: [],
    archivedAt: null,
    instructions: "",
    workingDir: null,
    defaultAgentId: null,
  });
  const sent = (id: string, roomId: string, names: string[], threadId: string | null = null): Message => ({
    id,
    roomId,
    author: { kind: "me" },
    body: "",
    createdAt: Number(id.slice(1)) * 1000,
    status: "complete",
    steps: [],
    error: null,
    hops: 0,
    errorAction: null,
    threadId,
    replyCount: 0,
    lastReplyAt: null,
    attachments: names.map((name, i) => ({
      id: `${id}-f${i}`,
      name,
      mime: name.endsWith(".png") ? "image/png" : name.endsWith(".pdf") ? "application/pdf" : "",
      size: 2048,
    })),
    scheduleId: null,
    scheduleTitle: null,
    pinnedAt: null,
    effort: null,
    artifacts: [],
    todos: [],
  });

  it("sorts files by type", () => {
    expect(fileKind({ name: "shot.PNG", mime: "image/png" })).toBe("image");
    expect(fileKind({ name: "report.pdf", mime: "application/pdf" })).toBe("document");
    expect(fileKind({ name: "notes.md", mime: "text/markdown" })).toBe("document");
    expect(fileKind({ name: "data.csv", mime: "text/csv" })).toBe("code");
    expect(fileKind({ name: "archive.zip", mime: "application/zip" })).toBe("other");
    const files = [
      { attachment: { id: "1", name: "Q4 report.pdf", mime: "application/pdf", size: 1 }, roomId: "r1" },
      { attachment: { id: "2", name: "shot.png", mime: "image/png", size: 1 }, roomId: "r2" },
    ].map((f) => ({ ...f, messageId: "m", threadId: null, sentAt: 1, onDisk: true }));
    const place = (id: string) => (id === "r1" ? "#finance" : "@vault");
    const names = (q: Parameters<typeof filterFiles>[1]) =>
      filterFiles(files, q, place).map((f) => f.attachment.name);
    expect(names({ query: "q4 finance", kind: "all", roomId: "all" })).toEqual(["Q4 report.pdf"]);
    expect(names({ query: "", kind: "image", roomId: "all" })).toEqual(["shot.png"]);
    expect(names({ query: "", kind: "all", roomId: "r1" })).toEqual(["Q4 report.pdf"]);
    expect(names({ query: "vault", kind: "document", roomId: "all" })).toEqual([]);
  });

  it("lists every sent file, filters them, and opens where each was sent", async () => {
    const db = mockBackend({
      accounts: [account],
      agents: [agent("a1", "vault")],
      rooms: [room("r1", "general"), room("r2", "vault", "a1")],
      messages: [
        sent("m1", "r1", ["shot.png", "old.csv"]),
        sent("m2", "r2", ["report.pdf"]),
        sent("m3", "r2", ["reply.pdf"], "m2"),
      ],
      missing: ["m1-f1"],
    });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Files" }));
    const list = await screen.findByRole("list", { name: "Files" });
    const items = () => within(list).queryAllByRole("listitem");
    await waitFor(() => expect(items()).toHaveLength(4));
    expect(screen.getByText(/^4 files · 8 KB$/)).toBeTruthy();
    // Newest first, with where each was sent.
    expect(items()[0]?.textContent).toMatch(/reply\.pdf.*@vault · in a thread/);
    expect(items()[3]?.textContent).toMatch(/old\.csv.*#general.*No longer on this Mac/);
    expect(
      within(items()[3] as HTMLElement).getByRole("button", { name: "Show old.csv in Finder" }),
    ).toHaveProperty("disabled", true);

    await user.type(screen.getByLabelText("Search files"), "report");
    await waitFor(() => expect(items()).toHaveLength(1));
    await user.clear(screen.getByLabelText("Search files"));
    await user.selectOptions(screen.getByLabelText("Type"), "image");
    await waitFor(() =>
      expect(items().map((li) => li.textContent)).toEqual([expect.stringMatching(/shot\.png/)]),
    );
    await user.selectOptions(screen.getByLabelText("Type"), "all");
    await user.selectOptions(screen.getByLabelText("Sent in"), "r2");
    await waitFor(() => expect(items()).toHaveLength(2));

    await user.click(screen.getByRole("button", { name: "Show report.pdf in Finder" }));
    expect(db.calls.find((c) => c.cmd === "reveal_attachment")?.args).toEqual({ id: "m2-f0" });
    await user.click(screen.getByRole("button", { name: /^report\.pdf/ }));
    expect(db.calls.find((c) => c.cmd === "open_attachment")?.args).toEqual({ id: "m2-f0" });
    const openMessage = vi.spyOn(useApp.getState(), "openMessage");
    await user.click(screen.getByRole("button", { name: "Go to the message with reply.pdf" }));
    expect(openMessage).toHaveBeenCalledWith("r2", "m3", "m2");
    openMessage.mockRestore();
  });

  it("filters files by when they were sent, to the minute", () => {
    const at = (text: string) => new Date(text).getTime();
    const files = [
      ["early.txt", at("2026-12-20T09:00:00")],
      ["noon.txt", at("2026-12-21T12:00:30")],
      ["late.txt", at("2026-12-21T23:59:59.500")],
    ].map(([name, sentAt]) => ({
      attachment: { id: String(name), name: String(name), mime: "", size: 1 },
      messageId: "m",
      roomId: "r1",
      threadId: null,
      sentAt: Number(sentAt),
      onDisk: true,
    }));
    const names = (range: Partial<DateRange>) =>
      filterFiles(
        files,
        { query: "", kind: "all", roomId: "all", range: { ...ANY_TIME, ...range } },
        () => "",
      ).map((f) => f.attachment.name);
    expect(names({})).toHaveLength(3);
    expect(names({ fromDate: "2026-12-21" })).toEqual(["noon.txt", "late.txt"]);
    // To without a time is the whole day; with one, that whole minute.
    expect(names({ toDate: "2026-12-21" })).toHaveLength(3);
    expect(names({ toDate: "2026-12-21", toTime: "12:00" })).toEqual(["early.txt", "noon.txt"]);
    expect(names({ fromDate: "2026-12-21", fromTime: "12:01" })).toEqual(["late.txt"]);
    expect(names({ fromDate: "2026-12-22", toDate: "2026-12-20" })).toEqual([]);
  });

  it("shows files in pages, finds one by name and date, and deletes it", async () => {
    const many = Array.from({ length: 30 }, (_, i) => sent(`m${i + 10}`, "r1", [`file-${i}.txt`]));
    const only = many[0] as Message;
    only.createdAt = new Date("2026-12-01T10:00:00").getTime();
    const db = mockBackend({ accounts: [account], rooms: [room("r1", "general")], messages: many });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(await within(nav).findByRole("button", { name: "general" }));
    await screen.findByText("file-0.txt");
    await user.click(within(nav).getByRole("button", { name: "Files" }));
    const items = () => within(screen.getByRole("list", { name: "Files" })).queryAllByRole("listitem");
    await screen.findByRole("list", { name: "Files" });
    await waitFor(() => expect(items()).toHaveLength(25));
    const pages = screen.getByRole("navigation", { name: "Pages of files" });
    expect(pages.textContent).toMatch(/1–25 of 30.*Page 1 of 2/);
    await user.click(within(pages).getByRole("button", { name: "Next page" }));
    expect(items()).toHaveLength(5);
    expect(pages.textContent).toMatch(/26–30 of 30.*Page 2 of 2/);
    expect(within(pages).getByRole("button", { name: "Next page" })).toHaveProperty("disabled", true);

    // A search starts again from the first page.
    await user.type(screen.getByLabelText("Search files"), "file-2");
    await waitFor(() => expect(items()).toHaveLength(11));
    await user.clear(screen.getByLabelText("Search files"));
    await waitFor(() => expect(items()).toHaveLength(25));
    await user.selectOptions(screen.getByLabelText("Per page"), "50");
    expect(items()).toHaveLength(30);

    await user.click(screen.getByRole("button", { name: "Date sent: Any date" }));
    expect(screen.getByLabelText("From time")).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("From time"), { target: { value: "09:30" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-01" } });
    await waitFor(() => expect(items()).toHaveLength(1));
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Delete file-0.txt" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete file-0.txt?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(db.calls.some((c) => c.cmd === "delete_file")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Delete file-0.txt" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("No files match.")).toBeTruthy();
    expect(db.calls.find((c) => c.cmd === "delete_file")?.args).toEqual({ id: "m10-f0" });
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(items()).toHaveLength(29);

    // Its message stays, and says what happened.
    await user.click(within(nav).getByRole("button", { name: "general" }));
    expect(await screen.findByText("The files in this message were deleted.")).toBeTruthy();
    expect(screen.queryByText("file-0.txt")).toBeNull();
  });

  it("explains the page when nothing was sent", async () => {
    mockBackend();
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Files" }));
    expect(await screen.findByRole("heading", { name: "No files yet" })).toBeTruthy();
  });
});

describe("sidebar sections", () => {
  it("folds a section, keeps what is open in it, and remembers it", async () => {
    const room = (id: string, name: string, dmAgentId: string | null = null): Room => ({
      id,
      name,
      topic: "",
      createdAt: 1,
      lastActivityAt: 1,
      dmAgentId,
      agentIds: [],
      archivedAt: null,
      instructions: "",
      workingDir: null,
      defaultAgentId: null,
    });
    mockBackend({
      accounts: [account],
      agents: [agent("a1", "vault")],
      rooms: [room("r1", "general"), room("r2", "design"), room("r3", "vault", "a1")],
    });
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await within(nav).findByRole("button", { name: "design" });
    await user.click(within(nav).getByRole("button", { name: "general" }));

    const rooms = within(nav).getByRole("button", { name: "Rooms" });
    expect(rooms.getAttribute("aria-expanded")).toBe("true");
    await user.click(rooms);
    expect(rooms.getAttribute("aria-expanded")).toBe("false");
    // The open room stays visible; the others are hidden.
    expect(within(nav).getByRole("button", { name: "general" })).toBeTruthy();
    expect(within(nav).queryByRole("button", { name: "design" })).toBeNull();

    await user.click(within(nav).getByRole("button", { name: "Direct messages" }));
    expect(within(nav).queryByRole("button", { name: /@vault/ })).toBeNull();
    await user.click(within(nav).getByRole("button", { name: "Workspace" }));
    expect(within(nav).queryByRole("button", { name: "Schedule" })).toBeNull();
    expect(localStorage.getItem("goni.sidebarCollapsed")).toBe('["rooms","dms","workspace"]');

    // Folded sections stay folded after a restart, and unfold again.
    unmount();
    render(<App />);
    const again = await screen.findByRole("navigation", { name: "Workspace" });
    expect(within(again).getByRole("button", { name: "Rooms" }).getAttribute("aria-expanded")).toBe("false");
    await user.click(within(again).getByRole("button", { name: "Workspace" }));
    expect(within(again).getByRole("button", { name: "Schedule" })).toBeTruthy();
  });
});

describe("favorites", () => {
  const room = (id: string, name: string, dmAgentId: string | null = null): Room => ({
    id,
    name,
    topic: "",
    createdAt: 1,
    lastActivityAt: 1,
    dmAgentId,
    agentIds: [],
    archivedAt: null,
    instructions: "",
    workingDir: null,
    defaultAgentId: null,
  });
  const names = (listId: string) =>
    Array.from(document.getElementById(listId)?.querySelectorAll("li") ?? []).map((li) =>
      li.querySelector("button")?.textContent?.trim(),
    );

  it("stars rooms and agents into their own section, and unstars them", async () => {
    const db = mockBackend({
      accounts: [account],
      agents: [agent("a1", "vault"), agent("a2", "scout")],
      rooms: [room("r1", "general"), room("r2", "design"), room("r3", "vault", "a1")],
    });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await within(nav).findByRole("button", { name: "design" });
    expect(within(nav).queryByRole("button", { name: "Favorites" })).toBeNull();

    // From the sidebar: a room, and an agent's direct messages.
    await user.click(within(nav).getByRole("button", { name: "Add #design to favorites" }));
    await user.click(within(nav).getByRole("button", { name: "Add @vault to favorites" }));
    expect(within(nav).getByRole("button", { name: "Favorites" })).toBeTruthy();
    expect(names("sidebar-favorites")).toEqual(["design", "@vault"]);
    expect(names("sidebar-rooms")).toEqual(["general"]);
    expect(names("sidebar-dms")).toEqual([]);

    // From the room header.
    await user.click(within(nav).getByRole("button", { name: "general" }));
    const title = await screen.findByRole("heading", { level: 1, name: "general" });
    const header = title.closest("header") as HTMLElement;
    await user.click(within(header).getByRole("button", { name: "Add #general to favorites" }));
    expect(within(header).getByRole("button", { name: "Remove #general from favorites" })).toHaveProperty(
      "ariaPressed",
      "true",
    );
    expect(names("sidebar-favorites")).toEqual(["design", "general", "@vault"]);

    // From the Agents page: an agent with no conversation yet opens one when clicked.
    await user.click(within(nav).getByRole("button", { name: "Agents" }));
    await user.click(await screen.findByRole("button", { name: "Add @scout to favorites" }));
    expect(names("sidebar-favorites")).toEqual(["design", "general", "@vault", "@scout"]);
    await user.click(within(nav).getByRole("button", { name: /^@scout/ }));
    await waitFor(() =>
      expect(db.calls.some((c) => c.cmd === "open_dm" && c.args.agentId === "a2")).toBe(true),
    );
    expect(JSON.parse(localStorage.getItem("goni.favorites") ?? "{}")).toEqual({
      rooms: ["r2", "r1"],
      agents: ["a1", "a2"],
    });

    // Unstarring puts it back where it was.
    await user.click(within(nav).getByRole("button", { name: "Remove #design from favorites" }));
    expect(names("sidebar-rooms")).toEqual(["design"]);
  });
});

describe("@all", () => {
  it("offers @all first, for every agent in the room", async () => {
    mockBackend({
      accounts: [account],
      agents: [agent("a1", "claude"), agent("a2", "reviewer"), agent("a3", "writer")],
    });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().agents).toHaveLength(3));
    const composer = await createRoom(user, "general", ["claude", "reviewer"]);
    await user.type(composer, "morning @a");
    const options = within(await screen.findByRole("listbox", { name: "Agents" })).getAllByRole("option");
    expect(options[0]?.textContent).toBe("@allAll 2 agents in this room");
    await user.keyboard("{Enter}");
    expect(composer.value).toBe("morning @all ");
  });
});

describe("unread messages", () => {
  const room = (id: string, extra: Partial<Room> = {}): Room => ({
    id,
    name: id,
    topic: "",
    instructions: "",
    workingDir: null,
    defaultAgentId: null,
    agentIds: ["g"],
    dmAgentId: null,
    archivedAt: null,
    createdAt: 1,
    lastActivityAt: 1,
    ...extra,
  });
  // Ids are remembered once seen, so every test uses its own.
  let n = 0;
  const unread = (roomId: string, threadId: string | null = null): UnreadMessage => ({
    messageId: `unread-${++n}`,
    roomId,
    threadId,
  });
  const finished = (m: UnreadMessage): Message => ({
    id: m.messageId,
    roomId: m.roomId,
    threadId: m.threadId,
    author: { kind: "agent", id: "g" },
    body: "Done.",
    createdAt: 5,
    status: "complete",
    steps: [],
    error: null,
    hops: 0,
    errorAction: null,
    replyCount: 0,
    lastReplyAt: null,
    attachments: [],
    scheduleId: null,
    scheduleTitle: null,
    pinnedAt: null,
    effort: null,
    artifacts: [],
    todos: [],
  });
  const nav = () => within(screen.getByRole("navigation", { name: "Workspace" }));
  let focused = true;
  beforeEach(() => {
    focused = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    localStorage.setItem("goni.lastRoomId", "alpha");
    return () => {
      vi.restoreAllMocks();
      localStorage.removeItem("goni.lastRoomId");
    };
  });

  it("counts them per room, clears a room when I open it and all of them at once", async () => {
    const db = mockBackend({
      rooms: [room("alpha"), room("beta"), room("gamma")],
      unread: [unread("alpha"), unread("beta"), unread("beta"), unread("gamma"), unread("gamma", "t")],
    });
    const user = userEvent.setup();
    render(<App />);
    const beta = await nav().findByRole("button", { name: "beta 2 unread messages" });
    expect(nav().getByRole("button", { name: "gamma 2 unread messages, 1 of them in threads" })).toBeTruthy();
    // The room I'm in is read right away.
    expect(nav().getByRole("button", { name: "alpha" })).toBeTruthy();
    await waitFor(() => expect(db.unread).toHaveLength(4));

    await user.click(beta);
    await waitFor(() => expect(nav().getByRole("button", { name: "beta" })).toBeTruthy());
    // A thread's reply stays unread until its thread is opened.
    await user.click(nav().getByRole("button", { name: /^gamma/ }));
    expect(await nav().findByRole("button", { name: "gamma 1 unread message, in threads" })).toBeTruthy();
    await user.click(nav().getByRole("button", { name: "Mark all in Rooms as read" }));
    await waitFor(() => expect(db.unread).toHaveLength(0));
    expect(nav().getByRole("button", { name: "gamma" })).toBeTruthy();
    expect(nav().queryByRole("button", { name: /^Mark all/ })).toBeNull();
  });

  it("shows new ones as they finish, also in the open room while I'm in another app", async () => {
    const db = mockBackend({ rooms: [room("alpha"), room("beta")] });
    // Strict mode subscribes twice, as in development.
    render(<App />, { reactStrictMode: true });
    await nav().findByRole("button", { name: "beta" });
    await waitFor(() => expect(db.calls.some((c) => c.cmd === "list_unread")).toBe(true));
    const arrive = async (m: UnreadMessage) => {
      db.unread.push(m);
      await act(() => emit("message-changed", finished(m)));
    };
    await arrive(unread("beta"));
    expect(await nav().findByRole("button", { name: "beta 1 unread message" })).toBeTruthy();
    // On screen: read at once.
    await arrive(unread("alpha"));
    await waitFor(() => expect(db.unread.map((m) => m.roomId)).toEqual(["beta"]));
    expect(nav().getByRole("button", { name: "alpha" })).toBeTruthy();

    focused = false;
    await arrive(unread("alpha"));
    expect(await nav().findByRole("button", { name: "alpha 1 unread message" })).toBeTruthy();
    focused = true;
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(nav().getByRole("button", { name: "alpha" })).toBeTruthy());
  });

  it("keeps a folded section's count on its title", async () => {
    mockBackend({ rooms: [room("alpha"), room("beta")], unread: [unread("beta")] });
    const user = userEvent.setup();
    render(<App />);
    await nav().findByRole("button", { name: "beta 1 unread message" });
    await user.click(nav().getByRole("button", { name: "Rooms" }));
    expect(nav().getByRole("button", { name: "Rooms 1 unread message" })).toBeTruthy();
    await user.click(nav().getByRole("button", { name: "Rooms 1 unread message" }));
  });

  it("clears a multi-threaded agent's chats one by one", async () => {
    const db = mockBackend({ rooms: [room("alpha"), room("dm", { dmAgentId: "g" })] });
    db.agents = [
      { ...fromForm({ name: "helper", threaded: true } as AgentForm_Deserialize), id: "g", createdAt: 1 },
    ];
    db.messages = ["one", "two"].map((id) => ({
      ...finished({ messageId: id, roomId: "dm", threadId: null }),
      author: { kind: "me" as const },
      body: `Chat ${id}`,
    }));
    db.unread = [unread("dm", "one"), unread("dm", "two")];
    const user = userEvent.setup();
    render(<App />);
    await user.click(await nav().findByRole("button", { name: /^@helper.* 2 unread messages$/ }));
    await user.click(await screen.findByRole("button", { name: "Chat one 1 unread message" }));
    await waitFor(() => expect(db.unread.map((m) => m.threadId)).toEqual(["two"]));
    expect(screen.getByRole("button", { name: "Chat two 1 unread message" })).toBeTruthy();
    expect(nav().getByRole("button", { name: /^@helper.* 1 unread message$/ })).toBeTruthy();
  });
});

describe("archived rooms", () => {
  it("archives a room out of the sidebar, keeps it readable, and brings it back", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "launch");
    const nav = screen.getByRole("navigation", { name: "Workspace" });
    expect(within(nav).queryByRole("button", { name: /^Archived/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Room options" }));
    await user.click(await screen.findByRole("menuitem", { name: /Archive room/ }));
    await waitFor(() => expect(db.rooms[0]?.archivedAt).not.toBeNull());
    expect(within(nav).queryByRole("button", { name: "launch" })).toBeNull();
    // Still open, but read-only.
    expect(await screen.findByText("#launch is archived.")).toBeTruthy();
    expect(screen.queryByLabelText("Message #launch")).toBeNull();
    expect(useApp.getState().notice).toBe("Archived #launch");

    await user.click(within(nav).getByRole("button", { name: "Archived (1)" }));
    const list = await screen.findByRole("list", { name: "Archived rooms" });
    expect(within(list).getByText("launch")).toBeTruthy();
    await user.click(within(list).getByRole("button", { name: "Unarchive #launch" }));
    await waitFor(() => expect(within(nav).getByRole("button", { name: "launch" })).toBeTruthy());
    expect(db.rooms[0]?.archivedAt).toBeNull();
    expect(await screen.findByRole("heading", { name: "No archived rooms" })).toBeTruthy();
  });
});

describe("artifacts", () => {
  const room: Room = {
    id: "r1",
    name: "launch",
    topic: "",
    createdAt: 1,
    lastActivityAt: 1,
    dmAgentId: null,
    agentIds: ["a1"],
    archivedAt: null,
    instructions: "",
    workingDir: null,
    defaultAgentId: null,
  };
  const artifact = (
    id: string,
    type: Artifact["type"],
    title: string,
    extra: Partial<Artifact> = {},
  ): Artifact => ({
    id,
    type,
    format: { document: "markdown", code: "text", website: "html", diagram: "mermaid" }[type],
    title,
    description: "",
    language: type === "code" ? "python" : null,
    filename: null,
    roomId: "r1",
    threadId: null,
    messageId: "m1",
    createdBy: { kind: "agent", id: "a1" },
    updatedBy: { kind: "agent", id: "a1" },
    currentVersion: 1,
    size: 10,
    createdAt: 1000,
    updatedAt: 1000,
    archivedAt: null,
    metadata: {},
    ...extra,
  });
  const reply: Message = {
    id: "m1",
    roomId: "r1",
    author: { kind: "agent", id: "a1" },
    body: "Here is the plan.",
    createdAt: 1000,
    status: "complete",
    steps: [],
    error: null,
    hops: 0,
    errorAction: null,
    threadId: null,
    replyCount: 0,
    lastReplyAt: null,
    attachments: [],
    scheduleId: null,
    scheduleTitle: null,
    pinnedAt: null,
    effort: null,
    artifacts: [{ id: "x1", type: "document", title: "Launch plan", description: "The Q4 plan", version: 2 }],

    todos: [],
  };

  function setup(artifacts: Backend["artifacts"]) {
    useArtifacts.setState({ byRoom: {}, all: null, open: null, fullscreen: false, library: {}, changes: {} });
    const db = mockBackend({
      accounts: [account],
      agents: [agent("a1", "claude")],
      rooms: [room],
      messages: [reply],
      artifacts,
    });
    useApp.setState({ selectedRoomId: "r1" });
    return db;
  }

  it("opens a reply's artifact card in the panel, rendered and as source", async () => {
    const db = setup([
      {
        artifact: artifact("x1", "document", "Launch plan", { currentVersion: 2 }),
        versions: ["# Old", "# Launch\n\n**Ship** it"],
      },
    ]);
    const user = userEvent.setup();
    render(<App />);
    const card = await screen.findByRole("button", { name: "Open artifact Launch plan" });
    expect(card.textContent).toMatch(/Document · Version 2 · The Q4 plan/);
    await user.click(card);

    const panel = await screen.findByRole("complementary", { name: "Artifact: Launch plan" });
    expect(await within(panel).findByRole("heading", { name: "Launch" })).toBeTruthy();
    expect(within(panel).getByText("Ship").tagName).toBe("STRONG");
    expect(within(panel).getByText("v2")).toBeTruthy();

    await user.click(within(panel).getByRole("tab", { name: "Source" }));
    await waitFor(() => expect(panel.querySelector(".cm-content")?.textContent).toContain("**Ship** it"));

    await user.click(within(panel).getByRole("button", { name: "Download Launch-plan.md" }));
    const download = db.calls.find((c) => c.cmd === "save_download");
    expect(download?.args.name).toBe("Launch-plan.md");
    expect(atob(String(download?.args.data))).toBe("# Launch\n\n**Ship** it");

    await user.click(within(panel).getByRole("button", { name: "Close artifact" }));
    expect(screen.queryByRole("complementary", { name: /^Artifact/ })).toBeNull();
  });

  it("runs websites on their own origin in a sandbox without access to Goni", async () => {
    setup([{ artifact: artifact("x2", "website", "Calculator"), versions: ["<h1>Calc</h1>"] }]);
    render(<App />);
    act(() => useArtifacts.getState().openArtifact("x2"));
    const frame = await waitFor(() => {
      const found = document.querySelector("iframe");
      if (!found) throw new Error("no iframe yet");
      return found;
    });
    expect(frame.title).toBe("Calculator");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-modals");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(frame.getAttribute("src")).toBe("goni-artifact://localhost/x2/1");
    expect(frame.getAttribute("srcdoc")).toBeNull();
  });

  it("draws diagrams as an image and explains errors", async () => {
    setup([
      { artifact: artifact("x3", "diagram", "Flow"), versions: ["flowchart LR\n  A --> B"] },
      { artifact: artifact("x4", "diagram", "Broken"), versions: ["flowchart LR\n  oops"] },
    ]);
    render(<App />);
    act(() => useArtifacts.getState().openArtifact("x3"));
    const image = (await screen.findByRole("img", { name: "Flow" })) as HTMLImageElement;
    expect(image.src.startsWith("data:image/svg+xml;base64,")).toBe(true);
    // Sized from its viewBox, so it draws the same in the panel and in a PNG.
    expect(atob(image.src.split(",")[1] ?? "")).toContain('width="120" height="40"');

    act(() => useArtifacts.getState().openArtifact("x4"));
    expect(await screen.findByText("This diagram has an error and cannot be drawn.")).toBeTruthy();
    expect(screen.getByText(/unexpected oops/)).toBeTruthy();
  });

  it("saves an edit against the version it started from and keeps it on a conflict", async () => {
    const db = setup([{ artifact: artifact("x5", "code", "fetch users"), versions: ["print(1)"] }]);
    render(<App />);
    act(() => useArtifacts.getState().openArtifact("x5", null, "edit"));
    const panel = await screen.findByRole("complementary", { name: "Artifact: fetch users" });
    const save = await within(panel).findByRole("button", { name: "Save version" });
    expect(save).toHaveProperty("disabled", true);

    // An agent saves version 2 while I edit version 1: my save must not overwrite it.
    db.artifacts[0]?.versions.push("print(2)");
    if (db.artifacts[0]) db.artifacts[0].artifact.currentVersion = 2;
    const editor = panel.querySelector(".cm-content") as HTMLElement;
    await waitFor(() => expect(editor.textContent).toBe("print(1)"));
    act(() => {
      const view = EditorView.findFromDOM(editor);
      view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "print(3)" } });
    });
    await waitFor(() => expect(save).toHaveProperty("disabled", false));
    fireEvent.click(save);
    expect(await within(panel).findByText(/while you were editing/)).toBeTruthy();
    const update = db.calls.find((c) => c.cmd === "update_artifact");
    expect(update?.args).toMatchObject({ id: "x5", baseVersion: 1, changes: { content: "print(3)" } });
    expect(db.artifacts[0]?.versions).toEqual(["print(1)", "print(2)"]);
  });

  it("lists versions and restores one as a new version", async () => {
    const db = setup([
      { artifact: artifact("x6", "document", "Notes", { currentVersion: 2 }), versions: ["first", "second"] },
    ]);
    const user = userEvent.setup();
    render(<App />);
    act(() => useArtifacts.getState().openArtifact("x6", null, "history"));
    const versions = await screen.findByRole("list", { name: "Versions" });
    await waitFor(() => expect(within(versions).getAllByRole("listitem")).toHaveLength(2));
    expect(within(versions).getAllByRole("listitem")[0]?.textContent).toMatch(/v2You.*Current/);
    expect(within(versions).getAllByRole("listitem")[1]?.textContent).toMatch(/v1@claude/);

    await user.click(within(versions).getByRole("button", { name: "Restore version 1" }));
    await waitFor(() => expect(db.artifacts[0]?.versions).toEqual(["first", "second", "first"]));
    expect(db.calls.find((c) => c.cmd === "restore_artifact_version")?.args).toEqual({
      id: "x6",
      version: 1,
      baseVersion: 2,
    });
    expect(useApp.getState().notice).toBe("Restored version 1 as version 3");
  });

  it("shows the room's library with search, filters and actions", async () => {
    const db = setup([
      { artifact: artifact("x1", "document", "Launch plan", { updatedAt: 3000 }), versions: ["# Plan"] },
      { artifact: artifact("x2", "code", "fetch users", { updatedAt: 2000 }), versions: ["print(1)"] },
      { artifact: artifact("x3", "diagram", "Old flow", { archivedAt: 5 }), versions: ["flowchart LR"] },
    ]);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("tab", { name: "Artifacts 2" }));
    const list = await screen.findByRole("list", { name: "Artifacts" });
    const titles = () =>
      within(list)
        .queryAllByRole("button", { name: /^Open artifact/ })
        .map((b) => b.getAttribute("aria-label"));
    await waitFor(() => expect(titles()).toEqual(["Open artifact Launch plan", "Open artifact fetch users"]));
    expect(screen.queryByLabelText("Message #launch")).toBeNull();

    await user.type(screen.getByLabelText("Search artifacts"), "fetch");
    await waitFor(() => expect(titles()).toEqual(["Open artifact fetch users"]));
    await user.clear(screen.getByLabelText("Search artifacts"));
    await user.selectOptions(screen.getByLabelText("Type"), "document");
    await waitFor(() => expect(titles()).toEqual(["Open artifact Launch plan"]));
    await user.selectOptions(screen.getByLabelText("Type"), "all");
    await user.selectOptions(screen.getByLabelText("Sort"), "title");
    await waitFor(() => expect(titles()).toEqual(["Open artifact fetch users", "Open artifact Launch plan"]));

    await user.click(screen.getByRole("button", { name: "Options for fetch users" }));
    await user.click(await screen.findByRole("menuitem", { name: /Archive/ }));
    await waitFor(() => expect(db.artifacts[1]?.artifact.archivedAt).not.toBeNull());
    await waitFor(() => expect(titles()).toEqual(["Open artifact Launch plan"]));
    await user.click(screen.getByLabelText(/^Archived/));
    await waitFor(() => expect(titles()).toEqual(["Open artifact fetch users", "Open artifact Old flow"]));

    await user.click(screen.getByRole("tab", { name: "Messages" }));
    expect(await screen.findByLabelText("Message #launch")).toBeTruthy();
  });

  it("filters artifacts by words, type, place, author and archive", () => {
    const list = [
      artifact("x1", "document", "Launch plan", { description: "Q4 goals" }),
      artifact("x2", "code", "fetch users", { roomId: "r2", createdBy: { kind: "me" } }),
      artifact("x3", "diagram", "Old flow", { archivedAt: 5 }),
    ];
    const place = (id: string) => (id === "r1" ? "#launch" : "#data");
    const none: ArtifactFilters = { query: "", kind: "all", roomId: "all", author: "all", archived: false };
    const ids = (f: Partial<ArtifactFilters>) =>
      filterArtifacts(list, { ...none, ...f }, place).map((a) => a.id);
    expect(ids({})).toEqual(["x1", "x2"]);
    expect(ids({ query: "q4" })).toEqual(["x1"]);
    expect(ids({ query: "#data" })).toEqual(["x2"]);
    expect(ids({ kind: "code" })).toEqual(["x2"]);
    expect(ids({ roomId: "r1" })).toEqual(["x1"]);
    expect(ids({ author: "me" })).toEqual(["x2"]);
    expect(ids({ author: "a1" })).toEqual(["x1"]);
    expect(ids({ archived: true })).toEqual(["x3"]);
    // The name it downloads as, even when the agent gave none.
    expect(ids({ query: "fetch-users.py" })).toEqual(["x2"]);
    const dated = [artifact("x1", "document", "Plan", { updatedAt: new Date("2026-12-21T12:00").getTime() })];
    const on = (fromDate: string) =>
      filterArtifacts(dated, { ...none, range: { ...ANY_TIME, fromDate } }, place).length;
    expect([on("2026-12-21"), on("2026-12-22")]).toEqual([1, 0]);
  });

  it("deletes an artifact for good from the Artifacts page, in pages", async () => {
    const db = setup(
      Array.from({ length: 27 }, (_, i) => ({
        artifact: artifact(`x${i}`, "document", `Doc ${i}`, { updatedAt: 1000 - i }),
        versions: ["# Doc"],
      })),
    );
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Artifacts" }));
    const list = await screen.findByRole("list", { name: "Artifacts" });
    const items = () => within(list).queryAllByRole("listitem");
    await waitFor(() => expect(items()).toHaveLength(25));
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(items()).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Open artifact Doc 26" }));
    await screen.findByRole("complementary", { name: "Artifact: Doc 26" });

    const remove = async (title: string) => {
      await user.click(screen.getByRole("button", { name: `Delete ${title}` }));
      const dialog = await screen.findByRole("dialog", { name: `Delete ${title}?` });
      await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    };
    await remove("Doc 26");
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(db.artifacts).toHaveLength(26);
    // The panel it was open in closes.
    expect(useArtifacts.getState().open).toBeNull();
    // Emptying the last page goes back to the one before.
    await remove("Doc 25");
    await waitFor(() => expect(items()).toHaveLength(25));
    expect(screen.queryByRole("navigation", { name: "Pages of artifacts" })).toBeNull();
  });

  it("lists every artifact in Goni on the Artifacts page and opens them there", async () => {
    const db = setup([
      { artifact: artifact("x1", "document", "Launch plan", { updatedAt: 3000 }), versions: ["# Plan"] },
      {
        artifact: artifact("x2", "code", "fetch users", { roomId: "r2", messageId: null, updatedAt: 2000 }),
        versions: ["print(1)"],
      },
    ]);
    db.rooms.push({ ...room, id: "r2", name: "data" });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Artifacts" }));
    const list = await screen.findByRole("list", { name: "Artifacts" });
    const items = () => within(list).queryAllByRole("listitem");
    await waitFor(() => expect(items()).toHaveLength(2));
    expect(items()[0]?.textContent).toMatch(/Launch plan.*Document · v1.*@claude in #launch/);
    expect(items()[1]?.textContent).toMatch(/fetch users.*python · v1.*#data/);
    expect(screen.getByText("2 artifacts")).toBeTruthy();

    await user.selectOptions(screen.getByLabelText("Made in"), "r2");
    await waitFor(() => expect(items()).toHaveLength(1));
    await user.selectOptions(screen.getByLabelText("Made in"), "all");

    // Opens beside the page; new artifacts appear as they are made.
    await user.click(within(list).getByRole("button", { name: "Open artifact Launch plan" }));
    expect(await screen.findByRole("complementary", { name: "Artifact: Launch plan" })).toBeTruthy();
    await act(() =>
      emit("artifact-changed", {
        artifact: artifact("x9", "website", "Calculator", { updatedAt: 9000 }),
        change: "created",
      }),
    );
    await waitFor(() => expect(items()).toHaveLength(3));
    expect(items()[0]?.textContent).toMatch(/Calculator/);

    await user.click(within(list).getByRole("button", { name: "Download fetch users" }));
    await waitFor(() =>
      expect(db.calls.find((c) => c.cmd === "save_download")?.args.name).toBe("fetch-users.py"),
    );
    // With no message to go to, it opens its room's library.
    await user.click(within(list).getByRole("button", { name: "Go to where fetch users was made" }));
    await waitFor(() => expect(useApp.getState().selectedRoomId).toBe("r2"));
    expect(useApp.getState().view).toBe("room");
    expect(useArtifacts.getState().library.r2).toBe(true);
    expect(useArtifacts.getState().open).toBeNull();
  });

  it("keeps cards and lists current from artifact events", async () => {
    setup([{ artifact: artifact("x1", "document", "Launch plan"), versions: ["# Plan"] }]);
    render(<App />);
    await screen.findByRole("tab", { name: "Artifacts 1" });
    await act(() =>
      emit("artifact-changed", {
        artifact: artifact("x9", "code", "New script", { updatedAt: 9000 }),
        change: "created",
      }),
    );
    expect(await screen.findByRole("tab", { name: "Artifacts 2" })).toBeTruthy();
    expect(useArtifacts.getState().byRoom.r1?.map((a) => a.id)).toEqual(["x9", "x1"]);
  });
});

describe("briefing", () => {
  const room = (id: string, name: string): Room => ({
    id,
    name,
    topic: "",
    createdAt: 1,
    lastActivityAt: 1,
    dmAgentId: null,
    agentIds: ["a1", "a2"],
    archivedAt: null,
    instructions: "",
    workingDir: null,
    defaultAgentId: null,
  });
  const line = (key: string, extra: Partial<BriefingItem>): BriefingItem => ({
    key,
    at: Date.now() - 60_000,
    agentId: "a1",
    roomId: "r-dev",
    threadId: null,
    messageId: key,
    targetId: null,
    text: "",
    detail: null,
    count: 1,
    ...extra,
  });
  const full = (since: number, until: number): Briefing => ({
    ...emptyBriefing(since, until),
    conversations: [
      line("c1", { count: 4, text: "Here is the plan" }),
      line("c2", { agentId: "a2", roomId: "r-ops", text: "Ops done" }),
    ],
    artifacts: [
      line("a1", { messageId: null, targetId: "art-1", text: "Launch plan", detail: "updated", count: 2 }),
    ],
    memories: [line("mem1", { targetId: "m1", text: "Ships on Fridays" })],
    jobsRan: [line("j1", { text: "Morning news", detail: "Morning brief" })],
    failures: [line("f1", { agentId: "a2", roomId: "r-ops", threadId: "t-1", text: "Usage limit" })],
    upcoming: [line("u1", { at: Date.now() + 3_600_000, text: "Standup", targetId: "s1" })],
    pausedJobs: 2,
    questions: [line("q1", { messageId: "msg-q", text: "Should I send it now?" })],
    usage: { ...totals(""), replies: 6 },
    limits: [
      {
        accountId: account.id,
        window: {
          window: "five_hour",
          status: "allowed_warning",
          usedPercent: 85,
          resetsAt: Date.now() + 3_600_000,
        },
        plan: null,
        seenAt: Date.now(),
      },
      {
        accountId: account.id,
        window: {
          window: "seven_day",
          status: "allowed",
          usedPercent: 20,
          resetsAt: Date.now() + 86_400_000,
        },
        plan: null,
        seenAt: Date.now(),
      },
    ],
  });
  const seed = (extra: Partial<Parameters<typeof mockBackend>[0]> = {}) =>
    mockBackend({
      rooms: [room("r-dev", "dev"), room("r-ops", "ops")],
      accounts: [account],
      agents: [agent("a1", "claude"), agent("a2", "reviewer")],
      briefing: full,
      ...extra,
    });

  it("sums up what's new on Mission Control and marks it read", async () => {
    const db = seed({ briefingReadAt: Date.now() - 3 * 3_600_000 });
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "mission" }));
    const card = await screen.findByRole("region", { name: "Briefing" });
    await within(card).findByText(/5 replies in 2 conversations · 1 job ran · 1 artifact · 1 memory saved/);
    // A question, a failed reply and a limit at 85%.
    expect(card.textContent).toContain("1 decision for you · 2 problems");

    const briefingCalls = () => db.calls.filter((c) => c.cmd === "briefing");
    expect(briefingCalls()[0]?.args.since).toBe(db.briefingReadAt);
    db.briefing = emptyBriefing;
    await user.click(within(card).getByRole("button", { name: "Mark as read" }));
    await within(card).findByText(/nothing new/);
    const marked = db.calls.find((c) => c.cmd === "mark_briefing_read");
    expect(marked?.args.at).toBe(briefingCalls()[0]?.args.until);
    expect(briefingCalls().at(-1)?.args.since).toBe(marked?.args.at);

    await user.click(within(card).getByRole("button", { name: /Open briefing/ }));
    expect(useApp.getState().view).toBe("briefing");
  });

  it("lists each part on the Briefing page and opens items where they happened", async () => {
    seed();
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "briefing" }));
    await screen.findByRole("region", { name: "Needs your decision" });
    const parts = screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"));
    expect(parts).toEqual(["Needs your decision", "Problems", "Done", "Coming up", "Usage"]);
    const labels = (name: string) =>
      within(screen.getByRole("list", { name }))
        .getAllByRole("listitem")
        .map((li) => li.getAttribute("aria-label"));
    expect(labels("Questions you haven't answered")).toEqual(["@claude asked you"]);
    expect(labels("Failed replies")).toEqual(["@reviewer couldn't finish a reply"]);
    // Only the window near its limit.
    expect(labels("Usage limits")).toEqual(["Claude Max — work: 5-hour limit 85% used"]);
    expect(labels("Conversations")).toEqual(["@claude replied 4 times", "@reviewer replied"]);
    expect(labels("Artifacts")).toEqual(['@claude updated "Launch plan" (2 versions)']);
    expect(labels("Scheduled jobs in the next 24 hours")).toEqual([
      '@claude does "Standup"',
      "2 paused jobs",
    ]);
    expect(screen.getByRole("listitem", { name: "@claude asked you" }).textContent).toContain(
      "Should I send it now?",
    );

    await user.click(screen.getByRole("button", { name: /Launch plan/ }));
    expect(useApp.getState().view).toBe("artifacts");
    expect(useArtifacts.getState().open).toMatchObject({ id: "art-1" });

    act(() => useApp.setState({ view: "briefing" }));
    await user.click(await screen.findByRole("button", { name: /couldn't finish a reply/ }));
    await waitFor(() => expect(useApp.getState().selectedRoomId).toBe("r-ops"));
    expect(useApp.getState().openThreadId).toBe("t-1");

    act(() => useApp.setState({ view: "briefing" }));
    await user.click(await screen.findByRole("button", { name: /2 paused jobs/ }));
    expect(useApp.getState().view).toBe("schedule");
  });

  it("switches periods and says when nothing happened", async () => {
    const db = seed({ briefing: emptyBriefing });
    const user = userEvent.setup();
    render(<App />);
    act(() => useApp.setState({ view: "briefing" }));
    expect(await screen.findByText("Nothing happened in this period, and nothing needs you.")).toBeTruthy();
    // Never read: the last 24 hours.
    expect(screen.getByText(/In the last 24 hours/)).toBeTruthy();
    const last = () => db.calls.filter((c) => c.cmd === "briefing").at(-1)?.args;
    await user.click(screen.getByRole("button", { name: "Yesterday" }));
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    await waitFor(() =>
      expect(last()).toEqual({ since: midnight.getTime() - 86_400_000, until: midnight.getTime() }),
    );
    expect(screen.getByRole("button", { name: "Yesterday" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("works out each period", () => {
    const now = new Date(2026, 11, 11, 15, 30).getTime();
    const today = new Date(2026, 11, 11).getTime();
    expect(periodRange("unread", null, now)).toEqual([now - 86_400_000, now]);
    expect(periodRange("unread", 1234, now)).toEqual([1234, now]);
    expect(periodRange("today", null, now)).toEqual([today, now]);
    expect(periodRange("yesterday", null, now)).toEqual([new Date(2026, 11, 10).getTime(), today]);
    expect(periodRange("week", null, now)).toEqual([new Date(2026, 11, 5).getTime(), now]);
  });
});

describe("todo lists", () => {
  const room: Room = {
    id: "r1",
    name: "notes",
    topic: "",
    createdAt: 1,
    lastActivityAt: 1,
    dmAgentId: null,
    agentIds: ["a1"],
    archivedAt: null,
    instructions: "",
    workingDir: null,
    defaultAgentId: null,
  };
  const todo = (text: string, line: number, done = false) => ({ file: "Inbox.md", line, text, done });
  const reply: Message = {
    id: "m1",
    roomId: "r1",
    author: { kind: "agent", id: "a1" },
    body: "Here are your open todos.",
    createdAt: 1000,
    status: "complete",
    steps: [],
    error: null,
    hops: 0,
    errorAction: null,
    threadId: null,
    replyCount: 0,
    lastReplyAt: null,
    attachments: [],
    scheduleId: null,
    scheduleTitle: null,
    pinnedAt: null,
    effort: null,
    artifacts: [],
    todos: [
      {
        id: "l1",
        title: "Inbox",
        items: [todo("Call the bank", 5), todo("Pay rent", 6, true), todo("Email Ana (moved)", 7)],
      },
    ],
  };

  function setup() {
    const db = mockBackend({
      accounts: [account],
      agents: [agent("a1", "claude")],
      rooms: [room],
      messages: [structuredClone(reply)],
    });
    useApp.setState({ selectedRoomId: "r1" });
    return db;
  }

  it("ticks a todo in its file from the reply", async () => {
    const db = setup();
    const user = userEvent.setup();
    render(<App />);
    const list = await screen.findByRole("region", { name: "Inbox" });
    expect(within(list).getByText(/2 open · Inbox\.md/)).toBeTruthy();
    const bank = within(list).getByRole("checkbox", { name: "Call the bank" });
    expect((bank as HTMLInputElement).checked).toBe(false);
    expect((within(list).getByRole("checkbox", { name: "Pay rent" }) as HTMLInputElement).checked).toBe(true);

    await user.click(bank);
    await waitFor(() => expect((bank as HTMLInputElement).checked).toBe(true));
    expect(db.calls.find((c) => c.cmd === "set_todo_done")?.args).toEqual({
      listId: "l1",
      index: 0,
      done: true,
    });
    expect(within(list).getByText(/1 open/)).toBeTruthy();

    await user.click(within(list).getByRole("checkbox", { name: "Pay rent" }));
    await waitFor(() => expect(within(list).getByText(/2 open/)).toBeTruthy());
  });

  it("shows a todo's links, which open in the browser without ticking it", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    const text =
      "Read [the spec](https://example.com/spec), see https://x.dev and [[Plans#Q1|the plan]] **today**";
    const list = { id: "l9", title: "Links", items: [{ file: "Inbox.md", line: 3, text, done: false }] };
    render(<TodoLists lists={[list]} />);
    const card = screen.getByRole("region", { name: "Links" });
    const box = within(card).getByRole("checkbox", {
      name: "Read the spec, see https://x.dev and the plan today",
    });
    await user.click(within(card).getByRole("link", { name: "the spec" }));
    await user.click(within(card).getByRole("link", { name: "https://x.dev" }));
    expect(db.calls.filter((c) => c.cmd === "open_message_link").map((c) => c.args)).toEqual([
      { url: "https://example.com/spec" },
      { url: "https://x.dev" },
    ]);
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(db.calls.some((c) => c.cmd === "set_todo_done")).toBe(false);
    expect(within(card).getByText("today").tagName).toBe("STRONG");
    expect(readableLinks("[[Plans.md]] ![[pic.png]] [[a|b]]")).toBe("Plans pic.png b");
  });

  it("says so when the file changed and leaves the box as it was", async () => {
    setup();
    const user = userEvent.setup();
    render(<App />);
    const list = await screen.findByRole("region", { name: "Inbox" });
    const moved = within(list).getByRole("checkbox", { name: "Email Ana (moved)" });
    await user.click(moved);
    expect((await within(list).findByRole("alert")).textContent).toMatch(/the file changed/);
    expect((moved as HTMLInputElement).checked).toBe(false);
  });
});

describe("connectors", () => {
  it("connects an Obsidian vault and disconnects it", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Connectors" }));
    const card = await screen.findByRole("listitem", { name: "Obsidian" });
    await user.click(within(card).getByRole("button", { name: "Connect" }));
    const dialog = await screen.findByRole("dialog", { name: "Connect Obsidian" });
    expect(((await within(dialog).findByRole("radio", { name: /Notes/ })) as HTMLInputElement).checked).toBe(
      true,
    );
    await user.click(within(dialog).getByRole("button", { name: "Connect" }));
    expect(await within(card).findByText(/No agent may use it yet/)).toBeTruthy();
    expect(db.calls.find((c) => c.cmd === "connect_obsidian")?.args).toEqual({ path: "/Users/me/Notes" });

    await user.click(within(card).getByRole("button", { name: "Disconnect" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Disconnect" }));
    expect((await within(card).findAllByText("Not connected")).length).toBeGreaterThan(0);
  });

  it("signs in to Google with one click after saying what Goni can do, and to Slack with my app's ID", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Connectors" }));
    const gmail = await screen.findByRole("listitem", { name: "Gmail" });
    await user.click(within(gmail).getByRole("button", { name: "Connect" }));
    let dialog = await screen.findByRole("dialog", { name: "Connect Gmail" });
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(dialog.textContent).toContain("when you press Send");
    expect(dialog.textContent).toContain("goes to its AI provider");
    expect(db.calls.some((c) => c.cmd === "connect_app")).toBe(false);
    await user.click(within(dialog).getByRole("button", { name: "Sign in with Google" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(db.calls.find((c) => c.cmd === "connect_app")?.args).toEqual({ which: "gmail", clientId: null });

    await user.click(
      within(screen.getByRole("listitem", { name: "Google Calendar" })).getByRole("button", {
        name: "Connect",
      }),
    );
    dialog = await screen.findByRole("dialog", { name: "Connect Google Calendar" });
    expect(dialog.textContent).toContain("can't create, change or delete events");
    await user.keyboard("{Escape}");

    await user.click(
      within(screen.getByRole("listitem", { name: "Slack" })).getByRole("button", { name: "Connect" }),
    );
    dialog = await screen.findByRole("dialog", { name: "Connect Slack" });
    const signIn = within(dialog).getByRole("button", { name: "Sign in" }) as HTMLButtonElement;
    expect(signIn.disabled).toBe(true);
    await user.type(within(dialog).getByLabelText("Client ID"), " 123.456 ");
    await user.click(signIn);
    await waitFor(() =>
      expect(db.calls.filter((c) => c.cmd === "connect_app").at(-1)?.args).toEqual({
        which: "slack",
        clientId: "123.456",
      }),
    );
  });

  it("offers only the apps Rust lists", async () => {
    mockBackend({
      accounts: [account],
      agents: [agent("a1", "reviewer")],
      connectors: [noConnector("obsidian"), noConnector("slack")],
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Connectors" }));
    await screen.findByRole("listitem", { name: "Slack" });
    expect(screen.queryByRole("listitem", { name: "Gmail" })).toBeNull();
    act(() => useApp.setState({ view: "agents", agentsRequest: { kind: "edit", agentId: "a1" } }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText(/^Obsidian/)).toBeTruthy();
    expect(within(dialog).queryByLabelText(/^Gmail/)).toBeNull();
  });

  it("gives an agent an app, all off at first, and warns when it can also reach the web", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "reviewer")] });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: "Connectors" });
    act(() => useApp.setState({ view: "agents", agentsRequest: { kind: "edit", agentId: "a1" } }));
    const dialog = await screen.findByRole("dialog");
    const gmail = within(dialog).getByLabelText(/^Gmail/) as HTMLSelectElement;
    expect(gmail.value).toBe("off");
    // Goni only reads the calendar.
    const options = (label: RegExp) => [
      ...(within(dialog).getByLabelText(label) as HTMLSelectElement).options,
    ];
    expect(options(/^Google Calendar/).map((o) => o.value)).toEqual(["off", "read"]);
    expect(options(/^Gmail/).map((o) => o.value)).toEqual(["off", "read", "write"]);
    expect(within(dialog).queryByRole("note")).toBeNull();
    await user.selectOptions(gmail, "read");
    expect(within(dialog).getByRole("note").textContent).toContain("the web and the terminal");
    await user.click(within(dialog).getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(db.agents[0]?.tools.apps.gmail).toBe("read"));
    expect(db.agents[0]?.tools.apps.slack).toBe("off");
  });

  it("shows all of a change before I allow it, as plain text", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "reviewer")] });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: /Mission Control/ }));
    const request: PermissionRequest = {
      id: "p9",
      messageId: "gone",
      roomId: "r1",
      agentId: "a1",
      threadId: null,
      title: "Gmail: send message",
      details: [
        { label: "To", value: "ana@example.com" },
        { label: "Body", value: "Hi <b>Ana</b>\n**see you**" },
      ],
      options: [
        { id: "goni-allow", name: "Allow", kind: "allow_once" },
        { id: "goni-deny", name: "Don't allow", kind: "reject_once" },
      ],
    };
    await act(() => emit("permission-requested", request));
    // The reply that asked has ended; the card still says who asks.
    const item = await screen.findByRole("listitem", { name: "@reviewer asks for permission" });
    expect(within(item).getByText("ana@example.com")).toBeTruthy();
    expect(within(item).getByText(/Hi <b>Ana<\/b>/).textContent).toBe("Hi <b>Ana</b>\n**see you**");
    await user.click(within(item).getByRole("button", { name: "Don't allow" }));
    expect(db.calls.find((c) => c.cmd === "respond_permission")?.args).toEqual({
      permissionId: "p9",
      optionId: "goni-deny",
    });
  });

  it("adds a phone: a code to scan, then my yes, and removes it", async () => {
    const db = mockBackend({ accounts: [account] });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Settings" }));
    const on = await screen.findByRole("checkbox", { name: "Let my phones connect" });
    // Off, and nothing to add, until I turn it on.
    expect((on as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole("button", { name: "Add phone" })).toBeNull();
    await user.click(on);
    await user.click(await screen.findByRole("button", { name: "Add phone" }));
    const code = await screen.findByRole("dialog", { name: "Add phone" });
    expect((await within(code).findByAltText("Pairing code")).getAttribute("src")).toContain(
      "data:image/svg",
    );
    expect(within(code).getByText(/Works once, for (2:00|1:5\d)/)).toBeTruthy();

    db.phones = { ...db.phones, asking: { id: "q1", name: "My iPhone" } };
    await act(() => emit("phones-changed", null));
    const ask = await screen.findByRole("dialog", { name: 'Add "My iPhone"?' });
    // The code is gone from the screen, and no longer works.
    expect(screen.queryByAltText("Pairing code")).toBeNull();
    expect(db.calls.find((c) => c.cmd === "cancel_pairing")?.args).toEqual({ id: "c1" });
    await user.click(within(ask).getByRole("button", { name: "Add phone" }));
    expect(db.calls.find((c) => c.cmd === "answer_phone")?.args).toEqual({ id: "q1", allow: true });

    db.phones = {
      ...db.phones,
      phones: [{ id: "p1", name: "My iPhone", addedAt: 1, lastSeenAt: Date.now(), connected: true }],
    };
    await act(() => emit("phones-changed", null));
    expect(await screen.findByText("Connected")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove My iPhone" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Remove My iPhone?" })).getByRole("button", {
        name: "Remove",
      }),
    );
    await waitFor(() => expect(screen.queryByText("My iPhone")).toBeNull());
  });

  it("takes closing the question about a phone as a no", async () => {
    const db = mockBackend({ accounts: [account] });
    db.phones = { ...db.phones, on: true, asking: { id: "q2", name: "Stranger" } };
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("dialog", { name: 'Add "Stranger"?' });
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(db.calls.find((c) => c.cmd === "answer_phone")?.args).toEqual({ id: "q2", allow: false }),
    );
  });
});
