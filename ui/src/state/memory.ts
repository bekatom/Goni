import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { Memory, MemoryScope } from "@/lib/types";
import { errorMessage } from "@/lib/utils";

type MemoryState = {
  /** Memories and suggestions, pinned first then newest (at most 500). */
  items: Memory[];
  loaded: boolean;
  /** Suggestions waiting for me; kept current by `memory-changed` events. */
  suggestions: number;
  error: string | null;

  load: () => Promise<void>;
  create: (text: string, scope: MemoryScope, tags: string[]) => Promise<void>;
  update: (id: string, text: string, tags: string[], scope: MemoryScope) => Promise<void>;
  setPinned: (id: string, pinned: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  approve: (id: string) => Promise<void>;
  reject: (id: string) => Promise<void>;
};

export const useMemory = create<MemoryState>()((set, get) => {
  /** Runs a change, then reloads; errors show on the page. */
  async function run(change: () => Promise<unknown>) {
    try {
      await change();
      set({ error: null });
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      await get().load();
    }
  }

  return {
    items: [],
    loaded: false,
    suggestions: 0,
    error: null,

    async load() {
      try {
        const items = await commands.listMemories(null, null);
        set({ items, loaded: true, suggestions: items.filter((m) => m.status === "suggested").length });
      } catch (error) {
        set({ loaded: true, error: errorMessage(error) });
      }
    },
    create: (text, scope, tags) => run(() => commands.createMemory(text, scope, tags)),
    update: (id, text, tags, scope) => run(() => commands.updateMemory(id, text, tags, scope)),
    setPinned: (id, pinned) => run(() => commands.setMemoryPinned(id, pinned)),
    remove: (id) => run(() => commands.deleteMemory(id)),
    approve: (id) => run(() => commands.approveMemory(id)),
    reject: (id) => run(() => commands.rejectMemory(id)),
  };
});

/** Loads memory and follows changes agents make. Returns a function that stops listening. */
export async function subscribeToMemory(): Promise<() => void> {
  const stop = await events.memoryChanged.listen((e) => {
    useMemory.setState({ suggestions: e.payload.suggestions });
    void useMemory.getState().load();
  });
  void useMemory.getState().load();
  return () => {
    Promise.resolve()
      .then(stop)
      .catch(() => {});
  };
}

/** Comma- or space-separated tags → a list. */
export function parseTags(text: string): string[] {
  return text
    .split(/[,\s]+/)
    .map((t) => t.replace(/^#/, "").trim())
    .filter(Boolean);
}
