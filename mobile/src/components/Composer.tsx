import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useShallow } from "zustand/react/shallow";
import { Avatar, Label } from "@/components/ui";
import { mentionAt } from "@/lib/mention";
import { useColors } from "@/lib/theme";
import type { PhoneAgent } from "@/lib/types";
import { type Place, runsIn, useGoni } from "@/state/goni";

/** What I was writing in each place, until Goni quits. */
const drafts = new Map<string, string>();

type Props = {
  place: Place;
  /** Who can be @mentioned here; nobody in direct messages. */
  agents: PhoneAgent[];
  placeholder: string;
  onSend: (body: string) => void;
};

export function Composer({ place, agents, placeholder, onSend }: Props) {
  const colors = useColors();
  const { bottom } = useSafeAreaInsets();
  const key = `${place.roomId}/${place.threadId}`;
  const [text, setText] = useState(drafts.get(key) ?? "");
  const [caret, setCaret] = useState(text.length);
  const runs = useGoni(useShallow((s) => runsIn(s.active, place)));
  const stop = useGoni((s) => s.stop);

  const change = (next: string) => {
    setText(next);
    if (next) drafts.set(key, next);
    else drafts.delete(key);
  };

  const mention = mentionAt(text, caret);
  const all = agents.length > 0 && "all".startsWith(mention?.query ?? "-");
  const found = mention ? agents.filter((a) => a.name.startsWith(mention.query)) : [];
  const complete = (name: string) => {
    if (!mention) return;
    change(`${text.slice(0, mention.start)}@${name} ${text.slice(caret)}`);
    setCaret(mention.start + name.length + 2);
  };

  const ready = text.trim() !== "";
  const send = () => {
    if (!ready) return;
    onSend(text);
    change("");
    setCaret(0);
  };
  // With nothing written, the button stops who is working here.
  const stops = !ready && runs.length > 0;

  return (
    <View style={{ borderTopWidth: 0.5, borderColor: colors.border, paddingBottom: Math.max(bottom, 8) }}>
      {(found.length > 0 || (mention && all)) && (
        <View
          accessibilityLabel="Agents to mention"
          style={{ borderBottomWidth: 0.5, borderColor: colors.border }}
        >
          {found.slice(0, 4).map((agent) => (
            <Suggestion key={agent.id} name={agent.name} agent={agent} onPress={() => complete(agent.name)} />
          ))}
          {all && <Suggestion name="all" onPress={() => complete("all")} />}
        </View>
      )}
      <View
        style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 12, paddingTop: 8 }}
      >
        <TextInput
          // While it is empty, the placeholder is read out.
          accessibilityLabel={text ? placeholder : undefined}
          multiline
          value={text}
          onChangeText={change}
          onSelectionChange={(e) => setCaret(e.nativeEvent.selection.end)}
          placeholder={placeholder}
          placeholderTextColor={colors.mutedForeground}
          style={{
            flex: 1,
            maxHeight: 140,
            minHeight: 40,
            paddingHorizontal: 14,
            paddingTop: 10,
            paddingBottom: 10,
            borderRadius: 20,
            fontSize: 16,
            color: colors.foreground,
            backgroundColor: colors.muted,
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={stops ? "Stop" : "Send"}
          disabled={!ready && !stops}
          hitSlop={6}
          onPress={() => (stops ? void stop(place) : send())}
          style={({ pressed }) => ({
            width: 40,
            height: 40,
            borderRadius: 20,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: stops ? colors.foreground : colors.primary,
            opacity: !ready && !stops ? 0.35 : pressed ? 0.7 : 1,
          })}
        >
          {stops ? (
            <View style={{ width: 13, height: 13, borderRadius: 3, backgroundColor: colors.background }} />
          ) : (
            <Label size={20} bold color={colors.onPrimary} allowFontScaling={false}>
              ↑
            </Label>
          )}
        </Pressable>
      </View>
    </View>
  );
}

function Suggestion({ name, agent, onPress }: { name: string; agent?: PhoneAgent; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 16,
        minHeight: 44,
        backgroundColor: pressed ? colors.muted : undefined,
      })}
    >
      {agent && <Avatar agent={agent} size={26} />}
      <Label size={15}>@{name}</Label>
      {!agent && (
        <Label size={13} muted>
          everyone here
        </Label>
      )}
    </Pressable>
  );
}
