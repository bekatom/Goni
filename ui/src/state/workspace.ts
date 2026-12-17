import { create } from "zustand";
import { type AgentForm_Deserialize, commands, events } from "@/bindings";
import type { Account, AccountStatus, Agent, ModelChoice, Provider, RuntimeStatus } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useChats } from "@/state/chats";

/** Keep this many lines of a sign-in or install log. */
const LOG_LINES = 200;

type Login = { lines: string[]; running: boolean };
type Install = { lines: string[]; running: boolean; error: string | null };
/** An account's models and effort levels, as its adapter lists them. */
export type Models = { list: ModelChoice[]; efforts: ModelChoice[]; loading: boolean; error: string | null };

export const PROVIDERS: Provider[] = ["claude", "codex", "gemini", "grok"];

/** Where to get a Gemini API key. */
export const GEMINI_KEY_URL = "https://aistudio.google.com/apikey";

/** What I call each provider: the subscription, not the tool behind it. */
export function providerName(provider: Provider): string {
  if (provider === "codex") return "ChatGPT";
  if (provider === "grok") return "Grok";
  return provider === "gemini" ? "Gemini" : "Claude";
}

const idleInstall: Install = { lines: [], running: false, error: null };

type WorkspaceState = {
  accounts: Account[];
  agents: Agent[];
  loaded: boolean;
  /** Live sign-in state by account id; missing while being checked. */
  statuses: Record<string, AccountStatus>;
  logins: Record<string, Login>;
  runtime: RuntimeStatus | null;
  install: Record<Provider, Install>;
  models: Record<string, Models>;
  /** My avatar as a `data:` URL, or null. */
  myAvatar: string | null;

  load: () => Promise<void>;
  refreshStatus: (accountId: string) => Promise<void>;
  refreshRuntime: () => Promise<void>;
  createAccount: (provider: Provider, label: string, shared: boolean) => Promise<Account>;
  renameAccount: (id: string, label: string) => Promise<void>;
  deleteAccount: (id: string) => Promise<void>;
  startLogin: (id: string) => Promise<void>;
  sendLoginInput: (id: string, text: string) => Promise<void>;
  cancelLogin: (id: string) => Promise<void>;
  signOut: (id: string) => Promise<void>;
  /** Saves a Gemini account's API key (kept in the Keychain, never sent back). */
  setApiKey: (id: string, key: string) => Promise<void>;
  installAdapter: (provider: Provider) => Promise<void>;
  loadModels: (accountId: string, refresh?: boolean) => Promise<void>;
  saveAgent: (id: string | null, fields: AgentForm_Deserialize) => Promise<Agent>;
  deleteAgent: (id: string) => Promise<void>;
  /** Saves my avatar (a `data:` URL) or removes it with null. */
  setMyAvatar: (avatar: string | null) => Promise<void>;
};

const byName = (a: Agent, b: Agent) => a.name.localeCompare(b.name);

/** Checks again after a usage limit ends, at most this far ahead (timers are not kept longer). */
const MAX_LIMIT_WAIT_MS = 24 * 60 * 60 * 1000;
/** A pending re-check per account, for when its usage limit ends. */
const limitTimers = new Map<string, ReturnType<typeof setTimeout>>();

export const useWorkspace = create<WorkspaceState>()((set, get) => ({
  accounts: [],
  agents: [],
  loaded: false,
  statuses: {},
  logins: {},
  runtime: null,
  install: { claude: idleInstall, codex: idleInstall, gemini: idleInstall, grok: idleInstall },
  models: {},
  myAvatar: null,

  async load() {
    const [accounts, agents] = await Promise.all([commands.listAccounts(), commands.listAgents()]);
    set({ accounts, agents, loaded: true });
    // Without it, my messages show the "Y" placeholder.
    commands.getMyAvatar().then(
      (myAvatar) => set({ myAvatar }),
      () => {},
    );
    void get().refreshRuntime();
    for (const account of accounts) void get().refreshStatus(account.id);
  },

  async refreshStatus(accountId) {
    set((s) => {
      const { [accountId]: _old, ...statuses } = s.statuses;
      return { statuses };
    });
    try {
      const status = await commands.accountStatus(accountId);
      set((s) => ({ statuses: { ...s.statuses, [accountId]: status } }));
      // Nothing tells the UI when a limit runs out: check again then, so it clears by itself.
      clearTimeout(limitTimers.get(accountId));
      limitTimers.delete(accountId);
      if (status.state === "limited" && status.limitedUntil !== null) {
        const wait = Math.min(Math.max(status.limitedUntil - Date.now(), 0) + 1000, MAX_LIMIT_WAIT_MS);
        limitTimers.set(
          accountId,
          setTimeout(() => void get().refreshStatus(accountId), wait),
        );
      }
    } catch (error) {
      set((s) => ({
        statuses: {
          ...s.statuses,
          [accountId]: {
            accountId,
            state: "error",
            email: null,
            plan: null,
            method: null,
            detail: errorMessage(error),
            limitedUntil: null,
          },
        },
      }));
    }
  },

  async refreshRuntime() {
    try {
      const runtime = await commands.runtimeStatus();
      set((s) => {
        const install = { ...s.install };
        for (const adapter of runtime.adapters) {
          install[adapter.provider] = { ...install[adapter.provider], running: adapter.installing };
        }
        return { runtime, install };
      });
    } catch {
      // Shown as "checking" until the next refresh.
    }
  },

  async createAccount(provider, label, shared) {
    const account = await commands.createAccount(provider, label, shared);
    set((s) => ({ accounts: [...s.accounts, account] }));
    void get().refreshStatus(account.id);
    return account;
  },

  async renameAccount(id, label) {
    const account = await commands.renameAccount(id, label);
    set((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? account : a)) }));
  },

  async deleteAccount(id) {
    await commands.deleteAccount(id);
    set((s) => ({ accounts: s.accounts.filter((a) => a.id !== id) }));
  },

  async startLogin(id) {
    set((s) => ({ logins: { ...s.logins, [id]: { lines: [], running: true } } }));
    try {
      await commands.startLogin(id);
    } catch (error) {
      set((s) => ({ logins: { ...s.logins, [id]: { lines: [errorMessage(error)], running: false } } }));
    }
  },

  async sendLoginInput(id, text) {
    await commands.sendLoginInput(id, text);
  },

  async cancelLogin(id) {
    await commands.cancelLogin(id);
    set((s) => {
      const { [id]: _cancelled, ...logins } = s.logins;
      return { logins };
    });
  },

  async signOut(id) {
    await commands.signOutAccount(id);
    set((s) => {
      const { [id]: _stale, ...models } = s.models;
      return { models };
    });
    await get().refreshStatus(id);
  },

  async setApiKey(id, key) {
    await commands.setApiKey(id, key);
    set((s) => {
      const { [id]: _stale, ...models } = s.models;
      return { models };
    });
    await get().refreshStatus(id);
  },

  async installAdapter(provider) {
    set((s) => ({ install: { ...s.install, [provider]: { lines: [], running: true, error: null } } }));
    try {
      await commands.installAdapter(provider);
    } catch (error) {
      set((s) => ({
        install: { ...s.install, [provider]: { lines: [], running: false, error: errorMessage(error) } },
      }));
    }
  },

  async loadModels(accountId, refresh = false) {
    const current = get().models[accountId];
    if (current?.loading || (current && !current.error && !refresh)) return;
    set((s) => ({
      models: {
        ...s.models,
        [accountId]: {
          list: current?.list ?? [],
          efforts: current?.efforts ?? [],
          loading: true,
          error: null,
        },
      },
    }));
    try {
      const { models: list, efforts } = await commands.listModels(accountId, refresh);
      set((s) => ({ models: { ...s.models, [accountId]: { list, efforts, loading: false, error: null } } }));
    } catch (error) {
      set((s) => ({
        models: {
          ...s.models,
          [accountId]: {
            list: current?.list ?? [],
            efforts: current?.efforts ?? [],
            loading: false,
            error: errorMessage(error),
          },
        },
      }));
    }
  },

  async saveAgent(id, fields) {
    const before = get().agents.find((a) => a.id === id);
    const agent = id ? await commands.updateAgent(id, fields) : await commands.createAgent(fields);
    const dm = useApp.getState().rooms.find((r) => r.dmAgentId === agent.id);
    if (dm && before && before.threaded !== agent.threaded) {
      // Its direct messages moved into chats, or back: load them again.
      useChats.getState().forget(dm.id);
      useApp.setState((s) => {
        const { [dm.id]: _moved, ...messages } = s.messages;
        return {
          messages,
          threads: {},
          ...(s.selectedRoomId === dm.id ? { openThreadId: null, threadRoot: null } : {}),
        };
      });
    }
    set((s) => ({ agents: [...s.agents.filter((a) => a.id !== agent.id), agent].sort(byName) }));
    return agent;
  },

  async deleteAgent(id) {
    await commands.deleteAgent(id);
    set((s) => ({ agents: s.agents.filter((a) => a.id !== id) }));
    // Its DM room went with it.
    const app = useApp.getState();
    const dm = app.rooms.find((r) => r.dmAgentId === id);
    if (dm) {
      useApp.setState((s) => ({
        rooms: s.rooms.filter((r) => r.id !== dm.id),
        selectedRoomId:
          s.selectedRoomId === dm.id ? (s.rooms.find((r) => r.id !== dm.id)?.id ?? null) : s.selectedRoomId,
      }));
    }
  },

  async setMyAvatar(avatar) {
    const myAvatar = await commands.setMyAvatar(avatar);
    set({ myAvatar });
  },
}));

/** Follows sign-in and install output. Returns a function that stops listening. */
export async function subscribeToWorkspace(): Promise<() => void> {
  const unlisten = await Promise.all([
    events.loginProgress.listen(({ payload }) => {
      useWorkspace.setState((s) => {
        const login = s.logins[payload.accountId] ?? { lines: [], running: true };
        const lines = payload.line ? [...login.lines, payload.line].slice(-LOG_LINES) : login.lines;
        return { logins: { ...s.logins, [payload.accountId]: { lines, running: !payload.finished } } };
      });
      if (payload.finished) {
        useWorkspace.setState((s) => {
          const { [payload.accountId]: _stale, ...models } = s.models;
          return { models };
        });
        void useWorkspace.getState().refreshStatus(payload.accountId);
      }
    }),
    events.accountLimitChanged.listen(({ payload }) => {
      void useWorkspace.getState().refreshStatus(payload.accountId);
    }),
    events.installProgress.listen(({ payload }) => {
      useWorkspace.setState((s) => {
        const install = s.install[payload.provider];
        return {
          install: {
            ...s.install,
            [payload.provider]: {
              lines: payload.line ? [...install.lines, payload.line].slice(-LOG_LINES) : install.lines,
              running: !payload.finished,
              error: payload.error ?? null,
            },
          },
        };
      });
      if (payload.finished) void useWorkspace.getState().refreshRuntime();
    }),
  ]);
  return () => {
    for (const stop of unlisten) {
      // Unlistening is async and may fail while the window goes away; nothing is left to clean up then.
      Promise.resolve()
        .then(stop)
        .catch(() => {});
    }
  };
}

/** The first https link in a line of CLI output, for a "Open sign-in page" button. */
export function findLink(lines: string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = lines[i]?.match(/https:\/\/[^\s"'<>]+/);
    if (match) return match[0].replace(/[).,]+$/, "");
  }
  return null;
}

/** The code a device sign-in (Grok) asks to confirm in the browser, e.g. `4M3T-DCC5`. */
export function deviceCode(lines: string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = lines[i]?.match(/user_code=([A-Z0-9]{4}-[A-Z0-9]{4})|^\s*([A-Z0-9]{4}-[A-Z0-9]{4})\s*$/);
    if (match) return match[1] ?? match[2] ?? null;
  }
  return null;
}

/** True when the CLI seems to be waiting for a pasted code. */
export function asksForCode(lines: string[]): boolean {
  return lines.some((line) => /paste|enter (the )?(code|token)|authorization code/i.test(line));
}
