import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { AccountLimit, UsageSummary } from "@/lib/types";

export type UsageRange = "today" | "week";

const DAY_MS = 86_400_000;
/** Wait this long after a change before reloading, so a burst of changes reloads once. */
const RELOAD_DELAY_MS = 500;

/** When a range starts: my local midnight today, or 7 days before it. */
export function rangeStart(range: UsageRange, now = Date.now()): number {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return range === "today" ? midnight.getTime() : midnight.getTime() - 6 * DAY_MS;
}

type UsageState = {
  range: UsageRange;
  summary: UsageSummary | null;
  /** Each account's limit windows, by account id. */
  limits: Record<string, AccountLimit[]>;
  setRange: (range: UsageRange) => void;
  loadSummary: () => Promise<void>;
  loadLimits: () => Promise<void>;
};

export const useUsage = create<UsageState>()((set, get) => ({
  range: "today",
  summary: null,
  limits: {},

  setRange(range) {
    set({ range, summary: null });
    void get().loadSummary();
  },

  async loadSummary() {
    const range = get().range;
    try {
      const summary = await commands.usageSummary(rangeStart(range));
      // A newer range was picked while this one loaded.
      if (get().range === range) set({ summary });
    } catch {
      // Not fatal: the panel keeps what it had and tries again on the next change.
    }
  },

  async loadLimits() {
    try {
      const list = await commands.accountLimits();
      const limits: Record<string, AccountLimit[]> = {};
      for (const limit of list) {
        limits[limit.accountId] = [...(limits[limit.accountId] ?? []), limit];
      }
      set({ limits });
    } catch {
      // As above.
    }
  },
}));

/** Reloads usage when a reply's usage or an account's limits are recorded, and at midnight. */
export async function subscribeToUsage(): Promise<() => void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = await events.usageChanged.listen(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void useUsage.getState().loadSummary();
      void useUsage.getState().loadLimits();
    }, RELOAD_DELAY_MS);
  });
  void useUsage.getState().loadLimits();
  let midnightTimer: ReturnType<typeof setTimeout> | undefined;
  const atMidnight = () => {
    const next = new Date();
    next.setHours(24, 0, 0, 0);
    midnightTimer = setTimeout(
      () => {
        if (useUsage.getState().summary) void useUsage.getState().loadSummary();
        atMidnight();
      },
      next.getTime() - Date.now() + 1000,
    );
  };
  atMidnight();
  return () => {
    clearTimeout(timer);
    clearTimeout(midnightTimer);
    Promise.resolve()
      .then(stop)
      .catch(() => {});
  };
}
