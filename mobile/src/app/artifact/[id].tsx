import { Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, ScrollView } from "react-native";
import { Connected } from "@/components/Connected";
import { useLoaded } from "@/components/Files";
import { Markdown } from "@/components/Markdown";
import { Diagram, Website } from "@/components/Sandbox";
import { Source } from "@/components/Source";
import { Empty, Label, TextButton } from "@/components/ui";
import type { ArtifactContent } from "@/lib/types";
import { useGoni } from "@/state/goni";

export default function ArtifactScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { value, error } = useLoaded(id, useGoni.getState().artifact);
  const [source, setSource] = useState(false);
  const hasSource = value !== null && value.artifact.type !== "code";
  return (
    <>
      <Stack.Screen
        options={{
          title: value?.artifact.title ?? "",
          headerRight: hasSource
            ? () => <TextButton title={source ? "Preview" : "Source"} onPress={() => setSource(!source)} />
            : undefined,
        }}
      />
      <Connected>
        {!value ? (
          <Empty>{error ? <Label muted>{error}</Label> : <ActivityIndicator />}</Empty>
        ) : source ? (
          <Source text={value.content} />
        ) : (
          <Preview content={value} />
        )}
      </Connected>
    </>
  );
}

function Preview({ content: { artifact, content } }: { content: ArtifactContent }) {
  switch (artifact.type) {
    case "document":
      return (
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16 }}>
          <Markdown text={content} />
        </ScrollView>
      );
    case "code":
      return <Source text={content} />;
    case "website":
      return <Website html={content} />;
    case "diagram":
      return <Diagram source={content} />;
  }
}
