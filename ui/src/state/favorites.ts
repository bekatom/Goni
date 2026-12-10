import { create } from "zustand";

const STORAGE_KEY = "goni.favorites";

type Saved = { rooms: string[]; agents: string[] };

function load(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<Saved>;
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    return { rooms: ids(saved.rooms), agents: ids(saved.agents) };
  } catch {
    return { rooms: [], agents: [] };
  }
}

function save(saved: Saved) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // Not remembered after a restart; it still applies now.
  }
}

type FavoritesState = Saved & {
  toggleRoom: (id: string) => void;
  toggleAgent: (id: string) => void;
  /** Reads the saved favorites again (on start, and in tests). */
  reload: () => void;
};

const toggled = (ids: string[], id: string) =>
  ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];

/** Rooms and agents I starred, in the order I starred them. Kept on this Mac only. */
export const useFavorites = create<FavoritesState>()((set, get) => ({
  ...load(),
  toggleRoom(id) {
    const next = { rooms: toggled(get().rooms, id), agents: get().agents };
    save(next);
    set(next);
  },
  toggleAgent(id) {
    const next = { rooms: get().rooms, agents: toggled(get().agents, id) };
    save(next);
    set(next);
  },
  reload() {
    set(load());
  },
}));
