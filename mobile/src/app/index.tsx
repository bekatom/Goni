import { Stack, useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { askToForget, Connected } from "@/components/Connected";
import { Avatar, Badge, Label, TextButton, Tile } from "@/components/ui";
import { useColors } from "@/lib/theme";
import type { PhoneAgent, PhoneRoom } from "@/lib/types";
import { useGoni } from "@/state/goni";

export default function Home() {
  return (
    <>
      <Stack.Screen options={{ headerRight: () => <TextButton title="Mac" onPress={askToForget} /> }} />
      <Connected>
        <Rooms />
      </Connected>
    </>
  );
}

function Rooms() {
  const router = useRouter();
  const colors = useColors();
  const all = useGoni((s) => s.rooms) ?? [];
  const agents = useGoni((s) => s.agents);
  const waiting = useGoni((s) => s.waiting.length);
  const rooms = all.filter((r) => !r.dmAgentId).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  // Every agent, the ones I talked to last first.
  const dms = agents
    .map((agent) => ({ agent, room: all.find((r) => r.dmAgentId === agent.id) }))
    .sort((a, b) => (b.room?.lastActivityAt ?? 0) - (a.room?.lastActivityAt ?? 0));
  const open = (id: string) => router.push({ pathname: "/room/[id]", params: { id } });
  const openDm = async (agent: PhoneAgent, room: PhoneRoom | undefined) => {
    const id = room?.id ?? (await useGoni.getState().openDm(agent.id));
    if (id) open(id);
  };

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingBottom: 32 }}>
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push("/search")}
        style={({ pressed }) => ({
          marginHorizontal: 16,
          marginTop: 12,
          paddingHorizontal: 14,
          minHeight: 40,
          justifyContent: "center",
          borderRadius: 10,
          backgroundColor: colors.muted,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <Label size={15} muted>
          Search messages
        </Label>
      </Pressable>
      {waiting > 0 && (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/waiting")}
          style={({ pressed }) => ({
            flexDirection: "row",
            margin: 16,
            marginBottom: 0,
            padding: 14,
            borderRadius: 12,
            backgroundColor: colors.primarySoft,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Label size={15} bold color={colors.primary} style={{ flex: 1 }}>
            {waiting === 1 ? "1 request waits for your OK" : `${waiting} requests wait for your OK`}
          </Label>
          <Label size={15} bold color={colors.primary}>
            ›
          </Label>
        </Pressable>
      )}
      <Section title="Rooms" empty={rooms.length === 0 ? "No rooms yet. Make one on your Mac." : null}>
        {rooms.map((room) => (
          <Line
            key={room.id}
            name={room.name}
            roomId={room.id}
            icon={
              <Tile size={36} color={colors.muted}>
                <Label size={18} muted allowFontScaling={false}>
                  #
                </Label>
              </Tile>
            }
            onPress={() => open(room.id)}
          />
        ))}
      </Section>
      <Section
        title="Direct messages"
        empty={dms.length === 0 ? "No agents yet. Add one on your Mac." : null}
      >
        {dms.map(({ agent, room }) => (
          <Line
            key={agent.id}
            name={agent.name}
            roomId={room?.id}
            icon={<Avatar agent={agent} size={36} />}
            onPress={() => void openDm(agent, room)}
          />
        ))}
      </Section>
    </ScrollView>
  );
}

function Section({ title, empty, children }: { title: string; empty: string | null; children: ReactNode }) {
  return (
    <View style={{ paddingTop: 22 }}>
      <Label
        size={13}
        bold
        muted
        accessibilityRole="header"
        style={{ paddingHorizontal: 16, paddingBottom: 6 }}
      >
        {title}
      </Label>
      {empty ? (
        <Label size={15} muted style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
          {empty}
        </Label>
      ) : (
        children
      )}
    </View>
  );
}

type LineProps = { name: string; roomId: string | undefined; icon: ReactNode; onPress: () => void };

function Line({ name, roomId, icon, onPress }: LineProps) {
  const colors = useColors();
  const unread = useGoni((s) => s.unread.filter((m) => m.roomId === roomId).length);
  const working = useGoni((s) => s.active.some((run) => run.roomId === roomId));
  const waits = useGoni((s) => s.waiting.some((r) => r.roomId === roomId));
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 16,
        minHeight: 54,
        backgroundColor: pressed ? colors.muted : undefined,
      })}
    >
      {icon}
      <Label bold={unread > 0} numberOfLines={1} style={{ flex: 1 }}>
        {name}
      </Label>
      {(waits || working) && (
        <Label size={13} color={waits ? colors.primary : colors.working}>
          {waits ? "Needs your OK" : "Working…"}
        </Label>
      )}
      <Badge count={unread} />
    </Pressable>
  );
}
