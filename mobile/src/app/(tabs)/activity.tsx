import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { type ReactNode, useEffect } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Approval } from "@/components/Approval";
import { Connected } from "@/components/Connected";
import { useOpen } from "@/components/Places";
import { TabScreen } from "@/components/Screen";
import { Avatar, Badge, Empty, Label } from "@/components/ui";
import { preview } from "@/lib/text";
import { useColors } from "@/lib/theme";
import { formatWhen } from "@/lib/time";
import type { ActiveRun, PermissionRequest } from "@/lib/types";
import { type Place, type UnreadPlace, unreadPlaces, useGoni } from "@/state/goni";

const SHOWN = { all: "All", waiting: "Your OK", unread: "Unread", working: "Working" };
type Shown = keyof typeof SHOWN;

const NOTHING: Record<Shown, string> = {
  all: "You're all caught up",
  waiting: "Nothing waits for your OK",
  unread: "You read everything",
  working: "Nobody is working",
};

export default function ActivityScreen() {
  return (
    <TabScreen title="Activity">
      <Connected>
        <Activity />
      </Connected>
    </TabScreen>
  );
}

/** What waits for my OK, what I didn't read, and who is working. */
function Activity() {
  const router = useRouter();
  const colors = useColors();
  const params = useLocalSearchParams<{ show?: string }>();
  const show: Shown = params.show && params.show in SHOWN ? (params.show as Shown) : "all";
  const waiting = useGoni((s) => s.waiting);
  const unread = unreadPlaces(useGoni((s) => s.unread));
  const active = useGoni((s) => s.active);
  const has = (what: Shown) => show === "all" || show === what;
  const requests = has("waiting") ? waiting : [];
  const places = has("unread") ? unread : [];
  const runs = has("working") ? active : [];
  return (
    <View style={{ flex: 1 }}>
      <View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingVertical: 12 }}
        >
          {(Object.keys(SHOWN) as Shown[]).map((what) => (
            <Pressable
              key={what}
              accessibilityRole="button"
              accessibilityState={{ selected: show === what }}
              hitSlop={{ top: 6, bottom: 6 }}
              onPress={() => router.setParams({ show: what })}
              style={{
                paddingHorizontal: 14,
                minHeight: 34,
                justifyContent: "center",
                borderRadius: 17,
                borderWidth: 1,
                borderColor: show === what ? colors.primary : colors.border,
                backgroundColor: show === what ? colors.primarySoft : undefined,
              }}
            >
              <Label size={14} bold color={show === what ? colors.primary : colors.mutedForeground}>
                {SHOWN[what]}
              </Label>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      {requests.length + places.length + runs.length === 0 ? (
        <Empty>
          <Label muted>{NOTHING[show]}</Label>
        </Empty>
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
          {requests.map((request) => (
            <Request key={request.id} request={request} />
          ))}
          {places.map((place) => (
            <Unread key={`${place.roomId}/${place.threadId}`} place={place} />
          ))}
          {runs.map((run) => (
            <Working key={run.messageId} run={run} />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

type ItemProps = {
  agentId: string | undefined;
  place: Place;
  /** What happened, after the agent's name. */
  what: string;
  at?: number;
  count?: number;
  children: ReactNode;
  below?: ReactNode;
};

function Item({ agentId, place, what, at, count = 0, children, below }: ItemProps) {
  const colors = useColors();
  const open = useOpen();
  const agent = useGoni((s) => s.agents.find((a) => a.id === agentId));
  const room = useGoni((s) => s.rooms?.find((r) => r.id === place.roomId));
  const where = room?.dmAgentId ? "your DMs" : `#${room?.name ?? "a room"}`;
  return (
    <View style={{ borderTopWidth: 0.5, borderColor: colors.border }}>
      <Pressable
        accessibilityRole="button"
        onPress={() => open.place(place)}
        style={({ pressed }) => ({
          flexDirection: "row",
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: 12,
          backgroundColor: pressed ? colors.muted : undefined,
        })}
      >
        <Avatar agent={agent} size={40} />
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Label size={13} muted numberOfLines={1} style={{ flex: 1 }}>
              {what} {place.threadId && !room?.dmAgentId ? `a thread in ${where}` : where}
            </Label>
            {at !== undefined && (
              <Label size={13} muted>
                {formatWhen(at)}
              </Label>
            )}
          </View>
          <Label bold numberOfLines={1}>
            {agent?.name ?? "An agent"}
          </Label>
          {children}
        </View>
        <Badge count={count} />
      </Pressable>
      {below}
    </View>
  );
}

const Request = ({ request }: { request: PermissionRequest }) => (
  <Item
    agentId={request.agentId ?? undefined}
    place={request}
    what="Needs your OK in"
    below={
      <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
        <Approval request={request} />
      </View>
    }
  >
    {null}
  </Item>
);

/** The newest message I didn't read in a place. */
function Unread({ place }: { place: UnreadPlace }) {
  const { roomId, threadId, messageId, count } = place;
  const focused = useIsFocused();
  const online = useGoni((s) => s.status === "online");
  const message = useGoni((s) =>
    (threadId ? s.threads[threadId] : s.timelines[roomId]?.messages)?.find((m) => m.id === messageId),
  );
  const { loadRoom, loadThread } = useGoni.getState();
  // Looks once for each new message.
  const wanted = message ? null : messageId;
  useEffect(() => {
    if (focused && online && wanted) void (threadId ? loadThread(threadId) : loadRoom(roomId));
  }, [focused, online, wanted, threadId, roomId, loadRoom, loadThread]);
  return (
    <Item
      agentId={message?.author.kind === "agent" ? message.author.id : undefined}
      place={place}
      what="New in"
      at={message?.createdAt}
      count={count}
    >
      <Label size={15} numberOfLines={3}>
        {message ? preview(message) : "New message"}
      </Label>
    </Item>
  );
}

function Working({ run }: { run: ActiveRun }) {
  const colors = useColors();
  return (
    <Item agentId={run.agentId} place={run} what="Working in" at={run.startedAt}>
      <Label size={15} color={colors.working}>
        Working…
      </Label>
    </Item>
  );
}
