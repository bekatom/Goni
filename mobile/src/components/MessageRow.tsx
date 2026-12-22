import { useRouter } from "expo-router";
import { memo } from "react";
import { ActivityIndicator, View } from "react-native";
import { Approvals } from "@/components/Approval";
import { Markdown } from "@/components/Markdown";
import { Avatar, Label, TextButton, Tile } from "@/components/ui";
import { isRunning } from "@/lib/messages";
import { useColors } from "@/lib/theme";
import { formatTime } from "@/lib/time";
import type { Message } from "@/lib/types";
import { type Outgoing, useGoni } from "@/state/goni";

type Props = {
  message: Message;
  /** Shows who wrote it. */
  named: boolean;
  /** In a room's timeline: replies open in a thread. */
  inRoom: boolean;
};

/** What an agent does right now, or what it did. */
function Steps({ message }: { message: Message }) {
  const { steps } = message;
  const running = isRunning(message);
  const waits = useGoni((s) => s.waiting.some((r) => r.messageId === message.id));
  const now = steps.findLast((s) => s.status === "inProgress");
  // The card below says it.
  if (running && waits) return null;
  if (running) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}>
        <ActivityIndicator size="small" />
        <Label size={14} muted numberOfLines={1} style={{ flexShrink: 1 }}>
          {now?.title ?? (message.body ? "Writing…" : "Thinking…")}
        </Label>
      </View>
    );
  }
  if (steps.length === 0) return null;
  return (
    <Label size={13} muted>
      {steps.length === 1 ? "1 step" : `${steps.length} steps`}
    </Label>
  );
}

/** Files, artifacts and todos come to the phone later; until then it says that they exist. */
function OnTheMac({ message }: { message: Message }) {
  const colors = useColors();
  const things = [
    ...message.attachments.map((a) => ({ id: a.id, text: a.name })),
    ...message.artifacts.map((a) => ({ id: a.id, text: a.title })),
    ...message.todos.map((t) => ({ id: t.id, text: t.title ?? "Todos" })),
  ];
  if (things.length === 0) return null;
  return (
    <View style={{ gap: 6, marginTop: 6 }}>
      {things.map(({ id, text }) => (
        <View key={id} style={{ padding: 10, borderRadius: 10, backgroundColor: colors.muted }}>
          <Label size={14} numberOfLines={1}>
            {text}
          </Label>
          <Label size={12} muted>
            Open it on your Mac
          </Label>
        </View>
      ))}
    </View>
  );
}

function Failure({ message }: { message: Message }) {
  const colors = useColors();
  const retry = useGoni((s) => s.retry);
  if (message.status === "cancelled") {
    return (
      <Label size={13} muted>
        Stopped
      </Label>
    );
  }
  if (message.status !== "failed") return null;
  const onMac = message.errorAction === "signIn" || message.errorAction === "install";
  return (
    <View style={{ gap: 6, marginTop: 4 }}>
      <Label size={14} color={colors.destructive}>
        {message.error ?? "The agent failed."}
        {onMac && " Fix this on your Mac, then try again."}
      </Label>
      <TextButton title="Try again" onPress={() => void retry(message.id)} />
    </View>
  );
}

export const MessageRow = memo(function MessageRow({ message, named, inRoom }: Props) {
  const router = useRouter();
  const colors = useColors();
  const { author } = message;
  const agent = useGoni((s) =>
    author.kind === "agent" ? s.agents.find((a) => a.id === author.id) : undefined,
  );
  const unread = useGoni((s) => (inRoom ? s.unread.filter((m) => m.threadId === message.id).length : 0));
  const openThread = () =>
    router.push({ pathname: "/thread/[id]", params: { id: message.id, room: message.roomId } });
  const replies = message.replyCount;

  return (
    <View style={{ flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingTop: named ? 14 : 4 }}>
      <View style={{ width: 32 }}>
        {named &&
          (author.kind === "me" ? (
            <Tile size={32} color={colors.primarySoft}>
              <Label size={13} bold color={colors.primary}>
                Me
              </Label>
            </Tile>
          ) : (
            <Avatar agent={agent} />
          ))}
      </View>
      <View style={{ flex: 1 }}>
        {named && (
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, marginBottom: 2 }}>
            <Label size={15} bold numberOfLines={1} style={{ flexShrink: 1 }}>
              {author.kind === "me" ? "You" : agent ? `@${agent.name}` : "Deleted agent"}
            </Label>
            <Label size={12} muted>
              {formatTime(message.createdAt)}
            </Label>
          </View>
        )}
        {message.body !== "" && <Markdown text={message.body} streaming={isRunning(message)} />}
        <Steps message={message} />
        <Approvals messageId={message.id} />
        <Failure message={message} />
        <OnTheMac message={message} />
        {inRoom && !isRunning(message) && (
          <View style={{ flexDirection: "row", alignItems: "center", marginTop: 4, minHeight: 22 }}>
            <TextButton
              title={
                replies === 0
                  ? "Reply in thread"
                  : `${replies === 1 ? "1 reply" : `${replies} replies`}${unread ? ` · ${unread} new` : ""}`
              }
              color={replies === 0 ? colors.mutedForeground : colors.primary}
              onPress={openThread}
            />
          </View>
        )}
      </View>
    </View>
  );
});

/** A message of mine the Mac doesn't have yet. */
export function OutgoingRow({ item }: { item: Outgoing }) {
  const colors = useColors();
  const postAgain = useGoni((s) => s.postAgain);
  const discard = useGoni((s) => s.discard);
  return (
    <View style={{ paddingLeft: 58, paddingRight: 16, paddingTop: 10, gap: 4 }}>
      <Label style={{ opacity: 0.6 }}>{item.body}</Label>
      {item.failed ? (
        <>
          <Label size={14} color={colors.destructive}>
            Not sent: {item.failed}
          </Label>
          <View style={{ flexDirection: "row", gap: 20 }}>
            <TextButton title="Send again" onPress={() => void postAgain(item.postId)} />
            <TextButton title="Delete" color={colors.mutedForeground} onPress={() => discard(item.postId)} />
          </View>
        </>
      ) : (
        <Label size={13} muted>
          Sending…
        </Label>
      )}
    </View>
  );
}
