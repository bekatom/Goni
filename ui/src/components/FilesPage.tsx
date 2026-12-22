import {
  File,
  FileCode,
  FileImage,
  Files,
  FileText,
  FolderSearch,
  MessageSquareText,
  Trash2,
} from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { commands } from "@/bindings";
import { usePreview } from "@/components/Attachments";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { LayoutToggle, SearchField, useLayout } from "@/components/LayoutToggle";
import { EmptyState, Page } from "@/components/Page";
import { Pagination, usePages } from "@/components/Pagination";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { ANY_TIME, type DateRange, inRange, isAnyTime } from "@/lib/dateRange";
import { formatBytes, formatDay, formatTime } from "@/lib/format";
import type { Agent, Room, SentFile } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

export type FileKind = "image" | "document" | "code" | "other";

export const KIND_LABELS: Record<FileKind, string> = {
  image: "Images",
  document: "Documents",
  code: "Code and data",
  other: "Other files",
};

const DOCUMENT_EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "odt",
  "rtf",
  "txt",
  "md",
  "markdown",
  "pages",
  "xls",
  "xlsx",
  "ods",
  "numbers",
  "ppt",
  "pptx",
  "odp",
  "key",
  "epub",
]);
const CODE_EXTENSIONS = new Set([
  "json",
  "csv",
  "tsv",
  "xml",
  "yaml",
  "yml",
  "toml",
  "html",
  "css",
  "js",
  "jsx",
  "ts",
  "tsx",
  "py",
  "rs",
  "go",
  "rb",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cpp",
  "sh",
  "sql",
  "log",
]);

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** Sorts a file into one of the type filters, by its type or else its extension. */
export function fileKind(file: { name: string; mime: string }): FileKind {
  const ext = extension(file.name);
  if (file.mime.startsWith("image/")) return "image";
  if (CODE_EXTENSIONS.has(ext)) return "code";
  if (DOCUMENT_EXTENSIONS.has(ext) || file.mime === "application/pdf" || file.mime.startsWith("text/"))
    return "document";
  return "other";
}

/** "#general", or "@vault" for a direct message. */
export function placeName(room: Room | undefined, agents: Agent[]): string {
  if (!room) return "a deleted room";
  if (room.dmAgentId) return `@${agents.find((a) => a.id === room.dmAgentId)?.name ?? "deleted agent"}`;
  return `#${room.name}`;
}

/** Files of this type ("all" for any), sent in this room ("all" for anywhere) and in this range of
 * time, whose name or place contains every word of the query. */
export function filterFiles(
  files: SentFile[],
  {
    query,
    kind,
    roomId,
    range = ANY_TIME,
  }: { query: string; kind: FileKind | "all"; roomId: string; range?: DateRange },
  placeOf: (roomId: string) => string,
): SentFile[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return files.filter((file) => {
    if (kind !== "all" && fileKind(file.attachment) !== kind) return false;
    if (roomId !== "all" && file.roomId !== roomId) return false;
    if (!inRange(file.sentAt, range)) return false;
    const text = `${file.attachment.name} ${placeOf(file.roomId)}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

function reportError(e: unknown) {
  useApp.getState().setError(errorMessage(e));
}

export function FilesPage() {
  const rooms = useApp((s) => s.rooms);
  const agents = useWorkspace((s) => s.agents);
  const [files, setFiles] = useState<SentFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<FileKind | "all">("all");
  const [roomId, setRoomId] = useState("all");
  const [range, setRange] = useState<DateRange>(ANY_TIME);
  const [deleting, setDeleting] = useState<SentFile | null>(null);
  const [layout, setLayout] = useLayout("goni.filesLayout");

  useEffect(() => {
    let live = true;
    commands.listFiles().then(
      (list) => live && setFiles(list),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, []);

  const placeOf = (id: string) =>
    placeName(
      rooms.find((r) => r.id === id),
      agents,
    );
  const all = files ?? [];
  const filters = { query, kind, roomId, range };
  const shown = filterFiles(all, filters, placeOf);
  const pages = usePages(shown, JSON.stringify(filters), "goni.filesPageSize");
  // Only the rooms and types that have files are offered as filters.
  const usedRooms = rooms.filter((r) => all.some((f) => f.roomId === r.id));
  const usedKinds = (Object.keys(KIND_LABELS) as FileKind[]).filter((k) =>
    all.some((f) => fileKind(f.attachment) === k),
  );
  const filtered = query.trim() !== "" || kind !== "all" || roomId !== "all" || !isAnyTime(range);
  async function remove(file: SentFile) {
    const { id, name } = file.attachment;
    await commands.deleteFile(id);
    setFiles((list) => list?.filter((f) => f.attachment.id !== id) ?? null);
    useApp.getState().dropFromMessages({ attachmentId: id });
    useApp.getState().setNotice(`Deleted ${name}`);
  }

  const totalSize = shown.reduce((sum, f) => sum + f.attachment.size, 0);

  return (
    <Page title="Files">
      {error && (
        <p role="alert" className="mx-auto mt-4 max-w-3xl px-5 text-[13px] text-destructive">
          {error}
        </p>
      )}
      {files && files.length === 0 ? (
        <EmptyState icon={<Files />} title="No files yet">
          <p>
            Files you attach to messages in rooms and direct messages show up here, so you can find them
            again.
          </p>
        </EmptyState>
      ) : (
        files && (
          <div className={cn("mx-auto px-5 py-5", layout === "cards" ? "max-w-5xl" : "max-w-3xl")}>
            <div ref={pages.top} className="mb-2 flex flex-wrap items-center gap-2">
              <div className="flex min-w-48 flex-1">
                <SearchField value={query} onChange={setQuery} label="Search files" />
              </div>
              <Select
                aria-label="Type"
                className="w-36"
                value={kind}
                onChange={(e) => setKind(e.target.value as FileKind | "all")}
              >
                <option value="all">All types</option>
                {usedKinds.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="Sent in"
                className="w-40"
                value={roomId}
                onChange={(e) => setRoomId(e.target.value)}
              >
                <option value="all">Everywhere</option>
                {usedRooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {placeName(r, agents)}
                  </option>
                ))}
              </Select>
              <DateRangeFilter label="Date sent" range={range} onChange={setRange} />
              <LayoutToggle layout={layout} onChange={setLayout} />
            </div>
            <p className="mb-3 text-[12px] text-muted-foreground" aria-live="polite">
              {shown.length === 1 ? "1 file" : `${shown.length.toLocaleString()} files`} ·{" "}
              {formatBytes(totalSize)}
            </p>
            {shown.length === 0 && filtered ? (
              <div className="py-10 text-center text-[13px] text-muted-foreground">
                <p>No files match.</p>
                <button
                  type="button"
                  className="mt-1 font-medium text-primary hover:underline"
                  onClick={() => {
                    setQuery("");
                    setKind("all");
                    setRoomId("all");
                    setRange(ANY_TIME);
                  }}
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <ul
                aria-label="Files"
                className={
                  layout === "cards"
                    ? "grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3"
                    : "divide-y divide-border rounded-xl border border-border"
                }
              >
                {pages.items.map((file) => {
                  const Item = layout === "cards" ? FileCard : FileRow;
                  return (
                    <Item
                      key={file.attachment.id}
                      file={file}
                      place={placeOf(file.roomId)}
                      onDelete={() => setDeleting(file)}
                    />
                  );
                })}
              </ul>
            )}
            <Pagination pages={pages} label="Pages of files" />
          </div>
        )
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.attachment.name}?`}
          description="Goni's copy is deleted from this Mac and comes off its message, which stays. The file it was attached from is not touched. This cannot be undone."
          onConfirm={() => remove(deleting)}
          onClose={() => setDeleting(null)}
        />
      )}
    </Page>
  );
}

type ItemProps = { file: SentFile; place: string; onDelete: () => void };

/** True once the element has come near the screen, so thumbnails load as you scroll. */
function useSeen(ref: RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (seen || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setSeen(true);
      },
      { rootMargin: "300px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, seen]);
  return seen;
}

function KindIcon({ file, className }: { file: SentFile; className?: string }) {
  const kind = fileKind(file.attachment);
  const Icon =
    kind === "image" ? FileImage : kind === "document" ? FileText : kind === "code" ? FileCode : File;
  return <Icon className={cn("text-muted-foreground", className)} aria-hidden />;
}

function sentText(file: SentFile, place: string): string {
  return `${place}${file.threadId ? " · in a thread" : ""} · ${formatDay(file.sentAt)} ${formatTime(file.sentAt)}`;
}

function open(file: SentFile) {
  commands.openAttachment(file.attachment.id).catch(reportError);
}

function FileActions({ file, onDelete }: { file: SentFile; onDelete: () => void }) {
  const name = file.attachment.name;
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        title="Show in Finder"
        disabled={!file.onDisk}
        onClick={() => commands.revealAttachment(file.attachment.id).catch(reportError)}
      >
        <FolderSearch />
        <span className="sr-only">Show {name} in Finder</span>
      </Button>
      <Button
        variant="ghost"
        size="icon"
        title="Go to message"
        onClick={() => void useApp.getState().openMessage(file.roomId, file.messageId, file.threadId)}
      >
        <MessageSquareText />
        <span className="sr-only">Go to the message with {name}</span>
      </Button>
      <Button
        variant="ghost"
        size="icon"
        title="Delete"
        className="hover:text-destructive"
        onClick={onDelete}
      >
        <Trash2 />
        <span className="sr-only">Delete {name}</span>
      </Button>
    </>
  );
}

/** Opens the file, or says it is gone. */
function OpenButton({
  file,
  className,
  children,
}: {
  file: SentFile;
  className: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={!file.onDisk}
      onClick={() => open(file)}
      title={file.onDisk ? `Open ${file.attachment.name}` : "No longer on this Mac"}
      className={cn(className, !file.onDisk && "cursor-default")}
    >
      {children}
    </button>
  );
}

function Missing({ file }: { file: SentFile }) {
  if (file.onDisk) return null;
  return <span className="text-destructive"> · No longer on this Mac</span>;
}

function FileRow({ file, place, onDelete }: ItemProps) {
  const ref = useRef<HTMLLIElement>(null);
  const preview = usePreview(file.attachment, useSeen(ref) && file.onDisk);
  return (
    <li ref={ref} className={cn("group flex items-center gap-3 px-3 py-2", !file.onDisk && "opacity-70")}>
      <OpenButton
        file={file}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left enabled:hover:text-primary"
      >
        <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/50">
          {preview ? (
            <img src={preview} alt="" className="size-full object-cover" />
          ) : (
            <KindIcon file={file} className="size-4" />
          )}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium">{file.attachment.name}</span>
          <span className="block truncate text-[12px] text-muted-foreground">
            {formatBytes(file.attachment.size)} · {sentText(file, place)}
            <Missing file={file} />
          </span>
        </span>
      </OpenButton>
      <div className="flex shrink-0 items-center">
        <FileActions file={file} onDelete={onDelete} />
      </div>
    </li>
  );
}

function FileCard({ file, place, onDelete }: ItemProps) {
  const ref = useRef<HTMLLIElement>(null);
  const preview = usePreview(file.attachment, useSeen(ref) && file.onDisk);
  const ext = extension(file.attachment.name);
  return (
    <li
      ref={ref}
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border border-border",
        !file.onDisk && "opacity-70",
      )}
    >
      <OpenButton
        file={file}
        className="flex aspect-[4/3] items-center justify-center border-b border-border bg-muted/40 enabled:hover:opacity-90"
      >
        {preview ? (
          <img src={preview} alt={file.attachment.name} className="size-full object-cover" />
        ) : (
          <span className="flex flex-col items-center gap-1.5">
            <KindIcon file={file} className="size-8" />
            {ext && (
              <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                {ext}
              </span>
            )}
          </span>
        )}
      </OpenButton>
      <div className="flex items-start gap-1 p-2.5">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[13px] font-medium" title={file.attachment.name}>
            {file.attachment.name}
          </h3>
          <p className="truncate text-[11px] text-muted-foreground">
            {formatBytes(file.attachment.size)} · {place}
          </p>
          <p className="truncate text-[11px] text-muted-foreground">
            {formatDay(file.sentAt)} {formatTime(file.sentAt)}
          </p>
          {!file.onDisk && <p className="text-[11px] text-destructive">No longer on this Mac</p>}
        </div>
      </div>
      <div className="flex justify-end border-t border-border px-1 py-0.5">
        <FileActions file={file} onDelete={onDelete} />
      </div>
    </li>
  );
}
