import { useState } from "react";
import { ActivityIndicator, Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useShallow } from "zustand/react/shallow";
import { PhotoRow } from "@/components/Files";
import { Icon } from "@/components/Icon";
import { Avatar, Label } from "@/components/ui";
import { PHOTOS_PER_MESSAGE, type Photo } from "@/lib/files";
import { mentionAt } from "@/lib/mention";
import { useColors } from "@/lib/theme";
import type { PhoneAgent } from "@/lib/types";
import { pickPhotos } from "@/state/device";
import { type Place, runsIn, useGoni } from "@/state/goni";

/** What I was writing in each place, until Goni quits. */
const drafts = new Map<string, { text: string; photos: Photo[] }>();

type Props = {
  place: Place;
  /** Who can be @mentioned here; nobody in direct messages. */
  agents: PhoneAgent[];
  placeholder: string;
  onSend: (body: string, photos: Photo[]) => void;
};

export function Composer({ place, agents, placeholder, onSend }: Props) {
  const colors = useColors();
  const { bottom } = useSafeAreaInsets();
  const key = `${place.roomId}/${place.threadId}`;
  const [{ text, photos }, setDraft] = useState(drafts.get(key) ?? { text: "", photos: [] });
  const [picking, setPicking] = useState(false);
  const [caret, setCaret] = useState(text.length);
  const [focused, setFocused] = useState(false);
  const runs = useGoni(useShallow((s) => runsIn(s.active, place)));
  const stop = useGoni((s) => s.stop);

  const change = (to: { text?: string; photos?: Photo[] }) => {
    setDraft((now) => {
      const next = { ...now, ...to };
      if (next.text || next.photos.length > 0) drafts.set(key, next);
      else drafts.delete(key);
      return next;
    });
  };

  const pick = async () => {
    setPicking(true);
    try {
      const picked = await pickPhotos(PHOTOS_PER_MESSAGE - photos.length);
      change({ photos: [...photos, ...picked] });
    } catch {
      useGoni.getState().say("Goni couldn't read that photo. If it is in iCloud, open it in Photos first.");
    } finally {
      setPicking(false);
    }
  };

  const mention = mentionAt(text, caret);
  const all = agents.length > 0 && "all".startsWith(mention?.query ?? "-");
  const found = mention ? agents.filter((a) => a.name.startsWith(mention.query)) : [];
  const complete = (name: string) => {
    if (!mention) return;
    change({ text: `${text.slice(0, mention.start)}@${name} ${text.slice(caret)}` });
    setCaret(mention.start + name.length + 2);
  };

  const ready = (text.trim() !== "" || photos.length > 0) && !picking;
  const send = () => {
    if (!ready) return;
    onSend(text, photos);
    change({ text: "", photos: [] });
    setCaret(0);
  };
  const mentionSomeone = () => {
    const before = text.slice(0, caret);
    const added = before === "" || /\s$/.test(before) ? "@" : " @";
    change({ text: before + added + text.slice(caret) });
    setCaret(caret + added.length);
  };

  // With nothing written, the button stops who is working here.
  const stops = !ready && runs.length > 0;
  // One line until I write; then the buttons get their own.
  const open = focused || text !== "" || photos.length > 0;

  const add = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Add photos"
      disabled={picking || photos.length >= PHOTOS_PER_MESSAGE}
      hitSlop={6}
      onPress={() => void pick()}
      style={({ pressed }) => ({
        width: 34,
        height: 34,
        borderRadius: 17,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.muted,
        opacity: photos.length >= PHOTOS_PER_MESSAGE ? 0.35 : pressed ? 0.5 : 1,
      })}
    >
      {picking ? <ActivityIndicator size="small" /> : <Icon name="plus" size={20} />}
    </Pressable>
  );
  const go = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={stops ? "Stop" : "Send"}
      disabled={!ready && !stops}
      hitSlop={6}
      onPress={() => (stops ? void stop(place) : send())}
      style={({ pressed }) => ({
        width: 34,
        height: 34,
        borderRadius: 17,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: stops ? colors.foreground : ready ? colors.primary : colors.muted,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      {stops ? (
        <View style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: colors.background }} />
      ) : (
        <Icon name="arrow-up" size={20} color={ready ? colors.onPrimary : colors.mutedForeground} />
      )}
    </Pressable>
  );

  return (
    <View
      style={{
        borderWidth: 0.5,
        borderBottomWidth: 0,
        borderColor: colors.border,
        borderTopLeftRadius: 18,
        borderTopRightRadius: 18,
        paddingBottom: Math.max(bottom, 8),
      }}
    >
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
      {photos.length > 0 && (
        <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
          <PhotoRow
            photos={photos}
            onRemove={(id) => change({ photos: photos.filter((p) => p.id !== id) })}
          />
        </View>
      )}
      <View
        style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingTop: 6 }}
      >
        {!open && add}
        <TextInput
          // While it is empty, the placeholder is read out.
          accessibilityLabel={text ? placeholder : undefined}
          multiline
          value={text}
          onChangeText={(next) => change({ text: next })}
          onSelectionChange={(e) => setCaret(e.nativeEvent.selection.end)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={placeholder}
          placeholderTextColor={colors.mutedForeground}
          style={{
            flex: 1,
            maxHeight: 140,
            minHeight: 40,
            paddingHorizontal: 4,
            paddingTop: 10,
            paddingBottom: 10,
            fontSize: 16,
            color: colors.foreground,
          }}
        />
        {!open && stops && go}
      </View>
      {open && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 12,
            paddingTop: 2,
          }}
        >
          {add}
          {agents.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Mention an agent"
              hitSlop={6}
              onPress={mentionSomeone}
              style={({ pressed }) => ({
                width: 34,
                height: 34,
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed ? 0.5 : 1,
              })}
            >
              <Icon name="at-sign" color={colors.mutedForeground} />
            </Pressable>
          )}
          <View style={{ flex: 1 }} />
          {go}
        </View>
      )}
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
