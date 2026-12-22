import type { Message } from "@/lib/types";

/** The Mac marks the words it found (SEARCH_MARK_START and _END in crates/core). */
const MARKED = /\u{e000}([^\u{e001}]*)\u{e001}?/u;

/** An excerpt in pieces, the found words apart. */
export function excerpt(snippet: string): { id: string; text: string; found: boolean }[] {
  return snippet
    .replace(/\s+/g, " ")
    .split(MARKED)
    .map((text, i) => ({ id: `${i}`, text, found: i % 2 === 1 }))
    .filter(({ text }) => text !== "");
}

/** Obsidian's links to notes, `[[Plans]]` and `[[Plans#Q1|the plan]]`, as the words they show. */
export const readableLinks = (text: string) =>
  text.replace(/!?\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (_, target: string, alias?: string) =>
    (alias ?? target.replace(/\.md(?=$|#)/i, "")).trim(),
  );

/** The first words of a message without its formatting, for lists. */
export const plain = (markdown: string) =>
  readableLinks(markdown.slice(0, 600))
    .replace(/^\s*(```|~~~).*$/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/gm, "")
    .replace(/^\s*\|[\s:|-]+\|\s*$/gm, "")
    .replace(/^\s*\||\|\s*$/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=$|[\s).,!?:;])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();

/** What a message is, in a line. */
export function preview({ body, attachments, artifacts, status, author }: Message): string {
  const text = plain(body) || artifacts[0]?.title || attachments[0]?.name;
  if (text) return author.kind === "me" ? `You: ${text}` : text;
  if (status === "streaming") return "Writing…";
  return status === "failed" ? "Could not answer" : status === "cancelled" ? "Stopped" : "No text";
}
