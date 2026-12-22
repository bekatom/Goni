import { Download, Layers, MessageSquareText, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { commands } from "@/bindings";
import { ArtifactPanel, KIND_ICON } from "@/components/artifacts/ArtifactPanel";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { placeName } from "@/components/FilesPage";
import { LayoutToggle, SearchField, useLayout } from "@/components/LayoutToggle";
import { EmptyState, Page } from "@/components/Page";
import { Pagination, usePages } from "@/components/Pagination";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { downloadName, KIND_LABEL, KINDS, toBase64 } from "@/lib/artifacts";
import { ANY_TIME, type DateRange, inRange } from "@/lib/dateRange";
import { formatBytes, formatDay, formatTime } from "@/lib/format";
import type { Agent, Artifact, ArtifactKind } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useArtifacts } from "@/state/artifacts";
import { useWorkspace } from "@/state/workspace";

export type ArtifactFilters = {
  query: string;
  kind: ArtifactKind | "all";
  roomId: string;
  /** "me", an agent id, or "all". */
  author: string;
  archived: boolean;
  /** When it last changed. */
  range?: DateRange;
};

export function authorKey(artifact: Artifact): string {
  return artifact.createdBy.kind === "me" ? "me" : artifact.createdBy.id;
}

export function authorLabel(key: string, agents: Agent[]): string {
  return key === "me" ? "You" : `@${agents.find((a) => a.id === key)?.name ?? "deleted agent"}`;
}

/** Artifacts matching the filters; the query matches title, description, language, place and the
 * name it downloads as. */
export function filterArtifacts(
  artifacts: Artifact[],
  { query, kind, roomId, author, archived, range = ANY_TIME }: ArtifactFilters,
  placeOf: (roomId: string) => string,
): Artifact[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return artifacts.filter((a) => {
    if ((a.archivedAt !== null) !== archived) return false;
    if (kind !== "all" && a.type !== kind) return false;
    if (roomId !== "all" && a.roomId !== roomId) return false;
    if (author !== "all" && authorKey(a) !== author) return false;
    if (!inRange(a.updatedAt, range)) return false;
    const text =
      `${a.title} ${a.description} ${a.language ?? ""} ${downloadName(a)} ${placeOf(a.roomId)}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

const NO_FILTERS: ArtifactFilters = {
  query: "",
  kind: "all",
  roomId: "all",
  author: "all",
  archived: false,
  range: ANY_TIME,
};

/** Every artifact agents (or you) made anywhere in Goni, with the panel to open them in. */
export function ArtifactsPage() {
  const all = useArtifacts((s) => s.all);
  const rooms = useApp((s) => s.rooms);
  const agents = useWorkspace((s) => s.agents);
  const [filters, setFilters] = useState<ArtifactFilters>(NO_FILTERS);
  const [deleting, setDeleting] = useState<Artifact | null>(null);
  const [layout, setLayout] = useLayout("goni.artifactsLayout");
  const set = (patch: Partial<ArtifactFilters>) => setFilters((f) => ({ ...f, ...patch }));

  useEffect(() => {
    void useArtifacts.getState().loadAll();
    return () => useArtifacts.getState().close();
  }, []);

  const placeOf = (id: string) =>
    placeName(
      rooms.find((r) => r.id === id),
      agents,
    );
  const list = all ?? [];
  const shown = filterArtifacts(list, filters, placeOf);
  const pages = usePages(shown, JSON.stringify(filters), "goni.artifactsPageSize");
  // Only rooms, types and authors that have artifacts are offered as filters.
  const usedRooms = rooms.filter((r) => list.some((a) => a.roomId === r.id));
  const usedKinds = KINDS.filter((k) => list.some((a) => a.type === k));
  const usedAuthors = [...new Set(list.map(authorKey))];
  const archivedCount = list.filter((a) => a.archivedAt !== null).length;
  const filtered = JSON.stringify({ ...filters, archived: false }) !== JSON.stringify(NO_FILTERS);

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <Page title="Artifacts">
        {all && all.length === 0 ? (
          <EmptyState icon={<Layers />} title="No artifacts yet">
            <p>
              Documents, code, websites and diagrams that agents make in your rooms and direct messages show
              up here. Ask an agent for one to get started.
            </p>
          </EmptyState>
        ) : (
          all && (
            <div className={cn("mx-auto px-5 py-5", layout === "cards" ? "max-w-5xl" : "max-w-3xl")}>
              <div ref={pages.top} className="mb-2 flex flex-wrap items-center gap-2">
                <div className="flex min-w-48 flex-1">
                  <SearchField
                    value={filters.query}
                    onChange={(query) => set({ query })}
                    label="Search artifacts"
                  />
                </div>
                <Select
                  aria-label="Type"
                  className="w-32"
                  value={filters.kind}
                  onChange={(e) => set({ kind: e.target.value as ArtifactKind | "all" })}
                >
                  <option value="all">All types</option>
                  {usedKinds.map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k]}
                    </option>
                  ))}
                </Select>
                <Select
                  aria-label="Made in"
                  className="w-36"
                  value={filters.roomId}
                  onChange={(e) => set({ roomId: e.target.value })}
                >
                  <option value="all">Everywhere</option>
                  {usedRooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {placeName(r, agents)}
                    </option>
                  ))}
                </Select>
                <Select
                  aria-label="Made by"
                  className="w-32"
                  value={filters.author}
                  onChange={(e) => set({ author: e.target.value })}
                >
                  <option value="all">Anyone</option>
                  {usedAuthors.map((key) => (
                    <option key={key} value={key}>
                      {authorLabel(key, agents)}
                    </option>
                  ))}
                </Select>
                <DateRangeFilter
                  label="Date changed"
                  range={filters.range ?? ANY_TIME}
                  onChange={(range) => set({ range })}
                />
                <LayoutToggle layout={layout} onChange={setLayout} />
              </div>
              <div className="mb-3 flex items-center gap-3 text-[12px] text-muted-foreground">
                <p aria-live="polite">
                  {shown.length === 1 ? "1 artifact" : `${shown.length.toLocaleString()} artifacts`}
                </p>
                <label className="ml-auto flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={filters.archived}
                    onChange={(e) => set({ archived: e.target.checked })}
                    className="accent-primary"
                  />
                  Archived ({archivedCount})
                </label>
              </div>
              {shown.length === 0 ? (
                <div className="py-10 text-center text-[13px] text-muted-foreground">
                  <p>{filters.archived && !filtered ? "No archived artifacts." : "No artifacts match."}</p>
                  {filtered && (
                    <button
                      type="button"
                      className="mt-1 font-medium text-primary hover:underline"
                      onClick={() => setFilters({ ...NO_FILTERS, archived: filters.archived })}
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              ) : (
                <ul
                  aria-label="Artifacts"
                  className={
                    layout === "cards"
                      ? "grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3"
                      : "divide-y divide-border rounded-xl border border-border"
                  }
                >
                  {pages.items.map((artifact) => {
                    const Item = layout === "cards" ? ArtifactTile : ArtifactRow;
                    return (
                      <Item
                        key={artifact.id}
                        artifact={artifact}
                        place={placeOf(artifact.roomId)}
                        author={authorLabel(authorKey(artifact), agents)}
                        onDelete={() => setDeleting(artifact)}
                      />
                    );
                  })}
                </ul>
              )}
              <Pagination pages={pages} label="Pages of artifacts" />
            </div>
          )
        )}
      </Page>
      <ArtifactPanel />
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.title}?`}
          description="It is deleted with every version of it, and its card comes off the messages it was made in. This cannot be undone; archive it instead to only hide it."
          onConfirm={() => useArtifacts.getState().remove(deleting)}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

type ItemProps = { artifact: Artifact; place: string; author: string; onDelete: () => void };

function useIsOpen(id: string): boolean {
  return useArtifacts((s) => s.open?.id === id);
}

function open(artifact: Artifact) {
  useArtifacts.getState().openArtifact(artifact.id);
}

/** Shows where it was made: its message, or else the room's library. */
function goToPlace(artifact: Artifact) {
  const { showLibrary } = useArtifacts.getState();
  if (artifact.messageId) {
    showLibrary(artifact.roomId, false);
    void useApp.getState().openMessage(artifact.roomId, artifact.messageId, artifact.threadId ?? null);
  } else {
    useApp.getState().selectRoom(artifact.roomId);
    showLibrary(artifact.roomId, true);
  }
}

async function download(artifact: Artifact) {
  try {
    const { content } = await commands.artifactContent(artifact.id, null);
    const name = downloadName(artifact);
    await commands.saveDownload(name, toBase64(content));
    useApp.getState().setNotice(`Saved ${name} in Downloads`);
  } catch (error) {
    useApp.getState().setError(errorMessage(error));
  }
}

function detail(artifact: Artifact): string {
  const kind = artifact.type === "code" && artifact.language ? artifact.language : KIND_LABEL[artifact.type];
  return `${kind} · v${artifact.currentVersion} · ${formatBytes(artifact.size)}`;
}

function Actions({ artifact, onDelete }: { artifact: Artifact; onDelete: () => void }) {
  const roomExists = useApp((s) => s.rooms.some((r) => r.id === artifact.roomId));
  return (
    <>
      <Button variant="ghost" size="icon" title="Download" onClick={() => void download(artifact)}>
        <Download />
        <span className="sr-only">Download {artifact.title}</span>
      </Button>
      <Button
        variant="ghost"
        size="icon"
        title={artifact.messageId ? "Go to message" : "Show in its room"}
        disabled={!roomExists}
        onClick={() => goToPlace(artifact)}
      >
        <MessageSquareText />
        <span className="sr-only">Go to where {artifact.title} was made</span>
      </Button>
      <Button
        variant="ghost"
        size="icon"
        title="Delete"
        className="hover:text-destructive"
        onClick={onDelete}
      >
        <Trash2 />
        <span className="sr-only">Delete {artifact.title}</span>
      </Button>
    </>
  );
}

function ArtifactRow({ artifact, place, author, onDelete }: ItemProps) {
  const isOpen = useIsOpen(artifact.id);
  return (
    <li
      className={cn(
        "flex items-center gap-3 px-3 py-2",
        isOpen && "bg-primary-soft",
        artifact.archivedAt !== null && "opacity-70",
      )}
    >
      <button
        type="button"
        onClick={() => open(artifact)}
        aria-label={`Open artifact ${artifact.title}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left hover:text-primary"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-muted/50 text-muted-foreground [&_svg]:size-4">
          {KIND_ICON[artifact.type]}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium">{artifact.title}</span>
          <span className="block truncate text-[12px] text-muted-foreground">
            {detail(artifact)} · {author} in {place}
            {artifact.threadId ? " · in a thread" : ""} · {formatDay(artifact.updatedAt)}{" "}
            {formatTime(artifact.updatedAt)}
          </span>
        </span>
      </button>
      <div className="flex shrink-0 items-center">
        <Actions artifact={artifact} onDelete={onDelete} />
      </div>
    </li>
  );
}

function ArtifactTile({ artifact, place, author, onDelete }: ItemProps) {
  const isOpen = useIsOpen(artifact.id);
  return (
    <li
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border border-border",
        isOpen && "border-primary/60 ring-1 ring-primary/30",
        artifact.archivedAt !== null && "opacity-70",
      )}
    >
      <button
        type="button"
        onClick={() => open(artifact)}
        aria-label={`Open artifact ${artifact.title}`}
        className="flex flex-1 flex-col gap-1.5 p-3 text-left hover:bg-hover"
      >
        <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground [&_svg]:size-3.5">
          {KIND_ICON[artifact.type]} {detail(artifact)}
        </span>
        <span className="line-clamp-2 text-[13px] font-medium">{artifact.title}</span>
        {artifact.description && (
          <span className="line-clamp-2 text-[12px] text-muted-foreground">{artifact.description}</span>
        )}
        <span className="mt-auto truncate pt-1 text-[11px] text-muted-foreground">
          {author} in {place} · {formatDay(artifact.updatedAt)}
        </span>
      </button>
      <div className="flex justify-end border-t border-border px-1 py-0.5">
        <Actions artifact={artifact} onDelete={onDelete} />
      </div>
    </li>
  );
}
