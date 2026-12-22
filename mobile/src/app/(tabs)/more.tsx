import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { Pressable, ScrollView, View } from "react-native";
import { askToForget } from "@/components/Connected";
import { Icon, type IconName } from "@/components/Icon";
import { TabScreen } from "@/components/Screen";
import { Label } from "@/components/ui";
import { useColors } from "@/lib/theme";
import { useGoni } from "@/state/goni";

export default function MoreScreen() {
  const router = useRouter();
  const colors = useColors();
  const mac = useGoni((s) => s.mac?.name);
  const status = useGoni((s) => s.status);
  const [text, color] =
    status === "online"
      ? ["Connected", colors.working]
      : status === "offline"
        ? ["Not connected", colors.destructive]
        : ["Connecting…", colors.mutedForeground];
  return (
    <TabScreen title="More">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
        <View
          accessible
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 14,
            padding: 16,
            marginBottom: 8,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <Icon name="laptop" size={28} />
          <View style={{ flex: 1, gap: 2 }}>
            <Label size={17} bold numberOfLines={1}>
              {mac ?? "Your Mac"}
            </Label>
            <Label size={14} color={color}>
              {text}
            </Label>
          </View>
        </View>
        <Row icon="search" title="Search" onPress={() => router.push("/search")} />
        <Row icon="unplug" title="Forget this Mac" color={colors.destructive} onPress={askToForget} />
        <Label size={13} muted style={{ paddingTop: 16, textAlign: "center" }}>
          Goni {Constants.expoConfig?.version}
        </Label>
      </ScrollView>
    </TabScreen>
  );
}

type RowProps = { icon: IconName; title: string; color?: string; onPress: () => void };

const Row = ({ icon, title, color, onPress }: RowProps) => (
  <Pressable
    accessibilityRole="button"
    onPress={onPress}
    style={({ pressed }) => ({
      flexDirection: "row",
      alignItems: "center",
      gap: 14,
      paddingHorizontal: 4,
      minHeight: 48,
      opacity: pressed ? 0.6 : 1,
    })}
  >
    <Icon name={icon} color={color} />
    <Label size={17} color={color}>
      {title}
    </Label>
  </Pressable>
);
