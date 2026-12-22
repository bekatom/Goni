import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { useFocusEffect } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useShallow } from "zustand/react/shallow";
import { Composer } from "@/components/Composer";
import { MessageRow, OutgoingRow } from "@/components/MessageRow";
import { Empty, Label } from "@/components/ui";
import { startsGroup } from "@/lib/messages";
import { formatDay, isSameDay } from "@/lib/time";
import type { Message } from "@/lib/types";
import { type Outgoing, type Place, useGoni } from "@/state/goni";

/** How far from the end still counts as the end. */
const NEAR_END = 60;

type Row =
  | { kind: "day"; id: string; at: number }
  | { kind: "message"; id: string; message: Message; named: boolean }
  | { kind: "outgoing"; id: string; item: Outgoing };

function toRows(messages: Message[], outgoing: Outgoing[]): Row[] {
  const rows: Row[] = [];
  messages.forEach((message, i) => {
    const before = messages[i - 1];
    const newDay = !before || !isSameDay(before.createdAt, message.createdAt);
    if (newDay) rows.push({ kind: "day", id: `day-${message.id}`, at: message.createdAt });
    rows.push({ kind: "message", id: message.id, message, named: newDay || startsGroup(message, before) });
  });
  for (const item of outgoing) rows.push({ kind: "outgoing", id: item.postId, item });
  return rows;
}

type Props = {
  roomId: string;
  /** `null` for the room's timeline. */
  threadId: string | null;
  /** A chat that starts with my first message. */
  isNew?: boolean;
  onPosted?: (message: Message) => void;
};

/** The messages of a room, thread or chat, and the box to write one. */
export function Conversation({ roomId, threadId, isNew = false, onPosted }: Props) {
  const place: Place = useMemo(() => ({ roomId, threadId }), [roomId, threadId]);
  const messages = useGoni((s) => (threadId ? s.threads[threadId] : s.timelines[roomId]?.messages));
  const round = useGoni((s) => s.round);
  const online = useGoni((s) => s.status === "online");
  const room = useGoni((s) => s.rooms?.find((r) => r.id === roomId));
  const agents = useGoni((s) => s.agents);
  const outgoing = useGoni(
    useShallow((s) => s.outbox.filter((o) => !o.arrived && o.roomId === roomId && o.threadId === threadId)),
  );
  const { loadRoom, loadOlder, loadThread, look, post } = useGoni.getState();
  const header = useHeaderHeight();
  const { bottom } = useSafeAreaInsets();

  // Each round loads everything again; the first one begins with the connection.
  useEffect(() => {
    if (isNew || !online || round === 0) return;
    void (threadId ? loadThread(threadId) : loadRoom(roomId));
  }, [round, online, isNew, roomId, threadId, loadRoom, loadThread]);

  useFocusEffect(
    useCallback(() => {
      if (!isNew) look(place);
      return () => look(null);
    }, [isNew, place, look]),
  );

  const rows = useMemo(() => toRows(isNew ? [] : (messages ?? []), outgoing), [isNew, messages, outgoing]);
  const agent = agents.find((a) => a.id === room?.dmAgentId);
  const here = room && !room.dmAgentId ? agents.filter((a) => room.agentIds.includes(a.id)) : [];
  const name = agent ? `@${agent.name}` : `#${room?.name ?? "room"}`;

  // Follows a reply as it grows, unless I scrolled up to read.
  const list = useRef<FlashListRef<Row>>(null);
  const atEnd = useRef(true);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  const follow = useCallback(() => {
    const toEnd = () => {
      if (atEnd.current) list.current?.scrollToEnd({ animated: false });
    };
    // Once the new size is known everywhere, and again when the list has moved its rows: after a tall
    // card closes it would otherwise stay far from the end.
    requestAnimationFrame(toEnd);
    clearTimeout(later.current);
    later.current = setTimeout(toEnd, 150);
  }, []);
  useEffect(() => () => clearTimeout(later.current), []);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", follow);
    return () => shown.remove();
  }, [follow]);
  const settled = ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
    atEnd.current = e.contentSize.height - e.layoutMeasurement.height - e.contentOffset.y < NEAR_END;
  };

  const send = async (body: string) => {
    atEnd.current = true;
    const message = await post(place, body);
    if (message) onPosted?.(message);
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      // The keyboard covers the room the box leaves at the bottom of the screen.
      keyboardVerticalOffset={header - Math.max(bottom - 8, 0)}
    >
      {!isNew && !messages ? (
        <Empty>
          <ActivityIndicator />
        </Empty>
      ) : rows.length === 0 ? (
        <Empty>
          <Label muted style={{ textAlign: "center" }}>
            {agent ? `Write to ${name}.` : `Nothing in ${name} yet.`}
          </Label>
        </Empty>
      ) : (
        <FlashList
          ref={list}
          onScrollBeginDrag={() => {
            atEnd.current = false;
          }}
          onScrollEndDrag={settled}
          onMomentumScrollEnd={settled}
          onContentSizeChange={follow}
          onLayout={follow}
          data={rows}
          keyExtractor={(row) => row.id}
          getItemType={(row) => row.kind}
          renderItem={({ item: row }) =>
            row.kind === "message" ? (
              <MessageRow message={row.message} named={row.named} inRoom={threadId === null} />
            ) : row.kind === "outgoing" ? (
              <OutgoingRow item={row.item} />
            ) : (
              <Label size={12} bold muted style={{ textAlign: "center", paddingTop: 18 }}>
                {formatDay(row.at)}
              </Label>
            )
          }
          contentContainerStyle={{ paddingBottom: 16 }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          maintainVisibleContentPosition={{ startRenderingFromBottom: true }}
          onStartReachedThreshold={0.5}
          onStartReached={() => {
            if (!threadId) void loadOlder(roomId);
          }}
        />
      )}
      <View>
        <Composer
          place={place}
          agents={here}
          placeholder={threadId && !agent?.threaded ? "Reply in thread" : `Message ${name}`}
          onSend={(body) => void send(body)}
        />
      </View>
    </KeyboardAvoidingView>
  );
}
