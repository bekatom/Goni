import { useRoomUnread, useThreadUnread } from "@/state/unread";

/** How many agent messages I haven't seen; nothing when there are none. */
export function UnreadBadge({ count, inThreads = 0 }: { count: number; inThreads?: number }) {
  if (count === 0) return null;
  const label = `${count} unread ${count === 1 ? "message" : "messages"}`;
  const where =
    inThreads === 0 ? "" : inThreads === count ? ", in threads" : `, ${inThreads} of them in threads`;
  return (
    <>
      {/* Keeps the count apart from the name before it when read aloud. */}{" "}
      <span
        role="img"
        aria-label={label + where}
        title={label + where}
        className="flex h-3.5 min-w-3.5 shrink-0 items-center justify-center rounded-full bg-primary/15 px-1 text-[9px] font-semibold text-primary tabular-nums"
      >
        {count > 99 ? "99+" : count}
      </span>
    </>
  );
}

/** For a room or direct messages. */
export function RoomUnread({ roomId, chats = false }: { roomId: string | undefined; chats?: boolean }) {
  const { count, inThreads } = useRoomUnread(roomId);
  return <UnreadBadge count={count} inThreads={chats ? 0 : inThreads} />;
}

/** For a thread, or one chat with a multi-threaded agent. */
export function ThreadUnread({ threadId }: { threadId: string }) {
  return <UnreadBadge count={useThreadUnread(threadId)} />;
}
