import type { Attachment } from "@/lib/types";

/** A photo I picked, not on the Mac yet. */
export type Photo = { id: string; name: string /** JPEG, as base64. */; data: string };

/** As many as the Mac takes with one message. */
export const PHOTOS_PER_MESSAGE = 10;
/** Pictures up to this size show by themselves; larger ones when I tap. */
const SHOWN = 3 * 1024 * 1024;
/** Text larger than this is not for a phone. */
const TEXT_MAX = 1024 * 1024;

export const jpegName = (name: string | null | undefined) =>
  `${(name ?? "").replace(/\.[^.]*$/, "") || "Photo"}.jpg`;

/** How the phone can show a file; `null` when only the Mac can. */
export function shownAs({ mime, size }: Attachment): "image" | "text" | null {
  if (/^image\/(png|jpeg|gif|webp)$/.test(mime)) return "image";
  const isText = mime.startsWith("text/") || /^(application\/json|image\/svg\+xml)$/.test(mime);
  return isText && size <= TEXT_MAX ? "text" : null;
}

export const showsItself = (file: Attachment) => shownAs(file) === "image" && file.size <= SHOWN;

export const readText = (base64: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));

export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
