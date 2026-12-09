import { Brain, Check, Download, Pencil, Pin, PinOff, Plus, Search, Trash2, Upload, X } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { commands } from "@/bindings";
import { EmptyState, Page } from "@/components/Page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import type { ExportFormat, ImportItem, Memory, MemoryScope } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { parseTags, useMemory } from "@/state/memory";
import { useWorkspace } from "@/state/workspace";

type Tab = "memories" | "suggestions";

/** Shared memory: what every agent knows, what agents suggest, import and export. */
export function MemoryPage() {
  const items = useMemory((s) => s.items);
  const loaded = useMemory((s) => s.loaded);
  const error = useMemory((s) => s.error);
  const [tab, setTab] = useState<Tab>("memories");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Memory[] | null>(null);
  const [editing, setEditing] = useState<Memory | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const memories = items.filter((m) => m.status === "approved");
  const suggestions = items.filter((m) => m.status === "suggested");

  // Search in Rust (full-text, best matches first); the list refreshes when memory changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run the search when memory changes.
  useEffect(() => {
    const text = query.trim();
    if (!text) {
      setResults(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      commands.listMemories(text, tab === "memories" ? "approved" : "suggested").then(
        (found) => current && setResults(found),
        () => current && setResults([]),
      );
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, tab, items]);

  async function exportAs(format: ExportFormat) {
    try {
      const path = await commands.exportMemories(format);
      setNotice(`Saved to ${path}`);
    } catch (e) {
      setNotice(null);
      useMemory.setState({ error: errorMessage(e) });
    }
  }

  const shown = results ?? (tab === "memories" ? memories : suggestions);
  const actions = (
    <>
      <Button size="sm" variant="ghost" onClick={() => setImporting(true)}>
        <Upload /> Import
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button size="sm" variant="ghost" disabled={memories.length === 0}>
            <Download /> Export
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={4}
            className="z-50 min-w-40 rounded-lg border border-border bg-background p-1 shadow-panel"
          >
            <MenuItem onSelect={() => void exportAs("json")}>As JSON</MenuItem>
            <MenuItem onSelect={() => void exportAs("markdown")}>As Markdown</MenuItem>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <Button size="sm" onClick={() => setEditing("new")}>
        <Plus /> Add memory
      </Button>
    </>
  );

  return (
    <Page title="Memory" actions={actions}>
      {loaded && items.length === 0 ? (
        <EmptyState icon={<Brain />} title="Shared memory is empty">
          <p>
            What your agents learn about you and your work collects here, for every agent to use: Claude and
            ChatGPT alike. Agents suggest memories and you approve them.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Button variant="secondary" onClick={() => setImporting(true)}>
              Import from ChatGPT or Claude
            </Button>
            <Button onClick={() => setEditing("new")}>Add memory</Button>
          </div>
        </EmptyState>
      ) : (
        <div className="mx-auto max-w-2xl px-5 py-5">
          <div className="flex items-center gap-3">
            <div className="inline-flex rounded-lg border border-border p-0.5" role="tablist">
              <TabButton active={tab === "memories"} onClick={() => setTab("memories")}>
                Memories <Count n={memories.length} />
              </TabButton>
              <TabButton active={tab === "suggestions"} onClick={() => setTab("suggestions")}>
                Suggestions <Count n={suggestions.length} highlight={suggestions.length > 0} />
              </TabButton>
            </div>
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Search memory"
                placeholder="Search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="pl-8"
              />
            </div>
          </div>
          {notice && (
            <p className="mt-3 text-[12px] text-muted-foreground" role="status">
              <span className="selectable">{notice}</span>
            </p>
          )}
          {error && (
            <p role="alert" className="mt-3 text-[13px] text-destructive">
              {error}
            </p>
          )}
          <ul className="mt-4 space-y-2">
            {shown.map((memory) =>
              memory.status === "suggested" ? (
                <SuggestionRow key={memory.id} memory={memory} onEdit={() => setEditing(memory)} />
              ) : (
                <MemoryRow key={memory.id} memory={memory} onEdit={() => setEditing(memory)} />
              ),
            )}
          </ul>
          {shown.length === 0 && (
            <p className="mt-8 text-center text-[13px] text-muted-foreground">
              {query.trim()
                ? "Nothing matches."
                : tab === "suggestions"
                  ? "No suggestions. When agents learn something worth keeping, it shows up here for you to approve."
                  : "No memories yet."}
            </p>
          )}
        </div>
      )}
      <MemoryDialog target={editing} onClose={() => setEditing(null)} />
      <ImportDialog
        open={importing}
        onClose={(saved) => {
          setImporting(false);
          if (saved !== undefined) {
            setTab("memories");
            setNotice(saved === 1 ? "Imported 1 memory." : `Imported ${saved} memories.`);
          }
        }}
      />
    </Page>
  );
}

function MenuItem({ onSelect, children }: { onSelect: () => void; children: ReactNode }) {
  return (
    <DropdownMenu.Item
      onSelect={onSelect}
      className="flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-[13px] outline-none data-highlighted:bg-hover"
    >
      {children}
    </DropdownMenu.Item>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors duration-150",
        active
          ? "bg-primary-soft font-medium text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function Count({ n, highlight = false }: { n: number; highlight?: boolean }) {
  return (
    <span
      className={cn(
        "rounded-full px-1.5 text-[11px] tabular-nums",
        highlight ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
      )}
    >
      {n}
    </span>
  );
}

/** "Everywhere", "#room" or "@agent". */
function useScopeName(scope: MemoryScope): string {
  const rooms = useApp((s) => s.rooms);
  const agents = useWorkspace((s) => s.agents);
  if (scope.kind === "room") return `#${rooms.find((r) => r.id === scope.id)?.name ?? "deleted room"}`;
  if (scope.kind === "agent")
    return `@${agents.find((a) => a.id === scope.id)?.name ?? "deleted agent"} only`;
  return "Everywhere";
}

function MemoryMeta({ memory }: { memory: Memory }) {
  const scope = useScopeName(memory.scope);
  const source = useWorkspace((s) => s.agents.find((a) => a.id === memory.sourceAgentId)?.name);
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted-foreground">
      <span>{scope}</span>
      {memory.tags.map((tag) => (
        <span key={tag} className="rounded-full bg-muted px-1.5">
          #{tag}
        </span>
      ))}
      {memory.sourceAgentId && <span>from @{source ?? "deleted agent"}</span>}
    </p>
  );
}

function MemoryRow({ memory, onEdit }: { memory: Memory; onEdit: () => void }) {
  const setPinned = useMemory((s) => s.setPinned);
  const remove = useMemory((s) => s.remove);
  const [confirming, setConfirming] = useState(false);
  return (
    <li className="group flex items-start gap-2 rounded-xl border border-border p-3">
      <div className="min-w-0 flex-1">
        <p className="selectable text-[13px] whitespace-pre-wrap">{memory.text}</p>
        <MemoryMeta memory={memory} />
      </div>
      <Button
        variant="ghost"
        size="icon"
        onClick={() => void setPinned(memory.id, !memory.pinned).catch(() => {})}
        title={memory.pinned ? "Unpin" : "Pin: always give it to agents"}
        className={cn(memory.pinned && "text-primary")}
        aria-pressed={memory.pinned}
      >
        {memory.pinned ? <Pin className="fill-current" /> : <PinOff />}
        <span className="sr-only">Pin</span>
      </Button>
      <Button variant="ghost" size="icon" onClick={onEdit} title="Edit">
        <Pencil />
        <span className="sr-only">Edit memory</span>
      </Button>
      <Button variant="ghost" size="icon" onClick={() => setConfirming(true)} title="Delete">
        <Trash2 />
        <span className="sr-only">Delete memory</span>
      </Button>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Delete this memory?"
        description="No agent will know it any more. This cannot be undone."
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={() =>
              void remove(memory.id).then(
                () => setConfirming(false),
                () => setConfirming(false),
              )
            }
          >
            Delete memory
          </Button>
        </div>
      </Dialog>
    </li>
  );
}

function SuggestionRow({ memory, onEdit }: { memory: Memory; onEdit: () => void }) {
  const approve = useMemory((s) => s.approve);
  const reject = useMemory((s) => s.reject);
  const target = useMemory((s) => s.items.find((m) => m.id === memory.targetId));
  const label = memory.action === "update" ? "Change" : memory.action === "forget" ? "Forget" : "New";
  return (
    <li className="flex items-start gap-2 rounded-xl border border-primary/30 bg-primary-soft/40 p-3">
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold tracking-wide text-primary uppercase">{label}</p>
        {memory.action === "update" && target && (
          <p className="mt-0.5 text-[13px] text-muted-foreground line-through">{target.text}</p>
        )}
        <p
          className={cn(
            "selectable mt-0.5 text-[13px] whitespace-pre-wrap",
            memory.action === "forget" && "line-through",
          )}
        >
          {memory.text}
        </p>
        <MemoryMeta memory={memory} />
      </div>
      <Button size="sm" onClick={() => void approve(memory.id).catch(() => {})}>
        <Check /> Approve
      </Button>
      {memory.action !== "forget" && (
        <Button variant="ghost" size="icon" onClick={onEdit} title="Edit before approving">
          <Pencil />
          <span className="sr-only">Edit suggestion</span>
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        onClick={() => void reject(memory.id).catch(() => {})}
        title="Reject"
      >
        <X />
        <span className="sr-only">Reject suggestion</span>
      </Button>
    </li>
  );
}

function scopeValue(scope: MemoryScope): string {
  return scope.kind === "global" ? "global" : `${scope.kind}:${scope.id}`;
}

function parseScope(value: string): MemoryScope {
  const [kind, id] = value.split(":");
  if (kind === "room" && id) return { kind: "room", id };
  if (kind === "agent" && id) return { kind: "agent", id };
  return { kind: "global" };
}

/** Add a memory, or edit one (or a suggestion, which is approved on save). */
function MemoryDialog({ target, onClose }: { target: Memory | "new" | null; onClose: () => void }) {
  const rooms = useApp((s) => s.rooms);
  const agents = useWorkspace((s) => s.agents);
  const { create, update, approve } = useMemory.getState();
  const editing = target && target !== "new" ? target : null;
  const [text, setText] = useState("");
  const [tags, setTags] = useState("");
  const [scope, setScope] = useState("global");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    setError(null);
    setText(editing?.text ?? "");
    setTags(editing?.tags.join(", ") ?? "");
    setScope(editing ? scopeValue(editing.scope) : "global");
  }, [target, editing]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      if (editing) {
        await update(editing.id, text, parseTags(tags), parseScope(scope));
        if (editing.status === "suggested") await approve(editing.id);
      } else {
        await create(text, parseScope(scope), parseTags(tags));
      }
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const suggestion = editing?.status === "suggested";
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => !open && onClose()}
      title={editing ? (suggestion ? "Edit and approve" : "Edit memory") : "Add memory"}
      description={editing ? undefined : "One fact, preference or decision every agent should know."}
    >
      <form onSubmit={submit} className="space-y-3.5">
        <div>
          <Label htmlFor="memory-text">Memory</Label>
          <Textarea
            id="memory-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="e.g. I prefer TypeScript with strict mode."
            maxLength={2000}
            autoFocus
          />
        </div>
        <div>
          <Label htmlFor="memory-scope">For</Label>
          <Select id="memory-scope" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="global">Every agent, everywhere</option>
            {rooms.map((room) => (
              <option key={room.id} value={`room:${room.id}`}>
                Every agent in #{room.name}
              </option>
            ))}
            {agents.map((agent) => (
              <option key={agent.id} value={`agent:${agent.id}`}>
                Only @{agent.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="memory-tags">Tags (optional)</Label>
          <Input
            id="memory-tags"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder="e.g. coding, goni"
            autoComplete="off"
          />
        </div>
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving || !text.trim()}>
            {suggestion ? "Save and approve" : editing ? "Save" : "Add memory"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Paste or load memories from ChatGPT or Claude, review the split, then save. */
function ImportDialog({ open, onClose }: { open: boolean; onClose: (saved?: number) => void }) {
  const [text, setText] = useState("");
  const [items, setItems] = useState<ImportItem[] | null>(null);
  const [keep, setKeep] = useState<boolean[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setText("");
      setItems(null);
      setError(null);
    }
  }, [open]);

  async function split() {
    setBusy(true);
    try {
      const found = await commands.splitMemoryImport(text);
      if (found.length === 0) {
        setError("No memories found in that text.");
        return;
      }
      setItems(found);
      setKeep(found.map(() => true));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!items) return;
    setBusy(true);
    try {
      const saved = await commands.importMemories(items.filter((_, i) => keep[i]));
      await useMemory.getState().load();
      onClose(saved);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const chosen = keep.filter(Boolean).length;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Import memories"
      className="w-[min(560px,calc(100vw-32px))]"
      description={
        items
          ? "Untick anything you do not want every agent to know."
          : "Paste your memories from ChatGPT (Settings → Personalization → Manage memories) or Claude (Settings → Memory), or load a text, Markdown or JSON file."
      }
    >
      {items ? (
        <ul className="max-h-80 space-y-1 overflow-y-auto">
          {items.map((item, i) => (
            // split_import never returns the same text twice.
            <li key={item.text}>
              <label className="flex items-start gap-2 rounded-md p-1.5 text-[13px] hover:bg-hover">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={keep[i] ?? false}
                  onChange={(e) => setKeep((k) => k.with(i, e.target.checked))}
                />
                <span>
                  {item.text}
                  {item.tags.length > 0 && (
                    <span className="ml-1 text-[12px] text-muted-foreground">#{item.tags.join(" #")}</span>
                  )}
                </span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <div className="space-y-2">
          <Textarea
            aria-label="Memories to import"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="min-h-40"
            placeholder={"- Prefers short answers\n- Works on Goni, a Tauri app"}
          />
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] text-primary hover:underline">
            <Upload className="size-3.5" /> Load a file…
            <input
              type="file"
              accept=".txt,.md,.markdown,.json,text/plain,application/json"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (file.size > 2_000_000) {
                  setError("That file is too big; memories are usually a few kilobytes.");
                  return;
                }
                file.text().then(setText, () => setError("Could not read that file."));
              }}
            />
          </label>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-[13px] text-destructive">
          {error}
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        {items ? (
          <>
            <Button variant="secondary" onClick={() => setItems(null)}>
              Back
            </Button>
            <Button onClick={() => void save()} disabled={busy || chosen === 0}>
              Import {chosen} {chosen === 1 ? "memory" : "memories"}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => onClose()}>
              Cancel
            </Button>
            <Button onClick={() => void split()} disabled={busy || !text.trim()}>
              Next
            </Button>
          </>
        )}
      </div>
    </Dialog>
  );
}
