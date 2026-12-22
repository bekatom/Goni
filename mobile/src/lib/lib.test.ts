import { describe, expect, it } from "vitest";
import { mentionAt } from "@/lib/mention";
import { startsGroup, upsert } from "@/lib/messages";
import { readCode } from "@/lib/pairing";
import { message } from "@/state/testing";

const k = "ab".repeat(32);
const s = "cd".repeat(32);

describe("readCode", () => {
  it("reads the code Goni shows", () => {
    const read = readCode(`goni://pair?v=1&h=Mac.local,10.0.0.7&p=4517&k=${k}&s=${s}`);
    expect(read).toMatchObject({ mac: { hosts: ["Mac.local", "10.0.0.7"], port: 4517 } });
  });

  it("refuses anything else", () => {
    expect(readCode(`goni://pair?v=2&h=a&p=1&k=${k}&s=${s}`)).toBe("newer");
    for (const text of [
      "",
      "https://example.com/?v=1",
      `goni://room?v=1&h=a&p=1&k=${k}&s=${s}`,
      `goni://pair?v=1&h=a&p=1&k=${k}`,
      `goni://pair?v=1&h=a&p=1&k=${k.slice(2)}&s=${s}`,
      `goni://pair?v=1&h=a&p=1&k=${"zz".repeat(32)}&s=${s}`,
      `goni://pair?v=1&h=a&p=70000&k=${k}&s=${s}`,
      `goni://pair?v=1&h=a/b@c&p=1&k=${k}&s=${s}`,
    ]) {
      expect(readCode(text), text).toBeNull();
    }
  });
});

it("finds the mention being typed", () => {
  expect(mentionAt("hi @Va", 6)).toEqual({ start: 3, query: "va" });
  expect(mentionAt("me@va", 5)).toBeNull();
  expect(mentionAt("@vault done", 11)).toBeNull();
});

it("keeps messages in order, each once", () => {
  const list = ["1", "3"].map((id) => message({ id }));
  expect(upsert(list, message({ id: "2" })).map((m) => m.id)).toEqual(["1", "2", "3"]);
  expect(upsert(list, message({ id: "0" })).map((m) => m.id)).toEqual(["0", "1", "3"]);
  expect(upsert(list, message({ id: "3", body: "new" }))).toHaveLength(2);
  expect(upsert(list, message({ id: "3", body: "new" }))[1]?.body).toBe("new");
});

it("names the author again after a while or when someone else writes", () => {
  const first = message({ id: "1", createdAt: 0 });
  expect(startsGroup(first, undefined)).toBe(true);
  expect(startsGroup(message({ id: "2", createdAt: 1000 }), first)).toBe(false);
  expect(startsGroup(message({ id: "2", createdAt: 1e6 }), first)).toBe(true);
  expect(startsGroup(message({ id: "2", createdAt: 1, author: { kind: "agent", id: "a" } }), first)).toBe(
    true,
  );
});
