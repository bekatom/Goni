import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { ActiveRun, Message, PermissionRequest, Room, RoomForm } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { hasChats, useChats } from "@/state/chats";
import { useTemporary } from "@/state/temporary";

export type View =
  | "room"
  | "mission"
  | "activity"
  | "briefing"
  | "archived"
  | "agents"
  | "schedule"
  | "files"
  | "artifacts"
  | "memory"
  | "connectors"
  | "accounts"
  | "settings";

/** Something another screen asked the Agents page to open. */
export type AgentsRequest = { kind: "new" } | { kind: "edit"; agentId: string };

/** A message to scroll to and highlight (from search). `at` makes repeated jumps distinct. */
export type FocusTarget = { roomId: string; messageId: string; at: number };

export const PAGE_SIZE = 50;
/** Older pages loaded at most when jumping to an old message. */
const MAX_JUMP_PAGES = 40;
const LAST_ROOM_KEY = "goni.lastRoomId";

type AppState = {
  rooms: Room[];
  roomsLoaded: boolean;
  view: View;
  selectedRoomId: string | null;
  messages: Record<string, Message[]>;
  hasOlder: Record<string, boolean>;
  loadingOlder: Record<string, boolean>;
  /** Agents working right now. */
  activeRuns: ActiveRun[];
  /** Permission cards waiting for an answer, by id. */
  permissions: Record<string, PermissionRequest>;
  /** Text quoted into a thread, waiting for that thread's composer to pick it up. */
  pendingQuote: { threadId: string; text: string } | null;
  /** Opens the thread of a message and puts `text` in its composer as a quote. */
  quoteInThread: (threadId: string, text: string) => Promise<void>;
  takeQuote: (threadId: string) => string | null;
  /** What the Forward dialog is forwarding; null while it is closed. */
  forwarding: { message: Message; text: string } | null;
  setForwarding: (source: { message: Message; text: string } | null) => void;
  /** A loaded message by id: in a room, an open thread, or the thread's first message. */
  findMessage: (id: string) => Message | undefined;
  /** A short confirmation to show in the toast ("Copied"). */
  notice: string | null;
  setNotice: (notice: string | null) => void;
  /** Last error to show in the toast; cleared by the user or the next success. */
  error: string | null;
  paletteOpen: boolean;
  /** The thread open in the side panel: the id of the message that started it. */
  openThreadId: string | null;
  /** Thread replies by thread id, oldest first; the first message stays in its room's list. */
  threads: Record<string, Message[]>;
  /** The first message of the open thread (it may not be loaded in its room). */
  threadRoot: Message | null;
  focus: FocusTarget | null;
  agentsRequest: AgentsRequest | null;

  loadRooms: () => Promise<void>;
  selectRoom: (id: string) => void;
  setView: (view: View) => void;
  createRoom: (room: RoomForm, agentIds: string[]) => Promise<Room>;
  updateRoom: (id: string, room: RoomForm) => Promise<Room>;
  /** Sets which agents are in a room. */
  setRoomAgents: (id: string, agentIds: string[]) => Promise<Room>;
  /** Puts a room changed elsewhere (an agent invited, a DM opened) in place, or adds it. */
  replaceRoom: (room: Room) => void;
  deleteRoom: (id: string) => Promise<void>;
  /** Archives a room (or brings it back) and says so. */
  archiveRoom: (id: string, archived: boolean) => Promise<void>;
  loadLatest: (roomId: string) => Promise<void>;
  loadOlder: (roomId: string) => Promise<number>;
  sendMessage: (
    roomId: string,
    body: string,
    threadId?: string | null,
    attachmentIds?: string[],
    /** In a DM: the effort I ask the agent to reply with; null for its own. */
    effort?: string | null,
  ) => Promise<Message | null>;
  openThread: (threadId: string) => Promise<void>;
  closeThread: () => void;
  /** Opens (creating if needed) the direct-message room with an agent. */
  openDm: (agentId: string) => Promise<void>;
  /** Adds or replaces a message (from `message-changed` events). */
  upsertMessage: (message: Message) => void;
  stopMessage: (messageId: string) => Promise<void>;
  stopRoom: (roomId: string) => Promise<void>;
  /** Stops the agents where I am: the room's, or only the open chat's. */
  stopHere: () => Promise<void>;
  answerPermission: (id: string, optionId: string | null) => Promise<void>;
  setError: (error: string | null) => void;
  setPaletteOpen: (open: boolean) => void;
  /** Opens a room at a message, loading older pages until it is there. */
  openMessage: (roomId: string, messageId: string, threadId?: string | null) => Promise<void>;
  /** Removes a message (from `message-deleted` events). */
  removeMessage: (roomId: string, messageId: string, threadId?: string | null) => void;
  /** Takes a deleted file or artifact off the messages that are loaded. */
  dropFromMessages: (what: { attachmentId: string } | { artifactId: string }) => void;
  retryMessage: (messageId: string) => Promise<void>;
  /** Deletes a message (and a thread it started); throws why it could not. */
  deleteMessage: (message: Message) => Promise<void>;
  requestAgents: (request: AgentsRequest | null) => void;
};

/** Message ids are UUIDv7, so they sort by time. */
function insertSorted(list: Message[], message: Message): Message[] {
  const last = list.at(-1);
  if (!last || last.id < message.id) return [...list, message];
  const index = list.findIndex((m) => m.id > message.id);
  return [...list.slice(0, index), message, ...list.slice(index)];
}

const byActivity = (a: Room, b: Room) => b.lastActivityAt - a.lastActivityAt || (a.id < b.id ? 1 : -1);

function rememberRoom(id: string | null) {
  try {
    if (id) localStorage.setItem(LAST_ROOM_KEY, id);
    else localStorage.removeItem(LAST_ROOM_KEY);
  } catch {
    // Storage is best effort.
  }
}

export const useApp = create<AppState>()((set, get) => ({
  rooms: [],
  roomsLoaded: false,
  view: "room",
  selectedRoomId: null,
  messages: {},
  hasOlder: {},
  loadingOlder: {},
  activeRuns: [],
  permissions: {},
  error: null,
  paletteOpen: false,
  openThreadId: null,
  threads: {},
  threadRoot: null,
  focus: null,
  notice: null,
  pendingQuote: null,
  forwarding: null,
  agentsRequest: null,

  async loadRooms() {
    try {
      const rooms = await commands.listRooms();
      const remembered = localStorage.getItem(LAST_ROOM_KEY);
      const current = get().selectedRoomId;
      const selected =
        rooms.find((r) => r.id === current)?.id ??
        rooms.find((r) => r.id === remembered)?.id ??
        rooms[0]?.id ??
        null;
      set({ rooms, roomsLoaded: true, selectedRoomId: selected });
    } catch (error) {
      set({ roomsLoaded: true, error: errorMessage(error) });
    }
  },

  selectRoom(id) {
    rememberRoom(id);
    set((s) => ({
      selectedRoomId: id,
      view: "room",
      // A thread belongs to its room.
      ...(s.selectedRoomId !== id ? { openThreadId: null, threadRoot: null } : {}),
    }));
  },

  setView(view) {
    set({ view });
  },

  async createRoom(form, agentIds) {
    const room = await commands.createRoom(form, agentIds);
    rememberRoom(room.id);
    set((s) => ({
      rooms: [room, ...s.rooms].sort(byActivity),
      selectedRoomId: room.id,
      view: "room",
      messages: { ...s.messages, [room.id]: [] },
      hasOlder: { ...s.hasOlder, [room.id]: false },
      error: null,
    }));
    return room;
  },

  async updateRoom(id, form) {
    const room = await commands.updateRoom(id, form);
    set((s) => ({ rooms: s.rooms.map((r) => (r.id === id ? room : r)), error: null }));
    return room;
  },

  async setRoomAgents(id, agentIds) {
    const room = await commands.setRoomAgents(id, agentIds);
    get().replaceRoom(room);
    return room;
  },

  replaceRoom(room) {
    set((s) =>
      s.rooms.some((r) => r.id === room.id)
        ? {
            rooms: s.rooms.map((r) => (r.id === room.id ? { ...room, lastActivityAt: r.lastActivityAt } : r)),
          }
        : // A room opened elsewhere (a scheduled job's DM) joins the list.
          { rooms: [room, ...s.rooms].sort(byActivity) },
    );
  },

  async archiveRoom(id, archived) {
    try {
      const room = await commands.archiveRoom(id, archived);
      get().replaceRoom(room);
      set({ notice: archived ? `Archived #${room.name}` : `#${room.name} is back in Rooms` });
    } catch (e) {
      set({ error: errorMessage(e) });
    }
  },

  async deleteRoom(id) {
    await commands.deleteRoom(id);
    set((s) => {
      const rooms = s.rooms.filter((r) => r.id !== id);
      const { [id]: _messages, ...messages } = s.messages;
      const selectedRoomId = s.selectedRoomId === id ? (rooms[0]?.id ?? null) : s.selectedRoomId;
      rememberRoom(selectedRoomId);
      return { rooms, messages, selectedRoomId, error: null };
    });
  },

  async loadLatest(roomId) {
    try {
      const page = await commands.listMessages(roomId, null, PAGE_SIZE);
      set((s) => ({
        messages: { ...s.messages, [roomId]: page },
        hasOlder: { ...s.hasOlder, [roomId]: page.length === PAGE_SIZE },
      }));
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  },

  async loadOlder(roomId) {
    const state = get();
    const current = state.messages[roomId];
    const oldest = current?.[0];
    if (!current || !oldest || !state.hasOlder[roomId] || state.loadingOlder[roomId]) return 0;
    set((s) => ({ loadingOlder: { ...s.loadingOlder, [roomId]: true } }));
    try {
      const page = await commands.listMessages(roomId, oldest.id, PAGE_SIZE);
      set((s) => ({
        messages: { ...s.messages, [roomId]: [...page, ...(s.messages[roomId] ?? [])] },
        hasOlder: { ...s.hasOlder, [roomId]: page.length === PAGE_SIZE },
      }));
      return page.length;
    } catch (error) {
      set({ error: errorMessage(error) });
      return 0;
    } finally {
      set((s) => ({ loadingOlder: { ...s.loadingOlder, [roomId]: false } }));
    }
  },

  async sendMessage(roomId, body, threadId = null, attachmentIds = [], effort = null) {
    try {
      const message = await commands.postMessage(roomId, body, threadId, attachmentIds, effort);
      get().upsertMessage(message);
      set({ error: null });
      return message;
    } catch (error) {
      set({ error: errorMessage(error) });
      return null;
    }
  },

  upsertMessage(message) {
    if (useTemporary.getState().note(message)) return;
    useChats.getState().note(message);
    if (message.threadId) {
      const threadId = message.threadId;
      set((s) => {
        const replies = s.threads[threadId] ?? [];
        const index = replies.findIndex((m) => m.id === message.id);
        const next = index === -1 ? insertSorted(replies, message) : replies.with(index, message);
        // A new reply bumps the count shown under the thread's first message.
        const bump = (m: Message) =>
          m.id === threadId && index === -1
            ? { ...m, replyCount: m.replyCount + 1, lastReplyAt: message.createdAt }
            : m;
        const roomMessages = s.messages[message.roomId];
        return {
          threads: { ...s.threads, [threadId]: next },
          messages: roomMessages ? { ...s.messages, [message.roomId]: roomMessages.map(bump) } : s.messages,
          threadRoot: s.threadRoot ? bump(s.threadRoot) : null,
          rooms: s.rooms
            .map((r) =>
              r.id === message.roomId && message.createdAt > r.lastActivityAt
                ? { ...r, lastActivityAt: message.createdAt }
                : r,
            )
            .sort(byActivity),
        };
      });
      return;
    }
    set((s) => {
      const current = s.messages[message.roomId];
      // Rooms not loaded yet pick the message up when they load.
      let messages = s.messages;
      if (current) {
        const index = current.findIndex((m) => m.id === message.id);
        const next = index === -1 ? insertSorted(current, message) : current.with(index, message);
        messages = { ...s.messages, [message.roomId]: next };
      }
      const rooms = s.rooms
        .map((r) =>
          r.id === message.roomId && message.createdAt > r.lastActivityAt
            ? { ...r, lastActivityAt: message.createdAt }
            : r,
        )
        .sort(byActivity);
      // The open thread's first message changed too (pinned, for example).
      const threadRoot = s.threadRoot?.id === message.id ? message : s.threadRoot;
      return { messages, rooms, threadRoot };
    });
  },

  async stopMessage(messageId) {
    try {
      await commands.stopMessage(messageId);
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  },

  async stopRoom(roomId) {
    try {
      await commands.stopRoom(roomId);
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  },

  async stopHere() {
    const { selectedRoomId, openThreadId, activeRuns, stopRoom, stopMessage } = get();
    if (!selectedRoomId) return;
    const temporary = useTemporary.getState().open;
    const chatId = temporary?.roomId === selectedRoomId ? temporary.id : null;
    if (!chatId && !hasChats(selectedRoomId)) return stopRoom(selectedRoomId);
    const here = chatId ?? openThreadId;
    const runs = activeRuns.filter((r) => here !== null && r.threadId === here);
    await Promise.all(runs.map((r) => stopMessage(r.messageId)));
  },

  async answerPermission(id, optionId) {
    try {
      await commands.respondPermission(id, optionId);
    } catch (error) {
      set({ error: errorMessage(error) });
    } finally {
      set((s) => {
        const { [id]: _answered, ...permissions } = s.permissions;
        return { permissions };
      });
    }
  },

  setError(error) {
    set({ error });
  },

  async quoteInThread(threadId, text) {
    set({ pendingQuote: { threadId, text } });
    // A temporary chat is one thread, and it is open.
    if (useTemporary.getState().open?.id === threadId) return;
    if (get().openThreadId !== threadId) await get().openThread(threadId);
  },

  takeQuote(threadId) {
    const quote = get().pendingQuote;
    if (quote?.threadId !== threadId) return null;
    set({ pendingQuote: null });
    return quote.text;
  },

  setForwarding(forwarding) {
    set({ forwarding });
  },

  findMessage(id) {
    const s = get();
    if (s.threadRoot?.id === id) return s.threadRoot;
    const temporary = useTemporary.getState().messages;
    for (const list of [...Object.values(s.messages), ...Object.values(s.threads), temporary]) {
      const found = list.find((m) => m.id === id);
      if (found) return found;
    }
    return undefined;
  },

  setNotice(notice) {
    set({ notice });
  },

  setPaletteOpen(open) {
    set({ paletteOpen: open });
  },

  async openMessage(roomId, messageId, threadId = null) {
    const temporary = useTemporary.getState();
    // The agent is replying in the temporary chat: that is the page to show.
    if (threadId && temporary.open?.id === threadId) return get().selectRoom(roomId);
    temporary.end();
    get().selectRoom(roomId);
    // In a chat, the message is in the chat's own page.
    if (hasChats(roomId)) {
      await get().openThread(threadId ?? messageId);
      set({ focus: { roomId, messageId, at: Date.now() } });
      return;
    }
    // A thread reply: open its thread, and show the message that started it in the room.
    if (threadId) {
      await get().openThread(threadId);
      messageId = threadId;
    }
    if (!get().messages[roomId]) await get().loadLatest(roomId);
    // Ids sort by time: load older pages while the oldest loaded message is newer than the target.
    for (let page = 0; page < MAX_JUMP_PAGES; page++) {
      const loaded = get().messages[roomId] ?? [];
      if (loaded.some((m) => m.id === messageId)) break;
      const oldest = loaded[0];
      if (!oldest || oldest.id < messageId || !get().hasOlder[roomId]) break;
      if ((await get().loadOlder(roomId)) === 0) break;
    }
    set({ focus: { roomId, messageId, at: Date.now() } });
  },

  dropFromMessages(what) {
    const drop = (m: Message): Message => {
      if ("attachmentId" in what) {
        return m.attachments.some((a) => a.id === what.attachmentId)
          ? { ...m, attachments: m.attachments.filter((a) => a.id !== what.attachmentId) }
          : m;
      }
      return m.artifacts.some((a) => a.id === what.artifactId)
        ? { ...m, artifacts: m.artifacts.filter((a) => a.id !== what.artifactId) }
        : m;
    };
    const all = (lists: Record<string, Message[]>) =>
      Object.fromEntries(Object.entries(lists).map(([id, list]) => [id, list.map(drop)]));
    set((s) => ({
      messages: all(s.messages),
      threads: all(s.threads),
      threadRoot: s.threadRoot ? drop(s.threadRoot) : null,
    }));
  },

  removeMessage(roomId, messageId, threadId = null) {
    if (useTemporary.getState().remove(threadId, messageId)) return;
    if (!threadId) useChats.getState().drop(roomId, messageId);
    set((s) => {
      if (threadId) {
        const replies = s.threads[threadId];
        if (!replies?.some((m) => m.id === messageId)) return {};
        const drop = (m: Message) =>
          m.id === threadId ? { ...m, replyCount: Math.max(0, m.replyCount - 1) } : m;
        const roomMessages = s.messages[roomId];
        return {
          threads: { ...s.threads, [threadId]: replies.filter((m) => m.id !== messageId) },
          messages: roomMessages ? { ...s.messages, [roomId]: roomMessages.map(drop) } : s.messages,
          threadRoot: s.threadRoot ? drop(s.threadRoot) : null,
        };
      }
      const current = s.messages[roomId];
      const closing = s.openThreadId === messageId;
      return {
        messages: current
          ? { ...s.messages, [roomId]: current.filter((m) => m.id !== messageId) }
          : s.messages,
        ...(closing ? { openThreadId: null, threadRoot: null } : {}),
      };
    });
  },

  async openThread(threadId) {
    set({ openThreadId: threadId });
    try {
      const [root, ...replies] = await commands.listThread(threadId);
      if (get().openThreadId !== threadId || !root) return;
      set((s) => {
        // A reply that arrived while these were loading stays.
        const last = replies.at(-1)?.id ?? root.id;
        const newer = (s.threads[threadId] ?? []).filter((m) => m.id > last);
        return { threadRoot: root, threads: { ...s.threads, [threadId]: [...replies, ...newer] } };
      });
    } catch (error) {
      set({ openThreadId: null, threadRoot: null, error: errorMessage(error) });
    }
  },

  closeThread() {
    set({ openThreadId: null, threadRoot: null });
  },

  async openDm(agentId) {
    try {
      const room = await commands.openDm(agentId);
      set((s) => ({
        rooms: s.rooms.some((r) => r.id === room.id) ? s.rooms : [room, ...s.rooms].sort(byActivity),
      }));
      get().selectRoom(room.id);
      // With a multi-threaded agent this starts a new chat.
      if (hasChats(room.id) && useTemporary.getState().open?.roomId !== room.id) get().closeThread();
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  },

  async retryMessage(messageId) {
    try {
      await commands.retryMessage(messageId);
      set({ error: null });
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  },

  async deleteMessage(message) {
    await commands.deleteMessage(message.id);
    get().removeMessage(message.roomId, message.id, message.threadId);
  },

  requestAgents(request) {
    set(request ? { agentsRequest: request, view: "agents" } : { agentsRequest: null });
  },
}));

// Opening another room ends a temporary chat. Pages like Accounts don't: I come back to it from there.
useApp.subscribe((s, before) => {
  if (s.selectedRoomId === before.selectedRoomId) return;
  const { open, end } = useTemporary.getState();
  if (open && open.roomId !== s.selectedRoomId) end();
});

/** Follows what the Rust side pushes. Call once; returns a function that stops listening. */
export async function subscribeToBackend(): Promise<() => void> {
  const { upsertMessage } = useApp.getState();
  const unlisten = await Promise.all([
    events.messageChanged.listen((e) => upsertMessage(e.payload)),
    events.messageDeleted.listen((e) =>
      useApp.getState().removeMessage(e.payload.roomId, e.payload.id, e.payload.threadId),
    ),
    events.runsChanged.listen((e) => useApp.setState({ activeRuns: e.payload.active })),
    events.roomChanged.listen((e) => useApp.getState().replaceRoom(e.payload)),
    events.permissionRequested.listen((e) =>
      useApp.setState((s) => ({ permissions: { ...s.permissions, [e.payload.id]: e.payload } })),
    ),
    events.permissionClosed.listen((e) =>
      useApp.setState((s) => {
        const { [e.payload.id]: _closed, ...permissions } = s.permissions;
        return { permissions };
      }),
    ),
  ]);
  // Temporary chats of a window that was reloaded: nothing can show them any more.
  commands.endTemporaryChat(null).catch(() => {});
  try {
    const [activeRuns, pending] = await Promise.all([commands.listActiveRuns(), commands.listPermissions()]);
    useApp.setState({ activeRuns, permissions: Object.fromEntries(pending.map((p) => [p.id, p])) });
  } catch {
    // Not fatal: events keep these up to date from here on.
  }
  return () => {
    for (const stop of unlisten) {
      // Unlistening is async and may fail while the window goes away; nothing is left to clean up then.
      Promise.resolve()
        .then(stop)
        .catch(() => {});
    }
  };
}

export type AgentStatus = { state: "idle" | "working" | "waiting"; label: string };

/** What an agent is doing across all rooms: waiting on me beats working beats idle. */
export function agentStatus(
  agentId: string,
  activeRuns: ActiveRun[],
  permissions: Record<string, PermissionRequest>,
): AgentStatus {
  const runs = activeRuns.filter((r) => r.agentId === agentId);
  if (runs.length === 0) return { state: "idle", label: "Idle" };
  const messages = new Set(runs.map((r) => r.messageId));
  if (Object.values(permissions).some((p) => messages.has(p.messageId))) {
    return { state: "waiting", label: "Waiting for your permission" };
  }
  return { state: "working", label: runs.length > 1 ? `Working in ${runs.length} rooms` : "Working" };
}

/** `agentStatus` for one agent, kept current. */
export function useAgentStatus(agentId: string): AgentStatus {
  const activeRuns = useApp((s) => s.activeRuns);
  const permissions = useApp((s) => s.permissions);
  return agentStatus(agentId, activeRuns, permissions);
}
