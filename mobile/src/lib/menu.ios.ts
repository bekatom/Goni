import { ActionSheetIOS } from "react-native";
import type { MenuItem } from "@/lib/menu";

export function openMenu(items: MenuItem[]) {
  if (items.length === 0) return;
  ActionSheetIOS.showActionSheetWithOptions(
    { options: [...items.map((item) => item.title), "Cancel"], cancelButtonIndex: items.length },
    (chosen) => items[chosen]?.run(),
  );
}
