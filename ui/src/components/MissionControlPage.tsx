import { ArrowUpRight, Brain, CalendarClock, CircleCheck, Gauge, Square } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ErrorCard, PermissionCard } from "@/components/MessageParts";
import { Page } from "@/components/Page";
import { Button } from "@/components/ui/button";
import { formatDay, formatElapsed, formatTime, isSameDay, usageLimitText } from "@/lib/format";
import type { ActiveRun, Agent, Room } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useMemory } from "@/state/memory";
import { useMission } from "@/state/mission";
import { useSchedules } from "@/state/schedules";
import { useWorkspace } from "@/state/workspace";

/** How often "running for" times move on. */
const TICK_MS = 15_000;

/** Everything agents are doing, in every room, and what is waiting on me. */
export function MissionControlPage() {
  const loadFailures = useMission((s) => s.loadFailures);
  useEffect(() => {
    void loadFailures();
  }, [loadFailures]);

  return (
    <Page title="Mission Control">
      <div className="max-w-3xl space-y-8 px-5 py-6">
        <NeedsYou />
        <LiveNow />
      </div>
    </Page>
  );
}

/** "#general", "a thread in #general" or "your DM with @vault". */
export function whereText(room: Room | undefined, threadId: string | null, agents: Agent[]): string {
  if (!room) return "a deleted room";
  const place = room.dmAgentId
    ? `your DM with @${agents.find((a) => a.id === room.dmAgentId)?.name ?? "agent"}`
    : `#${room.name}`;
  return threadId ? `a thread in ${place}` : place;
}

function when(ms: number, now = Date.now()): string {
  return isSameDay(ms, now) ? formatTime(ms) : `${formatDay(ms, now)}, ${formatTime(ms)}`;
}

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
  return (
    <section aria-label={title}>
      <div className="mb-2 flex h-7 items-center gap-2">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        {count > 0 && (
          <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums">
            {count}
          </span>
        )}
        {actions && <div className="ml-auto">{actions}</div>}
      </div>
      {children}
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
  const permissions = useApp(useShallow((s) => Object.values(s.permissions)));
  const activeRuns = useApp((s) => s.activeRuns);
  const rooms = useApp((s) => s.rooms);
  const { openMessage, setView, requestAgents } = useApp.getState();
  const failures = useMission((s) => s.failures);
  const dismiss = useMission((s) => s.dismiss);
  const missionError = useMission((s) => s.error);
  const suggestions = useMemory((s) => s.suggestions);
  const jobs = useSchedules(useShallow((s) => s.items.filter((j) => j.enabled && j.lastError)));
  const agents = useWorkspace((s) => s.agents);
  const accounts = useWorkspace((s) => s.accounts);
  const statuses = useWorkspace((s) => s.statuses);

  const agentOf = (id: string | undefined) => agents.find((a) => a.id === id);
  const roomOf = (id: string | null) => rooms.find((r) => r.id === id);
  // Accounts at their limit, with the agents on them that have no fallback to answer instead.
  const limits = accounts
    .map((account) => ({
      account,
      status: statuses[account.id],
      stuck: agents.filter((a) => a.accountId === account.id && !a.fallbackAccountId),
    }))
    .filter(({ status, stuck }) => status?.state === "limited" && stuck.length > 0);
  const count =
    permissions.length + failures.length + limits.length + jobs.length + (suggestions > 0 ? 1 : 0);

  return (
    <Section title="Needs you" count={count}>
      {count === 0 ? (
        <p className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-[13px] text-muted-foreground">
          <CircleCheck className="size-4 text-emerald-600" />
          Nothing needs you.
        </p>
      ) : (
        <ul className="space-y-2">
          {permissions.map((request) => {
            const run = activeRuns.find((r) => r.messageId === request.messageId);
            const agent = agentOf(run?.agentId);
            const where = whereText(roomOf(request.roomId), run?.threadId ?? null, agents);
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
                  run: () => void openMessage(request.roomId, request.messageId, run?.threadId ?? null),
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
