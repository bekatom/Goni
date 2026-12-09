import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "@/App";
import { copyName } from "@/components/AgentsPage";
import { mentionAt } from "@/components/Composer";
import type { Account, Agent, Message, PermissionRequest, Room } from "@/lib/types";
import { agentStatus, useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

type Backend = {
  rooms: Room[];
  messages: Message[];
  accounts: Account[];
  agents: Agent[];
  /** Whether the ChatGPT adapter is installed. */
  codexAdapter: boolean;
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
          };
          db.rooms.push(room);
          return room;
        }
        case "list_messages":
          return structuredClone(db.messages.filter((m) => m.roomId === a.roomId).slice(-Number(a.limit)));
        case "post_message": {
          const m = message(String(a.roomId), String(a.body));
          db.messages.push(m);
          return m;
        }
        case "delete_room":
          db.rooms = db.rooms.filter((r) => r.id !== a.id);
          return null;
        case "list_accounts":
          return structuredClone(db.accounts);
        case "list_agents":
          return structuredClone(db.agents);
        case "account_status":
          return { accountId: a.id, state: "ready", email: null, plan: "max", method: null, detail: null };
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
        default:
          throw new Error(`unexpected command ${cmd}`);
      }
    },
    { shouldMockEvents: true },
  );
  return db;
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
      } satisfies Message),
    );
    expect(await screen.findByText(/Open Accounts and sign in/)).toBeTruthy();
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
