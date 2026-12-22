import { Alert } from "react-native";

export type MenuItem = { title: string; run: () => void };

/** Asks which one; iOS has its own sheet for it. */
export function openMenu(items: MenuItem[]) {
  if (items.length === 0) return;
  Alert.alert(
    "Message",
    undefined,
    items.map(({ title, run }) => ({ text: title, onPress: run })),
    { cancelable: true },
  );
}
