import { formatDay, formatTime, isSameDay } from "@/lib/format";
import type { Agent, Room } from "@/lib/types";

/** "#general", "a thread in #general" or "your DM with @vault". */
export function whereText(room: Room | undefined, threadId: string | null, agents: Agent[]): string {
  if (!room) return "a deleted room";
  const place = room.dmAgentId
    ? `your DM with @${agents.find((a) => a.id === room.dmAgentId)?.name ?? "agent"}`
    : `#${room.name}`;
  return threadId ? `a thread in ${place}` : place;
}

/** "3:04 PM" today, else "Yesterday, 3:04 PM" or "Mon 7 Dec, 3:04 PM". */
export function whenText(ms: number, now = Date.now()): string {
  return isSameDay(ms, now) ? formatTime(ms) : `${formatDay(ms, now)}, ${formatTime(ms)}`;
}
