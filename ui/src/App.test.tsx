import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "@/App";
import { mentionAt } from "@/components/Composer";
import type { Account, Agent, Message, PermissionRequest, Room } from "@/lib/types";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

type Backend = {
  rooms: Room[];
  messages: Message[];
  accounts: Account[];
  agents: Agent[];
  calls: { cmd: string; args: Record<string, unknown> }[];
};

/** A small in-memory stand-in for the Rust commands. */
function mockBackend(seed: Partial<Backend> = {}): Backend {
  const db: Backend = { rooms: [], messages: [], accounts: [], agents: [], calls: [], ...seed };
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
          return { accountId: a.id, state: "ready", email: null, plan: "max", detail: null };
        case "runtime_status":
          return {
            claudeCli: true,
            nodeProblem: null,
            adapterInstalled: true,
            adapterVersion: "0.115.1",
            installing: false,
          };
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
            provider: "claude",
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
  useWorkspace.setState({ accounts: [], agents: [], statuses: {}, logins: {}, runtime: null, loaded: false });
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
    expect(
      within(listbox)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["@reviewer"]);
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
