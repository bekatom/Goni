import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Connected } from "@/components/Connected";
import { Icon } from "@/components/Icon";
import { JumpTo } from "@/components/JumpTo";
import { Page } from "@/components/Screen";
import { Empty, Label, TextButton } from "@/components/ui";
import { excerpt } from "@/lib/text";
import { useColors } from "@/lib/theme";
import { formatWhen } from "@/lib/time";
import type { SearchHit } from "@/lib/types";
import { useGoni } from "@/state/goni";

/** Waits until I stop typing. */
const TYPING = 250;

export default function SearchScreen() {
  const router = useRouter();
  const colors = useColors();
  const { top } = useSafeAreaInsets();
  const [query, setQuery] = useState("");
  return (
    <View style={{ flex: 1, paddingTop: top, backgroundColor: colors.header }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, margin: 12, marginTop: 5 }}>
        <View
          style={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 14,
            borderRadius: 14,
            backgroundColor: colors.field,
          }}
        >
          <Icon name="search" size={19} color={colors.mutedForeground} />
          <TextInput
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            returnKeyType="search"
            // No `value`: setting it back can lose letters when I type fast.
            onChangeText={setQuery}
            placeholder="Jump to or search…"
            placeholderTextColor={colors.mutedForeground}
            style={{ flex: 1, minHeight: 42, fontSize: 16, color: colors.foreground }}
          />
        </View>
        <TextButton title="Cancel" onPress={() => router.back()} />
      </View>
      <Page>
        <Connected>
          <Found query={query} />
        </Connected>
      </Page>
    </View>
  );
}

/** Rooms and agents with this name, then messages with these words. */
function Found({ query }: { query: string }) {
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rooms = useGoni((s) => s.rooms);
  const wanted = query.trim();

  useEffect(() => {
    if (!wanted) {
      setHits(null);
      return;
    }
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const found = await useGoni.getState().search(wanted);
        if (current) {
          setHits(found);
          setError(null);
        }
      } catch (e) {
        if (current) setError(e instanceof Error ? e.message : String(e));
      }
    }, TYPING);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [wanted]);

  // Archived rooms are on the Mac only.
  const shown = hits?.filter((hit) => rooms?.some((r) => r.id === hit.message.roomId)) ?? [];
  if (error) {
    return (
      <Empty>
        <Label muted>{error}</Label>
      </Empty>
    );
  }
  return (
    <FlatList
      data={shown}
      keyExtractor={(hit) => hit.message.id}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={{ paddingVertical: 12 }}
      ListHeaderComponent={
        <>
          <JumpTo query={wanted} />
          {wanted !== "" && (
            <Label size={13} bold muted style={{ paddingHorizontal: 18, paddingTop: 16, paddingBottom: 4 }}>
              Messages
            </Label>
          )}
        </>
      }
      renderItem={({ item }) => <Hit hit={item} />}
      ListEmptyComponent={
        hits && wanted ? (
          <Label muted style={{ paddingHorizontal: 18, paddingVertical: 8 }}>
            Nothing found
          </Label>
        ) : undefined
      }
    />
  );
}

function Hit({ hit: { message, snippet } }: { hit: SearchHit }) {
  const router = useRouter();
  const colors = useColors();
  const { id, roomId, threadId, author } = message;
  const room = useGoni((s) => s.rooms?.find((r) => r.id === roomId));
  const dm = useGoni((s) => s.agents.find((a) => a.id === room?.dmAgentId));
  const writer = useGoni((s) =>
    author.kind === "agent" ? s.agents.find((a) => a.id === author.id) : undefined,
  );
  // With an agent that has separate chats, a message outside one starts one.
  const thread = threadId ?? (dm?.threaded ? id : null);
  const open = () =>
    thread
      ? router.push({ pathname: "/thread/[id]", params: { id: thread, room: roomId, message: id } })
      : router.push({ pathname: "/room/[id]", params: { id: roomId, message: id } });
  const who = author.kind === "me" ? "You" : writer ? `@${writer.name}` : "Deleted agent";
  return (
    <Pressable
      accessibilityRole="button"
      onPress={open}
      style={({ pressed }) => ({
        paddingHorizontal: 16,
        paddingVertical: 10,
        gap: 3,
        backgroundColor: pressed ? colors.muted : undefined,
      })}
    >
      <Label size={13} muted numberOfLines={1}>
        {who} in {dm ? `@${dm.name}` : `#${room?.name ?? "room"}`} · {formatWhen(message.createdAt)}
      </Label>
      <Label size={15} numberOfLines={3}>
        {excerpt(snippet).map((part) => (
          <Label key={part.id} size={15} bold={part.found} color={part.found ? colors.primary : undefined}>
            {part.text}
          </Label>
        ))}
      </Label>
    </Pressable>
  );
}
