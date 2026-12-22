import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { UnreadMessage } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useArtifacts } from "@/state/artifacts";
import { hasChats } from "@/state/chats";
import { useTemporary } from "@/state/temporary";
import { useWorkspace } from "@/state/workspace";

type UnreadState = {
  /** Finished agent messages I haven't seen, oldest first. */
  items: UnreadMessage[];
  refresh: () => Promise<void>;
  /** Marks everything in these rooms as seen, threads and chats too. */
  readRooms: (roomIds: string[]) => void;
};

/** Marked as seen here, so an answer that was already on its way can't bring them back. */
const seen = new Set<string>();
let refreshing = false;
let again = false;

/** Whether a message is on screen: its room or chat is open, and I'm in Goni's window. */
function isOnScreen({ messageId, roomId, threadId }: UnreadMessage): boolean {
  const { view, selectedRoomId, openThreadId } = useApp.getState();
  if (view !== "room" || roomId !== selectedRoomId || !document.hasFocus()) return false;
  // A temporary chat or the artifact library takes the place of the messages.
  if (useTemporary.getState().open?.roomId === roomId) return false;
  if (useArtifacts.getState().library[roomId]) return false;
  if (hasChats(roomId)) return openThreadId === (threadId ?? messageId);
  return threadId === null || threadId === openThreadId;
}

function markRead(messages: UnreadMessage[]) {
  if (messages.length === 0) return;
  const ids = messages.map((m) => m.messageId);
  for (const id of ids) seen.add(id);
  useUnread.setState((s) => ({ items: s.items.filter((m) => !seen.has(m.messageId)) }));
  commands.markRead(ids).catch((error: unknown) => {
    for (const id of ids) seen.delete(id);
    useApp.getState().setError(errorMessage(error));
  });
}

/** Marks what is on screen as seen. */
const settle = () => markRead(useUnread.getState().items.filter(isOnScreen));

export const useUnread = create<UnreadState>()((set, get) => ({
  items: [],

  async refresh() {
    // One at a time; whatever changes meanwhile is picked up right after.
    if (refreshing) {
      again = true;
      return;
    }
    refreshing = true;
    try {
      do {
        again = false;
        const unread = (await commands.listUnread()).filter((m) => !seen.has(m.messageId));
        // What I'm looking at never shows a badge, not even for a moment.
        const onScreen = unread.filter(isOnScreen);
        set({ items: unread.filter((m) => !onScreen.includes(m)) });
        markRead(onScreen);
      } while (again);
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
    } finally {
      refreshing = false;
    }
  },

  readRooms(roomIds) {
    markRead(get().items.filter((m) => roomIds.includes(m.roomId)));
  },
}));

/** Unread messages in a room or DM, and how many of them are in its threads. */
export function useRoomUnread(roomId: string | undefined): { count: number; inThreads: number } {
  const count = useUnread((s) => s.items.filter((m) => m.roomId === roomId).length);
  const inThreads = useUnread(
    (s) => s.items.filter((m) => m.roomId === roomId && m.threadId !== null).length,
  );
  return { count, inThreads };
}

/** Unread messages in a thread or chat, the message that started it included. */
export const useThreadUnread = (threadId: string) =>
  useUnread((s) => s.items.filter((m) => (m.threadId ?? m.messageId) === threadId).length);

/** Keeps the unread counts current. Call once; returns a function that stops. */
export async function subscribeToUnread(): Promise<() => void> {
  const { refresh } = useUnread.getState();
  const stops = [
    useApp.subscribe((s, before) => {
      if (
        s.view !== before.view ||
        s.selectedRoomId !== before.selectedRoomId ||
        s.openThreadId !== before.openThreadId
      )
        settle();
    }),
    useTemporary.subscribe((s, before) => s.open !== before.open && settle()),
    useArtifacts.subscribe((s, before) => s.library !== before.library && settle()),
    // Making an agent multi-threaded moves its messages into a chat.
    useWorkspace.subscribe((s, before) => {
      if (s.agents !== before.agents) void refresh();
    }),
  ];
  // Its own function: React's strict mode subscribes twice, and stopping one must not stop the other.
  const onFocus = () => settle();
  window.addEventListener("focus", onFocus);
  const unlisten = await Promise.all([
    events.messageChanged.listen(({ payload: m }) => {
      if (m.author.kind === "agent" && m.status !== "streaming") void refresh();
    }),
    events.messageDeleted.listen(() => void refresh()),
    // Seen on my phone.
    events.messagesRead.listen(({ payload }) => {
      const read = new Set(payload.messageIds);
      useUnread.setState((s) =>
        s.items.some((m) => read.has(m.messageId))
          ? { items: s.items.filter((m) => !read.has(m.messageId)) }
          : s,
      );
    }),
  ]);
  void refresh();
  return () => {
    for (const stop of stops) stop();
    window.removeEventListener("focus", onFocus);
    for (const stop of unlisten) {
      Promise.resolve()
        .then(stop)
        .catch(() => {});
    }
  };
}
