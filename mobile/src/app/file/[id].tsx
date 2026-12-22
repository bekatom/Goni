import { Stack, useLocalSearchParams } from "expo-router";
import { ActivityIndicator, Image, ScrollView, useWindowDimensions } from "react-native";
import { Connected } from "@/components/Connected";
import { useLoaded } from "@/components/Files";
import { Source } from "@/components/Source";
import { Empty, Label } from "@/components/ui";
import { readText, shownAs } from "@/lib/files";
import { useGoni } from "@/state/goni";

export default function FileScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const file = useGoni((s) =>
    [...Object.values(s.timelines).flatMap((t) => t.messages), ...Object.values(s.threads).flat()]
      .flatMap((m) => m.attachments)
      .find((a) => a.id === id),
  );
  const { value, error } = useLoaded(id, useGoni.getState().file);
  return (
    <>
      <Stack.Screen options={{ title: file?.name ?? "" }} />
      <Connected>
        {value && file ? (
          shownAs(file) === "image" ? (
            <Zoomable uri={`data:${file.mime};base64,${value}`} name={file.name} />
          ) : (
            <Source text={readText(value)} />
          )
        ) : (
          <Empty>{error ? <Label muted>{error}</Label> : <ActivityIndicator />}</Empty>
        )}
      </Connected>
    </>
  );
}

function Zoomable({ uri, name }: { uri: string; name: string }) {
  const { width, height } = useWindowDimensions();
  return (
    <ScrollView
      maximumZoomScale={6}
      centerContent
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
    >
      <Image
        accessibilityLabel={name}
        source={{ uri }}
        resizeMode="contain"
        style={{ width, height: height * 0.75 }}
      />
    </ScrollView>
  );
}
