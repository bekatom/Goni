import { create } from "zustand";
import { commands } from "@/bindings";
import type { Briefing } from "@/lib/types";

export type BriefingPeriod = "unread" | "today" | "yesterday" | "week";

const DAY_MS = 86_400_000;

/** A period's start and end: since I last read (or the last 24 hours), today, yesterday, the last 7 days. */
export function periodRange(
  period: BriefingPeriod,
  readAt: number | null,
  now = Date.now(),
): [number, number] {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const today = midnight.getTime();
  switch (period) {
    case "unread":
      return [readAt ?? now - DAY_MS, now];
    case "today":
      return [today, now];
    case "yesterday":
      return [today - DAY_MS, today];
    case "week":
      return [today - 6 * DAY_MS, now];
  }
}

type BriefingState = {
  /** When I last marked it read; null when never. */
  readAt: number | null;
  readLoaded: boolean;
  /** "Since you last read", for Mission Control's card. */
  unread: Briefing | null;
  loadReadAt: () => Promise<void>;
  loadUnread: () => Promise<void>;
  /** Marks everything up to `until` as read. */
  markRead: (until: number) => Promise<void>;
};

export const useBriefing = create<BriefingState>()((set, get) => ({
  readAt: null,
  readLoaded: false,
  unread: null,

  async loadReadAt() {
    try {
      set({ readAt: await commands.briefingReadAt(), readLoaded: true });
    } catch {
      set({ readLoaded: true });
    }
  },

  async loadUnread() {
    if (!get().readLoaded) await get().loadReadAt();
    const [since, until] = periodRange("unread", get().readAt);
    try {
      set({ unread: await commands.briefing(since, until) });
    } catch {
      // Not fatal: the card keeps what it had and tries again on the next change.
    }
  },

  async markRead(until) {
    const readAt = await commands.markBriefingRead(until);
    set({ readAt });
    await get().loadUnread();
  },
}));

/** How many things a briefing reports, by section; `problems` and `decisions` include live ones passed in. */
export function briefingCounts(b: Briefing) {
  return {
    replies: b.conversations.reduce((n, c) => n + c.count, 0),
    conversations: b.conversations.length,
    artifacts: b.artifacts.length,
    memories: b.memories.length,
    jobs: b.jobsRan.length,
    problems: b.failures.length + b.stopped.length + b.jobErrors.length,
    questions: b.questions.length,
  };
}
