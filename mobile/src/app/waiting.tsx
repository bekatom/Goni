import { useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { Approval } from "@/components/Approval";
import { Connected } from "@/components/Connected";
import { Avatar, Empty, Label, TextButton } from "@/components/ui";
import type { PermissionRequest } from "@/lib/types";
import { useGoni } from "@/state/goni";

export default function WaitingScreen() {
  return (
    <Connected>
      <Waiting />
    </Connected>
  );
}

/** Everything that waits for my OK, the oldest first. */
function Waiting() {
  const waiting = useGoni((s) => s.waiting);
  if (waiting.length === 0) return <Empty title="Nothing waits for you" />;
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, gap: 24 }}>
      {waiting.map((request) => (
        <Item key={request.id} request={request} />
      ))}
    </ScrollView>
  );
}

function Item({ request }: { request: PermissionRequest }) {
  const router = useRouter();
  const { roomId, threadId } = request;
  const agent = useGoni((s) => s.agents.find((a) => a.id === request.agentId));
  const room = useGoni((s) => s.rooms?.find((r) => r.id === roomId));
  const place = room?.dmAgentId ? "your direct messages" : `#${room?.name ?? "a room"}`;
  const open = () =>
    threadId
      ? router.push({ pathname: "/thread/[id]", params: { id: threadId, room: roomId } })
      : router.push({ pathname: "/room/[id]", params: { id: roomId } });
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Avatar agent={agent} />
        <View style={{ flex: 1 }}>
          <Label size={15} bold numberOfLines={1}>
            {agent ? `@${agent.name}` : "An agent"}
          </Label>
          <Label size={13} muted numberOfLines={1}>
            {threadId && !room?.dmAgentId ? `In a thread in ${place}` : `In ${place}`}
          </Label>
        </View>
        <TextButton title="Open chat" onPress={open} />
      </View>
      <Approval request={request} />
    </View>
  );
}
