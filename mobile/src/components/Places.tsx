import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Icon } from "@/components/Icon";
import { Avatar, Badge, Label } from "@/components/ui";
import { useColors } from "@/lib/theme";
import type { PhoneAgent, PhoneRoom } from "@/lib/types";
import { type Place, useGoni } from "@/state/goni";

export type Dm = { agent: PhoneAgent; room: PhoneRoom | undefined };

/** Rooms by name; every agent, the ones I talked to last first. */
export function usePlaces(): { rooms: PhoneRoom[]; dms: Dm[] } {
  const all = useGoni((s) => s.rooms) ?? [];
  const agents = useGoni((s) => s.agents);
  return {
    rooms: all.filter((r) => !r.dmAgentId).sort((a, b) => a.name.localeCompare(b.name)),
    dms: agents
      .map((agent) => ({ agent, room: all.find((r) => r.dmAgentId === agent.id) }))
      .sort((a, b) => (b.room?.lastActivityAt ?? 0) - (a.room?.lastActivityAt ?? 0)),
  };
}

export function useOpen() {
  const router = useRouter();
  const room = (id: string) => router.push({ pathname: "/room/[id]", params: { id } });
  return {
    room,
    place: ({ roomId, threadId }: Place) =>
      threadId
        ? router.push({ pathname: "/thread/[id]", params: { id: threadId, room: roomId } })
        : room(roomId),
    dm: async ({ agent, room: dm }: Dm) => {
      const id = dm?.id ?? (await useGoni.getState().openDm(agent.id));
      if (id) room(id);
    },
  };
}

/** What a room has for me. */
export function useNews(roomId: string | undefined) {
  const unread = useGoni((s) => s.unread.filter((m) => m.roomId === roomId).length);
  const working = useGoni((s) => s.active.some((run) => run.roomId === roomId));
  const waits = useGoni((s) => s.waiting.some((r) => r.roomId === roomId));
  return { unread, working, waits };
}

/** "Needs your OK" or "Working…"; nothing otherwise. */
export function State({ waits, working }: { waits: boolean; working: boolean }) {
  const colors = useColors();
  if (!waits && !working) return null;
  return (
    <Label size={13} color={waits ? colors.primary : colors.working}>
      {waits ? "Needs your OK" : "Working…"}
    </Label>
  );
}

type LineProps = {
  name: string;
  roomId: string | undefined;
  icon: (color: string) => ReactNode;
  onPress: () => void;
  /** In a closed section: shows only what has news. */
  onlyNews?: boolean;
};

/** Quiet when I read everything, bright when there is something new. */
function Line({ name, roomId, icon, onPress, onlyNews }: LineProps) {
  const colors = useColors();
  const { unread, working, waits } = useNews(roomId);
  const news = unread > 0 || waits;
  if (onlyNews && !news) return null;
  const color = news ? colors.foreground : colors.mutedForeground;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        paddingHorizontal: 18,
        minHeight: 46,
        backgroundColor: pressed ? colors.muted : undefined,
      })}
    >
      <View style={{ width: 26, alignItems: "center" }}>{icon(color)}</View>
      <Label size={17} bold={news} color={color} numberOfLines={1} style={{ flex: 1 }}>
        {name}
      </Label>
      <State waits={waits} working={working} />
      <Badge count={unread} />
    </Pressable>
  );
}

type RowProps = { onPress: () => void; onlyNews?: boolean };

export const RoomLine = ({ room, ...rest }: RowProps & { room: PhoneRoom }) => (
  <Line
    name={room.name}
    roomId={room.id}
    icon={(color) => <Icon name="hash" size={20} color={color} />}
    {...rest}
  />
);

export const DmLine = ({ dm, ...rest }: RowProps & { dm: Dm }) => (
  <Line
    name={dm.agent.name}
    roomId={dm.room?.id}
    icon={() => <Avatar agent={dm.agent} size={26} />}
    {...rest}
  />
);
