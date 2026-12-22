import { Stack, useLocalSearchParams } from "expo-router";
import { Connected } from "@/components/Connected";
import { Conversation } from "@/components/Conversation";
import { PlaceTitle } from "@/components/PlaceTitle";

/** A thread in a room, or one chat with an agent that has separate ones. */
export default function ThreadScreen() {
  const { id, room, message } = useLocalSearchParams<{ id: string; room: string; message?: string }>();
  return (
    <>
      <Stack.Screen options={{ headerTitle: () => <PlaceTitle roomId={room} threadId={id} /> }} />
      <Connected>
        <Conversation key={message} roomId={room} threadId={id} target={message} />
      </Connected>
    </>
  );
}
