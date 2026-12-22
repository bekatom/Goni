import { useRouter } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { Image, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Connected, Connecting } from "@/components/Connected";
import { Icon, type IconName } from "@/components/Icon";
import { DmLine, RoomLine, useOpen, usePlaces } from "@/components/Places";
import { NewMessage, Page, ROUND, SearchPill, Title } from "@/components/Screen";
import { Label } from "@/components/ui";
import { useColors } from "@/lib/theme";
import { loadClosed, saveClosed } from "@/state/device";
import { useGoni } from "@/state/goni";

export default function Home() {
  const colors = useColors();
  const { top } = useSafeAreaInsets();
  const here = useGoni((s) => s.rooms !== null && s.status !== "offline");
  return (
    <View style={{ flex: 1, paddingTop: top, backgroundColor: colors.header }}>
      {here ? (
        <Connected line={false}>
          <Places />
        </Connected>
      ) : (
        <>
          <Name />
          <Page>
            <Connected>{null}</Connected>
          </Page>
        </>
      )}
    </View>
  );
}

const Name = () => (
  <Title
    icon={
      <Image
        accessible={false}
        source={require("../../../assets/icon.png")}
        style={{ width: 34, height: 34, borderRadius: 9 }}
      />
    }
    title="Goni"
  />
);

/** The name scrolls away; the search box stays. */
function Places() {
  const colors = useColors();
  const open = useOpen();
  const { rooms, dms } = usePlaces();
  const [closed, setClosed] = useState<string[]>([]);
  useEffect(() => {
    loadClosed()
      .then(setClosed)
      .catch(() => {});
  }, []);
  const section = (id: string) => ({
    closed: closed.includes(id),
    onToggle: () => {
      const next = closed.includes(id) ? closed.filter((c) => c !== id) : [...closed, id];
      setClosed(next);
      saveClosed(next).catch(() => {});
    },
  });

  return (
    <View style={{ flex: 1 }}>
      {/* What shows when I pull the list past its end. */}
      <View
        style={{
          position: "absolute",
          top: "50%",
          bottom: 0,
          left: 0,
          right: 0,
          backgroundColor: colors.background,
        }}
      />
      <ScrollView stickyHeaderIndices={[1]} showsVerticalScrollIndicator={false}>
        <Name />
        <View style={{ backgroundColor: colors.header }}>
          <SearchPill />
          <View
            style={{
              height: ROUND,
              marginTop: 10,
              borderTopLeftRadius: ROUND,
              borderTopRightRadius: ROUND,
              overflow: "hidden",
              backgroundColor: colors.background,
            }}
          >
            <Connecting />
          </View>
        </View>
        <View style={{ backgroundColor: colors.background, paddingBottom: 88 }}>
          <Cards />
          <Section
            title="Rooms"
            icon="hash"
            empty={rooms.length === 0 ? "No rooms yet. Make one on your Mac." : null}
            {...section("rooms")}
          >
            {rooms.map((room) => (
              <RoomLine
                key={room.id}
                room={room}
                onlyNews={closed.includes("rooms")}
                onPress={() => open.room(room.id)}
              />
            ))}
          </Section>
          <Section
            title="Direct messages"
            icon="messages-square"
            empty={dms.length === 0 ? "No agents yet. Add one on your Mac." : null}
            {...section("dms")}
          >
            {dms.map((dm) => (
              <DmLine
                key={dm.agent.id}
                dm={dm}
                onlyNews={closed.includes("dms")}
                onPress={() => void open.dm(dm)}
              />
            ))}
          </Section>
        </View>
      </ScrollView>
      <NewMessage />
    </View>
  );
}

function Cards() {
  const waiting = useGoni((s) => s.waiting.length);
  const unread = useGoni((s) => s.unread.length);
  const working = useGoni((s) => s.active.length);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: 10, paddingHorizontal: 16, paddingBottom: 16 }}
    >
      <Card icon="shield" title="Your OK" count={waiting} what="waiting" show="waiting" />
      <Card icon="bell" title="Unread" count={unread} what="new" show="unread" />
      <Card icon="loader" title="Working" count={working} what="now" show="working" />
    </ScrollView>
  );
}

type CardProps = { icon: IconName; title: string; count: number; what: string; show: string };

function Card({ icon, title, count, what, show }: CardProps) {
  const router = useRouter();
  const colors = useColors();
  const color = count > 0 ? colors.primary : undefined;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.navigate({ pathname: "/activity", params: { show } })}
      style={({ pressed }) => ({
        minWidth: 116,
        padding: 14,
        gap: 2,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: count > 0 ? colors.primary : colors.border,
        backgroundColor: pressed ? colors.muted : undefined,
      })}
    >
      <View style={{ marginBottom: 6 }}>
        <Icon name={icon} color={color} />
      </View>
      <Label size={15} bold>
        {title}
      </Label>
      <Label size={14} muted={count === 0} color={color}>
        {`${count} ${what}`}
      </Label>
    </Pressable>
  );
}

type SectionProps = {
  title: string;
  icon: IconName;
  empty: string | null;
  closed: boolean;
  onToggle: () => void;
  children: ReactNode;
};

/** Closed, it still shows what is new. */
function Section({ title, icon, empty, closed, onToggle, children }: SectionProps) {
  const colors = useColors();
  return (
    <View style={{ borderTopWidth: 0.5, borderColor: colors.border, paddingVertical: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !closed }}
        onPress={onToggle}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 14,
          paddingHorizontal: 18,
          minHeight: 50,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <View style={{ width: 26, alignItems: "center" }}>
          <Icon name={icon} size={20} />
        </View>
        <Label size={17} bold style={{ flex: 1 }}>
          {title}
        </Label>
        <Icon name={closed ? "chevron-down" : "chevron-up"} color={colors.mutedForeground} />
      </Pressable>
      {!empty
        ? children
        : !closed && (
            <Label size={15} muted style={{ paddingHorizontal: 18, paddingVertical: 8 }}>
              {empty}
            </Label>
          )}
    </View>
  );
}
