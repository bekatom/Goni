import { useState } from "react";
import { Pressable, View } from "react-native";
import { Markdown } from "@/components/Markdown";
import { Label } from "@/components/ui";
import { readableLinks } from "@/lib/text";
import { useColors } from "@/lib/theme";
import type { TodoList } from "@/lib/types";
import { useGoni } from "@/state/goni";

/** Todo lists an agent showed from files on the Mac. Ticking one changes its line in the file. */
export function Todos({ lists }: { lists: TodoList[] }) {
  if (lists.length === 0) return null;
  return (
    <View style={{ gap: 6, marginTop: 6 }}>
      {lists.map((list) => (
        <List key={list.id} list={list} />
      ))}
    </View>
  );
}

function List({ list }: { list: TodoList }) {
  const colors = useColors();
  const tick = useGoni((s) => s.tick);
  const online = useGoni((s) => s.status === "online");
  const [busy, setBusy] = useState(false);
  const files = new Set(list.items.map((item) => item.file));
  const open = list.items.filter((item) => !item.done).length;
  const change = async (index: number, done: boolean) => {
    setBusy(true);
    await tick(list.id, index, done);
    setBusy(false);
  };
  return (
    <View style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.border }}>
      <Label size={14} bold>
        {list.title ?? "Todos"}
      </Label>
      <Label size={12} muted style={{ marginBottom: 4 }}>
        {open === 0 ? "All done" : `${open} open`}
        {files.size === 1 && ` · ${[...files][0]}`}
      </Label>
      {list.items.map((item, index) => (
        <View
          key={`${item.file}:${item.line}:${item.text}`}
          style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 6 }}
        >
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={item.text}
            accessibilityState={{ checked: item.done, disabled: busy }}
            disabled={busy || !online}
            hitSlop={{ top: 8, bottom: 8, left: 12, right: 12 }}
            onPress={() => void change(index, !item.done)}
            style={({ pressed }) => ({
              width: 22,
              height: 22,
              marginTop: 1,
              borderRadius: 6,
              borderWidth: 1.5,
              alignItems: "center",
              justifyContent: "center",
              borderColor: item.done ? colors.primary : colors.mutedForeground,
              backgroundColor: item.done ? colors.primary : undefined,
              opacity: pressed || busy ? 0.5 : 1,
            })}
          >
            {item.done && (
              <Label size={14} bold color={colors.onPrimary} allowFontScaling={false}>
                ✓
              </Label>
            )}
          </Pressable>
          <View style={{ flex: 1, opacity: item.done ? 0.5 : 1 }}>
            <Markdown text={readableLinks(item.text)} />
            {files.size > 1 && (
              <Label size={12} muted>
                {item.file}
              </Label>
            )}
          </View>
        </View>
      ))}
    </View>
  );
}
