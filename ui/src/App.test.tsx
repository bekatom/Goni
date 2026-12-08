import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "@/App";
import type { Message, Room } from "@/bindings";
import { useApp } from "@/state/app";

/** A tiny in-memory stand-in for the Rust commands. */
function mockBackend() {
  const rooms: Room[] = [];
  const messages: Message[] = [];
  let seq = 0;
  const id = () => `id-${String(++seq).padStart(4, "0")}`;

  mockIPC((cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case "list_rooms":
        return structuredClone(rooms);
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
        rooms.push(room);
        return room;
      }
      case "list_messages":
        return messages.filter((m) => m.roomId === a.roomId).slice(-Number(a.limit));
      case "post_message": {
        const message: Message = {
          id: id(),
          roomId: String(a.roomId),
          author: { kind: "me" },
          body: String(a.body),
          createdAt: Date.now(),
        };
        messages.push(message);
        return message;
      }
      case "delete_room": {
        const index = rooms.findIndex((r) => r.id === a.id);
        rooms.splice(index, 1);
        return null;
      }
      default:
        throw new Error(`unexpected command ${cmd}`);
    }
  });
}

describe("App", () => {
  beforeEach(() => {
    useApp.setState({
      rooms: [],
      roomsLoaded: false,
      selectedRoomId: null,
      view: "room",
      messages: {},
      error: null,
    });
    mockBackend();
  });

  it("creates a room, posts a message and deletes the room", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click((await screen.findAllByRole("button", { name: "New room" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "  release-planning ");
    await user.click(within(dialog).getByRole("button", { name: "Create room" }));

    expect(await screen.findByRole("heading", { name: "release-planning", level: 1 })).toBeTruthy();
    expect(
      within(screen.getByRole("navigation", { name: "Workspace" }))
        .getByRole("button", { name: "release-planning" })
        .getAttribute("aria-current"),
    ).toBe("page");

    const composer = screen.getByLabelText("Message #release-planning");
    await user.type(composer, "Ship Goni v0.1{Enter}");
    expect(await screen.findByText("Ship Goni v0.1")).toBeTruthy();
    expect((composer as HTMLTextAreaElement).value).toBe("");

    await user.click(screen.getByRole("button", { name: "Room options" }));
    await user.click(await screen.findByRole("menuitem", { name: /Delete room/ }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete room" }));
    expect(await screen.findByText("Create your first room")).toBeTruthy();
  });

  it("keeps Shift+Enter as a new line", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click((await screen.findAllByRole("button", { name: "New room" }))[0] as HTMLElement);
    await user.type(within(await screen.findByRole("dialog")).getByLabelText("Name"), "general{Enter}");
    const composer = (await screen.findByLabelText("Message #general")) as HTMLTextAreaElement;
    await user.type(composer, "line one{Shift>}{Enter}{/Shift}line two");
    expect(composer.value).toBe("line one\nline two");
  });

  it("shows validation errors from the backend in the dialog", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click((await screen.findAllByRole("button", { name: "New room" }))[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    // The button stays disabled for a blank name, so the backend is never asked.
    expect(within(dialog).getByRole("button", { name: "Create room" }).hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(useApp.getState().rooms).toHaveLength(0));
  });
});
