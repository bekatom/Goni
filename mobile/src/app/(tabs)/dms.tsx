import { useIsFocused } from "expo-router";
import { useEffect } from "react";
import { FlatList, Pressable, View } from "react-native";
import { Connected } from "@/components/Connected";
import { type Dm, State, useNews, useOpen, usePlaces } from "@/components/Places";
import { NewMessage, TabScreen } from "@/components/Screen";
import { Avatar, Badge, Empty, Label } from "@/components/ui";
import { preview } from "@/lib/text";
import { useColors } from "@/lib/theme";
import { formatWhen } from "@/lib/time";
import { useGoni } from "@/state/goni";

export default function DmsScreen() {
  return (
    <TabScreen title="DMs">
      <Connected>
        <Dms />
      </Connected>
    </TabScreen>
  );
}

function Dms() {
  const { dms } = usePlaces();
  const open = useOpen();
  if (dms.length === 0) return <Empty title="No agents yet. Add one on your Mac." />;
  return (
    <>
      <FlatList
        data={dms}
        keyExtractor={({ agent }) => agent.id}
        contentContainerStyle={{ paddingTop: 8, paddingBottom: 88 }}
        renderItem={({ item }) => <DmRow dm={item} onPress={() => void open.dm(item)} />}
      />
      <NewMessage />
    </>
  );
}

/** An agent and the last thing we said. */
function DmRow({ dm: { agent, room }, onPress }: { dm: Dm; onPress: () => void }) {
  const colors = useColors();
  const focused = useIsFocused();
  const online = useGoni((s) => s.status === "online");
  const round = useGoni((s) => s.round);
  const latest = useGoni((s) => (room ? s.latest[room.id] : undefined));
  const chats = useGoni((s) => (room ? s.chats[room.id] : undefined));
  const { loadLatest, loadChats } = useGoni.getState();
  const { unread, working, waits } = useNews(room?.id);
  const id = room?.id;

  // Each round loads everything again; after that, new messages come by themselves.
  useEffect(() => {
    if (!id || !focused || !online || round === 0) return;
    void (agent.threaded ? loadChats(id) : loadLatest(id));
  }, [id, focused, online, round, agent.threaded, loadChats, loadLatest]);

  const newest = [...(chats ?? [])].sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
  const text = agent.threaded ? newest?.title : latest ? preview(latest) : undefined;
  const news = unread > 0 || waits;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 10,
        backgroundColor: pressed ? colors.muted : undefined,
      })}
    >
      <Avatar agent={agent} size={44} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 22 }}>
          <Label size={17} bold={news} numberOfLines={1} style={{ flex: 1 }}>
            {agent.name}
          </Label>
          {/* A room nobody wrote in yet has the time it was made. */}
          {room && text && (
            <Label size={13} muted>
              {formatWhen(room.lastActivityAt)}
            </Label>
          )}
        </View>
        <View style={{ flexDirection: "row", gap: 10 }}>
          <View style={{ flex: 1 }}>
            {waits || working ? (
              <State waits={waits} working={working} />
            ) : (
              <Label size={15} muted={!news} numberOfLines={2}>
                {text ?? (room && latest === undefined && !chats ? " " : "Nothing here yet")}
              </Label>
            )}
          </View>
          <Badge count={unread} />
        </View>
      </View>
    </Pressable>
  );
}
