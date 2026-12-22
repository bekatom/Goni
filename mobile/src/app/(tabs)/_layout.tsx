import { Tabs } from "expo-router/js-tabs";
import type { ColorValue } from "react-native";
import { Icon, type IconName } from "@/components/Icon";
import { useColors } from "@/lib/theme";
import { useGoni } from "@/state/goni";

const icon =
  (off: IconName, on: IconName = off) =>
  ({ focused, color }: { focused: boolean; color: ColorValue }) => (
    <Icon name={focused ? on : off} size={25} color={String(color)} />
  );

const badge = (count: number) => (count === 0 ? undefined : count > 99 ? "99+" : count);

export default function TabsLayout() {
  const colors = useColors();
  const all = useGoni((s) => s.unread.length);
  const inDms = useGoni(
    (s) => s.unread.filter((m) => s.rooms?.some((r) => r.id === m.roomId && r.dmAgentId)).length,
  );
  const waiting = useGoni((s) => s.waiting.length);
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.foreground,
        tabBarInactiveTintColor: colors.mutedForeground,
        tabBarStyle: { backgroundColor: colors.background, borderTopColor: colors.border },
        tabBarLabelStyle: { fontSize: 11, fontWeight: "600" },
        tabBarBadgeStyle: { backgroundColor: colors.primary, color: colors.onPrimary, fontSize: 11 },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ title: "Home", tabBarIcon: icon("house", "house-on"), tabBarBadge: badge(all - inDms) }}
      />
      <Tabs.Screen
        name="dms"
        options={{
          title: "DMs",
          tabBarIcon: icon("messages-square", "messages-square-on"),
          tabBarBadge: badge(inDms),
        }}
      />
      <Tabs.Screen
        name="activity"
        options={{ title: "Activity", tabBarIcon: icon("bell", "bell-on"), tabBarBadge: badge(waiting) }}
      />
      <Tabs.Screen name="more" options={{ title: "More", tabBarIcon: icon("ellipsis") }} />
    </Tabs>
  );
}
