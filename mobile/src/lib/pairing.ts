import { type Bytes, fromHex } from "@/lib/bytes";

/** Where my Mac is and how it proves that it is my Mac. */
export type MacAddress = { hosts: string[]; port: number; key: Bytes };

/** Reads the code Goni shows on the Mac. `null` when it is something else. */
export function readCode(text: string): { mac: MacAddress; secret: Bytes } | "newer" | null {
  const [start, query] = text.split("?", 2);
  if (start !== "goni://pair" || !query) return null;
  const parts = new Map<string, string>();
  for (const part of query.split("&")) {
    const at = part.indexOf("=");
    if (at > 0) parts.set(part.slice(0, at), part.slice(at + 1));
  }
  if (parts.get("v") !== "1") return "newer";
  const hosts = (parts.get("h") ?? "").split(",").filter((h) => /^[a-z0-9.:-]{1,253}$/i.test(h));
  const port = Number(parts.get("p"));
  const key = fromHex(parts.get("k") ?? "", 32);
  const secret = fromHex(parts.get("s") ?? "", 32);
  if (hosts.length === 0 || !Number.isInteger(port) || port < 1 || port > 65535 || !key || !secret)
    return null;
  return { mac: { hosts, port, key }, secret };
}
