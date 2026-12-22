import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Animated, useWindowDimensions, View } from "react-native";
import { Button, Empty, Label } from "@/components/ui";
import type { ProblemKind } from "@/lib/line";
import { useColors } from "@/lib/theme";
import { useGoni } from "@/state/goni";

const problems: Record<ProblemKind, { title: string; text: string }> = {
  unreachable: {
    title: "Can't reach your Mac",
    text: "It must be on and awake, with Goni open and on the same network as this phone.",
  },
  refused: {
    title: "Your Mac did not let this phone in",
    text: "If you removed it in Settings → Phones, add it again.",
  },
  declined: { title: "Your Mac did not let this phone in", text: "Add it again in Settings → Phones." },
  update: {
    title: "Update Goni",
    text: "Goni on this phone and on your Mac don't match. Update both.",
  },
};

export function askToForget() {
  const { mac, forget } = useGoni.getState();
  Alert.alert(
    `Forget ${mac?.name ?? "this Mac"}?`,
    "To use Goni here again, scan a new code. Your chats stay on the Mac. Also remove this phone there, in Settings → Phones.",
    [
      { text: "Cancel", style: "cancel" },
      { text: "Forget", style: "destructive", onPress: () => void forget() },
    ],
  );
}

/** How wide the moving part of the line is. */
const PART = 0.25;

/** A thin line that moves while the phone finds its Mac again. Takes no room, so nothing jumps. */
export function Connecting() {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const connecting = useGoni((s) => s.status === "connecting");
  const [at] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!connecting) return;
    const moves = Animated.loop(
      Animated.timing(at, { toValue: 1, duration: 1100, useNativeDriver: true, isInteraction: false }),
    );
    moves.start();
    return () => moves.stop();
  }, [connecting, at]);
  if (!connecting) return null;
  return (
    <View
      accessible
      accessibilityLabel="Connecting to your Mac"
      accessibilityLiveRegion="polite"
      style={{ position: "absolute", top: 0, left: 0, right: 0, height: 3, overflow: "hidden", zIndex: 1 }}
    >
      <Animated.View
        style={{
          width: width * PART,
          height: 3,
          borderRadius: 2,
          backgroundColor: colors.primary,
          transform: [
            { translateX: at.interpolate({ inputRange: [0, 1], outputRange: [-width * PART, width] }) },
          ],
        }}
      />
    </View>
  );
}

/** Shows a screen only with the Mac; without it, says why. Without `line`, it shows `Connecting` itself. */
export function Connected({ line = true, children }: { line?: boolean; children: ReactNode }) {
  const status = useGoni((s) => s.status);
  const problem = useGoni((s) => s.problem);
  const loaded = useGoni((s) => s.rooms !== null);
  const resume = useGoni((s) => s.resume);

  if (status === "offline") {
    const { title, text } = problems[problem ?? "unreachable"];
    return (
      <Empty title={title}>
        <Label muted style={{ textAlign: "center", marginBottom: 12 }}>
          {text}
        </Label>
        <Button title="Try again" onPress={resume} />
        {problem !== "unreachable" && <Button quiet title="Add this phone again" onPress={askToForget} />}
      </Empty>
    );
  }
  if (!loaded) {
    return (
      <Empty>
        <ActivityIndicator />
        <Label muted>Connecting to your Mac…</Label>
      </Empty>
    );
  }
  return (
    <View style={{ flex: 1 }}>
      {line && <Connecting />}
      {children}
    </View>
  );
}
