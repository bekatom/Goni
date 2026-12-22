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
