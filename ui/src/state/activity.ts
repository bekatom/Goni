import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { ActivityItem } from "@/lib/types";

/** Entries in Mission Control's Recent activity panel. */
export const RECENT_ACTIVITY = 10;
/** Wait this long after a change before reloading, so a burst of changes reloads once. */
const RELOAD_DELAY_MS = 400;

type ActivityState = {
  /** The newest entries, for Mission Control. */
  recent: ActivityItem[];
  recentLoaded: boolean;
  /** Goes up whenever something new may have happened, so the Activity page reloads too. */
  version: number;
  loadRecent: () => Promise<void>;
};

export const useActivity = create<ActivityState>()((set) => ({
  recent: [],
  recentLoaded: false,
  version: 0,

  async loadRecent() {
    try {
      const recent = await commands.listActivity({ limit: RECENT_ACTIVITY });
      set({ recent, recentLoaded: true });
    } catch {
      // Not fatal: the panel keeps what it had and tries again on the next change.
      set({ recentLoaded: true });
    }
  },
}));

/** Follows what changes the activity: messages, artifacts and memories. Returns a function that stops listening. */
export async function subscribeToActivity(): Promise<() => void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      useActivity.setState((s) => ({ version: s.version + 1 }));
      void useActivity.getState().loadRecent();
    }, RELOAD_DELAY_MS);
  };
  const unlisten = await Promise.all([
    // A reply shows up once it ends; while it streams it isn't activity yet.
    events.messageChanged.listen(({ payload }) => {
      if (payload.status !== "streaming") changed();
    }),
    events.messageDeleted.listen(changed),
    events.artifactChanged.listen(changed),
    events.memoryChanged.listen(changed),
  ]);
  void useActivity.getState().loadRecent();
  return () => {
    clearTimeout(timer);
    for (const stop of unlisten) {
      Promise.resolve()
        .then(stop)
        .catch(() => {});
    }
  };
}
