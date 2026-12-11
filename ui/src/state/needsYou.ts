import { useShallow } from "zustand/react/shallow";
import type { Account, AccountStatus, Agent, Message, PermissionRequest, Schedule } from "@/lib/types";
import { useApp } from "@/state/app";
import { useMemory } from "@/state/memory";
import { useMission } from "@/state/mission";
import { useSchedules } from "@/state/schedules";
import { useWorkspace } from "@/state/workspace";

/** An account at its usage limit, with its agents that have no fallback account to answer instead. */
export type StuckAccount = { account: Account; status: AccountStatus | undefined; stuck: Agent[] };

export type NeedsYou = {
  permissions: PermissionRequest[];
  failures: Message[];
  limits: StuckAccount[];
  /** Turned-on scheduled jobs whose last run could not start. */
  jobs: Schedule[];
  /** Memory suggestions waiting for approval. */
  suggestions: number;
  /** Items in the list: the suggestions count as one. */
  count: number;
  /** False until the failed replies have loaded, so "Nothing needs you" isn't shown too early. */
  loaded: boolean;
};

/** Everything waiting on me, for Mission Control's "Needs you" and the sidebar's count. */
export function useNeedsYou(): NeedsYou {
  const permissions = useApp(useShallow((s) => Object.values(s.permissions)));
  const roomIds = useApp(useShallow((s) => s.rooms.map((r) => r.id)));
  const allFailures = useMission((s) => s.failures);
  const loaded = useMission((s) => s.failuresLoaded);
  const suggestions = useMemory((s) => s.suggestions);
  const jobs = useSchedules(useShallow((s) => s.items.filter((j) => j.enabled && j.lastError)));
  const agents = useWorkspace((s) => s.agents);
  const accounts = useWorkspace((s) => s.accounts);
  const statuses = useWorkspace((s) => s.statuses);

  // A room or agent deleted since the list loaded takes its failures with it.
  const failures = allFailures.filter((m) => {
    const author = m.author.kind === "agent" ? m.author.id : null;
    return roomIds.includes(m.roomId) && agents.some((a) => a.id === author);
  });
  const limits = accounts
    .map((account) => ({
      account,
      status: statuses[account.id],
      stuck: agents.filter((a) => a.accountId === account.id && !a.fallbackAccountId),
    }))
    .filter(({ status, stuck }) => status?.state === "limited" && stuck.length > 0);
  const count =
    permissions.length + failures.length + limits.length + jobs.length + (suggestions > 0 ? 1 : 0);
  return { permissions, failures, limits, jobs, suggestions, count, loaded };
}
