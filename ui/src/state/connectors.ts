import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { App, Connector } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";

/** Every app Goni knows. Rust decides which are offered: use `useOfferedApps` to list them. */
export const APPS: { app: App; name: string; hint: string }[] = [
  { app: "gmail", name: "Gmail", hint: "Search and read email, write drafts, send and label." },
  { app: "calendar", name: "Google Calendar", hint: "See events and free time, create and change events." },
  { app: "obsidian", name: "Obsidian", hint: "Search and read a vault's notes, write and add to them." },
  { app: "slack", name: "Slack", hint: "Search and read channels and messages, post as you." },
];

type ConnectorsState = {
  items: Connector[];
  /** Sign-ins waiting in my browser. */
  signingIn: Partial<Record<App, boolean>>;
  load: () => Promise<void>;
  /** Signs in through the browser; answers the error, or null once connected. */
  connect: (app: App, clientId: string, clientSecret: string) => Promise<string | null>;
  cancel: (app: App) => Promise<void>;
  connectVault: (path: string) => Promise<string | null>;
  disconnect: (app: App) => Promise<void>;
};

/** Runs a change and answers its error, if any. */
async function attempt(change: () => Promise<unknown>): Promise<string | null> {
  try {
    await change();
    return null;
  } catch (error) {
    return errorMessage(error);
  }
}

export const useConnectors = create<ConnectorsState>()((set, get) => ({
  items: [],
  signingIn: {},

  async load() {
    const error = await attempt(async () => set({ items: await commands.listConnectors() }));
    if (error) useApp.getState().setError(error);
  },
  async connect(app, clientId, clientSecret) {
    set((s) => ({ signingIn: { ...s.signingIn, [app]: true } }));
    const error = await attempt(() => commands.connectApp(app, clientId, clientSecret));
    set((s) => ({ signingIn: { ...s.signingIn, [app]: false } }));
    await get().load();
    return error;
  },
  async cancel(app) {
    await attempt(() => commands.cancelConnect(app));
  },
  async connectVault(path) {
    const error = await attempt(() => commands.connectObsidian(path));
    await get().load();
    return error;
  },
  async disconnect(app) {
    const error = await attempt(() => commands.disconnectApp(app));
    if (error) useApp.getState().setError(error);
    await get().load();
  },
}));

/** The apps I can connect now. */
export function useOfferedApps() {
  const items = useConnectors((s) => s.items);
  return APPS.filter(({ app }) => items.some((c) => c.app === app));
}

/** Loads connectors and follows their changes. Returns a function that stops listening. */
export async function subscribeToConnectors(): Promise<() => void> {
  const stops = await Promise.all([
    events.connectorsChanged.listen(() => void useConnectors.getState().load()),
    events.appActionDone.listen((e) => {
      const { title, error } = e.payload;
      if (error) useApp.getState().setError(`${title} failed: ${error}`);
      else useApp.getState().setNotice(`Done: ${title}`);
    }),
  ]);
  void useConnectors.getState().load();
  return () => {
    for (const stop of stops) {
      Promise.resolve()
        .then(stop)
        .catch(() => {});
    }
  };
}
