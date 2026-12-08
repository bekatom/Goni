import { create } from "zustand";
import { commands, type Message, type Room } from "@/bindings";
import { errorMessage } from "@/lib/utils";

export type View = "room" | "agents" | "memory" | "accounts" | "settings";

export const PAGE_SIZE = 50;
const LAST_ROOM_KEY = "goni.lastRoomId";

type AppState = {
  rooms: Room[];
  roomsLoaded: boolean;
  view: View;
  selectedRoomId: string | null;
  messages: Record<string, Message[]>;
  hasOlder: Record<string, boolean>;
  loadingOlder: Record<string, boolean>;
  /** Last error to show in the toast; cleared by the user or the next success. */
  error: string | null;

  loadRooms: () => Promise<void>;
  selectRoom: (id: string) => void;
  setView: (view: View) => void;
  createRoom: (name: string, topic: string) => Promise<Room>;
  updateRoom: (id: string, name: string, topic: string) => Promise<Room>;
  deleteRoom: (id: string) => Promise<void>;
  loadLatest: (roomId: string) => Promise<void>;
  loadOlder: (roomId: string) => Promise<number>;
  sendMessage: (roomId: string, body: string) => Promise<boolean>;
  setError: (error: string | null) => void;
};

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
  error: null,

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
      set((s) => ({
        messages: { ...s.messages, [roomId]: [...(s.messages[roomId] ?? []), message] },
        rooms: s.rooms
          .map((r) => (r.id === roomId ? { ...r, lastActivityAt: message.createdAt } : r))
          .sort(byActivity),
        error: null,
      }));
      return true;
    } catch (error) {
      set({ error: errorMessage(error) });
      return false;
    }
  },

  setError(error) {
    set({ error });
  },
}));
