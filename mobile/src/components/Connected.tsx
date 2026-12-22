import type { ReactNode } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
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

/** Shows a screen only with the Mac; without it, says why. */
export function Connected({ children }: { children: ReactNode }) {
  const status = useGoni((s) => s.status);
  const problem = useGoni((s) => s.problem);
  const loaded = useGoni((s) => s.rooms !== null);
  const resume = useGoni((s) => s.resume);
  const colors = useColors();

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
      {status === "connecting" && (
        <View style={{ padding: 8, alignItems: "center", backgroundColor: colors.muted }}>
          <Label size={13} muted accessibilityLiveRegion="polite">
            Connecting to your Mac…
          </Label>
        </View>
      )}
      {children}
    </View>
  );
}
