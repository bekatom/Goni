import { useLocalSearchParams, useRouter } from "expo-router";
import { Connected } from "@/components/Connected";
import { Conversation } from "@/components/Conversation";

/** My first message starts the chat. */
export default function NewChatScreen() {
  const { room } = useLocalSearchParams<{ room: string }>();
  const router = useRouter();
  return (
    <Connected>
      <Conversation
        isNew
        roomId={room}
        threadId={null}
        onPosted={({ id }) => router.replace({ pathname: "/thread/[id]", params: { id, room } })}
      />
    </Connected>
  );
}
