import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { Artifact, ArtifactChange } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";

export type PanelTab = "preview" | "source" | "edit" | "history";

/** The artifact open in the side panel; `version` null follows the current version. */
export type OpenArtifact = { id: string; version: number | null; tab: PanelTab };

const WIDTH_KEY = "goni.artifactPanelWidth";
export const MIN_PANEL_WIDTH = 360;
export const DEFAULT_PANEL_WIDTH = 560;

function loadWidth(): number {
  const saved = Number(localStorage.getItem(WIDTH_KEY));
  return Number.isFinite(saved) && saved >= MIN_PANEL_WIDTH ? saved : DEFAULT_PANEL_WIDTH;
}

type ArtifactsState = {
  /** Every artifact per room, archived ones too, most recently changed first; a room is here once loaded. */
  byRoom: Record<string, Artifact[]>;
  /** Every artifact in Goni, for the Artifacts page; null until loaded. */
  all: Artifact[] | null;
  open: OpenArtifact | null;
  fullscreen: boolean;
  width: number;
  /** Rooms showing their artifact library instead of the messages. */
  library: Record<string, boolean>;
  /** Bumped on each change, so open views reload what they show. */
  changes: Record<string, number>;

  load: (roomId: string) => Promise<void>;
  loadAll: () => Promise<void>;
  openArtifact: (id: string, version?: number | null, tab?: PanelTab) => void;
  setTab: (tab: PanelTab) => void;
  close: () => void;
  setFullscreen: (fullscreen: boolean) => void;
  setWidth: (width: number) => void;
  showLibrary: (roomId: string, show: boolean) => void;
  apply: (artifact: Artifact, change: ArtifactChange) => void;
  find: (id: string) => Artifact | undefined;
  rename: (artifact: Artifact, title: string) => Promise<boolean>;
  duplicate: (artifact: Artifact) => Promise<void>;
  archive: (artifact: Artifact, archived: boolean) => Promise<void>;
  /** Deletes it with every version; throws why it could not. */
  remove: (artifact: Artifact) => Promise<void>;
};

const NONE: Artifact[] = [];

/** A room's artifacts without making a new array each render. */
export function useRoomArtifacts(roomId: string): Artifact[] {
  return useArtifacts((s) => s.byRoom[roomId] ?? NONE);
}

export const useArtifacts = create<ArtifactsState>()((set, get) => ({
  byRoom: {},
  all: null,
  open: null,
  fullscreen: false,
  width: loadWidth(),
  library: {},
  changes: {},

  async load(roomId) {
    try {
      const list = await commands.listArtifacts(roomId, true);
      set((s) => ({ byRoom: { ...s.byRoom, [roomId]: list } }));
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
    }
  },

  async loadAll() {
    try {
      const all = await commands.listAllArtifacts();
      set({ all });
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
    }
  },

  openArtifact(id, version = null, tab = "preview") {
    set({ open: { id, version, tab } });
  },

  setTab(tab) {
    set((s) => (s.open ? { open: { ...s.open, tab } } : {}));
  },

  close() {
    set({ open: null, fullscreen: false });
  },

  setFullscreen(fullscreen) {
    set({ fullscreen });
  },

  setWidth(width) {
    const clamped = Math.max(MIN_PANEL_WIDTH, Math.round(width));
    localStorage.setItem(WIDTH_KEY, String(clamped));
    set({ width: clamped });
  },

  showLibrary(roomId, show) {
    set((s) => ({ library: { ...s.library, [roomId]: show } }));
    if (show && !get().byRoom[roomId]) void get().load(roomId);
  },

  apply(artifact, _change) {
    const put = (list: Artifact[]) =>
      [artifact, ...list.filter((a) => a.id !== artifact.id)].sort(
        (a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1),
      );
    set((s) => {
      const changes = { ...s.changes, [artifact.id]: (s.changes[artifact.id] ?? 0) + 1 };
      const all = s.all ? put(s.all) : null;
      const list = s.byRoom[artifact.roomId];
      if (!list) return { changes, all };
      return { changes, all, byRoom: { ...s.byRoom, [artifact.roomId]: put(list) } };
    });
  },

  find(id) {
    for (const list of [...Object.values(get().byRoom), get().all ?? []]) {
      const found = list.find((a) => a.id === id);
      if (found) return found;
    }
    return undefined;
  },

  async rename(artifact, title) {
    try {
      const changed = await commands.updateArtifact(artifact.id, artifact.currentVersion, { title });
      get().apply(changed, "updated");
      return true;
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
      return false;
    }
  },

  async duplicate(artifact) {
    try {
      const copy = await commands.duplicateArtifact(artifact.id);
      get().apply(copy, "created");
      useApp.getState().setNotice(`Made "${copy.title}"`);
      get().openArtifact(copy.id);
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
    }
  },

  async archive(artifact, archived) {
    try {
      const changed = await commands.archiveArtifact(artifact.id, archived);
      get().apply(changed, archived ? "archived" : "unarchived");
      useApp.getState().setNotice(archived ? `Archived "${changed.title}"` : `"${changed.title}" is back`);
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
    }
  },

  async remove(artifact) {
    await commands.deleteArtifact(artifact.id);
    const keep = (a: Artifact) => a.id !== artifact.id;
    set((s) => ({
      all: s.all?.filter(keep) ?? null,
      byRoom: Object.fromEntries(Object.entries(s.byRoom).map(([id, list]) => [id, list.filter(keep)])),
      ...(s.open?.id === artifact.id ? { open: null, fullscreen: false } : {}),
    }));
    useApp.getState().dropFromMessages({ artifactId: artifact.id });
    useApp.getState().setNotice(`Deleted "${artifact.title}"`);
  },
}));

export async function subscribeToArtifacts(): Promise<() => void> {
  const stop = await events.artifactChanged.listen((e) =>
    useArtifacts.getState().apply(e.payload.artifact, e.payload.change),
  );
  return () => {
    // Unlistening is async and may fail while the window goes away; nothing is left to clean up then.
    Promise.resolve()
      .then(stop)
      .catch(() => {});
  };
}
