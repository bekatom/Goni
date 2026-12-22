import { describe, expect, it } from "vitest";
import { type Bytes, fromHex, toHex } from "@/lib/bytes";
import { Handshake } from "@/lib/noise";
import vectors from "@/lib/noise.vectors.json";

const bytes = (hex: string): Bytes => fromHex(hex, hex.length / 2) ?? new Uint8Array(0);

describe("noise", () => {
  it.each(vectors)("matches the $source vectors for $name", (v) => {
    const start = () =>
      new Handshake({
        me: bytes(v.me),
        mac: bytes(v.mac),
        fresh: bytes(v.fresh),
        secret: v.psk ? bytes(v.psk) : null,
        prologue: bytes(v.prologue),
      });
    const [first, second, ...rest] = v.messages;
    if (!first || !second) throw new Error("no messages");
    const shake = start();
    expect(toHex(shake.start(bytes(first.payload)))).toBe(first.ciphertext);
    const { payload, send, receive } = shake.finish(bytes(second.ciphertext));
    expect(toHex(payload)).toBe(second.payload);
    expect(rest.length).toBeGreaterThan(1);
    rest.forEach((m, i) => {
      if (i % 2) expect(toHex(receive.open(bytes(m.ciphertext)))).toBe(m.payload);
      else expect(toHex(send.seal(bytes(m.payload)))).toBe(m.ciphertext);
    });

    const changed = bytes(second.ciphertext);
    changed[40] = (changed[40] ?? 0) ^ 1;
    const again = start();
    again.start(bytes(first.payload));
    expect(() => again.finish(changed)).toThrow();
  });
});
