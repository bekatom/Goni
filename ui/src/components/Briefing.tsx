import {
  ArrowUpRight,
  Brain,
  CalendarClock,
  CircleAlert,
  CircleHelp,
  CircleStop,
  Gauge,
  Layers,
  MessagesSquare,
  Newspaper,
  ShieldQuestion,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { commands } from "@/bindings";
import { AgentAvatar } from "@/components/AgentAvatar";
import { MyAvatar } from "@/components/MyAvatar";
import { Page } from "@/components/Page";
import { windowLabel } from "@/components/Usage";
import { Button } from "@/components/ui/button";
import { formatAhead, formatDuration, formatTokens, formatUsd, formatUsdFine } from "@/lib/format";
import type {
  Account,
  AccountLimit,
  Agent,
  Briefing,
  BriefingItem,
  PermissionRequest,
  Room,
} from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { whenText, whereText } from "@/lib/where";
import { useActivity } from "@/state/activity";
import { useApp } from "@/state/app";
import { useArtifacts } from "@/state/artifacts";
import { type BriefingPeriod, briefingCounts, periodRange, useBriefing } from "@/state/briefing";
import { useMemory } from "@/state/memory";
import { useWorkspace } from "@/state/workspace";

/** A limit window at or above this share is worth a line in Problems. */
const LIMIT_WARNING = 80;

const PERIODS: { id: BriefingPeriod; label: string }[] = [
  { id: "unread", label: "Since last read" },
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "week", label: "Last 7 days" },
];

type Section =
  | "conversation"
  | "artifact"
  | "memory"
  | "job"
  | "failure"
  | "stopped"
  | "jobError"
  | "upcoming"
  | "question";

/** Opens where an item happened: its message, the artifact, Memory, or Schedule. */
function openItem(section: Section, item: BriefingItem) {
  const app = useApp.getState();
  if (section === "artifact" && item.targetId) {
    app.setView("artifacts");
    useArtifacts.getState().openArtifact(item.targetId);
  } else if (section === "memory") {
    app.setView("memory");
  } else if (section === "jobError" || section === "upcoming") {
    app.setView("schedule");
  } else if (item.roomId && item.messageId) {
    void app.openMessage(item.roomId, item.messageId, item.threadId ?? null);
  }
}

/** Limit windows at or near their limit that haven't started again yet. */
export function limitWarnings(limits: AccountLimit[], now = Date.now()): AccountLimit[] {
  return limits.filter(({ window: w }) => {
    if (w.resetsAt !== null && w.resetsAt <= now) return false;
    return w.status === "rejected" || (w.usedPercent ?? 0) >= LIMIT_WARNING;
  });
}

type Names = { agents: Agent[]; rooms: Room[]; accounts: Account[] };

function who(agentId: string | null, agents: Agent[]): string {
  if (!agentId) return "You";
  const agent = agents.find((a) => a.id === agentId);
  return agent ? `@${agent.name}` : "Deleted agent";
}

function where(item: BriefingItem, names: Names): string {
  if (!item.roomId) return "";
  const room = names.rooms.find((r) => r.id === item.roomId);
  return ` in ${whereText(room, item.threadId ?? null, names.agents)}`;
}

/** What a line says happened, after who did it. */
function lineFor(section: Section, item: BriefingItem): string {
  const n = item.count;
  switch (section) {
    case "conversation":
      return n === 1 ? "replied" : `replied ${n} times`;
    case "artifact":
      return `${item.detail ?? "changed"} "${item.text}"${n > 1 ? ` (${n} versions)` : ""}`;
    case "memory":
      return "saved a memory";
    case "job":
      return item.detail ? `did the job "${item.detail}"` : "did a scheduled job";
    case "failure":
      return "couldn't finish a reply";
    case "stopped":
      return "was stopped";
    case "jobError":
      return `couldn't start "${item.detail ?? "a job"}"`;
    case "upcoming":
      return `does "${item.text}"`;
    case "question":
      return "asked you";
  }
}

function Row({
  section,
  item,
  names,
  now,
}: {
  section: Section;
  item: BriefingItem;
  names: Names;
  now: number;
}) {
  const name = who(item.agentId, names.agents);
  const agent = item.agentId ? names.agents.find((a) => a.id === item.agentId) : undefined;
  const line = lineFor(section, item);
  // The artifact's title and the job's name are already in the line.
  const text = section === "artifact" || section === "upcoming" ? null : item.text;
  const time = section === "upcoming" ? formatAhead(item.at, now) : whenText(item.at, now);
  return (
    <li aria-label={`${name} ${line}`}>
      <button
        type="button"
        onClick={() => openItem(section, item)}
        className="flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-hover/60"
      >
        {item.agentId ? <AgentAvatar agent={agent} size="sm" className="mt-0.5" /> : <MyAvatar size="sm" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px]">
            <span className="font-semibold">{name}</span> {line}
            <span className="text-muted-foreground">{where(item, names)}</span>
          </span>
          {text && (
            <span
              className={cn(
                "block truncate text-[12px]",
                section === "question" ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {text}
            </span>
          )}
        </span>
        <time className="mt-0.5 shrink-0 text-[11px] text-muted-foreground">{time}</time>
      </button>
    </li>
  );
}

/** A plain line that opens somewhere: limits, permissions, suggestions, paused jobs. */
function LinkRow({
  label,
  detail,
  icon,
  onClick,
}: {
  label: string;
  detail?: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <li aria-label={label}>
      <button
        type="button"
        onClick={onClick}
        className="flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-hover/60"
      >
        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg]:size-3.5">
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px]">{label}</span>
          {detail && <span className="block truncate text-[12px] text-muted-foreground">{detail}</span>}
        </span>
      </button>
    </li>
  );
}

function Group({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-1 flex items-center gap-1.5 px-1 text-[12px] font-medium text-muted-foreground [&_svg]:size-3.5">
        {icon}
        {title}
      </h3>
      <ul aria-label={title} className="divide-y divide-border rounded-lg border border-border">
        {children}
      </ul>
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className="text-[14px] font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function rows(section: Section, items: BriefingItem[], names: Names, now: number) {
  return items.map((item) => <Row key={item.key} section={section} item={item} names={names} now={now} />);
}

/** The briefing's parts: Needs your decision, Problems, Done, Coming up, Usage. Empty ones are left out. */
export function BriefingBody({ briefing }: { briefing: Briefing }) {
  const agents = useWorkspace((s) => s.agents);
  const accounts = useWorkspace((s) => s.accounts);
  const rooms = useApp((s) => s.rooms);
  const permissions = useApp((s) => s.permissions);
  const suggestions = useMemory((s) => s.suggestions);
  const names: Names = { agents, rooms, accounts };
  const now = Date.now();
  const b = briefing;
  const warnings = limitWarnings(b.limits, now);
  const asks: PermissionRequest[] = Object.values(permissions);
  const app = useApp.getState();

  const decisions = b.questions.length + asks.length + (suggestions > 0 ? 1 : 0);
  const problems = b.failures.length + b.stopped.length + b.jobErrors.length + warnings.length;
  const done = b.conversations.length + b.artifacts.length + b.memories.length + b.jobsRan.length;
  const comingUp = b.upcoming.length + (b.pausedJobs > 0 ? 1 : 0);

  if (decisions + problems + done + comingUp === 0 && b.usage.replies === 0) {
    return (
      <p className="px-1 text-[13px] text-muted-foreground">
        Nothing happened in this period, and nothing needs you.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      {decisions > 0 && (
        <Part title="Needs your decision">
          {b.questions.length > 0 && (
            <Group title="Questions you haven't answered" icon={<CircleHelp />}>
              {rows("question", b.questions, names, now)}
            </Group>
          )}
          {(asks.length > 0 || suggestions > 0) && (
            <Group title="Waiting for you" icon={<ShieldQuestion />}>
              {asks.map((p) => {
                const run = useApp.getState().activeRuns.find((r) => r.messageId === p.messageId);
                return (
                  <LinkRow
                    key={p.id}
                    label={`${who(run?.agentId ?? null, agents)} wants to use a tool`}
                    detail={p.title}
                    icon={<ShieldQuestion />}
                    onClick={() => void app.openMessage(p.roomId, p.messageId, run?.threadId ?? null)}
                  />
                );
              })}
              {suggestions > 0 && (
                <LinkRow
                  label={
                    suggestions === 1
                      ? "1 memory suggestion to approve"
                      : `${suggestions} memory suggestions to approve`
                  }
                  icon={<Brain />}
                  onClick={() => app.setView("memory")}
                />
              )}
            </Group>
          )}
        </Part>
      )}
      {problems > 0 && (
        <Part title="Problems">
          {b.failures.length > 0 && (
            <Group title="Failed replies" icon={<CircleAlert />}>
              {rows("failure", b.failures, names, now)}
            </Group>
          )}
          {b.stopped.length > 0 && (
            <Group title="Stopped replies" icon={<CircleStop />}>
              {rows("stopped", b.stopped, names, now)}
            </Group>
          )}
          {b.jobErrors.length > 0 && (
            <Group title="Jobs that couldn't start" icon={<CalendarClock />}>
              {rows("jobError", b.jobErrors, names, now)}
            </Group>
          )}
          {warnings.length > 0 && (
            <Group title="Usage limits" icon={<Gauge />}>
              {warnings.map((l) => {
                const account = accounts.find((a) => a.id === l.accountId);
                const w = l.window;
                const used =
                  w.status === "rejected" && (w.usedPercent ?? 0) < 100
                    ? "at its limit"
                    : `${Math.round(w.usedPercent ?? 100)}% used`;
                return (
                  <LinkRow
                    key={`${l.accountId}:${w.window}`}
                    label={`${account?.label ?? "Removed account"}: ${windowLabel(w.window)} limit ${used}`}
                    detail={w.resetsAt !== null ? `Resets ${formatAhead(w.resetsAt, now)}` : undefined}
                    icon={<Gauge />}
                    onClick={() => app.setView("accounts")}
                  />
                );
              })}
            </Group>
          )}
        </Part>
      )}
      {done > 0 && (
        <Part title="Done">
          {b.conversations.length > 0 && (
            <Group title="Conversations" icon={<MessagesSquare />}>
              {rows("conversation", b.conversations, names, now)}
            </Group>
          )}
          {b.jobsRan.length > 0 && (
            <Group title="Scheduled jobs" icon={<CalendarClock />}>
              {rows("job", b.jobsRan, names, now)}
            </Group>
          )}
          {b.artifacts.length > 0 && (
            <Group title="Artifacts" icon={<Layers />}>
              {rows("artifact", b.artifacts, names, now)}
            </Group>
          )}
          {b.memories.length > 0 && (
            <Group title="Memories saved" icon={<Brain />}>
              {rows("memory", b.memories, names, now)}
            </Group>
          )}
        </Part>
      )}
      {comingUp > 0 && (
        <Part title="Coming up">
          <Group title="Scheduled jobs in the next 24 hours" icon={<CalendarClock />}>
            {rows("upcoming", b.upcoming, names, now)}
            {b.pausedJobs > 0 && (
              <LinkRow
                label={b.pausedJobs === 1 ? "1 paused job" : `${b.pausedJobs} paused jobs`}
                icon={<CalendarClock />}
                onClick={() => app.setView("schedule")}
              />
            )}
          </Group>
        </Part>
      )}
      {b.usage.replies > 0 && (
        <Part title="Usage">
          <p className="px-1 text-[13px] text-muted-foreground">
            {b.usage.replies === 1 ? "1 reply" : `${b.usage.replies} replies`} ·{" "}
            {formatTokens(b.usage.tokens.total)} tokens · {formatDuration(b.usage.durationMs)} running
            {b.usage.costUsd !== null && ` · ${formatUsd(b.usage.costUsd)} API-equivalent`}
            {b.usage.chargeUsd !== null && ` · ${formatUsdFine(b.usage.chargeUsd)} est. charge`}
          </p>
        </Part>
      )}
    </div>
  );
}

/** The summary line of a briefing: "23 replies in 5 conversations · 3 artifacts · …". */
export function briefingSummary(b: Briefing): string {
  const c = briefingCounts(b);
  const parts = [
    c.replies > 0 &&
      `${c.replies === 1 ? "1 reply" : `${c.replies} replies`} in ${c.conversations === 1 ? "1 conversation" : `${c.conversations} conversations`}`,
    c.jobs > 0 && (c.jobs === 1 ? "1 job ran" : `${c.jobs} jobs ran`),
    c.artifacts > 0 && (c.artifacts === 1 ? "1 artifact" : `${c.artifacts} artifacts`),
    c.memories > 0 && (c.memories === 1 ? "1 memory saved" : `${c.memories} memories saved`),
  ].filter(Boolean);
  return parts.join(" · ");
}

function sinceText(readAt: number | null, now = Date.now()): string {
  return readAt === null ? "In the last 24 hours" : `Since ${whenText(readAt, now)}`;
}

/** The whole briefing for a period, with Mark as read. */
export function BriefingPage() {
  const readAt = useBriefing((s) => s.readAt);
  const readLoaded = useBriefing((s) => s.readLoaded);
  const version = useActivity((s) => s.version);
  const [period, setPeriod] = useState<BriefingPeriod>("unread");
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!readLoaded) void useBriefing.getState().loadReadAt();
  }, [readLoaded]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` only triggers a reload.
  useEffect(() => {
    if (!readLoaded) return;
    let current = true;
    const [since, until] = periodRange(period, readAt);
    commands.briefing(since, until).then(
      (b) => {
        if (!current) return;
        setBriefing(b);
        setError(null);
      },
      (e) => current && setError(errorMessage(e)),
    );
    return () => {
      current = false;
    };
  }, [period, readAt, readLoaded, version]);

  const heading =
    period === "unread" ? sinceText(readAt) : (PERIODS.find((p) => p.id === period)?.label ?? "");

  return (
    <Page
      title="Briefing"
      actions={
        briefing && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void useBriefing.getState().markRead(briefing.until)}
          >
            Mark as read
          </Button>
        )
      }
    >
      <div className="max-w-3xl px-5 py-5">
        <fieldset aria-label="Period" className="mb-4 flex w-fit rounded-md bg-muted p-0.5">
          {PERIODS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={period === p.id}
              onClick={() => setPeriod(p.id)}
              className={cn(
                "rounded px-2.5 py-0.5 text-[12px]",
                period === p.id
                  ? "bg-background font-medium shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {p.label}
            </button>
          ))}
        </fieldset>
        {error && (
          <p role="alert" className="mb-2 text-[12px] text-destructive">
            {error}
          </p>
        )}
        {!briefing ? (
          <p className="text-[13px] text-muted-foreground">Loading…</p>
        ) : (
          <>
            <p className="mb-4 text-[13px] text-muted-foreground">
              {heading}
              {briefingSummary(briefing) && `: ${briefingSummary(briefing)}`}
            </p>
            <BriefingBody briefing={briefing} />
          </>
        )}
      </div>
    </Page>
  );
}

/** Mission Control's card: what's new since I last read, what needs me, and the way to the page. */
export function BriefingCard() {
  const unread = useBriefing((s) => s.unread);
  const readAt = useBriefing((s) => s.readAt);
  const version = useActivity((s) => s.version);
  const suggestions = useMemory((s) => s.suggestions);
  const permissions = useApp((s) => Object.keys(s.permissions).length);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` only triggers a reload.
  useEffect(() => {
    void useBriefing.getState().loadUnread();
  }, [version]);

  if (!unread) return <p className="px-1 py-3 text-[13px] text-muted-foreground">Loading…</p>;
  const c = briefingCounts(unread);
  const problems = c.problems + limitWarnings(unread.limits).length;
  const decisions = c.questions + permissions + (suggestions > 0 ? 1 : 0);
  const summary = briefingSummary(unread);
  const attention = [
    decisions > 0 && (decisions === 1 ? "1 decision for you" : `${decisions} decisions for you`),
    problems > 0 && (problems === 1 ? "1 problem" : `${problems} problems`),
  ].filter(Boolean);

  return (
    <div className="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5">
      <Newspaper className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1 text-[13px]">
        <p>
          <span className="font-medium">{sinceText(readAt)}</span>
          {summary ? `: ${summary}` : ": nothing new"}
        </p>
        {attention.length > 0 && (
          <p className="text-[12px] text-amber-700 dark:text-amber-400">{attention.join(" · ")}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button size="sm" variant="ghost" onClick={() => void useBriefing.getState().markRead(unread.until)}>
          Mark as read
        </Button>
        <Button size="sm" variant="secondary" onClick={() => useApp.getState().setView("briefing")}>
          Open briefing <ArrowUpRight />
        </Button>
      </div>
    </div>
  );
}
