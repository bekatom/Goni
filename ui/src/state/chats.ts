import { create } from "zustand";
import { commands } from "@/bindings";
import type { Chat, Message } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

type ChatsState = {
  /** A multi-threaded agent's chats by its DM room: pinned first, then the most recently active. */
  byRoom: Record<string, Chat[]>;
  load: (roomId: string) => Promise<void>;
  /** Throws why it could not. */
  rename: (id: string, title: string) => Promise<void>;
  setPinned: (id: string, pinned: boolean) => Promise<void>;
  /** Throws why it could not. */
  remove: (chat: Chat) => Promise<void>;
  /** Follows a message: its chat moves up, or is loaded if it is new. */
  note: (message: Message) => void;
  /** Drops a chat whose first message is gone. */
  drop: (roomId: string, id: string) => void;
  /** Loads the chats again when they are next shown (the agent's setting changed). */
  forget: (roomId: string) => void;
};

/** Pinned first (the latest pinned on top), then the most recently active; Rust sorts the same. */
const inOrder = (a: Chat, b: Chat) =>
  (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) || b.lastActivityAt - a.lastActivityAt || (a.id < b.id ? 1 : -1);
/** Puts a changed chat in its list, in order. */
const replace = (chats: Chat[] | undefined, chat: Chat) =>
  (chats ?? []).map((c) => (c.id === chat.id ? chat : c)).sort(inOrder);
/** Rooms being loaded, so a streaming reply in a new chat asks once. */
const loading = new Set<string>();

export const useChats = create<ChatsState>()((set, get) => ({
  byRoom: {},

  async load(roomId) {
    if (loading.has(roomId)) return;
    loading.add(roomId);
    try {
      const chats = await commands.listChats(roomId);
      set((s) => ({ byRoom: { ...s.byRoom, [roomId]: chats } }));
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
    } finally {
      loading.delete(roomId);
    }
  },

  async rename(id, title) {
    const chat = await commands.renameChat(id, title);
    set((s) => ({ byRoom: { ...s.byRoom, [chat.roomId]: replace(s.byRoom[chat.roomId], chat) } }));
  },

  async setPinned(id, pinned) {
    try {
      const chat = await commands.pinChat(id, pinned);
      set((s) => ({ byRoom: { ...s.byRoom, [chat.roomId]: replace(s.byRoom[chat.roomId], chat) } }));
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
    }
  },

  async remove(chat) {
    await commands.deleteMessage(chat.id);
    useApp.getState().removeMessage(chat.roomId, chat.id);
  },

  note(message) {
    const chats = get().byRoom[message.roomId];
    if (!chats) return;
    const id = message.threadId ?? message.id;
    const chat = chats.find((c) => c.id === id);
    if (!chat) {
      void get().load(message.roomId);
    } else if (message.createdAt > chat.lastActivityAt) {
      const moved = { ...chat, lastActivityAt: message.createdAt };
      set((s) => ({ byRoom: { ...s.byRoom, [message.roomId]: replace(chats, moved) } }));
    }
  },

  drop(roomId, id) {
    const chats = get().byRoom[roomId];
    if (!chats?.some((c) => c.id === id)) return;
    set((s) => ({ byRoom: { ...s.byRoom, [roomId]: chats.filter((c) => c.id !== id) } }));
  },

  forget(roomId) {
    set((s) => {
      const { [roomId]: _old, ...byRoom } = s.byRoom;
      return { byRoom };
    });
  },
}));

/** Whether a room is the direct messages of a multi-threaded agent, shown as separate chats. */
export function hasChats(roomId: string | null): boolean {
  const agentId = useApp.getState().rooms.find((r) => r.id === roomId)?.dmAgentId;
  return !!agentId && useWorkspace.getState().agents.some((a) => a.id === agentId && a.threaded);
}
