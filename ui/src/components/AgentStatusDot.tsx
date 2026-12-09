import { StatusDot } from "@/components/StatusDot";
import { useAgentStatus } from "@/state/app";

const tones = { idle: "idle", working: "busy", waiting: "warn" } as const;

/** Grey when idle, pulsing while working, amber while it waits for my permission. */
export function AgentStatusDot({ agentId, hideIdle = false }: { agentId: string; hideIdle?: boolean }) {
  const status = useAgentStatus(agentId);
  if (hideIdle && status.state === "idle") return null;
  return <StatusDot tone={tones[status.state]} label={status.label} />;
}
