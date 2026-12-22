import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, Pressable, TextInput, View } from "react-native";
import { Connected } from "@/components/Connected";
import { Empty, Label } from "@/components/ui";
import { excerpt } from "@/lib/text";
import { useColors } from "@/lib/theme";
import { formatWhen } from "@/lib/time";
import type { SearchHit } from "@/lib/types";
import { useGoni } from "@/state/goni";

/** Waits until I stop typing. */
const TYPING = 250;

export default function SearchScreen() {
  return (
    <Connected>
      <Search />
    </Connected>
  );
}

function Search() {
  const colors = useColors();
  const [query, setQuery] = useState("");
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
  return (
    <View style={{ flex: 1 }}>
      <TextInput
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
        // No `value`: setting it back can lose letters when I type fast.
        onChangeText={setQuery}
        placeholder="Search messages"
        placeholderTextColor={colors.mutedForeground}
        style={{
          margin: 16,
          marginBottom: 8,
          paddingHorizontal: 14,
          minHeight: 40,
          borderRadius: 10,
          fontSize: 16,
          color: colors.foreground,
          backgroundColor: colors.muted,
        }}
      />
      {error ? (
        <Empty>
          <Label muted>{error}</Label>
        </Empty>
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(hit) => hit.message.id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          renderItem={({ item }) => <Hit hit={item} />}
          ListEmptyComponent={
            hits && wanted ? (
              <Label muted style={{ textAlign: "center", padding: 32 }}>
                Nothing found
              </Label>
            ) : undefined
          }
        />
      )}
    </View>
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
