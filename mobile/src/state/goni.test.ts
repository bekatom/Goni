import { beforeEach, describe, expect, it, vi } from "vitest";
import { connect, Problem, Refused } from "@/lib/line";
import type { Answer, Ask, Event, Home } from "@/lib/types";
import * as device from "@/state/device";
import { useGoni } from "@/state/goni";
import { message } from "@/state/testing";

vi.mock("@/state/device", () => {
  let n = 0;
  return {
    random: (length: number) => new Uint8Array(length).fill(7),
    newId: () => `post-${++n}`,
    phoneName: () => "iPhone",
    loadPairing: vi.fn(),
    savePairing: vi.fn(async () => {}),
    forgetPairing: vi.fn(async () => {}),
  };
});
vi.mock("@/lib/line", async (actual) => ({
  ...(await actual<typeof import("@/lib/line")>()),
  connect: vi.fn(),
}));

const home = (over: Partial<Home> = {}): Home => ({
  rooms: [],
  agents: [],
  unread: [],
  active: [],
  waiting: [],
  ...over,
});
const reply = (id: string, over = {}) => message({ id, author: { kind: "agent", id: "a" }, ...over });

/** A pretend Mac: `answers` says what it does with each request. */
function pretendMac() {
  const mac = {
    asked: [] as Ask[],
    home: home(),
    answers: {} as Partial<Record<Ask["op"], (ask: Ask) => Answer | Promise<Answer>>>,
    lines: [] as { onEvent: (e: Event) => void; onClosed: () => void; close: () => void }[],
    send: (event: Event) => mac.lines.at(-1)?.onEvent(event),
    drop: () => mac.lines.at(-1)?.close(),
    ops: () => mac.asked.map((a) => a.op),
  };
  vi.mocked(connect).mockImplementation(async () => {
    let open = true;
    const line = {
      onEvent: (_: Event) => {},
      onClosed: () => {},
      async ask(ask: Ask) {
        if (!open) throw new Problem("unreachable");
        mac.asked.push(ask);
        const answer = await (mac.answers[ask.op]?.(ask) ??
          (ask.op === "home" ? { kind: "home" as const, home: mac.home } : { kind: "done" as const }));
        if (!open) throw new Problem("unreachable");
        return answer;
      },
      close() {
        if (!open) return;
        open = false;
        line.onClosed();
      },
    };
    mac.lines.push(line);
    return { line: line as never, name: "My Mac" };
  });
  return mac;
}

const code = `goni://pair?v=1&h=a&p=4517&k=${"ab".repeat(32)}&s=${"cd".repeat(32)}`;
const goni = () => useGoni.getState();
const settle = () => vi.advanceTimersByTimeAsync(400);

let mac: ReturnType<typeof pretendMac>;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.mocked(connect).mockReset();
  mac = pretendMac();
  goni().look(null);
  await goni().forget();
  goni().resume();
  vi.mocked(device.savePairing).mockClear();
});

const online = async () => {
  await goni().pair(code, "");
  await settle();
  mac.asked.length = 0;
};

describe("pairing", () => {
  it("keeps the Mac and a new key only once I am let in", async () => {
    vi.mocked(connect).mockRejectedValueOnce(new Problem("declined"));
    await expect(goni().pair(code, "")).rejects.toThrow("You chose not to add");
    expect(device.savePairing).not.toHaveBeenCalled();
    expect(goni().status).toBe("unpaired");
    await goni().pair(code, " My phone ");
    expect(goni()).toMatchObject({ status: "online", mac: { name: "My Mac" } });
    expect(vi.mocked(device.savePairing).mock.calls[0]?.[2]).toBe("My phone");
    await expect(goni().pair("https://example.com", "")).rejects.toThrow("not a code from Goni");
  });

  it("shows nothing old without the Mac, and comes back by itself", async () => {
    mac.home = home({ unread: [{ messageId: "9", roomId: "r", threadId: null }] });
    await online();
    expect(goni().unread).toHaveLength(1);
    vi.mocked(connect).mockRejectedValueOnce(new Problem("unreachable"));
    mac.drop();
    await settle();
    expect(goni()).toMatchObject({
      status: "offline",
      problem: "unreachable",
      rooms: null,
      unread: [],
      timelines: {},
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(goni().status).toBe("online");
    expect(goni().unread).toHaveLength(1);
  });

  it("does not keep knocking when the Mac removed this phone", async () => {
    await online();
    vi.mocked(connect).mockRejectedValue(new Problem("refused"));
    mac.drop();
    await settle();
    const tries = vi.mocked(connect).mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.mocked(connect).mock.calls.length).toBe(tries);
    expect(goni().problem).toBe("refused");
  });

  it("hangs up in the background and connects again in front", async () => {
    await online();
    goni().pause();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.mocked(connect)).toHaveBeenCalledTimes(1);
    goni().resume();
    await settle();
    expect(goni().status).toBe("online");
    expect(vi.mocked(connect)).toHaveBeenCalledTimes(2);
  });
});

describe("sending", () => {
  const post = (id: string) => (ask: Ask) =>
    ({ kind: "message", message: message({ id, body: ask.op === "post" ? ask.body : "" }) }) as const;

  it("sends again with the same id after a lost connection", async () => {
    await online();
    mac.answers.post = () => {
      mac.drop();
      throw new Problem("unreachable");
    };
    expect(await goni().post({ roomId: "r", threadId: null }, "hi")).toBeNull();
    expect(goni().outbox).toHaveLength(1);
    mac.answers.post = post("5");
    await settle();
    const posts = mac.asked.filter((a) => a.op === "post");
    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual(posts[1]);
    expect(goni().outbox).toHaveLength(0);
  });

  it("keeps the order, and shows a message once when its event comes first", async () => {
    await online();
    mac.answers.messages = () => ({ kind: "messages", messages: [] });
    await goni().loadRoom("r");
    let n = 0;
    mac.answers.post = async (ask) => {
      const sent = message({ id: String(++n), body: ask.op === "post" ? ask.body : "" });
      mac.send({ kind: "message", message: sent });
      expect(goni().outbox.find((o) => o.body === sent.body)?.arrived).toBe(true);
      await new Promise((done) => setTimeout(done, n === 1 ? 200 : 10));
      return { kind: "message", message: sent };
    };
    const place = { roomId: "r", threadId: null };
    const both = Promise.all([goni().post(place, "one"), goni().post(place, "two")]);
    await vi.advanceTimersByTimeAsync(500);
    await both;
    expect(goni().timelines.r?.messages.map((m) => m.body)).toEqual(["one", "two"]);
  });

  it("says why the Mac would not take it, and tries again when I ask", async () => {
    await online();
    mac.answers.post = () => {
      throw new Refused("Room not found");
    };
    await goni().post({ roomId: "r", threadId: null }, "hi");
    const [item] = goni().outbox;
    expect(item?.failed).toBe("Room not found");
    mac.answers.post = post("6");
    await goni().postAgain(item?.postId ?? "");
    expect(goni().outbox).toHaveLength(0);
  });
});

describe("live changes", () => {
  it("keeps a change that arrived before the older answer", async () => {
    await online();
    let answer: (a: Answer) => void = () => {};
    mac.answers.messages = () => new Promise((done) => (answer = done));
    const loading = goni().loadRoom("r");
    mac.send({ kind: "message", message: reply("2", { body: "newer" }) });
    mac.send({ kind: "messageDeleted", id: "1", roomId: "r", threadId: null });
    answer({ kind: "messages", messages: [message({ id: "1" }), reply("2", { body: "older" })] });
    await loading;
    expect(goni().timelines.r?.messages.map((m) => [m.id, m.body])).toEqual([["2", "newer"]]);
  });

  it("puts replies in their thread and counts them once", async () => {
    await online();
    mac.answers.messages = () => ({ kind: "messages", messages: [message({ id: "1" })] });
    await goni().loadRoom("r");
    const answer = { threadId: "1", createdAt: 50 };
    mac.send({ kind: "message", message: reply("2", { ...answer, status: "streaming", body: "a" }) });
    mac.send({ kind: "message", message: reply("2", { ...answer, body: "ab" }) });
    expect(goni().timelines.r?.messages).toHaveLength(1);
    expect(goni().timelines.r?.messages[0]?.replyCount).toBe(1);
  });

  it("marks what is on the screen as read, and nothing else", async () => {
    await online();
    goni().look({ roomId: "r", threadId: null });
    mac.home = home({
      unread: [
        { messageId: "2", roomId: "r", threadId: null },
        { messageId: "3", roomId: "r", threadId: "1" },
        { messageId: "4", roomId: "other", threadId: null },
      ],
    });
    mac.send({ kind: "message", message: reply("2") });
    await settle();
    expect(mac.asked).toContainEqual({ op: "markRead", messageIds: ["2"] });
    expect(goni().unread.map((m) => m.messageId)).toEqual(["3", "4"]);
    // The chat's first message belongs to the chat.
    goni().look({ roomId: "r", threadId: "1" });
    mac.send({ kind: "read", messageIds: ["4"] });
    expect(goni().unread).toEqual([]);
  });

  it("answers a request once, and shows what still waits when the Mac says no", async () => {
    const request = (id: string) => ({
      id,
      messageId: "7",
      roomId: "r",
      agentId: "a",
      threadId: null,
      title: "Run ls",
      details: [],
      options: [],
    });
    mac.home = home({ waiting: [request("p"), request("q")] });
    await online();
    await goni().respond("p", true);
    expect(mac.asked).toEqual([{ op: "respond", permissionId: "p", allow: true }]);
    expect(goni().waiting.map((r) => r.id)).toEqual(["q"]);

    mac.home = home();
    mac.answers.respond = () => {
      throw new Refused("This was already answered.");
    };
    await goni().respond("q", false);
    expect(goni()).toMatchObject({ waiting: [], notice: "This was already answered." });
  });

  it("does not repeat an approval after a lost connection", async () => {
    await online();
    mac.answers.respond = () => {
      mac.drop();
      throw new Problem("unreachable");
    };
    await goni().respond("p", true);
    await settle();
    expect(goni().status).toBe("online");
    expect(mac.ops().filter((op) => op === "respond")).toHaveLength(1);
  });

  it("stops only the agents in this place", async () => {
    await online();
    const run = (messageId: string, threadId: string | null) => ({
      messageId,
      agentId: "a",
      roomId: "r",
      threadId,
      startedAt: 1,
      hops: 0,
    });
    mac.send({ kind: "runs", active: [run("7", null), run("8", "1")] });
    await goni().stop({ roomId: "r", threadId: "1" });
    expect(mac.asked).toEqual([{ op: "stop", messageId: "8" }]);
  });
});
