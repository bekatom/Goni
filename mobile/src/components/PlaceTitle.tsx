import { View } from "react-native";
import { Label } from "@/components/ui";
import { useGoni } from "@/state/goni";

/** The name of a chat, and a line about it. */
export function PlaceTitle({ roomId, threadId = null }: { roomId: string; threadId?: string | null }) {
  const room = useGoni((s) => s.rooms?.find((r) => r.id === roomId));
  const agent = useGoni((s) => s.agents.find((a) => a.id === room?.dmAgentId));
  const chat = useGoni((s) => s.chats[roomId]?.find((c) => c.id === threadId)?.title);
  const working = useGoni((s) =>
    s.active.some((run) => run.roomId === roomId && (threadId === null || run.threadId === threadId)),
  );
  const waits = useGoni((s) =>
    s.waiting.some((r) => r.roomId === roomId && (threadId === null || r.threadId === threadId)),
  );
  if (!room) return null;
  const name = agent ? agent.name : `# ${room.name}`;
  const members = room.agentIds.length === 1 ? "1 agent" : `${room.agentIds.length} agents`;
  const about = threadId ? name : agent ? null : members;
  return (
    <View style={{ alignItems: "center", maxWidth: 240 }}>
      <Label size={17} bold numberOfLines={1} accessibilityRole="header">
        {threadId ? (chat ?? "Thread") : name}
      </Label>
      {(waits || working || about) && (
        <Label size={12} muted numberOfLines={1}>
          {waits ? "Needs your OK" : working ? "Working…" : about}
        </Label>
      )}
    </View>
  );
}
