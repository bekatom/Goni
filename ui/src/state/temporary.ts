import { create } from "zustand";
import { commands } from "@/bindings";
import type { Message } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";

type TemporaryState = {
  /** The temporary chat open over an agent's direct messages. Its id is its messages' thread id. */
  open: { roomId: string; id: string } | null;
  /** Its messages, oldest first. Kept here only, never with the saved ones. */
  messages: Message[];
  /** Opens an empty one and returns its id. */
  start: (roomId: string) => string;
  /** Closes it and forgets everything in it. */
  end: () => void;
  send: (body: string, attachmentIds: string[], effort: string | null) => Promise<Message | null>;
  /** Takes a changed message if it is from a temporary chat, ended ones too; false otherwise. */
  note: (message: Message) => boolean;
  /** Takes out a message if it is from a temporary chat; false otherwise. */
  remove: (threadId: string | null, messageId: string) => boolean;
};

/** Every temporary chat since Goni opened: a late reply of one that ended is dropped, not saved. */
const ids = new Set<string>();

export const useTemporary = create<TemporaryState>()((set, get) => ({
  open: null,
  messages: [],

  start(roomId) {
    get().end();
    const id = crypto.randomUUID();
    ids.add(id);
    set({ open: { roomId, id }, messages: [] });
    return id;
  },

  end() {
    const { open, messages } = get();
    if (!open) return;
    set({ open: null, messages: [] });
    // Nothing was sent: Rust has never heard of it.
    if (messages.length === 0) return;
    commands.endTemporaryChat(open.id).catch((e: unknown) => useApp.getState().setError(errorMessage(e)));
  },

  async send(body, attachmentIds, effort) {
    const { open } = get();
    if (!open) return null;
    try {
      const message = await commands.postTemporaryMessage(open.roomId, open.id, body, attachmentIds, effort);
      // Ended while it was on its way: it goes too.
      if (get().open?.id !== open.id) await commands.endTemporaryChat(open.id);
      get().note(message);
      useApp.getState().setError(null);
      return message;
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
      return null;
    }
  },

  note(message) {
    if (!message.threadId || !ids.has(message.threadId)) return false;
    if (get().open?.id !== message.threadId) return true;
    set((s) => {
      const index = s.messages.findIndex((m) => m.id === message.id);
      const messages =
        index === -1
          ? // Ids are UUIDv7, so they sort by time.
            [...s.messages, message].sort((a, b) => (a.id < b.id ? -1 : 1))
          : s.messages.with(index, message);
      return { messages };
    });
    return true;
  },

  remove(threadId, messageId) {
    if (!threadId || !ids.has(threadId)) return false;
    set((s) => ({ messages: s.messages.filter((m) => m.id !== messageId) }));
    return true;
  },
}));

/** The temporary chat open in this room, if one is. */
export function useTemporaryIn(roomId: string): string | null {
  return useTemporary((s) => (s.open?.roomId === roomId ? s.open.id : null));
}
