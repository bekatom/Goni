import {
  Archive,
  ArchiveRestore,
  Check,
  Code2,
  Copy,
  CopyPlus,
  Download,
  FileText,
  GitCompare,
  Globe,
  History,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Share2,
  SquareArrowOutUpRight,
  Workflow,
  X,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { commands } from "@/bindings";
import { CodeEditor, CompareView } from "@/components/artifacts/CodeEditor";
import { ArtifactPreview, renderMermaid, svgToPng } from "@/components/artifacts/Renderers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { downloadName, KIND_LABEL, sourceLanguage, toBase64 } from "@/lib/artifacts";
import { formatBytes, formatDay, formatTime } from "@/lib/format";
import type { Artifact, ArtifactContent, ArtifactKind, ArtifactVersion, Author } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { MIN_PANEL_WIDTH, type PanelTab, useArtifacts } from "@/state/artifacts";
import { useWorkspace } from "@/state/workspace";

export const KIND_ICON: Record<ArtifactKind, ReactNode> = {
  document: <FileText />,
  code: <Code2 />,
  website: <Globe />,
  diagram: <Workflow />,
};

/** Below this window width the panel covers the room instead of sitting beside it. */
const NARROW = 900;

function useAuthorName(): (author: Author) => string {
  const agents = useWorkspace((s) => s.agents);
  return useCallback(
    (author: Author) =>
      author.kind === "me" ? "You" : `@${agents.find((a) => a.id === author.id)?.name ?? "agent"}`,
    [agents],
  );
}

/** Loads a version's content (the current one for null), again whenever the artifact changes. */
function useContent(id: string, version: number | null) {
  const tick = useArtifacts((s) => s.changes[id] ?? 0);
  const [state, setState] = useState<{ content: ArtifactContent | null; error: string | null }>({
    content: null,
    error: null,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` reloads after a change.
  useEffect(() => {
    if (!id) return;
    let current = true;
    commands.artifactContent(id, version).then(
      (content) => current && setState({ content, error: null }),
      (error: unknown) => current && setState({ content: null, error: errorMessage(error) }),
    );
    return () => {
      current = false;
    };
  }, [id, version, tick]);
  return state;
}

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < NARROW);
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < NARROW);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return narrow;
}

/** The open artifact beside the room: rendered, as source, editable, and its history. */
export function ArtifactPanel() {
  const open = useArtifacts((s) => s.open);
  const fullscreen = useArtifacts((s) => s.fullscreen);
  const width = useArtifacts((s) => s.width);
  const narrow = useNarrow();
  const { content, error } = useContent(open?.id ?? "", open?.version ?? null);
  const listed = useArtifacts((s) => (open ? s.find(open.id) : undefined));
  const close = useArtifacts((s) => s.close);

  if (!open) return null;
  // The list has the latest details (a rename, an archive) before the content reloads.
  const artifact = listed ?? content?.artifact;
  const covering = fullscreen || narrow;

  return (
    <aside
      aria-label={artifact ? `Artifact: ${artifact.title}` : "Artifact"}
      className={cn(
        "flex min-h-0 flex-col bg-background",
        covering ? "fixed inset-0 z-30" : "relative shrink-0 border-l border-border",
      )}
      // The room keeps at least ~400px beside the sidebar.
      style={
        covering ? undefined : { width: `max(${MIN_PANEL_WIDTH}px, min(${width}px, calc(100vw - 620px)))` }
      }
      onKeyDown={(e) => {
        if (e.key === "Escape" && !(e.target instanceof HTMLElement && e.target.closest(".cm-editor"))) {
          if (fullscreen) useArtifacts.getState().setFullscreen(false);
          else close();
        }
      }}
    >
      {!covering && <ResizeHandle />}
      {error && !artifact && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-[13px] text-muted-foreground">{error}</p>
          <Button size="sm" variant="secondary" onClick={close}>
            Close
          </Button>
        </div>
      )}
      {!error && !artifact && <p className="p-5 text-[13px] text-muted-foreground">Loading…</p>}
      {artifact && (
        <PanelBody
          artifact={artifact}
          content={content?.artifact.id === artifact.id ? content : null}
          viewing={open.version}
          tab={open.tab}
        />
      )}
    </aside>
  );
}

function ResizeHandle() {
  const setWidth = useArtifacts((s) => s.setWidth);
  const width = useArtifacts((s) => s.width);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a draggable splitter, with arrow keys for the keyboard.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize artifact panel"
      aria-valuenow={width}
      aria-valuemin={MIN_PANEL_WIDTH}
      tabIndex={0}
      className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-primary/20 focus-visible:bg-primary/30 focus-visible:outline-none"
      onPointerDown={(e) => {
        e.preventDefault();
        const move = (event: PointerEvent) => setWidth(window.innerWidth - event.clientX);
        const up = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      }}
      onKeyDown={(e) => {
        const { width } = useArtifacts.getState();
        if (e.key === "ArrowLeft") setWidth(width + 40);
        if (e.key === "ArrowRight") setWidth(Math.max(MIN_PANEL_WIDTH, width - 40));
      }}
    />
  );
}

const TABS: { tab: PanelTab; label: string }[] = [
  { tab: "preview", label: "Preview" },
  { tab: "source", label: "Source" },
  { tab: "edit", label: "Edit" },
  { tab: "history", label: "History" },
];

function PanelBody({
  artifact,
  content,
  viewing,
  tab,
}: {
  artifact: Artifact;
  content: ArtifactContent | null;
  viewing: number | null;
  tab: PanelTab;
}) {
  const { setTab, close, setFullscreen, openArtifact } = useArtifacts.getState();
  const fullscreen = useArtifacts((s) => s.fullscreen);
  const [renaming, setRenaming] = useState(false);
  const archived = artifact.archivedAt !== null;
  const oldVersion = viewing !== null && viewing !== artifact.currentVersion;
  const version = content?.version ?? viewing ?? artifact.currentVersion;

  return (
    <>
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3"
      >
        <span className="text-muted-foreground [&_svg]:size-4" aria-hidden>
          {KIND_ICON[artifact.type]}
        </span>
        {renaming ? (
          <RenameField artifact={artifact} onDone={() => setRenaming(false)} />
        ) : (
          <h2 className="min-w-0 truncate text-[14px] font-semibold" title={artifact.title}>
            {artifact.title}
          </h2>
        )}
        <span
          className="shrink-0 rounded-full bg-muted px-1.5 py-px text-[11px] text-muted-foreground"
          title={`${KIND_LABEL[artifact.type]} · ${formatBytes(artifact.size)}`}
        >
          v{version}
          {oldVersion && ` of ${artifact.currentVersion}`}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-px">
          <CopyButton content={content} />
          <DownloadButton artifact={artifact} content={content} />
          <IconButton
            label={fullscreen ? "Exit full screen" : "Full screen"}
            onClick={() => setFullscreen(!fullscreen)}
          >
            {fullscreen ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
          <MoreMenu artifact={artifact} onRename={() => setRenaming(true)} />
          <IconButton label="Close artifact" onClick={close}>
            <X />
          </IconButton>
        </div>
      </header>
      <div
        role="tablist"
        aria-label="Artifact views"
        className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-3"
      >
        {TABS.map(({ tab: t, label }) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn(
              "h-6 rounded-md px-2 text-[12px] font-medium text-muted-foreground hover:bg-hover hover:text-foreground",
              tab === t && "bg-muted text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {archived && (
        <Banner>
          <Archive className="size-3.5 shrink-0" aria-hidden />
          <span className="flex-1">Archived: it can be read but not changed.</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void useArtifacts.getState().archive(artifact, false)}
          >
            Unarchive
          </Button>
        </Banner>
      )}
      {oldVersion && tab !== "history" && (
        <Banner>
          <History className="size-3.5 shrink-0" aria-hidden />
          <span className="flex-1">
            You are looking at version {version}; the current one is {artifact.currentVersion}.
          </span>
          <Button size="sm" variant="ghost" onClick={() => openArtifact(artifact.id, null, tab)}>
            Show current
          </Button>
        </Banner>
      )}
      <div className="min-h-0 flex-1">
        {tab === "history" ? (
          <HistoryView artifact={artifact} />
        ) : !content ? (
          <p className="p-5 text-[13px] text-muted-foreground">Loading…</p>
        ) : tab === "preview" ? (
          <ArtifactPreview artifact={artifact} version={content.version} content={content.content} />
        ) : tab === "source" ? (
          <CodeEditor
            value={content.content}
            language={sourceLanguage(artifact)}
            readOnly
            label={`${artifact.title} source`}
          />
        ) : (
          <EditView artifact={artifact} content={content} />
        )}
      </div>
    </>
  );
}

function Banner({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/60 px-3 py-1 text-[12px] text-muted-foreground">
      {children}
    </div>
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button variant="ghost" size="icon" className="size-7" onClick={onClick} title={label}>
      {children}
      <span className="sr-only">{label}</span>
    </Button>
  );
}

function RenameField({ artifact, onDone }: { artifact: Artifact; onDone: () => void }) {
  const [title, setTitle] = useState(artifact.title);
  const save = async () => {
    const trimmed = title.trim();
    if (trimmed && trimmed !== artifact.title) await useArtifacts.getState().rename(artifact, trimmed);
    onDone();
  };
  return (
    <form
      className="min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Input
        autoFocus
        aria-label="Artifact title"
        value={title}
        maxLength={120}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onDone();
          }
        }}
        className="h-7 text-[13px]"
      />
    </form>
  );
}

function CopyButton({ content }: { content: ArtifactContent | null }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <IconButton
      label={copied ? "Copied" : "Copy content"}
      onClick={() => {
        if (!content) return;
        navigator.clipboard.writeText(content.content).then(
          () => setCopied(true),
          () => useApp.getState().setError("Could not copy to the clipboard."),
        );
      }}
    >
      {copied ? <Check /> : <Copy />}
    </IconButton>
  );
}

async function saveFile(name: string, data: string | Uint8Array) {
  try {
    await commands.saveDownload(name, toBase64(data));
    useApp.getState().setNotice(`Saved ${name} in Downloads`);
  } catch (error) {
    useApp.getState().setError(errorMessage(error));
  }
}

function DownloadButton({ artifact, content }: { artifact: Artifact; content: ArtifactContent | null }) {
  if (!content) return null;
  const name = downloadName(artifact);
  if (artifact.type !== "diagram") {
    return (
      <IconButton label={`Download ${name}`} onClick={() => void saveFile(name, content.content)}>
        <Download />
      </IconButton>
    );
  }
  const stem = name.replace(/\.[^.]+$/, "");
  const image = async (kind: "svg" | "png") => {
    try {
      // Exports always use the light theme, which reads on paper and slides.
      const svg = await renderMermaid(content.content, false);
      await saveFile(`${stem}.${kind}`, kind === "svg" ? svg : await svgToPng(svg));
    } catch (error) {
      useApp.getState().setError(`Could not export the diagram: ${errorMessage(error)}`);
    }
  };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" size="icon" className="size-7" title="Download">
          <Download />
          <span className="sr-only">Download</span>
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className={MENU_CLASS}>
          <MenuItem onSelect={() => void saveFile(name, content.content)}>Mermaid source (.mmd)</MenuItem>
          <MenuItem onSelect={() => void image("svg")}>SVG image</MenuItem>
          <MenuItem onSelect={() => void image("png")}>PNG image</MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const MENU_CLASS = "z-50 min-w-44 rounded-lg border border-border bg-background p-1 shadow-panel";

function MenuItem({
  children,
  onSelect,
  disabled,
}: {
  children: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
}) {
  return (
    <DropdownMenu.Item
      onSelect={onSelect}
      disabled={disabled}
      className="flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-[13px] outline-none data-disabled:opacity-50 data-highlighted:bg-hover [&_svg]:size-3.5"
    >
      {children}
    </DropdownMenu.Item>
  );
}

/** Opens the message an artifact was made in. */
export function goToMessage(artifact: Artifact) {
  if (!artifact.messageId) return;
  useArtifacts.getState().showLibrary(artifact.roomId, false);
  void useApp.getState().openMessage(artifact.roomId, artifact.messageId, artifact.threadId ?? null);
}

function MoreMenu({ artifact, onRename }: { artifact: Artifact; onRename: () => void }) {
  const archived = artifact.archivedAt !== null;
  const { duplicate, archive } = useArtifacts.getState();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" size="icon" className="size-7" title="Artifact options">
          <MoreHorizontal />
          <span className="sr-only">Artifact options</span>
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className={MENU_CLASS}>
          <MenuItem onSelect={onRename} disabled={archived}>
            <Pencil /> Rename
          </MenuItem>
          <MenuItem onSelect={() => void duplicate(artifact)}>
            <CopyPlus /> Duplicate
          </MenuItem>
          {artifact.messageId && (
            <MenuItem onSelect={() => goToMessage(artifact)}>
              <SquareArrowOutUpRight /> Go to message
            </MenuItem>
          )}
          <MenuItem
            onSelect={() =>
              void navigator.clipboard
                .writeText(`goni-artifact:${artifact.id}@${artifact.currentVersion}`)
                .then(() => useApp.getState().setNotice("Copied the artifact reference"))
            }
          >
            <Share2 /> Copy reference
          </MenuItem>
          <MenuItem onSelect={() => void archive(artifact, !archived)}>
            {archived ? <ArchiveRestore /> : <Archive />}
            {archived ? "Unarchive" : "Archive"}
          </MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Edits the source. Saving sends the version the edit started from, so a change made meanwhile
 * (by an agent) is never overwritten. */
function EditView({ artifact, content }: { artifact: Artifact; content: ArtifactContent }) {
  const [base, setBase] = useState({ version: content.version, text: content.content });
  const [draft, setDraft] = useState(content.content);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const dirty = draft !== base.text;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // A newer version arrived: take it if nothing is edited yet, else warn on save.
  useEffect(() => {
    if (content.version !== base.version && draftRef.current === base.text) {
      setBase({ version: content.version, text: content.content });
      setDraft(content.content);
    }
  }, [content, base]);

  if (artifact.archivedAt !== null) {
    return <p className="p-5 text-[13px] text-muted-foreground">Unarchive this artifact to edit it.</p>;
  }
  if (content.version !== artifact.currentVersion && !dirty) {
    return (
      <p className="p-5 text-[13px] text-muted-foreground">
        This is an older version. Open History to restore it, or show the current version to edit.
      </p>
    );
  }

  const save = async () => {
    setSaving(true);
    try {
      const changed = await commands.updateArtifact(artifact.id, base.version, { content: draft });
      useArtifacts.getState().apply(changed, "versionCreated");
      setBase({ version: changed.currentVersion, text: draft });
      setConflict(false);
      useApp.getState().setNotice(`Saved version ${changed.currentVersion}`);
    } catch (error) {
      const message = errorMessage(error);
      if (message.includes("changed since")) setConflict(true);
      else useApp.getState().setError(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      {conflict && (
        <Banner>
          <GitCompare className="size-3.5 shrink-0 text-amber-600" aria-hidden />
          <span className="flex-1">
            Someone saved version {artifact.currentVersion} while you were editing. Your text is kept here.
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void navigator.clipboard.writeText(draft).catch(() => {});
              setBase({ version: content.version, text: content.content });
              setDraft(content.content);
              setConflict(false);
              useApp.getState().setNotice("Loaded the latest version; your edit is on the clipboard");
            }}
          >
            Load latest
          </Button>
        </Banner>
      )}
      <div className="min-h-0 flex-1">
        <CodeEditor
          value={draft}
          language={sourceLanguage(artifact)}
          onChange={setDraft}
          label={`Edit ${artifact.title}`}
        />
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-2">
        <span className="mr-auto text-[11px] text-muted-foreground">
          {dirty ? `Editing from version ${base.version}` : "No changes"}
        </span>
        <Button size="sm" variant="ghost" disabled={!dirty || saving} onClick={() => setDraft(base.text)}>
          Discard
        </Button>
        <Button size="sm" disabled={!dirty || saving || conflict} onClick={() => void save()}>
          {saving ? "Saving…" : "Save version"}
        </Button>
      </div>
    </div>
  );
}

/** Every version, newest first: open one, compare two, or restore one as a new version. */
function HistoryView({ artifact }: { artifact: Artifact }) {
  const tick = useArtifacts((s) => s.changes[artifact.id] ?? 0);
  const [versions, setVersions] = useState<ArtifactVersion[] | null>(null);
  const [compare, setCompare] = useState<{ before: number; after: number } | null>(null);
  const authorName = useAuthorName();

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` reloads after a change.
  useEffect(() => {
    let current = true;
    commands.listArtifactVersions(artifact.id).then(
      (list) => current && setVersions(list),
      (error: unknown) => useApp.getState().setError(errorMessage(error)),
    );
    return () => {
      current = false;
    };
  }, [artifact.id, tick]);

  if (compare) return <CompareVersions artifact={artifact} {...compare} onBack={() => setCompare(null)} />;
  if (!versions) return <p className="p-5 text-[13px] text-muted-foreground">Loading…</p>;

  const restore = async (version: number) => {
    try {
      const changed = await commands.restoreArtifactVersion(artifact.id, version, artifact.currentVersion);
      useArtifacts.getState().apply(changed, "versionCreated");
      useApp.getState().setNotice(`Restored version ${version} as version ${changed.currentVersion}`);
    } catch (error) {
      useApp.getState().setError(errorMessage(error));
    }
  };

  return (
    <ol className="h-full overflow-y-auto py-1" aria-label="Versions">
      {versions.map((v, i) => {
        const previous = versions[i + 1];
        const current = v.version === artifact.currentVersion;
        return (
          <li key={v.version} className="group flex items-start gap-3 border-b border-border/60 px-4 py-2.5">
            <span className="mt-0.5 w-8 shrink-0 text-[12px] font-semibold tabular-nums">v{v.version}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px]">
                {authorName(v.author)}
                {v.restoredFrom !== null && (
                  <span className="text-muted-foreground"> restored version {v.restoredFrom}</span>
                )}
                {current && (
                  <span className="ml-1.5 rounded-full bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary">
                    Current
                  </span>
                )}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {formatDay(v.createdAt)} {formatTime(v.createdAt)} · {formatBytes(v.size)}
                {v.title !== artifact.title && ` · “${v.title}”`}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-px">
              <IconButton
                label={`Open version ${v.version}`}
                onClick={() => useArtifacts.getState().openArtifact(artifact.id, v.version, "preview")}
              >
                <SquareArrowOutUpRight />
              </IconButton>
              {previous && (
                <IconButton
                  label={`Compare version ${v.version} with ${previous.version}`}
                  onClick={() => setCompare({ before: previous.version, after: v.version })}
                >
                  <GitCompare />
                </IconButton>
              )}
              {!current && artifact.archivedAt === null && (
                <IconButton label={`Restore version ${v.version}`} onClick={() => void restore(v.version)}>
                  <RotateCcw />
                </IconButton>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function CompareVersions({
  artifact,
  before,
  after,
  onBack,
}: {
  artifact: Artifact;
  before: number;
  after: number;
  onBack: () => void;
}) {
  const [texts, setTexts] = useState<{ before: string; after: string } | null>(null);
  useEffect(() => {
    let current = true;
    Promise.all([
      commands.artifactContent(artifact.id, before),
      commands.artifactContent(artifact.id, after),
    ]).then(
      ([a, b]) => current && setTexts({ before: a.content, after: b.content }),
      (error: unknown) => useApp.getState().setError(errorMessage(error)),
    );
    return () => {
      current = false;
    };
  }, [artifact.id, before, after]);
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-[12px]">
        <Button size="sm" variant="ghost" onClick={onBack}>
          ← Versions
        </Button>
        <span className="text-muted-foreground">
          Version {before} → version {after}
        </span>
      </div>
      {texts ? (
        <CompareView
          before={texts.before}
          after={texts.after}
          language={sourceLanguage(artifact)}
          className="flex-1"
        />
      ) : (
        <p className="p-5 text-[13px] text-muted-foreground">Loading…</p>
      )}
    </div>
  );
}
