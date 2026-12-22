import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, TextInput, View } from "react-native";
import { Connected } from "@/components/Connected";
import { JumpTo } from "@/components/JumpTo";
import { Label, TextButton } from "@/components/ui";
import { useColors } from "@/lib/theme";

/** Who to write to. */
export default function NewMessageScreen() {
  const router = useRouter();
  const colors = useColors();
  const [query, setQuery] = useState("");
  return (
    <>
      <Stack.Screen
        options={{ headerLeft: () => <TextButton title="Cancel" onPress={() => router.back()} /> }}
      />
      <Connected>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 18,
            borderBottomWidth: 0.5,
            borderColor: colors.border,
          }}
        >
          <Label muted>To:</Label>
          <TextInput
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setQuery}
            placeholder="#a-room or @an-agent"
            placeholderTextColor={colors.mutedForeground}
            style={{ flex: 1, minHeight: 50, fontSize: 16, color: colors.foreground }}
          />
        </View>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={{ paddingVertical: 12 }}
        >
          <JumpTo all query={query} onOpen={() => router.back()} />
        </ScrollView>
      </Connected>
    </>
  );
}
