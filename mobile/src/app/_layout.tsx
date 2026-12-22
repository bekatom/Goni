import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { useEffect } from "react";
import { Alert } from "react-native";
import { Lock } from "@/components/Lock";
import { Empty } from "@/components/ui";
import { useColors, useDark } from "@/lib/theme";
import { useGoni } from "@/state/goni";

export default function Layout() {
  const status = useGoni((s) => s.status);
  const notice = useGoni((s) => s.notice);
  const { start, say } = useGoni.getState();
  const colors = useColors();
  const base = useDark() ? DarkTheme : DefaultTheme;

  useEffect(() => void start(), [start]);

  useEffect(() => {
    if (!notice) return;
    Alert.alert("Goni", notice);
    say(null);
  }, [notice, say]);

  const theme = {
    ...base,
    colors: {
      ...base.colors,
      primary: colors.primary,
      background: colors.background,
      card: colors.background,
      text: colors.foreground,
      border: colors.border,
    },
  };
  return (
    <ThemeProvider value={theme}>
      <Lock>
        {status === "starting" ? (
          <Empty />
        ) : (
          <Stack screenOptions={{ headerBackButtonDisplayMode: "minimal" }}>
            <Stack.Protected guard={status !== "unpaired"}>
              <Stack.Screen name="(tabs)" options={{ title: "Home", headerShown: false }} />
              <Stack.Screen name="room/[id]" />
              <Stack.Screen name="thread/[id]" />
              <Stack.Screen name="search" options={{ headerShown: false, animation: "fade" }} />
              <Stack.Screen name="new-message" options={{ title: "New message", presentation: "modal" }} />
              <Stack.Screen name="file/[id]" options={{ title: "" }} />
              <Stack.Screen name="artifact/[id]" options={{ title: "" }} />
              <Stack.Screen name="new-chat/[room]" options={{ title: "New chat" }} />
            </Stack.Protected>
            <Stack.Protected guard={status === "unpaired"}>
              <Stack.Screen name="pair" options={{ headerShown: false }} />
            </Stack.Protected>
          </Stack>
        )}
      </Lock>
    </ThemeProvider>
  );
}
