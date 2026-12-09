import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { ActiveRun, Message, PermissionRequest, Room } from "@/lib/types";
import { errorMessage } from "@/lib/utils";

export type View = "room" | "agents" | "memory" | "accounts" | "settings";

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
  /** Last error to show in the toast; cleared by the user or the next success. */
  error: string | null;
  paletteOpen: boolean;
  focus: FocusTarget | null;
  agentsRequest: AgentsRequest | null;

  loadRooms: () => Promise<void>;
  selectRoom: (id: string) => void;
  setView: (view: View) => void;
  createRoom: (name: string, topic: string) => Promise<Room>;
  updateRoom: (id: string, name: string, topic: string) => Promise<Room>;
  deleteRoom: (id: string) => Promise<void>;
  loadLatest: (roomId: string) => Promise<void>;
  loadOlder: (roomId: string) => Promise<number>;
  sendMessage: (roomId: string, body: string) => Promise<boolean>;
  /** Adds or replaces a message (from `message-changed` events). */
  upsertMessage: (message: Message) => void;
  stopMessage: (messageId: string) => Promise<void>;
  stopRoom: (roomId: string) => Promise<void>;
  answerPermission: (id: string, optionId: string | null) => Promise<void>;
  setError: (error: string | null) => void;
  setPaletteOpen: (open: boolean) => void;
  /** Opens a room at a message, loading older pages until it is there. */
  openMessage: (roomId: string, messageId: string) => Promise<void>;
  /** Removes a message (from `message-deleted` events). */
  removeMessage: (roomId: string, messageId: string) => void;
  retryMessage: (messageId: string) => Promise<void>;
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
  focus: null,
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
    set({ selectedRoomId: id, view: "room" });
  },

  setView(view) {
    set({ view });
  },

  async createRoom(name, topic) {
    const room = await commands.createRoom(name, topic);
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

  async updateRoom(id, name, topic) {
    const room = await commands.updateRoom(id, name, topic);
    set((s) => ({ rooms: s.rooms.map((r) => (r.id === id ? room : r)), error: null }));
    return room;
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

  async sendMessage(roomId, body) {
    try {
      const message = await commands.postMessage(roomId, body);
      get().upsertMessage(message);
      set({ error: null });
      return true;
    } catch (error) {
      set({ error: errorMessage(error) });
      return false;
    }
  },

  upsertMessage(message) {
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
      return { messages, rooms };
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

  setPaletteOpen(open) {
    set({ paletteOpen: open });
  },

  async openMessage(roomId, messageId) {
    get().selectRoom(roomId);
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

  removeMessage(roomId, messageId) {
    set((s) => {
      const current = s.messages[roomId];
      if (!current) return {};
      return { messages: { ...s.messages, [roomId]: current.filter((m) => m.id !== messageId) } };
    });
  },

  async retryMessage(messageId) {
    try {
      await commands.retryMessage(messageId);
      set({ error: null });
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  },

  requestAgents(request) {
    set(request ? { agentsRequest: request, view: "agents" } : { agentsRequest: null });
  },
}));

/** Follows what the Rust side pushes. Call once; returns a function that stops listening. */
export async function subscribeToBackend(): Promise<() => void> {
  const { upsertMessage } = useApp.getState();
  const unlisten = await Promise.all([
    events.messageChanged.listen((e) => upsertMessage(e.payload)),
    events.messageDeleted.listen((e) => useApp.getState().removeMessage(e.payload.roomId, e.payload.id)),
    events.runsChanged.listen((e) => useApp.setState({ activeRuns: e.payload.active })),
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
