import type { Artifact, ArtifactKind } from "@/lib/types";

export const KIND_LABEL: Record<ArtifactKind, string> = {
  document: "Document",
  code: "Code",
  website: "Website",
  diagram: "Diagram",
};

export const KINDS: ArtifactKind[] = ["document", "code", "website", "diagram"];

const EXTENSION: Record<ArtifactKind, string> = {
  document: "md",
  code: "txt",
  website: "html",
  diagram: "mmd",
};

/** Common languages' file extensions; anything else downloads as .txt. */
const LANGUAGE_EXTENSION: Record<string, string> = {
  python: "py",
  py: "py",
  javascript: "js",
  js: "js",
  typescript: "ts",
  ts: "ts",
  tsx: "tsx",
  jsx: "jsx",
  rust: "rs",
  go: "go",
  java: "java",
  kotlin: "kt",
  swift: "swift",
  ruby: "rb",
  php: "php",
  c: "c",
  cpp: "cpp",
  "c++": "cpp",
  csharp: "cs",
  "c#": "cs",
  shell: "sh",
  bash: "sh",
  sh: "sh",
  zsh: "sh",
  sql: "sql",
  html: "html",
  css: "css",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  markdown: "md",
  xml: "xml",
};

/** The name a download of the artifact gets: its filename, or its title with the type's extension. */
export function downloadName(artifact: Artifact): string {
  if (artifact.filename) return artifact.filename;
  const ext =
    artifact.type === "code"
      ? (LANGUAGE_EXTENSION[(artifact.language ?? "").toLowerCase()] ?? "txt")
      : EXTENSION[artifact.type];
  const stem =
    artifact.title
      .replace(/[^\p{L}\p{N} _.-]+/gu, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 80) || "artifact";
  return `${stem}.${ext}`;
}

/** The CodeMirror language name for an artifact's source. */
export function sourceLanguage(artifact: Pick<Artifact, "type" | "language">): string {
  if (artifact.type === "document") return "markdown";
  if (artifact.type === "website") return "html";
  if (artifact.type === "diagram") return "";
  return artifact.language ?? "";
}

/** UTF-8 text or bytes as base64, for downloads. */
export function toBase64(data: string | Uint8Array): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const isWindows = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

/** Where a website version is served: its own origin, apart from Goni's (see artifacts.rs). */
export function websiteUrl(id: string, version: number): string {
  const path = `${encodeURIComponent(id)}/${version}`;
  return isWindows ? `http://goni-artifact.localhost/${path}` : `goni-artifact://localhost/${path}`;
}
