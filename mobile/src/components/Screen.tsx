import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "@/components/Icon";
import { Label } from "@/components/ui";
import { useColors } from "@/lib/theme";

/** How round the page is where it meets the header. */
export const ROUND = 18;

/** One of the tabs: its title on the header, and the page below. */
export function TabScreen({ title, children }: { title: string; children: ReactNode }) {
  const colors = useColors();
  const { top } = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, paddingTop: top, backgroundColor: colors.header }}>
      <Title title={title} />
      <Page>{children}</Page>
    </View>
  );
}

export const Title = ({ icon, title }: { icon?: ReactNode; title: string }) => (
  <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, minHeight: 52 }}>
    {icon}
    <Label size={22} numberOfLines={1} accessibilityRole="header" style={{ flex: 1, fontWeight: "800" }}>
      {title}
    </Label>
  </View>
);

export function Page({ children }: { children: ReactNode }) {
  const colors = useColors();
  return (
    <View
      style={{
        flex: 1,
        overflow: "hidden",
        borderTopLeftRadius: ROUND,
        borderTopRightRadius: ROUND,
        backgroundColor: colors.background,
      }}
    >
      {children}
    </View>
  );
}

/** Looks like a field; the search screen has the real one. */
export function SearchPill() {
  const router = useRouter();
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="search"
      accessibilityLabel="Jump to or search"
      onPress={() => router.push("/search")}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        marginHorizontal: 12,
        paddingHorizontal: 14,
        minHeight: 42,
        borderRadius: 14,
        backgroundColor: colors.field,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Icon name="search" size={19} color={colors.mutedForeground} />
      <Label muted>Jump to or search…</Label>
    </Pressable>
  );
}

/** The round button over a list. */
export function NewMessage() {
  const router = useRouter();
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="New message"
      onPress={() => router.push("/new-message")}
      style={({ pressed }) => ({
        position: "absolute",
        right: 16,
        bottom: 16,
        width: 56,
        height: 56,
        borderRadius: 28,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.primary,
        opacity: pressed ? 0.8 : 1,
        shadowColor: "#000000",
        shadowOpacity: 0.25,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 3 },
        elevation: 4,
      })}
    >
      <Icon name="plus" size={26} color={colors.onPrimary} />
    </Pressable>
  );
}
