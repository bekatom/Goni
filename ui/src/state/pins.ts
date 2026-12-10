import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { Message } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";

type PinsState = {
  /** Pinned messages per room, latest pinned first; a room is here once loaded. */
  byRoom: Record<string, Message[]>;
  load: (roomId: string) => Promise<void>;
  setPinned: (message: Message, pinned: boolean) => Promise<void>;
  /** Puts a changed message in or out of its room's pins. */
  apply: (message: Message) => void;
  /** Drops a deleted message, and a thread's replies with it. */
  drop: (roomId: string, id: string) => void;
};

const NONE: Message[] = [];

/** A room's pins without making a new array each render. */
export function usePinned(roomId: string): Message[] {
  return usePins((s) => s.byRoom[roomId] ?? NONE);
}

export const usePins = create<PinsState>()((set, get) => ({
  byRoom: {},

  async load(roomId) {
    try {
      const pinned = await commands.listPinned(roomId);
      set((s) => ({ byRoom: { ...s.byRoom, [roomId]: pinned } }));
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
    }
  },

  async setPinned(message, pinned) {
    try {
      const changed = await commands.pinMessage(message.id, pinned);
      get().apply(changed);
      useApp.getState().upsertMessage(changed);
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
    }
  },

  apply(message) {
    set((s) => {
      const list = s.byRoom[message.roomId];
      if (!list) return {};
      const rest = list.filter((m) => m.id !== message.id);
      const next =
        message.pinnedAt === null
          ? rest
          : [...rest, message].sort(
              (a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) || (a.id < b.id ? 1 : -1),
            );
      if (next.length === list.length && message.pinnedAt === null) return {};
      return { byRoom: { ...s.byRoom, [message.roomId]: next } };
    });
  },

  drop(roomId, id) {
    set((s) => {
      const list = s.byRoom[roomId];
      if (!list?.some((m) => m.id === id || m.threadId === id)) return {};
      return { byRoom: { ...s.byRoom, [roomId]: list.filter((m) => m.id !== id && m.threadId !== id) } };
    });
  },
}));

export async function subscribeToPins(): Promise<() => void> {
  const unlisten = await Promise.all([
    events.messageChanged.listen((e) => usePins.getState().apply(e.payload)),
    events.messageDeleted.listen((e) => usePins.getState().drop(e.payload.roomId, e.payload.id)),
  ]);
  return () => {
    for (const stop of unlisten) {
      // Unlistening is async and may fail while the window goes away; nothing is left to clean up then.
      Promise.resolve()
        .then(stop)
        .catch(() => {});
    }
  };
}
