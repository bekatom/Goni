import {
  Archive,
  ArchiveRestore,
  CopyPlus,
  LayoutGrid,
  List,
  MoreHorizontal,
  Pencil,
  Search,
  SquareArrowOutUpRight,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { type ReactNode, useEffect, useState } from "react";
import { goToMessage, KIND_ICON } from "@/components/artifacts/ArtifactPanel";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { KIND_LABEL, KINDS } from "@/lib/artifacts";
import { formatDay, formatTime } from "@/lib/format";
import type { Artifact, ArtifactKind, Room } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useArtifacts, useRoomArtifacts } from "@/state/artifacts";
import { useWorkspace } from "@/state/workspace";

type Sort = "updated" | "created" | "title";
type Layout = "grid" | "list";
const LAYOUT_KEY = "goni.artifactLibraryLayout";

/** Every artifact in a room: search, filter by type or author, sort, and act on them. */
export function ArtifactLibrary({ room }: { room: Room }) {
  const artifacts = useRoomArtifacts(room.id);
  const loaded = useArtifacts((s) => room.id in s.byRoom);
  const agents = useWorkspace((s) => s.agents);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<ArtifactKind | "all">("all");
  const [author, setAuthor] = useState<string>("all");
  const [sort, setSort] = useState<Sort>("updated");
  const [showArchived, setShowArchived] = useState(false);
  const [layout, setLayout] = useState<Layout>(() =>
    localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid",
  );
  const [renaming, setRenaming] = useState<Artifact | null>(null);

  useEffect(() => {
    void useArtifacts.getState().load(room.id);
  }, [room.id]);

  const authorName = (a: Artifact) =>
    a.createdBy.kind === "me"
      ? "You"
      : `@${agents.find((x) => a.createdBy.kind === "agent" && x.id === a.createdBy.id)?.name ?? "agent"}`;
  const authorKey = (a: Artifact) => (a.createdBy.kind === "me" ? "me" : a.createdBy.id);
  const authorsMap = new Map<string, string>();
  for (const a of artifacts) authorsMap.set(authorKey(a), authorName(a));
  const authors = [...authorsMap.entries()];

  const archivedCount = artifacts.filter((a) => a.archivedAt !== null).length;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = artifacts
    .filter((a) => (showArchived ? a.archivedAt !== null : a.archivedAt === null))
    .filter((a) => kind === "all" || a.type === kind)
    .filter((a) => author === "all" || authorKey(a) === author)
    .filter((a) => {
      const text = `${a.title} ${a.description} ${a.language ?? ""} ${a.filename ?? ""}`.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) =>
      sort === "title"
        ? a.title.localeCompare(b.title)
        : sort === "created"
          ? b.createdAt - a.createdAt
          : b.updatedAt - a.updatedAt,
    );

  const setLayoutSaved = (next: Layout) => {
    localStorage.setItem(LAYOUT_KEY, next);
    setLayout(next);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-5 py-2.5">
        <div className="relative w-56">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search artifacts"
            placeholder="Search artifacts"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-7 pl-7 text-[13px]"
          />
        </div>
        <Select label="Type" value={kind} onChange={(v) => setKind(v as ArtifactKind | "all")}>
          <option value="all">All types</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </Select>
        <Select label="Made by" value={author} onChange={setAuthor}>
          <option value="all">Anyone</option>
          {authors.map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </Select>
        <Select label="Sort" value={sort} onChange={(v) => setSort(v as Sort)}>
          <option value="updated">Last changed</option>
          <option value="created">Newest</option>
          <option value="title">Title</option>
        </Select>
        <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
            className="accent-primary"
          />
          Archived ({archivedCount})
        </label>
        <div className="ml-auto flex items-center gap-px rounded-md border border-border p-px">
          <LayoutButton active={layout === "grid"} label="Grid" onClick={() => setLayoutSaved("grid")}>
            <LayoutGrid />
          </LayoutButton>
          <LayoutButton active={layout === "list"} label="List" onClick={() => setLayoutSaved("list")}>
            <List />
          </LayoutButton>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {!loaded ? (
          <p className="text-[13px] text-muted-foreground">Loading…</p>
        ) : shown.length === 0 ? (
          <div className="mx-auto mt-16 max-w-sm text-center">
            <p className="text-[14px] font-medium">
              {artifacts.length === 0 ? "No artifacts yet" : "No artifacts match"}
            </p>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {artifacts.length === 0
                ? "Ask an agent for a document, a script, an interactive page or a diagram, and it shows up here."
                : "Try other words or filters."}
            </p>
          </div>
        ) : layout === "grid" ? (
          <ul aria-label="Artifacts" className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            {shown.map((a) => (
              <li key={a.id} className="group relative">
                <button
                  type="button"
                  onClick={() => useArtifacts.getState().openArtifact(a.id)}
                  aria-label={`Open artifact ${a.title}`}
                  className="flex h-full w-full flex-col gap-2 rounded-lg border border-border bg-background p-3 text-left shadow-sm hover:border-primary/40 hover:bg-hover"
                >
                  <span className="flex items-center gap-2 text-[11px] text-muted-foreground [&_svg]:size-3.5">
                    {KIND_ICON[a.type]} {KIND_LABEL[a.type]}
                    {a.language && ` · ${a.language}`} · v{a.currentVersion}
                  </span>
                  <span className="line-clamp-2 pr-6 text-[13px] font-medium">{a.title}</span>
                  {a.description && (
                    <span className="line-clamp-2 text-[12px] text-muted-foreground">{a.description}</span>
                  )}
                  <span className="mt-auto text-[11px] text-muted-foreground">
                    {authorName(a)} · {formatDay(a.updatedAt)} {formatTime(a.updatedAt)}
                  </span>
                </button>
                <div className="absolute top-2 right-2">
                  <RowMenu artifact={a} onRename={() => setRenaming(a)} />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <ul aria-label="Artifacts" className="divide-y divide-border rounded-lg border border-border">
            {shown.map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-3 py-2 hover:bg-hover">
                <span className="text-muted-foreground [&_svg]:size-4" aria-hidden>
                  {KIND_ICON[a.type]}
                </span>
                <button
                  type="button"
                  onClick={() => useArtifacts.getState().openArtifact(a.id)}
                  aria-label={`Open artifact ${a.title}`}
                  className="min-w-0 flex-1 text-left"
                >
                  <span className="block truncate text-[13px] font-medium">{a.title}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {KIND_LABEL[a.type]} · v{a.currentVersion} · {authorName(a)} · {formatDay(a.updatedAt)}{" "}
                    {formatTime(a.updatedAt)}
                  </span>
                </button>
                <RowMenu artifact={a} onRename={() => setRenaming(a)} />
              </li>
            ))}
          </ul>
        )}
      </div>
      {renaming && <RenameDialog artifact={renaming} onClose={() => setRenaming(null)} />}
    </div>
  );
}

function Select({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-7 rounded-md border border-border bg-background px-2 text-[12px]"
    >
      {children}
    </select>
  );
}

function LayoutButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={label}
      onClick={onClick}
      className={cn(
        "rounded p-1 text-muted-foreground hover:text-foreground [&_svg]:size-3.5",
        active && "bg-muted text-foreground",
      )}
    >
      {children}
      <span className="sr-only">{label}</span>
    </button>
  );
}

function RowMenu({ artifact, onRename }: { artifact: Artifact; onRename: () => void }) {
  const archived = artifact.archivedAt !== null;
  const { duplicate, archive, openArtifact } = useArtifacts.getState();
  const item =
    "flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-[13px] outline-none data-disabled:opacity-50 data-highlighted:bg-hover [&_svg]:size-3.5";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" size="icon" className="size-6" title={`Options for ${artifact.title}`}>
          <MoreHorizontal />
          <span className="sr-only">Options for {artifact.title}</span>
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-40 rounded-lg border border-border bg-background p-1 shadow-panel"
        >
          <DropdownMenu.Item className={item} onSelect={() => openArtifact(artifact.id)}>
            <SquareArrowOutUpRight /> Open
          </DropdownMenu.Item>
          <DropdownMenu.Item className={item} onSelect={onRename} disabled={archived}>
            <Pencil /> Rename
          </DropdownMenu.Item>
          <DropdownMenu.Item className={item} onSelect={() => void duplicate(artifact)}>
            <CopyPlus /> Duplicate
          </DropdownMenu.Item>
          {artifact.messageId && (
            <DropdownMenu.Item className={item} onSelect={() => goToMessage(artifact)}>
              <SquareArrowOutUpRight /> Go to message
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item className={item} onSelect={() => void archive(artifact, !archived)}>
            {archived ? <ArchiveRestore /> : <Archive />}
            {archived ? "Unarchive" : "Archive"}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function RenameDialog({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const [title, setTitle] = useState(artifact.title);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title="Rename artifact">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const trimmed = title.trim();
          if (
            !trimmed ||
            trimmed === artifact.title ||
            (await useArtifacts.getState().rename(artifact, trimmed))
          ) {
            onClose();
          }
        }}
        className="flex flex-col gap-3"
      >
        <Input
          aria-label="Artifact title"
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
          autoFocus
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!title.trim()}>
            Rename
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
