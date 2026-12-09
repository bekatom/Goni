import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "@/App";
import { copyName } from "@/components/AgentsPage";
import { mentionAt } from "@/components/Composer";
import type { Account, Agent, Memory, Message, PermissionRequest, Room } from "@/lib/types";
import { agentStatus, useApp } from "@/state/app";
import { useMemory } from "@/state/memory";
import { useWorkspace } from "@/state/workspace";

type Backend = {
  rooms: Room[];
  messages: Message[];
  accounts: Account[];
  agents: Agent[];
  /** Whether the ChatGPT adapter is installed. */
  codexAdapter: boolean;
  maxHandoffs: number;
  autoApprove: boolean;
  memories: Memory[];
  limited: string[];
  calls: { cmd: string; args: Record<string, unknown> }[];
};

/** A small in-memory stand-in for the Rust commands. */
function mockBackend(seed: Partial<Backend> = {}): Backend {
  const db: Backend = {
    rooms: [],
    messages: [],
    accounts: [],
    agents: [],
    codexAdapter: true,
    maxHandoffs: 6,
    autoApprove: false,
    memories: [],
    limited: [],
    calls: [],
    ...seed,
  };
  let seq = 0;
  const id = () => `id-${String(++seq).padStart(4, "0")}`;
  const message = (roomId: string, body: string): Message => ({
    id: id(),
    roomId,
    author: { kind: "me" },
    body,
    createdAt: Date.now(),
    status: "complete",
    steps: [],
    error: null,
    hops: 0,
    errorAction: null,
    threadId: null,
    replyCount: 0,
    lastReplyAt: null,
  });

  mockIPC(
    (cmd, args) => {
      const a = (args ?? {}) as Record<string, unknown>;
      db.calls.push({ cmd, args: a });
      switch (cmd) {
        case "list_rooms":
          return structuredClone(db.rooms);
        case "create_room": {
          const name = String(a.name).trim();
          if (!name) throw { kind: "invalid", message: "Room name cannot be empty" };
          const room: Room = {
            id: id(),
            name,
            topic: String(a.topic),
            createdAt: Date.now(),
            lastActivityAt: Date.now(),
            dmAgentId: null,
          };
          db.rooms.push(room);
          return room;
        }
        case "list_messages":
          return structuredClone(
            db.messages
              .filter((m) => m.roomId === a.roomId && !m.threadId && (!a.before || m.id < String(a.before)))
              .map((m) => {
                const replies = db.messages.filter((r) => r.threadId === m.id);
                return { ...m, replyCount: replies.length, lastReplyAt: replies.at(-1)?.createdAt ?? null };
              })
              .slice(-Number(a.limit)),
          );
        case "post_message": {
          const m = {
            ...message(String(a.roomId), String(a.body)),
            threadId: (a.threadId as string | null) ?? null,
          };
          db.messages.push(m);
          return m;
        }
        case "list_thread": {
          const root = db.messages.find((m) => m.id === a.threadId);
          return structuredClone([root, ...db.messages.filter((m) => m.threadId === a.threadId)]);
        }
        case "open_dm": {
          const existing = db.rooms.find((r) => r.dmAgentId === a.agentId);
          if (existing) return existing;
          const agent = db.agents.find((x) => x.id === a.agentId) as Agent;
          const dm: Room = {
            id: id(),
            name: agent.name,
            topic: "",
            createdAt: Date.now(),
            lastActivityAt: Date.now(),
            dmAgentId: agent.id,
          };
          db.rooms.push(dm);
          return dm;
        }
        case "delete_room":
          db.rooms = db.rooms.filter((r) => r.id !== a.id);
          return null;
        case "list_accounts":
          return structuredClone(db.accounts);
        case "list_agents":
          return structuredClone(db.agents);
        case "account_status":
          return db.limited.includes(String(a.id))
            ? {
                accountId: a.id,
                state: "limited",
                email: null,
                plan: "max",
                method: null,
                detail: null,
                limitedUntil: null,
              }
            : {
                accountId: a.id,
                state: "ready",
                email: null,
                plan: "max",
                method: null,
                detail: null,
                limitedUntil: null,
              };
        case "update_agent": {
          const index = db.agents.findIndex((x) => x.id === a.id);
          const current = db.agents[index] as Agent;
          const updated: Agent = {
            ...current,
            name: String(a.name),
            accountId: String(a.accountId),
            instructions: String(a.instructions),
            workingDir: String(a.workingDir),
            model: a.model ? String(a.model) : null,
            fallbackAccountId: a.fallbackAccountId ? String(a.fallbackAccountId) : null,
          };
          db.agents[index] = updated;
          return updated;
        }
        case "search_messages": {
          const words = String(a.query).toLowerCase().split(/\s+/);
          return db.messages
            .filter((m) => words.every((w) => m.body.toLowerCase().includes(w)))
            .map((m) => ({
              message: m,
              snippet: m.body.replace(new RegExp(`(${words[0]})`, "i"), "\uE000$1\uE001"),
            }));
        }
        case "retry_message":
          return null;
        case "runtime_status":
          return {
            claudeCli: true,
            nodeProblem: null,
            adapters: [
              { provider: "claude", installed: true, version: "0.115.1", installing: false },
              { provider: "codex", installed: db.codexAdapter, version: "2.13.0", installing: false },
            ],
          };
        case "list_models":
          return db.accounts.find((x) => x.id === a.accountId)?.provider === "codex"
            ? [
                { id: "gpt-5.5", name: "GPT-5.5", description: "Frontier model" },
                { id: "gpt-5.5-mini", name: "GPT-5.5 mini", description: null },
              ]
            : [
                { id: "default", name: "Default (recommended)", description: "Opus 5.5" },
                { id: "sonnet", name: "Sonnet", description: "Fast everyday work" },
              ];
        case "default_working_dir":
          return "~/Goni";
        case "create_agent": {
          const created: Agent = {
            id: id(),
            name: String(a.name),
            accountId: String(a.accountId),
            instructions: String(a.instructions),
            workingDir: String(a.workingDir),
            model: a.model ? String(a.model) : null,
            fallbackAccountId: a.fallbackAccountId ? String(a.fallbackAccountId) : null,
            createdAt: Date.now(),
          };
          db.agents.push(created);
          return created;
        }
        case "list_active_runs":
        case "list_permissions":
          return [];
        case "respond_permission":
        case "stop_room":
        case "stop_message":
          return true;
        case "create_account": {
          const account: Account = {
            id: id(),
            provider: a.provider as Account["provider"],
            label: String(a.label),
            configDir: "/tmp/x",
            sharedConfig: Boolean(a.shared),
            createdAt: Date.now(),
          };
          db.accounts.push(account);
          return account;
        }
        case "start_login":
          return null;
        case "get_settings":
          return { maxHandoffs: db.maxHandoffs, autoApproveMemories: db.autoApprove };
        case "save_settings": {
          const next = a.settings as { maxHandoffs: number; autoApproveMemories: boolean };
          db.maxHandoffs = next.maxHandoffs;
          db.autoApprove = next.autoApproveMemories;
          return next;
        }
        case "list_memories": {
          const q = a.query ? String(a.query).toLowerCase() : null;
          return structuredClone(
            db.memories.filter(
              (m) => (!a.status || m.status === a.status) && (!q || m.text.toLowerCase().includes(q)),
            ),
          );
        }
        case "create_memory": {
          const m: Memory = {
            ...memory(id(), String(a.text)),
            scope: a.scope as Memory["scope"],
            tags: a.tags as string[],
          };
          db.memories.unshift(m);
          return m;
        }
        case "set_memory_pinned": {
          const m = db.memories.find((x) => x.id === a.id);
          if (m) m.pinned = Boolean(a.pinned);
          return m;
        }
        case "approve_memory": {
          const m = db.memories.find((x) => x.id === a.id);
          if (m) m.status = "approved";
          return m ?? null;
        }
        case "reject_memory":
        case "delete_memory":
          db.memories = db.memories.filter((x) => x.id !== a.id);
          return null;
        case "split_memory_import":
          return String(a.text)
            .split("\n")
            .map((line) => line.replace(/^- /, "").trim())
            .filter(Boolean)
            .map((text) => ({ text, tags: [] }));
        case "import_memories": {
          const items = a.items as { text: string; tags: string[] }[];
          for (const item of items) db.memories.push({ ...memory(id(), item.text), tags: item.tags });
          return items.length;
        }
        case "export_memories":
          return `/Users/me/Downloads/goni-memory-2026-12-09.${a.format === "json" ? "json" : "md"}`;
        default:
          throw new Error(`unexpected command ${cmd}`);
      }
    },
    { shouldMockEvents: true },
  );
  return db;
}

function memory(id: string, text: string, extra: Partial<Memory> = {}): Memory {
  return {
    id,
    text,
    scope: { kind: "global" },
    tags: [],
    sourceAgentId: null,
    sourceMessageId: null,
    pinned: false,
    status: "approved",
    action: "add",
    targetId: null,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
}

const account: Account = {
  id: "acc-1",
  provider: "claude",
  label: "Claude Max — work",
  configDir: "/tmp/acc",
  sharedConfig: false,
  createdAt: 1,
};
const agent = (id: string, name: string): Agent => ({
  id,
  name,
  accountId: account.id,
  instructions: "",
  workingDir: "~/Goni",
  model: null,
  fallbackAccountId: null,
  createdAt: 1,
});

beforeEach(() => {
  useApp.setState({
    rooms: [],
    roomsLoaded: false,
    selectedRoomId: null,
    view: "room",
    messages: {},
    activeRuns: [],
    permissions: {},
    error: null,
    paletteOpen: false,
    openThreadId: null,
    threads: {},
    threadRoot: null,
    focus: null,
    agentsRequest: null,
  });
  useWorkspace.setState({
    accounts: [],
    agents: [],
    statuses: {},
    logins: {},
    runtime: null,
    models: {},
    loaded: false,
  });
  useMemory.setState({ items: [], loaded: false, suggestions: 0, error: null });
});

async function createRoom(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click((await screen.findAllByRole("button", { name: "New room" }))[0] as HTMLElement);
  await user.type(within(await screen.findByRole("dialog")).getByLabelText("Name"), `${name}{Enter}`);
  return (await screen.findByLabelText(`Message #${name}`)) as HTMLTextAreaElement;
}

describe("rooms and messages", () => {
  beforeEach(() => {
    mockBackend();
  });

  it("creates a room, posts a message and deletes the room", async () => {
    const user = userEvent.setup();
    render(<App />);
    const composer = await createRoom(user, "release-planning");

    expect(screen.getByRole("heading", { name: "release-planning", level: 1 })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Workspace" });
    expect(within(nav).getByRole("button", { name: "release-planning" }).getAttribute("aria-current")).toBe(
      "page",
    );

    await user.type(composer, "Ship Goni v0.1{Enter}");
    expect(await screen.findByText("Ship Goni v0.1")).toBeTruthy();
    expect(composer.value).toBe("");

    await user.click(screen.getByRole("button", { name: "Room options" }));
    await user.click(await screen.findByRole("menuitem", { name: /Delete room/ }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete room" }));
    expect(await screen.findByText("Create your first room")).toBeTruthy();
  });

  it("keeps Shift+Enter as a new line", async () => {
    const user = userEvent.setup();
    render(<App />);
    const composer = await createRoom(user, "general");
    await user.type(composer, "line one{Shift>}{Enter}{/Shift}line two");
    expect(composer.value).toBe("line one\nline two");
  });

  it("does not ask the backend to create a blank room", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click((await screen.findAllByRole("button", { name: "New room" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Create room" }).hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(useApp.getState().rooms).toHaveLength(0));
  });
});

describe("agents in rooms", () => {
  it("suggests agents after @ and inserts the chosen one", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "reviewer")] });
    const user = userEvent.setup();
    render(<App />);
    const composer = await createRoom(user, "general");
    await waitFor(() => expect(useWorkspace.getState().agents).toHaveLength(2));

    await user.type(composer, "hey @re");
    const listbox = await screen.findByRole("listbox", { name: "Agents" });
    const options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(1);
    // Each suggestion says what the agent is doing and which subscription it runs on.
    const option = options[0] as HTMLElement;
    expect(option.textContent).toBe("@reviewerClaudeClaude Max — work");
    expect(within(option).getByRole("img", { name: "Idle" })).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(composer.value).toBe("hey @reviewer ");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("streams an agent reply, shows its permission card and answers it", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    const roomId = useApp.getState().selectedRoomId as string;

    const reply: Message = {
      id: "id-9000",
      roomId,
      author: { kind: "agent", id: "a1" },
      body: "",
      createdAt: Date.now(),
      status: "streaming",
      steps: [],
      error: null,
      hops: 0,
      errorAction: null,
      threadId: null,
      replyCount: 0,
      lastReplyAt: null,
    };
    await act(() => emit("message-changed", reply));
    expect(await screen.findByText("Thinking…")).toBeTruthy();
    expect(screen.getByText("@claude")).toBeTruthy();

    await act(() =>
      emit("message-changed", {
        ...reply,
        body: "Running the tests",
        steps: [{ id: "t1", title: "npm test", kind: "execute", status: "inProgress" }],
      }),
    );
    expect(await screen.findByText("Running the tests")).toBeTruthy();
    expect(screen.getByText("npm test")).toBeTruthy();

    const request: PermissionRequest = {
      id: "p1",
      messageId: reply.id,
      roomId,
      title: "Run `npm test`",
      options: [
        { id: "no", name: "Reject", kind: "reject_once" },
        { id: "yes", name: "Allow", kind: "allow_once" },
      ],
    };
    await act(() => emit("permission-requested", request));
    const card = await screen.findByRole("region", { name: "Permission request" });
    const buttons = within(card)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(buttons).toEqual(["Allow", "Reject"]);
    await user.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Permission request" })).toBeNull());
    expect(db.calls.find((c) => c.cmd === "respond_permission")?.args).toEqual({
      permissionId: "p1",
      optionId: "yes",
    });

    await act(() =>
      emit("message-changed", {
        ...reply,
        body: "All 12 tests pass.",
        status: "complete",
        steps: [{ id: "t1", title: "npm test", kind: "execute", status: "completed" }],
      }),
    );
    expect(await screen.findByText("All 12 tests pass.")).toBeTruthy();
    expect(screen.queryByText("Writing…")).toBeNull();
    expect(screen.getByRole("button", { name: /1 step/ })).toBeTruthy();
  });

  it("shows why an agent failed", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    const roomId = useApp.getState().selectedRoomId as string;
    await act(() =>
      emit("message-changed", {
        id: "id-9001",
        roomId,
        author: { kind: "agent", id: "a1" },
        body: "",
        createdAt: Date.now(),
        status: "failed",
        steps: [],
        error: "Authentication required. Open Accounts and sign in to this agent's account.",
        hops: 0,
        errorAction: "signIn",
        threadId: null,
        replyCount: 0,
        lastReplyAt: null,
      } satisfies Message),
    );
    const card = await screen.findByRole("region", { name: "Reply failed" });
    expect(within(card).getByText("This agent's account is signed out")).toBeTruthy();
    expect(within(card).getByText(/Open Accounts and sign in/)).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Open Accounts" }));
    expect(useApp.getState().view).toBe("accounts");
  });
});

describe("error cards and usage limits", () => {
  const spare: Account = { ...account, id: "acc-2", label: "Claude Pro — spare" };
  const failed = (roomId: string, extra: Partial<Message> = {}): Message => ({
    id: "id-9001",
    roomId,
    author: { kind: "agent", id: "a1" },
    body: "",
    createdAt: Date.now(),
    status: "failed",
    steps: [],
    error: "Claude AI usage limit reached. This account has hit its usage limit.",
    hops: 0,
    errorAction: "usageLimit",
    threadId: null,
    replyCount: 0,
    lastReplyAt: null,
    ...extra,
  });

  it("tries a failed reply again", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    const roomId = useApp.getState().selectedRoomId as string;
    await act(() =>
      emit("message-changed", failed(roomId, { error: "the agent process exited", errorAction: "retry" })),
    );
    const card = await screen.findByRole("region", { name: "Reply failed" });
    expect(within(card).getByText("The reply failed")).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Try again" }));
    expect(db.calls.find((c) => c.cmd === "retry_message")?.args).toEqual({ id: "id-9001" });
    await act(() => emit("message-deleted", { id: "id-9001", roomId }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Reply failed" })).toBeNull());
  });

  it("offers a fallback account when an account hits its usage limit", async () => {
    const db = mockBackend({
      accounts: [account, spare],
      agents: [agent("a1", "claude")],
      limited: [account.id],
    });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    const roomId = useApp.getState().selectedRoomId as string;
    await act(() => emit("message-changed", failed(roomId)));
    const card = await screen.findByRole("region", { name: "Reply failed" });
    expect(await within(card).findByText(/At its usage limit\./)).toBeTruthy();

    await user.click(within(card).getByRole("button", { name: "Choose a fallback account" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit @claude" });
    await user.selectOptions(
      within(dialog).getByLabelText("When this account hits its usage limit"),
      "Switch to Claude Pro — spare",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(db.agents[0]?.fallbackAccountId).toBe("acc-2"));
  });

  it("shows limited accounts on the Accounts page", async () => {
    mockBackend({ accounts: [account], limited: [account.id] });
    render(<App />);
    useApp.setState({ view: "accounts" });
    expect((await screen.findAllByText(/At its usage limit/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Sign out/ })).toBeTruthy();
  });
});

describe("threads", () => {
  it("replies in a thread beside the room, and agents answer there", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude")] });
    const user = userEvent.setup();
    render(<App />);
    const input = await createRoom(user, "general");
    await user.type(input, "Plan the launch{Enter}");
    const root = (await screen.findByText("Plan the launch")).closest("article") as HTMLElement;
    await user.click(within(root).getByRole("button", { name: "Reply in thread" }));

    const panel = await screen.findByRole("complementary", { name: "Thread" });
    expect(await within(panel).findByText("No replies yet")).toBeTruthy();
    await user.type(within(panel).getByLabelText("Reply in thread"), "@claude draft the email{Enter}");
    const rootId = db.messages[0]?.id as string;
    expect(db.calls.find((c) => c.cmd === "post_message" && c.args.threadId)?.args).toEqual({
      roomId: db.messages[0]?.roomId,
      body: "@claude draft the email",
      threadId: rootId,
    });
    expect(await within(panel).findByText(/draft the email/)).toBeTruthy();
    // The room shows the count, not the reply.
    expect(await within(root).findByRole("button", { name: /1 reply/ })).toBeTruthy();
    expect(within(screen.getByTestId("message-list")).queryByText(/draft the email/)).toBeNull();

    // An agent's reply in the thread streams into the panel.
    await act(() =>
      emit("message-changed", {
        id: "id-9100",
        roomId: db.messages[0]?.roomId as string,
        author: { kind: "agent", id: "a1" },
        body: "Here is a draft.",
        createdAt: Date.now(),
        status: "complete",
        steps: [],
        error: null,
        hops: 0,
        errorAction: null,
        threadId: rootId,
        replyCount: 0,
        lastReplyAt: null,
      } satisfies Message),
    );
    expect(await within(panel).findByText("Here is a draft.")).toBeTruthy();
    expect(await within(root).findByRole("button", { name: /2 replies/ })).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Close thread" }));
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  });
});

describe("direct messages", () => {
  it("opens a private conversation with an agent that needs no mention", async () => {
    const db = mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "gpt")] });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await user.click(within(nav).getByRole("button", { name: "Message an agent" }));
    await user.click(await screen.findByRole("menuitem", { name: "@claude" }));

    const composer = (await screen.findByLabelText("Message @claude")) as HTMLTextAreaElement;
    expect(screen.getByText(/Your private conversation with @claude/)).toBeTruthy();
    expect(within(nav).getByRole("button", { name: /@claude/ })).toBeTruthy();
    // A DM is not listed with the rooms.
    expect(within(nav).queryByText("No rooms yet")).toBeTruthy();

    await user.type(composer, "@g");
    expect(screen.queryByRole("listbox", { name: "Agents" })).toBeNull();
    await user.clear(composer);
    await user.type(composer, "What changed today?{Enter}");
    const dm = db.rooms.find((r) => r.dmAgentId === "a1");
    expect(db.calls.find((c) => c.cmd === "post_message")?.args).toEqual({
      roomId: dm?.id,
      body: "What changed today?",
      threadId: null,
    });

    // Opening it again goes to the same conversation, also from the Agents page.
    useApp.setState({ view: "agents" });
    await user.click(await screen.findByRole("button", { name: "Message @claude" }));
    expect(await screen.findByLabelText("Message @claude")).toBeTruthy();
    expect(db.rooms.filter((r) => r.dmAgentId === "a1")).toHaveLength(1);
  });
});

describe("search and the command palette", () => {
  const room = (id: string, name: string): Room => ({
    id,
    name,
    topic: "",
    createdAt: 1,
    lastActivityAt: 1,
    dmAgentId: null,
  });
  const old = (n: number, roomId: string, body: string): Message => ({
    id: `m-${String(n).padStart(4, "0")}`,
    roomId,
    author: { kind: "me" },
    body,
    createdAt: 1_700_000_000_000 + n,
    status: "complete",
    steps: [],
    error: null,
    hops: 0,
    errorAction: null,
    threadId: null,
    replyCount: 0,
    lastReplyAt: null,
  });

  async function openPalette(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("button", { name: /Search/ }));
    return screen.findByRole("combobox", { name: /Search messages/ });
  }

  it("finds an old message in another room and jumps to it", async () => {
    const messages = [old(1, "r2", "We deploy on Fridays")];
    for (let n = 2; n <= 130; n++) messages.push(old(n, "r2", `filler ${n}`));
    const db = mockBackend({ rooms: [room("r1", "general"), room("r2", "ops")], messages });
    const user = userEvent.setup();
    render(<App />);
    const input = await openPalette(user);
    await user.type(input, "deploy");
    const option = await screen.findByRole("option", { name: /deploy on Fridays/ });
    expect(within(option).getByText("deploy").tagName).toBe("MARK");
    expect(within(option).getByText(/#ops · You/)).toBeTruthy();
    await user.keyboard("{Enter}");

    await waitFor(() => expect(useApp.getState().selectedRoomId).toBe("r2"));
    // Older pages load until the message is there, then the list scrolls to it.
    await waitFor(() => expect(useApp.getState().messages.r2?.some((m) => m.id === "m-0001")).toBe(true));
    expect(db.calls.filter((c) => c.cmd === "list_messages" && c.args.before).length).toBeGreaterThan(0);
    await waitFor(() => expect(useApp.getState().focus).toBeNull());
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("runs actions and jumps to rooms from the keyboard", async () => {
    mockBackend({ rooms: [room("r1", "general"), room("r2", "design")], accounts: [account] });
    const user = userEvent.setup();
    render(<App />);
    let input = await openPalette(user);
    await user.type(input, "desi");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(useApp.getState().selectedRoomId).toBe("r2"));

    input = await openPalette(user);
    await user.type(input, "new agent");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "New agent" })).toBeTruthy();
  });

  it("opens with the keyboard shortcut and says when nothing matches", async () => {
    mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("button", { name: /Search/ });
    await user.keyboard("{Control>}k{/Control}");
    const input = await screen.findByRole("combobox");
    await user.type(input, "zzzz");
    expect(await screen.findByText("Nothing matches “zzzz”.")).toBeTruthy();
  });
});

describe("accounts", () => {
  it("adds an account and starts signing in", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Accounts" }));
    await user.click((await screen.findAllByRole("button", { name: "Add account" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Claude Max — personal");
    await user.click(within(dialog).getByRole("button", { name: "Add and sign in" }));

    expect(await screen.findByText("Claude Max — personal")).toBeTruthy();
    await waitFor(() => expect(db.calls.some((c) => c.cmd === "start_login")).toBe(true));
    expect(await screen.findByText(/Finish signing in in your browser/)).toBeTruthy();
    expect(db.calls.find((c) => c.cmd === "create_account")?.args.provider).toBe("claude");
  });

  it("adds a ChatGPT account", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Accounts" }));
    await user.click((await screen.findAllByRole("button", { name: "Add account" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: /ChatGPT/ }));
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("ChatGPT");
    expect(within(dialog).getByText("Use this Mac's existing Codex login")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Add and sign in" }));

    await waitFor(() => expect(db.calls.some((c) => c.cmd === "start_login")).toBe(true));
    expect(db.calls.find((c) => c.cmd === "create_account")?.args).toMatchObject({
      provider: "codex",
      label: "ChatGPT",
      shared: false,
    });
    expect(await screen.findByText(/Choose the ChatGPT account this sign-in is for/)).toBeTruthy();
  });

  it("asks to install the ChatGPT adapter before adding a ChatGPT account", async () => {
    const db = mockBackend({ codexAdapter: false });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Accounts" }));
    expect(await screen.findByRole("button", { name: "Install the ChatGPT adapter" })).toBeTruthy();
    await user.click((await screen.findAllByRole("button", { name: "Add account" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: /ChatGPT/ }));
    expect(within(dialog).getByText("ChatGPT accounts need the ChatGPT adapter first.")).toBeTruthy();
    expect(
      (within(dialog).getByRole("button", { name: "Add and sign in" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(db.calls.some((c) => c.cmd === "create_account")).toBe(false);
  });
});

describe("agents", () => {
  it("creates an agent with a model from its account", async () => {
    const codex: Account = { ...account, id: "acc-2", provider: "codex", label: "ChatGPT Pro" };
    const db = mockBackend({ accounts: [account, codex] });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Add an agent" }));
    await user.click(await screen.findByRole("button", { name: "New agent" }));
    const dialog = await screen.findByRole("dialog");

    // Claude models first; "default" is what "Account default" already means.
    const modelSelect = (await within(dialog).findByLabelText("Model")) as HTMLSelectElement;
    await waitFor(() => expect(modelSelect.disabled).toBe(false));
    expect([...modelSelect.options].map((o) => o.value)).toEqual(["", "sonnet"]);
    expect(modelSelect.options[0]?.textContent).toBe("Account default (Opus 5.5)");

    // Switching to the ChatGPT account lists its models.
    await user.selectOptions(within(dialog).getByLabelText("Account"), "acc-2");
    await waitFor(() =>
      expect([...modelSelect.options].map((o) => o.value)).toEqual(["", "gpt-5.5", "gpt-5.5-mini"]),
    );
    await user.selectOptions(modelSelect, "gpt-5.5");
    const name = within(dialog).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "gpt");
    await user.click(within(dialog).getByRole("button", { name: "Create agent" }));

    await waitFor(() => expect(db.calls.some((c) => c.cmd === "create_agent")).toBe(true));
    expect(db.calls.find((c) => c.cmd === "create_agent")?.args).toMatchObject({
      name: "gpt",
      accountId: "acc-2",
      model: "gpt-5.5",
    });
    expect(await screen.findByText(/ChatGPT Pro \(ChatGPT\) · gpt-5.5/)).toBeTruthy();
  });
});

describe("hand-offs", () => {
  it("labels an agent's hand-off post and shows when the limit stopped it", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "gpt")] });
    const user = userEvent.setup();
    render(<App />);
    await createRoom(user, "general");
    const roomId = useApp.getState().selectedRoomId as string;
    const post = (id: string, body: string, hops: number, error: string | null): Message => ({
      id,
      roomId,
      author: { kind: "agent", id: "a1" },
      body,
      createdAt: Date.now(),
      status: "complete",
      steps: [],
      error,
      hops,
      errorAction: null,
      threadId: null,
      replyCount: 0,
      lastReplyAt: null,
    });
    await act(() => emit("message-changed", post("id-9100", "Plain reply", 0, null)));
    await act(() => emit("message-changed", post("id-9101", "@gpt please review", 1, null)));
    await act(() =>
      emit(
        "message-changed",
        post(
          "id-9102",
          "@gpt once more",
          7,
          "Stopped after 6 hand-offs in a row. Mention an agent yourself to continue.",
        ),
      ),
    );

    expect(await screen.findByText("Hand-off 1")).toBeTruthy();
    expect(screen.getByText("Hand-off 7")).toBeTruthy();
    expect(screen.getByText(/Stopped after 6 hand-offs/)).toBeTruthy();
    // Each post gets its own header even right after the same agent's reply.
    expect(screen.getAllByText("@claude", { selector: "span" })).toHaveLength(3);
  });

  it("changes the hand-off limit in Settings", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    useApp.setState({ view: "settings" });
    const input = (await screen.findByLabelText("Hand-offs between agents")) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe("6"));

    await user.clear(input);
    await user.type(input, "99{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain("0 to 50");
    expect(db.calls.some((c) => c.cmd === "save_settings")).toBe(false);

    await user.clear(input);
    await user.type(input, "3{Enter}");
    await waitFor(() => expect(db.maxHandoffs).toBe(3));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("shared memory", () => {
  async function openMemory() {
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await userEvent.setup().click(within(nav).getByRole("button", { name: /Memory/ }));
  }

  it("adds a memory and pins it", async () => {
    const db = mockBackend({ agents: [], accounts: [] });
    const user = userEvent.setup();
    render(<App />);
    await openMemory();
    await user.click((await screen.findAllByRole("button", { name: "Add memory" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog", { name: "Add memory" });
    await user.type(within(dialog).getByLabelText("Memory"), "I prefer TypeScript strict mode.");
    await user.type(within(dialog).getByLabelText("Tags (optional)"), "coding, #TS");
    await user.click(within(dialog).getByRole("button", { name: "Add memory" }));

    expect(await screen.findByText("I prefer TypeScript strict mode.")).toBeTruthy();
    expect(db.calls.find((c) => c.cmd === "create_memory")?.args).toEqual({
      text: "I prefer TypeScript strict mode.",
      scope: { kind: "global" },
      tags: ["coding", "TS"],
    });
    await user.click(screen.getByRole("button", { name: "Pin" }));
    await waitFor(() => expect(db.memories[0]?.pinned).toBe(true));
  });

  it("shows agents' suggestions with a badge, and approves or rejects them", async () => {
    const db = mockBackend({
      accounts: [account],
      agents: [agent("a1", "claude")],
      memories: [
        memory("m1", "Uses VS Code"),
        memory("s1", "Lives in Tbilisi", { status: "suggested", sourceAgentId: "a1" }),
        memory("s2", "Uses Zed", {
          status: "suggested",
          action: "update",
          targetId: "m1",
          sourceAgentId: "a1",
        }),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    expect(await within(nav).findByTitle("2 suggestion(s) to review")).toBeTruthy();

    await openMemory();
    await user.click(await screen.findByRole("tab", { name: /Suggestions/ }));
    expect(await screen.findByText("Lives in Tbilisi")).toBeTruthy();
    expect(screen.getAllByText("from @claude")).toHaveLength(2);
    // An update shows what it replaces.
    expect(screen.getByText("Change")).toBeTruthy();
    expect(screen.getByText("Uses VS Code").className).toContain("line-through");

    const row = screen.getByText("Lives in Tbilisi").closest("li") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: /Approve/ }));
    await waitFor(() => expect(db.memories.find((m) => m.id === "s1")?.status).toBe("approved"));
    await user.click(await screen.findByRole("button", { name: "Reject suggestion" }));
    await waitFor(() => expect(db.memories.some((m) => m.id === "s2")).toBe(false));
    await waitFor(() => expect(within(nav).queryByTitle(/suggestion/)).toBeNull());
  });

  it("imports pasted memories after review", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    await openMemory();
    await user.click(await screen.findByRole("button", { name: "Import from ChatGPT or Claude" }));
    const dialog = await screen.findByRole("dialog", { name: "Import memories" });
    await user.type(
      within(dialog).getByLabelText("Memories to import"),
      "- Likes tea{Enter}- Secret plan{Enter}- Uses a Mac",
    );
    await user.click(within(dialog).getByRole("button", { name: "Next" }));
    await user.click(await within(dialog).findByRole("checkbox", { name: "Secret plan" }));
    await user.click(within(dialog).getByRole("button", { name: "Import 2 memories" }));

    expect(await screen.findByText("Imported 2 memories.")).toBeTruthy();
    expect(db.calls.find((c) => c.cmd === "import_memories")?.args).toEqual({
      items: [
        { text: "Likes tea", tags: [] },
        { text: "Uses a Mac", tags: [] },
      ],
    });
    expect(screen.getByText("Likes tea")).toBeTruthy();
  });

  it("exports to Downloads and searches", async () => {
    mockBackend({ memories: [memory("m1", "Uses pnpm"), memory("m2", "Drinks tea")] });
    const user = userEvent.setup();
    render(<App />);
    await openMemory();
    await user.click(await screen.findByRole("button", { name: /Export/ }));
    await user.click(await screen.findByRole("menuitem", { name: "As Markdown" }));
    expect((await screen.findByRole("status")).textContent).toBe(
      "Saved to /Users/me/Downloads/goni-memory-2026-12-09.md",
    );

    await user.type(screen.getByLabelText("Search memory"), "pnpm");
    await waitFor(() => expect(screen.queryByText("Drinks tea")).toBeNull());
    expect(screen.getByText("Uses pnpm")).toBeTruthy();
  });

  it("turns on auto-approve in Settings", async () => {
    const db = mockBackend();
    const user = userEvent.setup();
    render(<App />);
    useApp.setState({ view: "settings" });
    const box = (await screen.findByRole("checkbox", { name: /without asking me/ })) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    await user.click(box);
    await waitFor(() => expect(db.autoApprove).toBe(true));
    expect(db.maxHandoffs).toBe(6);
  });
});

describe("agent status", () => {
  const run = (agentId: string, messageId: string, roomId = "r1") => ({ agentId, messageId, roomId });
  const ask = (messageId: string): PermissionRequest => ({
    id: `p-${messageId}`,
    messageId,
    roomId: "r1",
    title: "Run ls",
    options: [],
  });

  it("is idle, working, or waiting for my permission", () => {
    expect(agentStatus("a1", [], {}).state).toBe("idle");
    expect(agentStatus("a1", [run("a2", "m1")], {}).state).toBe("idle");
    expect(agentStatus("a1", [run("a1", "m1")], {})).toEqual({ state: "working", label: "Working" });
    expect(agentStatus("a1", [run("a1", "m1"), run("a1", "m2", "r2")], {}).label).toBe("Working in 2 rooms");
    // Another agent's permission card does not make this one wait.
    expect(agentStatus("a1", [run("a1", "m1"), run("a2", "m2")], { p: ask("m2") }).state).toBe("working");
    expect(agentStatus("a1", [run("a1", "m1")], { p: ask("m1") }).state).toBe("waiting");
  });

  it("shows in the sidebar while an agent waits for permission", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "claude"), agent("a2", "reviewer")] });
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Workspace" });
    await within(nav).findByRole("button", { name: /reviewer/ });
    // Idle agents show no dot in the sidebar.
    expect(within(nav).queryByRole("img")).toBeNull();

    act(() =>
      useApp.setState({
        activeRuns: [run("a1", "m1"), run("a2", "m2")],
        permissions: { p: ask("m1") },
      }),
    );
    expect(within(nav).getByRole("img", { name: "Waiting for your permission" })).toBeTruthy();
    expect(within(nav).getByRole("img", { name: "Working" })).toBeTruthy();
  });
});

describe("duplicating agents", () => {
  it("copies an agent onto another account", async () => {
    const codex: Account = { ...account, id: "acc-2", provider: "codex", label: "ChatGPT Pro" };
    const reviewer = { ...agent("a1", "reviewer"), instructions: "Review code.", model: "sonnet" };
    const db = mockBackend({ accounts: [account, codex], agents: [reviewer] });
    const user = userEvent.setup();
    render(<App />);
    useApp.setState({ view: "agents" });
    await user.click(await screen.findByRole("button", { name: "Duplicate @reviewer on another account" }));
    const dialog = await screen.findByRole("dialog", { name: "Duplicate @reviewer" });

    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("reviewer-2");
    expect((within(dialog).getByLabelText("Account") as HTMLSelectElement).value).toBe("acc-2");
    expect((within(dialog).getByLabelText("Instructions (optional)") as HTMLTextAreaElement).value).toBe(
      "Review code.",
    );
    // A Claude model means nothing to ChatGPT, so the copy starts on the account default.
    const modelSelect = (await within(dialog).findByLabelText("Model")) as HTMLSelectElement;
    await waitFor(() => expect(modelSelect.disabled).toBe(false));
    expect(modelSelect.value).toBe("");

    await user.click(within(dialog).getByRole("button", { name: "Create agent" }));
    await waitFor(() => expect(db.calls.some((c) => c.cmd === "create_agent")).toBe(true));
    expect(db.calls.find((c) => c.cmd === "create_agent")?.args).toMatchObject({
      name: "reviewer-2",
      accountId: "acc-2",
      instructions: "Review code.",
      model: "",
    });
  });

  it("cannot duplicate with only one account", async () => {
    mockBackend({ accounts: [account], agents: [agent("a1", "reviewer")] });
    render(<App />);
    useApp.setState({ view: "agents" });
    const button = await screen.findByRole("button", { name: "Duplicate @reviewer on another account" });
    expect(button.hasAttribute("disabled")).toBe(true);
  });

  it("picks a free name for the copy", () => {
    expect(copyName("reviewer", ["reviewer"])).toBe("reviewer-2");
    expect(copyName("reviewer-2", ["reviewer", "reviewer-2"])).toBe("reviewer-3");
    expect(copyName("a".repeat(32), [])).toBe(`${"a".repeat(30)}-2`);
  });
});

describe("mentionAt", () => {
  it("finds the handle being typed", () => {
    expect(mentionAt("hi @cla", 7)).toEqual({ start: 3, query: "cla" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt("(@Rev", 5)).toEqual({ start: 1, query: "rev" });
  });

  it("ignores emails and text after a space", () => {
    expect(mentionAt("me@claude", 9)).toBeNull();
    expect(mentionAt("@claude hi", 10)).toBeNull();
  });
});
