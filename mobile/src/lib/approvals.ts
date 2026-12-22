import type { PermissionRequest } from "@/lib/types";

/** The buttons of a card: the same options the Mac picks for a phone's yes and no. */
export function buttons({ options }: PermissionRequest) {
  return {
    /** `null` when only the Mac may allow it. */
    allow: options.find((o) => o.kind === "allow_once")?.name ?? null,
    decline: options.find((o) => o.kind === "reject_once")?.name ?? "Decline",
  };
}

const PIECE_LINES = 40;
const PIECE_CHARS = 1500;

/**
 * A text in pieces that follow each other line by line. iOS can leave one very tall text blank, and what
 * I allow must never be invisible. Joined with line breaks, except inside a line too long for one piece.
 */
export function pieces(text: string): string[] {
  const lines = text.split("\n").flatMap((line) => {
    const parts: string[] = [];
    let rest = Array.from(line);
    while (rest.length > PIECE_CHARS) {
      const space = rest.lastIndexOf(" ", PIECE_CHARS);
      const end = space > PIECE_CHARS / 2 ? space + 1 : PIECE_CHARS;
      parts.push(rest.slice(0, end).join(""));
      rest = rest.slice(end);
    }
    return [...parts, rest.join("")];
  });
  const all: string[] = [];
  let piece: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (piece.length > 0 && (piece.length === PIECE_LINES || size + line.length > PIECE_CHARS)) {
      all.push(piece.join("\n"));
      piece = [];
      size = 0;
    }
    piece.push(line);
    size += line.length;
  }
  all.push(piece.join("\n"));
  return all;
}
