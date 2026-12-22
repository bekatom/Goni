import { Stack, useLocalSearchParams } from "expo-router";
import { Connected } from "@/components/Connected";
import { Conversation } from "@/components/Conversation";
import { useGoni } from "@/state/goni";

/** A thread in a room, or one chat with an agent that has separate ones. */
export default function ThreadScreen() {
  const { id, room } = useLocalSearchParams<{ id: string; room: string }>();
  const title = useGoni((s) => s.chats[room]?.find((c) => c.id === id)?.title);
  return (
    <>
      <Stack.Screen options={{ title: title ?? "Thread" }} />
      <Connected>
        <Conversation roomId={room} threadId={id} />
      </Connected>
    </>
  );
}
