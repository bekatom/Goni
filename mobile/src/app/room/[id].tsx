import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { ActivityIndicator, FlatList, Pressable, View } from "react-native";
import { Connected } from "@/components/Connected";
import { Conversation } from "@/components/Conversation";
import { PlaceTitle } from "@/components/PlaceTitle";
import { Badge, Button, Empty, Label } from "@/components/ui";
import { useColors } from "@/lib/theme";
import { formatWhen } from "@/lib/time";
import type { Chat } from "@/lib/types";
import { useGoni } from "@/state/goni";

export default function RoomScreen() {
  const { id, message } = useLocalSearchParams<{ id: string; message?: string }>();
  const room = useGoni((s) => s.rooms?.find((r) => r.id === id));
  const agent = useGoni((s) => s.agents.find((a) => a.id === room?.dmAgentId));
  return (
    <>
      <Stack.Screen options={{ headerTitle: () => <PlaceTitle roomId={id} /> }} />
      <Connected>
        {!room ? (
          <Empty title="This room is no longer here" />
        ) : agent?.threaded ? (
          <Chats roomId={id} />
        ) : (
          <Conversation key={message} roomId={id} threadId={null} target={message} />
        )}
      </Connected>
    </>
  );
}

/** The separate chats of an agent that has them. */
function Chats({ roomId }: { roomId: string }) {
  const router = useRouter();
  const chats = useGoni((s) => s.chats[roomId]);
  const round = useGoni((s) => s.round);
  const online = useGoni((s) => s.status === "online");
  const { loadChats } = useGoni.getState();

  // Each round loads everything again; the first one begins with the connection.
  useEffect(() => {
    if (online && round > 0) void loadChats(roomId);
  }, [round, online, roomId, loadChats]);

  if (!chats) {
    return (
      <Empty>
        <ActivityIndicator />
      </Empty>
    );
  }
  const sorted = [...chats].sort(
    (a, b) =>
      Number(b.pinnedAt !== null) - Number(a.pinnedAt !== null) || b.lastActivityAt - a.lastActivityAt,
  );
  return (
    <FlatList
      data={sorted}
      keyExtractor={(chat) => chat.id}
      contentInsetAdjustmentBehavior="automatic"
      ListHeaderComponent={
        <View style={{ padding: 16 }}>
          <Button
            quiet
            title="New chat"
            onPress={() => router.push({ pathname: "/new-chat/[room]", params: { room: roomId } })}
          />
        </View>
      }
      renderItem={({ item }) => <ChatLine chat={item} />}
    />
  );
}

function ChatLine({ chat }: { chat: Chat }) {
  const router = useRouter();
  const colors = useColors();
  const unread = useGoni((s) => s.unread.filter((m) => (m.threadId ?? m.messageId) === chat.id).length);
  const working = useGoni((s) => s.active.some((run) => run.threadId === chat.id));
  const waits = useGoni((s) => s.waiting.some((r) => r.threadId === chat.id));
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: "/thread/[id]", params: { id: chat.id, room: chat.roomId } })}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 16,
        minHeight: 60,
        backgroundColor: pressed ? colors.muted : undefined,
      })}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Label bold={unread > 0} numberOfLines={1}>
          {chat.title}
        </Label>
        <Label size={13} muted={!waits} color={waits ? colors.primary : undefined}>
          {waits
            ? "Needs your OK"
            : working
              ? "Working…"
              : `${chat.pinnedAt ? "Pinned · " : ""}${formatWhen(chat.lastActivityAt)}`}
        </Label>
      </View>
      <Badge count={unread} />
    </Pressable>
  );
}
