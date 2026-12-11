import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { Message } from "@/lib/types";
import { errorMessage } from "@/lib/utils";

/** Wait this long after a reply ends before reloading failures, so a burst of endings reloads once. */
const RELOAD_DELAY_MS = 300;

type MissionState = {
  /** Failed replies that still need me (last 7 days, not dismissed, not answered since), newest first. */
  failures: Message[];
  failuresLoaded: boolean;
  error: string | null;
  /** The latest copy of each reply being written, by message id, for its current tool step. */
  live: Record<string, Message>;

  loadFailures: () => Promise<void>;
  /** Hides a failed reply from Mission Control; the message stays in its room. */
  dismiss: (id: string) => Promise<void>;
};

export const useMission = create<MissionState>()((set, get) => ({
  failures: [],
  failuresLoaded: false,
  error: null,
  live: {},

  async loadFailures() {
    try {
      set({ failures: await commands.listFailedReplies(), failuresLoaded: true, error: null });
    } catch (error) {
      set({ failuresLoaded: true, error: errorMessage(error) });
    }
  },

  async dismiss(id) {
    try {
      await commands.dismissFailure(id);
      set((s) => ({ failures: s.failures.filter((m) => m.id !== id), error: null }));
    } catch (error) {
      set({ error: errorMessage(error) });
      await get().loadFailures();
    }
  },
}));

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const { [key]: _gone, ...rest } = record;
  return rest;
}

/** Follows agents' replies for Mission Control. Returns a function that stops listening. */
export async function subscribeToMission(): Promise<() => void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reloadSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void useMission.getState().loadFailures(), RELOAD_DELAY_MS);
  };
  const unlisten = await Promise.all([
    events.messageChanged.listen(({ payload: message }) => {
      if (message.author.kind !== "agent") return;
      if (message.status === "streaming") {
        useMission.setState((s) => ({ live: { ...s.live, [message.id]: message } }));
        return;
      }
      useMission.setState((s) => ({ live: withoutKey(s.live, message.id) }));
      // A new failure shows up; a finished reply can answer an older failure.
      if (message.status === "failed" || message.status === "complete") reloadSoon();
    }),
    events.messageDeleted.listen(({ payload }) =>
      useMission.setState((s) => ({
        live: withoutKey(s.live, payload.id),
        failures: s.failures.filter((m) => m.id !== payload.id),
      })),
    ),
    // Archiving a room hides its failures.
    events.roomChanged.listen(reloadSoon),
  ]);
  void useMission.getState().loadFailures();
  return () => {
    clearTimeout(timer);
    for (const stop of unlisten) {
      Promise.resolve()
        .then(stop)
        .catch(() => {});
    }
  };
}
