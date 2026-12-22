/** The @handle being typed just before the caret, if any. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const match = text.slice(0, caret).match(/(^|[\s(])@([a-z0-9_-]{0,32})$/i);
  if (!match) return null;
  const query = match[2] ?? "";
  return { start: caret - query.length - 1, query: query.toLowerCase() };
}
