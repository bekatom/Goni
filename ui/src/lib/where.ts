import { formatDay, formatTime, isSameDay } from "@/lib/format";
import type { Agent, Room } from "@/lib/types";

/** "#general", "a thread in #general", "your DM with @vault" or "a chat with @vault". */
export function whereText(room: Room | undefined, threadId: string | null, agents: Agent[]): string {
  if (!room) return "a deleted room";
  const dmAgent = agents.find((a) => a.id === room.dmAgentId);
  if (dmAgent?.threaded) return `a chat with @${dmAgent.name}`;
  const place = room.dmAgentId ? `your DM with @${dmAgent?.name ?? "agent"}` : `#${room.name}`;
  return threadId ? `a thread in ${place}` : place;
}

/** "3:04 PM" today, else "Yesterday, 3:04 PM" or "Mon 7 Dec, 3:04 PM". */
export function whenText(ms: number, now = Date.now()): string {
  return isSameDay(ms, now) ? formatTime(ms) : `${formatDay(ms, now)}, ${formatTime(ms)}`;
}
