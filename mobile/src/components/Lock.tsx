import * as Auth from "expo-local-authentication";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { Button, Empty } from "@/components/ui";
import { useColors } from "@/lib/theme";
import { useGoni } from "@/state/goni";

/** A quick look at another app does not lock Goni. */
const AWAY = 60_000;

/** Asks for Face ID (or the passcode). A phone without a passcode has nothing to ask for. */
async function unlock(): Promise<boolean> {
  // For the simulator; `__DEV__` is always false in a release build.
  if (__DEV__) return true;
  if ((await Auth.getEnrolledLevelAsync()) === Auth.SecurityLevel.NONE) return true;
  return (await Auth.authenticateAsync({ promptMessage: "Open Goni" })).success;
}

/** Keeps my chats from whoever holds the phone, and out of the app switcher. */
export function Lock({ children }: { children: ReactNode }) {
  const colors = useColors();
  const [locked, setLocked] = useState(true);
  const [covered, setCovered] = useState(false);
  const left = useRef<number | null>(null);
  const asking = useRef(false);

  const ask = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      if (await unlock()) setLocked(false);
    } finally {
      asking.current = false;
    }
  }, []);

  useEffect(() => {
    void ask();
    const changes = AppState.addEventListener("change", (state) => {
      setCovered(state !== "active");
      if (state === "background") {
        left.current = Date.now();
        useGoni.getState().pause();
      } else if (state === "active" && left.current !== null) {
        const away = Date.now() - left.current;
        left.current = null;
        useGoni.getState().resume();
        if (away > AWAY) {
          setLocked(true);
          void ask();
        }
      }
    });
    return () => changes.remove();
  }, [ask]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View
        style={{ flex: 1 }}
        accessibilityElementsHidden={locked}
        importantForAccessibility={locked ? "no-hide-descendants" : "auto"}
      >
        {children}
      </View>
      {(locked || covered) && (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}>
          {locked && !covered && (
            <Empty title="Goni is locked">
              <Button title="Unlock" onPress={() => void ask()} />
            </Empty>
          )}
        </View>
      )}
    </View>
  );
}
