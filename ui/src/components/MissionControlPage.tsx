import {
  ArrowUpRight,
  Brain,
  CalendarClock,
  ChevronRight,
  CircleCheck,
  Gauge,
  MessageSquare,
  Pencil,
  Search,
  Square,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { create } from "zustand";
import { statusView } from "@/components/AccountsPage";
import { RecentActivity } from "@/components/ActivityFeed";
import { AgentAvatar } from "@/components/AgentAvatar";
import { BriefingCard } from "@/components/Briefing";
import { ErrorCard, PermissionCard } from "@/components/MessageParts";
import { Page } from "@/components/Page";
import { describeRun } from "@/components/SchedulePage";
import { type DotTone, StatusDot } from "@/components/StatusDot";
import { LimitBars, UsagePanel } from "@/components/Usage";
import { Button } from "@/components/ui/button";
import { formatElapsed, usageLimitText } from "@/lib/format";
import type { ActiveRun, Agent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { whenText as when, whereText } from "@/lib/where";
import { agentStatus, useApp } from "@/state/app";
import { useMission } from "@/state/mission";
import { useNeedsYou } from "@/state/needsYou";
import { useSchedules } from "@/state/schedules";
import { providerName, useWorkspace } from "@/state/workspace";

/** How often "running for" times move on. */
const TICK_MS = 15_000;

/** Everything agents are doing, in every room, and what is waiting on me. */
export function MissionControlPage() {
  const loadFailures = useMission((s) => s.loadFailures);
  const loadActivity = useMission((s) => s.loadActivity);
  useEffect(() => {
    void loadFailures();
    void loadActivity();
  }, [loadFailures, loadActivity]);

  return (
    <Page title="Mission Control">
      <div className="max-w-3xl space-y-8 px-5 py-6">
        <Section title="Briefing" count={0}>
          <BriefingCard />
        </Section>
        <NeedsYou />
        <LiveNow />
        <Section
          title="Recent activity"
          count={0}
          actions={
            <Button size="sm" variant="ghost" onClick={() => useApp.getState().setView("activity")}>
              See all <ArrowUpRight />
            </Button>
          }
        >
          <RecentActivity />
        </Section>
        <AgentsPanel />
        <Section title="Usage" count={0}>
          <UsagePanel />
        </Section>
        <div className="grid gap-8 md:grid-cols-2">
          <ComingUp />
          <AccountsPanel />
        </div>
      </div>
    </Page>
  );
}

const HIDDEN_KEY = "goni.missionHidden";

function loadHidden(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Mission Control sections I've hidden, by title; remembered on this Mac. */
export const useMissionLayout = create<{
  hidden: string[];
  toggle: (title: string) => void;
  reload: () => void;
}>()((set, get) => ({
  hidden: loadHidden(),
  toggle(title) {
    const current = get().hidden;
    const hidden = current.includes(title) ? current.filter((t) => t !== title) : [...current, title];
    set({ hidden });
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden));
    } catch {
      // Not remembered after a restart; it still applies now.
    }
  },
  reload() {
    set({ hidden: loadHidden() });
  },
}));

/** A section whose heading shows or hides it; `actions` show only while it's open. */
function Section({
  title,
  count,
  actions,
  children,
}: {
  title: string;
  count: number;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const open = useMissionLayout((s) => !s.hidden.includes(title));
  const id = `mission-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <section aria-label={title}>
      <div className={cn("flex h-7 items-center gap-2", open && "mb-2")}>
        <h2 className="text-[13px] font-semibold">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => useMissionLayout.getState().toggle(title)}
            className="-ml-1 flex items-center gap-1 rounded px-1 py-0.5 hover:bg-hover"
          >
            <ChevronRight
              aria-hidden
              className={cn("size-3.5 text-muted-foreground transition-transform", open && "rotate-90")}
            />
            {title}
          </button>
        </h2>
        {count > 0 && (
          <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums">
            {count}
          </span>
        )}
        {open && actions && <div className="ml-auto flex items-center gap-1">{actions}</div>}
      </div>
      <div id={id} hidden={!open}>
        {open && children}
      </div>
    </section>
  );
}

/** One thing waiting on me: who and where, then the card that settles it. */
function NeedItem({
  label,
  agent,
  heading,
  open,
  children,
}: {
  label: string;
  agent?: Agent;
  heading: ReactNode;
  open?: { text: string; run: () => void };
  children?: ReactNode;
}) {
  return (
    <li aria-label={label} className="rounded-lg border border-border bg-background px-3 py-2.5">
      <div className="flex items-center gap-2 text-[13px]">
        {agent && <AgentAvatar agent={agent} size="sm" />}
        <div className="min-w-0 flex-1 truncate">{heading}</div>
        {open && (
          <Button size="sm" variant="ghost" onClick={open.run}>
            {open.text} <ArrowUpRight />
          </Button>
        )}
      </div>
      {children}
    </li>
  );
}

function NeedsYou() {
  const { permissions, failures, limits, jobs, suggestions, count, loaded } = useNeedsYou();
  const activeRuns = useApp((s) => s.activeRuns);
  const rooms = useApp((s) => s.rooms);
  const { openMessage, setView, requestAgents } = useApp.getState();
  const dismiss = useMission((s) => s.dismiss);
  const missionError = useMission((s) => s.error);
  const agents = useWorkspace((s) => s.agents);

  const agentOf = (id: string | undefined) => agents.find((a) => a.id === id);
  const roomOf = (id: string | null) => rooms.find((r) => r.id === id);

  return (
    <Section title="Needs you" count={count}>
      {count === 0 && !loaded ? (
        <p className="px-1 py-3 text-[13px] text-muted-foreground">Checking…</p>
      ) : count === 0 ? (
        <p className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-[13px] text-muted-foreground">
          <CircleCheck className="size-4 text-emerald-600" />
          Nothing needs you.
        </p>
      ) : (
        <ul className="space-y-2">
          {permissions.map((request) => {
            const run = activeRuns.find((r) => r.messageId === request.messageId);
            // A change in a connected app can still wait after the reply that asked for it.
            const agent = agentOf(run?.agentId ?? request.agentId ?? undefined);
            const threadId = (run ?? request).threadId ?? null;
            const where = whereText(roomOf(request.roomId), threadId, agents);
            return (
              <NeedItem
                key={request.id}
                label={`@${agent?.name ?? "agent"} asks for permission`}
                agent={agent}
                heading={
                  <>
                    <span className="font-semibold">@{agent?.name ?? "agent"}</span>
                    <span className="text-muted-foreground"> asks for permission in {where}</span>
                  </>
                }
                open={{
                  text: "Open",
                  run: () => void openMessage(request.roomId, request.messageId, threadId),
                }}
              >
                <div className="mt-2">
                  <PermissionCard request={request} />
                </div>
              </NeedItem>
            );
          })}
          {failures.map((message) => {
            const agent = agentOf(message.author.kind === "agent" ? message.author.id : undefined);
            const where = whereText(roomOf(message.roomId), message.threadId, agents);
            return (
              <NeedItem
                key={message.id}
                label={`@${agent?.name ?? "agent"}'s reply failed`}
                agent={agent}
                heading={
                  <>
                    <span className="font-semibold">@{agent?.name ?? "Deleted agent"}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      in {where} · {when(message.createdAt)}
                    </span>
                  </>
                }
                open={{
                  text: "Open",
                  run: () => void openMessage(message.roomId, message.id, message.threadId),
                }}
              >
                <ErrorCard message={message} onDismiss={() => void dismiss(message.id)} />
              </NeedItem>
            );
          })}
          {limits.map(({ account, status, stuck }) => (
            <NeedItem
              key={account.id}
              label={`${account.label} is at its usage limit`}
              heading={
                <>
                  <span className="font-semibold">{account.label}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {usageLimitText(status?.limitedUntil ?? null).replace("At its", "at its")}
                  </span>
                </>
              }
              open={{ text: "Open Accounts", run: () => setView("accounts") }}
            >
              <p className="mt-1 text-[12px] text-muted-foreground">
                {stuck.map((a) => `@${a.name}`).join(", ")} {stuck.length === 1 ? "has" : "have"} no fallback
                account and can't answer until then.
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {stuck.map((agent) => (
                  <Button
                    key={agent.id}
                    size="sm"
                    variant="secondary"
                    onClick={() => requestAgents({ kind: "edit", agentId: agent.id })}
                  >
                    Choose a fallback for @{agent.name}
                  </Button>
                ))}
              </div>
            </NeedItem>
          ))}
          {jobs.map((job) => {
            const agent = agentOf(job.agentId);
            return (
              <NeedItem
                key={job.id}
                label={`Scheduled job ${job.title} could not start`}
                agent={agent}
                heading={
                  <>
                    <CalendarClock className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" />
                    <span className="font-semibold">{job.title}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      couldn't start{job.lastRunAt ? ` · ${when(job.lastRunAt)}` : ""}
                    </span>
                  </>
                }
                open={{ text: "Open Schedule", run: () => setView("schedule") }}
              >
                <p className="selectable mt-1 text-[12px] text-muted-foreground">{job.lastError}</p>
              </NeedItem>
            );
          })}
          {suggestions > 0 && (
            <NeedItem
              label="Memory suggestions to review"
              heading={
                <>
                  <Brain className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" />
                  <span className="font-semibold">
                    {suggestions} memory {suggestions === 1 ? "suggestion" : "suggestions"}
                  </span>
                  <span className="text-muted-foreground"> waiting for your approval</span>
                </>
              }
              open={{ text: "Review", run: () => setView("memory") }}
            />
          )}
        </ul>
      )}
      {missionError && (
        <p role="alert" className="mt-2 text-[12px] text-destructive">
          {missionError}
        </p>
      )}
    </Section>
  );
}

/** Re-renders every `interval` ms, so times read with Date.now() move on. */
function useTick(interval: number) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), interval);
    return () => clearInterval(timer);
  }, [interval]);
}

function LiveNow() {
  const activeRuns = useApp((s) => s.activeRuns);
  const stopMessage = useApp((s) => s.stopMessage);
  const runs = [...activeRuns].sort((a, b) => a.startedAt - b.startedAt);
  useTick(TICK_MS);
  // Read at each render, so a run that just started is timed from now, not the last tick.
  const now = Date.now();

  return (
    <Section
      title="Live now"
      count={runs.length}
      actions={
        runs.length > 1 && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              for (const run of runs) void stopMessage(run.messageId);
            }}
          >
            <Square className="size-3 fill-current" /> Stop all
          </Button>
        )
      }
    >
      {runs.length === 0 ? (
        <p className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-[13px] text-muted-foreground">
          <Gauge className="size-4" />
          No agent is working right now.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {runs.map((run) => (
            <LiveRun key={run.messageId} run={run} now={now} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function LiveRun({ run, now }: { run: ActiveRun; now: number }) {
  const agent = useWorkspace((s) => s.agents.find((a) => a.id === run.agentId));
  const agents = useWorkspace((s) => s.agents);
  const room = useApp((s) => s.rooms.find((r) => r.id === run.roomId));
  const waiting = useApp((s) => Object.values(s.permissions).some((p) => p.messageId === run.messageId));
  const { stopMessage, openMessage } = useApp.getState();
  const message = useMission((s) => s.live[run.messageId]);
  const step = message?.steps.at(-1);
  const name = `@${agent?.name ?? "agent"}`;
  const doing = waiting
    ? "Waiting for your permission"
    : step
      ? step.title
      : message?.body
        ? "Writing…"
        : "Thinking…";

  return (
    <li aria-label={`${name} working`} className="flex items-center gap-3 px-3 py-2.5">
      <AgentAvatar agent={agent} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 text-[13px]">
          <span className="font-semibold">{name}</span>
          <span className="truncate text-muted-foreground">
            in {whereText(room, run.threadId ?? null, agents)}
          </span>
          {run.hops > 0 && (
            <span className="shrink-0 rounded-full bg-primary-soft px-1.5 py-px text-[11px] font-medium text-primary">
              Hand-off {run.hops}
            </span>
          )}
        </div>
        <p
          className={cn(
            "truncate text-[12px]",
            waiting ? "font-medium text-amber-700 dark:text-amber-400" : "text-muted-foreground",
            step && !waiting && "font-mono",
          )}
        >
          {doing}
        </p>
      </div>
      <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums" title="Running for">
        {formatElapsed(now - run.startedAt)}
      </span>
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Open ${name}'s reply`}
        onClick={() => void openMessage(run.roomId, run.messageId, run.threadId ?? null)}
      >
        Open
      </Button>
      <Button
        size="sm"
        variant="secondary"
        aria-label={`Stop ${name}`}
        onClick={() => void stopMessage(run.messageId)}
      >
        <Square className="size-3 fill-current" /> Stop
      </Button>
    </li>
  );
}

const AGENT_TONES: Record<string, DotTone> = {
  idle: "idle",
  working: "busy",
  waiting: "warn",
  failed: "error",
};

/** A card per agent: what it is doing, where it last worked, and how much it did today. */
function AgentsPanel() {
  const agents = useWorkspace((s) => s.agents);
  const accounts = useWorkspace((s) => s.accounts);
  const models = useWorkspace((s) => s.models);
  const activeRuns = useApp((s) => s.activeRuns);
  const permissions = useApp((s) => s.permissions);
  const rooms = useApp((s) => s.rooms);
  const { openDm, requestAgents } = useApp.getState();
  const activity = useMission((s) => s.activity);
  const failures = useMission((s) => s.failures);
  const [query, setQuery] = useState("");

  const cards = agents.map((agent) => {
    const status = agentStatus(agent.id, activeRuns, permissions);
    const failed =
      status.state === "idle" && failures.some((m) => m.author.kind === "agent" && m.author.id === agent.id);
    const state = failed ? { state: "failed", label: "Its last reply failed" } : status;
    const account = accounts.find((a) => a.id === agent.accountId);
    const model = agent.model
      ? (models[agent.accountId]?.list.find((m) => m.id === agent.model)?.name ?? agent.model)
      : "Default model";
    return { agent, state, account, model };
  });
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = cards.filter(({ agent, state, account, model }) => {
    const text = [agent.name, `@${agent.name}`, state.label, account?.label ?? "", model]
      .join(" ")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });

  return (
    <Section
      title="Agents"
      count={agents.length}
      actions={
        agents.length > 1 && (
          <label className="relative flex items-center">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
            />
            <input
              type="search"
              aria-label="Search agents"
              placeholder="Search agents"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.stopPropagation();
                  setQuery("");
                }
              }}
              className="h-7 w-48 rounded-md border border-border bg-background pr-2 pl-7 text-[12px] outline-none placeholder:text-muted-foreground focus:border-primary"
            />
          </label>
        )
      }
    >
      {agents.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-3 text-[13px] text-muted-foreground">
          No agents yet.{" "}
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => requestAgents({ kind: "new" })}
          >
            Create one
          </button>
        </p>
      ) : shown.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-3 text-[13px] text-muted-foreground">
          No agents match "{query.trim()}".{" "}
          <button type="button" className="text-primary hover:underline" onClick={() => setQuery("")}>
            Clear search
          </button>
        </p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {shown.map(({ agent, state, account, model }) => {
            const seen = activity[agent.id];
            const lastRoom = rooms.find((r) => r.id === seen?.lastRoomId);
            const today = seen?.repliesToday ?? 0;
            const lastSeen = seen?.lastActiveAt
              ? `Last active ${when(seen.lastActiveAt)} in ${whereText(lastRoom, seen.lastThreadId, agents)}`
              : "Hasn't worked yet";
            return (
              <li
                key={agent.id}
                aria-label={`@${agent.name}`}
                className="flex gap-3 rounded-lg border border-border bg-background px-3 py-2.5"
              >
                <AgentAvatar agent={agent} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[13px]">
                    <span className="truncate font-semibold">@{agent.name}</span>
                    <StatusDot tone={AGENT_TONES[state.state] ?? "idle"} label={state.label} />
                    <span className="ml-auto flex shrink-0">
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Message @${agent.name}`}
                        title="Message"
                        onClick={() => void openDm(agent.id)}
                      >
                        <MessageSquare />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Edit @${agent.name}`}
                        title="Edit agent"
                        onClick={() => requestAgents({ kind: "edit", agentId: agent.id })}
                      >
                        <Pencil />
                      </Button>
                    </span>
                  </div>
                  <p className="truncate text-[12px] text-muted-foreground">
                    {state.label} · {today === 1 ? "1 reply today" : `${today} replies today`}
                  </p>
                  <p className="truncate text-[12px] text-muted-foreground">
                    {account?.label ?? "No account"} · {model}
                  </p>
                  <p className="truncate text-[12px] text-muted-foreground" title={lastSeen}>
                    {lastSeen}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

/** How many upcoming jobs Coming up lists. */
const UPCOMING = 5;

function ComingUp() {
  const schedules = useSchedules((s) => s.items);
  const agents = useWorkspace((s) => s.agents);
  const rooms = useApp((s) => s.rooms);
  const setView = useApp((s) => s.setView);
  const next = schedules
    .filter((j) => j.enabled && j.nextRunAt !== null)
    .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0))
    .slice(0, UPCOMING);
  const paused = schedules.filter((j) => !j.enabled).length;

  return (
    <Section
      title="Coming up"
      count={next.length}
      actions={
        <Button size="sm" variant="ghost" onClick={() => setView("schedule")}>
          Open Schedule <ArrowUpRight />
        </Button>
      }
    >
      {next.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-3 text-[13px] text-muted-foreground">
          No scheduled jobs coming up.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {next.map((job) => {
            const agent = agents.find((a) => a.id === job.agentId);
            const where = job.roomId
              ? whereText(
                  rooms.find((r) => r.id === job.roomId),
                  null,
                  agents,
                )
              : "its DM";
            return (
              <li
                key={job.id}
                aria-label={job.title}
                className="flex items-center gap-2.5 px-3 py-2 text-[13px]"
              >
                <AgentAvatar agent={agent} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{job.title}</p>
                  <p className="truncate text-[12px] text-muted-foreground">
                    @{agent?.name ?? "agent"} in {where}
                  </p>
                </div>
                <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">
                  {describeRun(job.nextRunAt ?? 0)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {paused > 0 && (
        <p className="mt-2 text-[12px] text-muted-foreground">
          {paused === 1 ? "1 job is paused." : `${paused} jobs are paused.`}
        </p>
      )}
    </Section>
  );
}

function AccountsPanel() {
  const accounts = useWorkspace((s) => s.accounts);
  const statuses = useWorkspace((s) => s.statuses);
  const logins = useWorkspace((s) => s.logins);
  const agents = useWorkspace((s) => s.agents);
  const setView = useApp((s) => s.setView);

  return (
    <Section
      title="Accounts"
      count={accounts.length}
      actions={
        <Button size="sm" variant="ghost" onClick={() => setView("accounts")}>
          Open Accounts <ArrowUpRight />
        </Button>
      }
    >
      {accounts.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-3 text-[13px] text-muted-foreground">
          No accounts yet.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {accounts.map((account) => {
            const status = statuses[account.id];
            const view = statusView(status, !!logins[account.id]?.running);
            const own = agents.filter((a) => a.accountId === account.id);
            // While it is at its limit, agents with a fallback answer with that account instead.
            const covered =
              status?.state === "limited"
                ? own.flatMap((a) => {
                    const fallback = accounts.find((f) => f.id === a.fallbackAccountId);
                    return fallback ? [`@${a.name} answers with ${fallback.label}`] : [];
                  })
                : [];
            return (
              <li key={account.id} aria-label={account.label} className="px-3 py-2 text-[13px]">
                <div className="flex items-center gap-2">
                  <StatusDot tone={view.tone} label={view.text} />
                  <span className="truncate font-medium">{account.label}</span>
                  <span className="ml-auto shrink-0 text-[12px] text-muted-foreground">
                    {providerName(account.provider)} · {own.length === 1 ? "1 agent" : `${own.length} agents`}
                  </span>
                </div>
                <p className="truncate pl-4 text-[12px] text-muted-foreground">{view.text}</p>
                <div className="pl-4">
                  <LimitBars accountId={account.id} />
                </div>
                {covered.map((line) => (
                  <p key={line} className="truncate pl-4 text-[12px] text-muted-foreground">
                    {line}
                  </p>
                ))}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
