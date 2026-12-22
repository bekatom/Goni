import {
  Brain,
  Files,
  Hash,
  History,
  Layers,
  MessageCircle,
  MessageSquare,
  Moon,
  Newspaper,
  Plug,
  Plus,
  Radar,
  Search,
  Settings,
  Square,
  UserRound,
} from "lucide-react";
import { Dialog as RadixDialog } from "radix-ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { commands } from "@/bindings";
import { AgentAvatar } from "@/components/AgentAvatar";
import { formatDay, formatTime } from "@/lib/format";
import type { SearchHit } from "@/lib/types";
import { cn, errorMessage, isMac } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useTheme } from "@/state/theme";
import { useWorkspace } from "@/state/workspace";

/** Marks around matched words in search excerpts (see `SEARCH_MARK_START` in goni-core). */
const MARK_START = "";
const MARK_END = "";
const SEARCH_DELAY_MS = 150;
const MAX_HITS = 20;

type Item = {
  id: string;
  group: "Actions" | "Rooms" | "Agents" | "Messages";
  label: ReactNode;
  /** Text the filter matches against. */
  text: string;
  hint?: string;
  icon: ReactNode;
  run: () => void;
  /** A room's or agent's name, which "#…" and "@…" match against. */
  name?: string;
};

/** What a query looks for: "@vault" only agents whose name has "vault", "#ops" only rooms whose
 * name has "ops"; anything else everything. */
export function paletteScope(query: string): { only: "Agents" | "Rooms" | null; term: string } {
  const text = query.trim();
  const only = text.startsWith("@") ? "Agents" : text.startsWith("#") ? "Rooms" : null;
  return { only, term: (only ? text.slice(1) : text).trim().toLowerCase() };
}

/** An excerpt with its matched words highlighted. */
export function Snippet({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let rest = text;
  let key = 0;
  while (rest.length > 0) {
    const start = rest.indexOf(MARK_START);
    if (start === -1) {
      parts.push(rest);
      break;
    }
    const end = rest.indexOf(MARK_END, start);
    if (start > 0) parts.push(rest.slice(0, start));
    const stop = end === -1 ? rest.length : end;
    parts.push(
      <mark key={key++} className="rounded-sm bg-primary/20 px-px text-foreground">
        {rest.slice(start + 1, stop)}
      </mark>,
    );
    rest = end === -1 ? "" : rest.slice(end + 1);
  }
  return <>{parts}</>;
}

/** ⌘K: jump to a room or agent, search every message, or run an action. */
export function CommandPalette({ onNewRoom }: { onNewRoom: () => void }) {
  const open = useApp((s) => s.paletteOpen);
  const setOpen = useApp((s) => s.setPaletteOpen);
  const rooms = useApp((s) => s.rooms);
  const selectedRoomId = useApp((s) => s.selectedRoomId);
  const agents = useWorkspace((s) => s.agents);
  const resolved = useTheme((s) => s.resolved);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const mod = isMac ? "⌘" : "Ctrl+";

  useEffect(() => {
    if (!open) {
      setQuery("");
      setHits([]);
      setSearchError(null);
    }
  }, [open]);

  // Full-text search across rooms, a moment after typing stops.
  useEffect(() => {
    const text = query.trim();
    if (!open || text.length < 2 || paletteScope(query).only) {
      setHits([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const found = await commands.searchMessages(text);
        if (current) {
          setHits(found.slice(0, MAX_HITS));
          setSearchError(null);
        }
      } catch (error) {
        if (current) setSearchError(errorMessage(error));
      } finally {
        if (current) setSearching(false);
      }
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, open]);

  const items = useMemo(() => {
    const close = (run: () => void) => () => {
      setOpen(false);
      run();
    };
    const app = useApp.getState();
    const agentNames = new Map(agents.map((a) => [a.id, a.name]));
    const actions: Item[] = [
      {
        id: "new-room",
        group: "Actions",
        label: "New room",
        text: "new room create",
        hint: `${mod}N`,
        icon: <Plus />,
        run: close(onNewRoom),
      },
      {
        id: "new-agent",
        group: "Actions",
        label: "New agent",
        text: "new agent create",
        icon: <Plus />,
        run: close(() => app.requestAgents({ kind: "new" })),
      },
      {
        id: "mission",
        group: "Actions",
        label: "Open Mission Control",
        text: "mission control dashboard running working failed permissions needs",
        hint: `${mod}⇧M`,
        icon: <Radar />,
        run: close(() => app.setView("mission")),
      },
      {
        id: "briefing",
        group: "Actions",
        label: "Open briefing",
        text: "briefing daily summary digest report morning what happened",
        icon: <Newspaper />,
        run: close(() => app.setView("briefing")),
      },
      {
        id: "activity",
        group: "Actions",
        label: "Open activity",
        text: "activity recent history happened log feed",
        icon: <History />,
        run: close(() => app.setView("activity")),
      },
      {
        id: "files",
        group: "Actions",
        label: "Open files",
        text: "files attachments sent uploads documents images",
        icon: <Files />,
        run: close(() => app.setView("files")),
      },
      {
        id: "artifacts",
        group: "Actions",
        label: "Open artifacts",
        text: "artifacts documents code websites diagrams generated",
        icon: <Layers />,
        run: close(() => app.setView("artifacts")),
      },
      {
        id: "memory",
        group: "Actions",
        label: "Open memory",
        text: "memory remember",
        icon: <Brain />,
        run: close(() => app.setView("memory")),
      },
      {
        id: "connectors",
        group: "Actions",
        label: "Open connectors",
        text: "connectors apps obsidian slack connect",
        icon: <Plug />,
        run: close(() => app.setView("connectors")),
      },
      {
        id: "accounts",
        group: "Actions",
        label: "Open accounts",
        text: "accounts sign in claude chatgpt",
        icon: <UserRound />,
        run: close(() => app.setView("accounts")),
      },
      {
        id: "settings",
        group: "Actions",
        label: "Open settings",
        text: "settings preferences",
        hint: `${mod},`,
        icon: <Settings />,
        run: close(() => app.setView("settings")),
      },
      {
        id: "theme",
        group: "Actions",
        label: resolved === "dark" ? "Switch to light theme" : "Switch to dark theme",
        text: "theme dark light mode",
        hint: `${mod}⇧L`,
        icon: <Moon />,
        run: close(() => useTheme.getState().toggle()),
      },
    ];
    if (selectedRoomId) {
      actions.push({
        id: "stop",
        group: "Actions",
        label: "Stop all agents in this room",
        text: "stop cancel agents",
        hint: `${mod}.`,
        icon: <Square />,
        run: close(() => void app.stopRoom(selectedRoomId)),
      });
    }
    const roomItems: Item[] = rooms
      .filter((room) => room.dmAgentId === null)
      .map((room) => ({
        id: `room:${room.id}`,
        group: "Rooms",
        label: room.archivedAt === null ? room.name : `${room.name} (archived)`,
        text: `${room.name} ${room.topic}${room.archivedAt === null ? "" : " archived"}`,
        icon: <Hash />,
        run: close(() => app.selectRoom(room.id)),
        name: room.name,
      }));
    const agentItems: Item[] = agents.flatMap((agent): Item[] => [
      {
        id: `dm:${agent.id}`,
        group: "Agents",
        label: `Message @${agent.name}`,
        text: `${agent.name} message dm direct private`,
        icon: <MessageCircle />,
        run: close(() => void app.openDm(agent.id)),
        name: agent.name,
      },
      {
        id: `agent:${agent.id}`,
        group: "Agents",
        label: `Edit @${agent.name}`,
        text: `${agent.name} edit settings ${agent.instructions}`,
        icon: <AgentAvatar agent={agent} size="xs" />,
        run: close(() => app.requestAgents({ kind: "edit", agentId: agent.id })),
        name: agent.name,
      },
    ]);
    const scope = paletteScope(query);
    if (scope.only) {
      const named = (item: Item) => (item.name ?? "").toLowerCase().includes(scope.term);
      return (scope.only === "Agents" ? agentItems : roomItems).filter(named);
    }
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (item: Item) => words.every((w) => item.text.toLowerCase().includes(w));
    const hitItems: Item[] = hits.map((hit) => {
      const m = hit.message;
      const who = m.author.kind === "me" ? "You" : `@${agentNames.get(m.author.id) ?? "agent"}`;
      const room = rooms.find((r) => r.id === m.roomId);
      const place = room?.dmAgentId
        ? `@${agentNames.get(room.dmAgentId) ?? room.name}`
        : `#${room?.name ?? "room"}`;
      return {
        id: `message:${m.id}`,
        group: "Messages",
        label: (
          <span className="flex min-w-0 flex-col">
            <span className="truncate">
              <Snippet text={hit.snippet} />
            </span>
            <span className="text-[11px] text-muted-foreground">
              {place}
              {m.threadId ? " thread" : ""} · {who} · {formatDay(m.createdAt)} {formatTime(m.createdAt)}
            </span>
          </span>
        ),
        text: "",
        icon: <MessageSquare />,
        run: close(() => void app.openMessage(m.roomId, m.id, m.threadId)),
      };
    });
    if (words.length === 0) return [...actions, ...roomItems, ...agentItems];
    return [
      ...actions.filter(matches),
      ...roomItems.filter(matches),
      ...agentItems.filter(matches),
      ...hitItems,
    ];
  }, [query, hits, rooms, agents, selectedRoomId, resolved, mod, onNewRoom, setOpen]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list starts at its first item.
  useEffect(() => setActive(0), [query, hits]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => Math.min(i + 1, items.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      items[active]?.run();
    }
  }

  const empty = items.length === 0 && !searching;
  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-overlay data-[state=open]:animate-[fade-in_150ms_ease-out]" />
        <RadixDialog.Content
          className="fixed left-1/2 top-[14%] z-50 flex max-h-[min(520px,72vh)] w-[min(600px,calc(100vw-32px))] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-border bg-background shadow-panel outline-none data-[state=open]:animate-[pop-in_150ms_ease-out]"
          aria-label="Command palette"
        >
          <RadixDialog.Title className="sr-only">Search and commands</RadixDialog.Title>
          <RadixDialog.Description className="sr-only">
            Jump to a room or agent, search messages, or run a command.
          </RadixDialog.Description>
          <div className="flex items-center gap-2 border-b border-border px-3">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input
              role="combobox"
              aria-expanded
              aria-controls="palette-list"
              aria-activedescendant={items[active] ? `palette-${items[active].id}` : undefined}
              aria-label="Search messages, rooms, agents and commands"
              className="h-11 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground/70"
              placeholder="Search everything, or @ for agents and # for rooms…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
            />
            {searching && <span className="text-[11px] text-muted-foreground">Searching…</span>}
          </div>
          <div
            ref={listRef}
            id="palette-list"
            role="listbox"
            aria-label="Results"
            className="overflow-y-auto p-1.5"
          >
            {items.map((item, index) => {
              const first = index === 0 || items[index - 1]?.group !== item.group;
              return (
                <div key={item.id}>
                  {first && (
                    <div className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">
                      {item.group}
                    </div>
                  )}
                  <div
                    id={`palette-${item.id}`}
                    role="option"
                    aria-selected={index === active}
                    data-index={index}
                    tabIndex={-1}
                    onMouseMove={() => setActive(index)}
                    onClick={item.run}
                    onKeyDown={() => {}}
                    className={cn(
                      "flex cursor-default items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
                      index === active && "bg-hover",
                    )}
                  >
                    {item.icon}
                    <span className="min-w-0 flex-1">{item.label}</span>
                    {item.hint && <kbd className="text-[11px] text-muted-foreground">{item.hint}</kbd>}
                  </div>
                </div>
              );
            })}
            {searchError && <p className="px-2 py-3 text-[13px] text-destructive">{searchError}</p>}
            {empty && !searchError && (
              <p className="px-2 py-6 text-center text-[13px] text-muted-foreground">
                {paletteScope(query).only === "Agents"
                  ? `No agent matches “${query.trim()}”.`
                  : paletteScope(query).only === "Rooms"
                    ? `No room matches “${query.trim()}”.`
                    : `Nothing matches “${query.trim()}”.`}
              </p>
            )}
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
