import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, Problem } from "@/lib/line";

/** A Mac that hangs up without a word. */
class Socket {
  static after = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor() {
    setTimeout(() => this.onopen?.(), 10);
    setTimeout(() => this.onclose?.({ code: 1006 }), Socket.after);
  }
  send() {}
  close() {}
}

const mac = { hosts: ["a"], port: 1, key: new Uint8Array(32).fill(9) };
const me = {
  key: new Uint8Array(32).fill(7),
  name: "Phone",
  random: (n: number) => new Uint8Array(n).fill(5),
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a Mac that hangs up", () => {
  const why = async (after: number) => {
    Socket.after = after;
    const tried = connect(mac, me).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(after + 100);
    const error = await tried;
    return error instanceof Problem ? error.kind : error;
  };

  it("at once does not know this phone", async () => {
    expect(await why(50)).toBe("refused");
  });

  it("late was only busy, so the phone tries again", async () => {
    expect(await why(7_500)).toBe("unreachable");
  });
});
