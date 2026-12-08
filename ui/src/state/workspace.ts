import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { Account, AccountStatus, Agent, RuntimeStatus } from "@/lib/types";
import { errorMessage } from "@/lib/utils";

/** Keep this many lines of a sign-in or install log. */
const LOG_LINES = 200;

type Login = { lines: string[]; running: boolean };

type WorkspaceState = {
  accounts: Account[];
  agents: Agent[];
  loaded: boolean;
  /** Live sign-in state by account id; missing while being checked. */
  statuses: Record<string, AccountStatus>;
  logins: Record<string, Login>;
  runtime: RuntimeStatus | null;
  install: { lines: string[]; running: boolean; error: string | null };

  load: () => Promise<void>;
  refreshStatus: (accountId: string) => Promise<void>;
  refreshRuntime: () => Promise<void>;
  createAccount: (label: string, shared: boolean) => Promise<Account>;
  renameAccount: (id: string, label: string) => Promise<void>;
  deleteAccount: (id: string) => Promise<void>;
  startLogin: (id: string) => Promise<void>;
  sendLoginInput: (id: string, text: string) => Promise<void>;
  cancelLogin: (id: string) => Promise<void>;
  signOut: (id: string) => Promise<void>;
  installAdapter: () => Promise<void>;
  saveAgent: (
    id: string | null,
    fields: { name: string; accountId: string; instructions: string; workingDir: string },
  ) => Promise<Agent>;
  deleteAgent: (id: string) => Promise<void>;
};

const byName = (a: Agent, b: Agent) => a.name.localeCompare(b.name);

export const useWorkspace = create<WorkspaceState>()((set, get) => ({
  accounts: [],
  agents: [],
  loaded: false,
  statuses: {},
  logins: {},
  runtime: null,
  install: { lines: [], running: false, error: null },

  async load() {
    const [accounts, agents] = await Promise.all([commands.listAccounts(), commands.listAgents()]);
    set({ accounts, agents, loaded: true });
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
    } catch (error) {
      set((s) => ({
        statuses: {
          ...s.statuses,
          [accountId]: { accountId, state: "error", email: null, plan: null, detail: errorMessage(error) },
        },
      }));
    }
  },

  async refreshRuntime() {
    try {
      const runtime = await commands.runtimeStatus();
      set((s) => ({ runtime, install: { ...s.install, running: runtime.installing } }));
    } catch {
      // Shown as "checking" until the next refresh.
    }
  },

  async createAccount(label, shared) {
    const account = await commands.createAccount(label, shared);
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
    await get().refreshStatus(id);
  },

  async installAdapter() {
    set({ install: { lines: [], running: true, error: null } });
    try {
      await commands.installAdapter();
    } catch (error) {
      set({ install: { lines: [], running: false, error: errorMessage(error) } });
    }
  },

  async saveAgent(id, { name, accountId, instructions, workingDir }) {
    const agent = id
      ? await commands.updateAgent(id, name, accountId, instructions, workingDir)
      : await commands.createAgent(name, accountId, instructions, workingDir);
    set((s) => ({ agents: [...s.agents.filter((a) => a.id !== agent.id), agent].sort(byName) }));
    return agent;
  },

  async deleteAgent(id) {
    await commands.deleteAgent(id);
    set((s) => ({ agents: s.agents.filter((a) => a.id !== id) }));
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
      if (payload.finished) void useWorkspace.getState().refreshStatus(payload.accountId);
    }),
    events.installProgress.listen(({ payload }) => {
      useWorkspace.setState((s) => ({
        install: {
          lines: payload.line ? [...s.install.lines, payload.line].slice(-LOG_LINES) : s.install.lines,
          running: !payload.finished,
          error: payload.error ?? null,
        },
      }));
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

/** True when the CLI seems to be waiting for a pasted code. */
export function asksForCode(lines: string[]): boolean {
  return lines.some((line) => /paste|enter (the )?(code|token)|authorization code/i.test(line));
}
