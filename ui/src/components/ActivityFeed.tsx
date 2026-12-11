import {
  ArrowRightLeft,
  Brain,
  CalendarClock,
  CircleAlert,
  CircleStop,
  History,
  Layers,
  MessageSquare,
  Reply,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { commands } from "@/bindings";
import { AgentAvatar } from "@/components/AgentAvatar";
import { MyAvatar } from "@/components/MyAvatar";
import { EmptyState, Page } from "@/components/Page";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import type { ActivityItem, ActivityKind, Agent, Room } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { whenText, whereText } from "@/lib/where";
import { useActivity } from "@/state/activity";
import { useApp } from "@/state/app";
import { useArtifacts } from "@/state/artifacts";
import { useWorkspace } from "@/state/workspace";

/** Entries the Activity page loads at a time. */
export const ACTIVITY_PAGE = 50;

const KIND_ICONS: Record<ActivityKind, ReactNode> = {
  reply: <Reply />,
  job: <CalendarClock />,
  failed: <CircleAlert className="text-destructive" />,
  stopped: <CircleStop />,
  handoff: <ArrowRightLeft />,
  message: <MessageSquare />,
  artifact: <Layers />,
  memory: <Brain />,
};

/** The kind filter's choices, in the order offered. */
export const KIND_LABELS: Record<ActivityKind, string> = {
  reply: "Replies",
  failed: "Failed replies",
  stopped: "Stopped replies",
  handoff: "Hand-offs",
  job: "Scheduled job replies",
  message: "My messages",
  artifact: "Artifacts",
  memory: "Memories",
};

/** What an entry says happened, after who did it: "replied", "created "Launch plan"", … */
export function activityVerb(item: ActivityItem): string {
  switch (item.kind) {
    case "reply":
      return "replied";
    case "job":
      return item.detail ? `did the job "${item.detail}"` : "did a scheduled job";
    case "failed":
      return "couldn't finish a reply";
    case "stopped":
      return "was stopped";
    case "handoff":
      return "handed work on";
    case "message":
      return "wrote";
    case "artifact":
      return `${item.detail ?? "changed"} "${item.summary}"`;
    case "memory":
      return item.detail === "approved"
        ? "saved a memory"
        : item.detail === "rejected"
          ? "suggested a memory (rejected)"
          : "suggested a memory";
  }
}

/** Opens where an entry happened: its message (in its thread), the artifact, or Memory. */
function openActivity(item: ActivityItem) {
  const app = useApp.getState();
  if (item.kind === "artifact" && item.targetId) {
    // The key ends in the version: "a:<artifact id>:<version>".
    const version = Number(item.key.split(":").at(-1)) || null;
    app.setView("artifacts");
    useArtifacts.getState().openArtifact(item.targetId, version);
    return;
  }
  if (item.kind === "memory") {
    app.setView("memory");
    return;
  }
  if (item.roomId && item.messageId) void app.openMessage(item.roomId, item.messageId, item.threadId ?? null);
}

export function ActivityRow({ item, agents, rooms }: { item: ActivityItem; agents: Agent[]; rooms: Room[] }) {
  const agent = item.agentId ? agents.find((a) => a.id === item.agentId) : undefined;
  const who = item.agentId ? (agent ? `@${agent.name}` : "Deleted agent") : "You";
  const room = rooms.find((r) => r.id === item.roomId);
  const where = item.roomId ? ` in ${whereText(room, item.threadId ?? null, agents)}` : "";
  // An artifact's title is already in its line; memories and messages show their text below.
  const excerpt = item.kind === "artifact" ? null : item.summary.replace(/\s+/g, " ").trim();
  const files = item.kind === "message" && item.detail ? ` · ${item.detail}` : "";
  const canOpen =
    item.kind === "artifact" || item.kind === "memory" || (!!item.roomId && !!item.messageId && !!room);

  return (
    <li aria-label={`${who} ${activityVerb(item)}`}>
      <button
        type="button"
        disabled={!canOpen}
        onClick={() => openActivity(item)}
        className="flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-hover/60 disabled:cursor-default disabled:hover:bg-transparent"
      >
        {item.agentId ? <AgentAvatar agent={agent} size="sm" className="mt-0.5" /> : <MyAvatar size="sm" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px]">
            <span className="font-semibold">{who}</span> {activityVerb(item)}
            <span className="text-muted-foreground">
              {where}
              {files}
            </span>
          </span>
          {excerpt && <span className="block truncate text-[12px] text-muted-foreground">{excerpt}</span>}
        </span>
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground [&_svg]:size-3.5">
          {KIND_ICONS[item.kind]}
          <time>{whenText(item.at)}</time>
        </span>
      </button>
    </li>
  );
}

export function ActivityList({ items, label }: { items: ActivityItem[]; label: string }) {
  const agents = useWorkspace((s) => s.agents);
  const rooms = useApp((s) => s.rooms);
  return (
    <ul aria-label={label} className="divide-y divide-border rounded-lg border border-border">
      {items.map((item) => (
        <ActivityRow key={item.key} item={item} agents={agents} rooms={rooms} />
      ))}
    </ul>
  );
}

type Filters = { roomId: string; agentId: string; kind: ActivityKind | "all" };
const ALL: Filters = { roomId: "all", agentId: "all", kind: "all" };

/** Everything that happened, newest first, filtered by room, agent and kind, 50 at a time. */
export function ActivityPage() {
  const agents = useWorkspace((s) => s.agents);
  const rooms = useApp((s) => s.rooms);
  const version = useActivity((s) => s.version);
  const [filters, setFilters] = useState<Filters>(ALL);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback(
    (before: string | null, limit: number) =>
      commands.listActivity({
        roomId: filters.roomId === "all" ? null : filters.roomId,
        agentId: filters.agentId === "all" ? null : filters.agentId,
        kinds: filters.kind === "all" ? [] : [filters.kind],
        before,
        limit,
      }),
    [filters],
  );

  // The first page, again whenever the filters change or something new happens. It keeps as
  // many entries as were shown, so Load more's pages don't vanish when a reply lands.
  const [shown, setShown] = useState(ACTIVITY_PAGE);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` only triggers a reload.
  useEffect(() => {
    let current = true;
    setLoading(true);
    fetchPage(null, Math.min(shown, 200)).then(
      (page) => {
        if (!current) return;
        setItems(page);
        setHasMore(page.length >= Math.min(shown, 200));
        setError(null);
        setLoading(false);
      },
      (e) => {
        if (!current) return;
        setError(errorMessage(e));
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [fetchPage, version]);

  async function loadMore() {
    const last = items.at(-1);
    if (!last) return;
    setLoading(true);
    try {
      const page = await fetchPage(`${last.at}|${last.key}`, ACTIVITY_PAGE);
      setItems((list) => [...list, ...page]);
      setShown((n) => n + page.length);
      setHasMore(page.length >= ACTIVITY_PAGE);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  const set = (next: Partial<Filters>) => {
    setShown(ACTIVITY_PAGE);
    setFilters((f) => ({ ...f, ...next }));
  };
  const filtered = filters.roomId !== "all" || filters.agentId !== "all" || filters.kind !== "all";
  const roomName = (r: Room) => whereText(r, null, agents);

  return (
    <Page title="Activity">
      <div className="max-w-3xl px-5 py-5">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Select
            aria-label="Room"
            className="w-44"
            value={filters.roomId}
            onChange={(e) => set({ roomId: e.target.value })}
          >
            <option value="all">Every room</option>
            {[...rooms]
              .sort((a, b) => roomName(a).localeCompare(roomName(b)))
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {roomName(r)}
                </option>
              ))}
          </Select>
          <Select
            aria-label="Agent"
            className="w-40"
            value={filters.agentId}
            onChange={(e) => set({ agentId: e.target.value })}
          >
            <option value="all">Everyone</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                @{a.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Kind"
            className="w-48"
            value={filters.kind}
            onChange={(e) => set({ kind: e.target.value as Filters["kind"] })}
          >
            <option value="all">Everything</option>
            {(Object.keys(KIND_LABELS) as ActivityKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </Select>
          {filtered && (
            <Button size="sm" variant="ghost" onClick={() => set(ALL)}>
              Clear filters
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="mb-2 text-[12px] text-destructive">
            {error}
          </p>
        )}
        {items.length > 0 ? (
          <>
            <ActivityList items={items} label="Activity" />
            {hasMore && (
              <div className="mt-3 flex justify-center">
                <Button size="sm" variant="secondary" disabled={loading} onClick={() => void loadMore()}>
                  Load more
                </Button>
              </div>
            )}
          </>
        ) : loading ? (
          <p className="px-1 text-[13px] text-muted-foreground">Loading…</p>
        ) : (
          <EmptyState icon={<History />} title={filtered ? "Nothing matches" : "Nothing has happened yet"}>
            {filtered
              ? "Try another room, agent or kind."
              : "Replies, hand-offs, artifacts and memories show up here as they happen."}
          </EmptyState>
        )}
      </div>
    </Page>
  );
}

/** The newest entries, for Mission Control's Recent activity panel. */
export function RecentActivity() {
  const recent = useActivity((s) => s.recent);
  const loaded = useActivity((s) => s.recentLoaded);
  if (recent.length > 0) return <ActivityList items={recent} label="Recent activity" />;
  if (!loaded) return <p className="px-1 py-3 text-[13px] text-muted-foreground">Loading…</p>;
  return (
    <p className="rounded-lg border border-dashed border-border px-3 py-3 text-[13px] text-muted-foreground">
      Nothing has happened yet.
    </p>
  );
}
