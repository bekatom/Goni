import type { Message } from "@/lib/types";

/** Ids sort by time. Puts a new message in its place, or replaces the one with its id. */
export function upsert(list: Message[], message: Message): Message[] {
  let at = list.length;
  while (at > 0) {
    const before = list[at - 1];
    if (!before || before.id < message.id) break;
    if (before.id === message.id) return list.with(at - 1, message);
    at--;
  }
  return list.toSpliced(at, 0, message);
}

export const isRunning = (m: Message) => m.status === "streaming";

/** Consecutive messages by the same author within this time share one name. */
const GROUP_GAP = 5 * 60_000;

export function startsGroup(message: Message, before: Message | undefined): boolean {
  if (!before || message.createdAt - before.createdAt > GROUP_GAP) return true;
  if (message.author.kind === "agent") {
    return before.author.kind !== "agent" || before.author.id !== message.author.id;
  }
  return before.author.kind !== "me";
}
