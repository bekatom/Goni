import { FlatList } from "react-native";
import { Label } from "@/components/ui";
import { pieces } from "@/lib/approvals";

/** Code or plain text, however long. */
export function Source({ text }: { text: string }) {
  return (
    <FlatList
      data={pieces(text)}
      keyExtractor={(_, i) => `${i}`}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16 }}
      renderItem={({ item }) => (
        <Label size={13} selectable style={{ fontFamily: "Menlo", lineHeight: 19 }}>
          {item}
        </Label>
      )}
    />
  );
}
