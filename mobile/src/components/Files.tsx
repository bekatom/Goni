import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, View } from "react-native";
import { Label } from "@/components/ui";
import { formatSize, type Photo, shownAs, showsItself } from "@/lib/files";
import { useColors } from "@/lib/theme";
import type { ArtifactRef, Attachment } from "@/lib/types";
import { useGoni } from "@/state/goni";

const dataUrl = (mime: string, data: string) => ({ uri: `data:${mime};base64,${data}` });

/** Something from the Mac, or why it isn't here. Tried again when the Mac is back. */
export function useLoaded<T>(id: string, load: ((id: string) => Promise<T>) | null) {
  const round = useGoni((s) => s.round);
  const online = useGoni((s) => s.status === "online");
  const [state, setState] = useState<{ value: T | null; error: string | null }>({ value: null, error: null });
  const missing = state.value === null;
  useEffect(() => {
    if (!load || !online || round === 0 || !missing) return;
    let wanted = true;
    load(id).then(
      (value) => wanted && setState({ value, error: null }),
      (error: unknown) =>
        wanted && setState({ value: null, error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      wanted = false;
    };
  }, [id, load, online, round, missing]);
  return state;
}

/** The files of a message: small pictures as they are, the rest by name. */
export function Files({ files }: { files: Attachment[] }) {
  if (files.length === 0) return null;
  return (
    <View style={{ gap: 6, marginTop: 6 }}>
      {files.map((file) =>
        showsItself(file) ? <Picture key={file.id} file={file} /> : <FileCard key={file.id} file={file} />,
      )}
    </View>
  );
}

function Picture({ file }: { file: Attachment }) {
  const router = useRouter();
  const colors = useColors();
  const { value, error } = useLoaded(file.id, useGoni.getState().file);
  if (error) return <Card title={file.name} detail={error} />;
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={file.name}
      onPress={() => router.push({ pathname: "/file/[id]", params: { id: file.id } })}
      // Its place is there before the picture, so the chat doesn't jump.
      style={{
        width: 220,
        height: 165,
        borderRadius: 10,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.muted,
      }}
    >
      {value ? (
        <Image
          source={dataUrl(file.mime, value)}
          resizeMode="cover"
          style={{ width: "100%", height: "100%" }}
        />
      ) : (
        <ActivityIndicator size="small" />
      )}
    </Pressable>
  );
}

function FileCard({ file }: { file: Attachment }) {
  const router = useRouter();
  const opens = shownAs(file) !== null;
  return (
    <Card
      title={file.name}
      detail={`${formatSize(file.size)}${opens ? "" : " · Open it on your Mac"}`}
      onPress={opens ? () => router.push({ pathname: "/file/[id]", params: { id: file.id } }) : undefined}
    />
  );
}

const KINDS = { document: "Document", code: "Code", website: "Website", diagram: "Diagram" };

export function Artifacts({ artifacts }: { artifacts: ArtifactRef[] }) {
  const router = useRouter();
  if (artifacts.length === 0) return null;
  return (
    <View style={{ gap: 6, marginTop: 6 }}>
      {artifacts.map(({ id, title, type }) => (
        <Card
          key={id}
          title={title}
          detail={KINDS[type]}
          onPress={() => router.push({ pathname: "/artifact/[id]", params: { id } })}
        />
      ))}
    </View>
  );
}

function Card({ title, detail, onPress }: { title: string; detail: string; onPress?: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        padding: 10,
        borderRadius: 10,
        backgroundColor: colors.muted,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <View style={{ flex: 1 }}>
        <Label size={14} bold numberOfLines={1}>
          {title}
        </Label>
        <Label size={12} muted>
          {detail}
        </Label>
      </View>
      {onPress && <Label muted>›</Label>}
    </Pressable>
  );
}

/** Photos that are not on the Mac yet. */
export function PhotoRow({ photos, onRemove }: { photos: Photo[]; onRemove?: (id: string) => void }) {
  const colors = useColors();
  if (photos.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <View style={{ flexDirection: "row", gap: 8 }}>
        {photos.map(({ id, name, data }) => (
          <View key={id}>
            <Image
              accessibilityLabel={name}
              source={dataUrl("image/jpeg", data)}
              style={{ width: 72, height: 72, borderRadius: 8, opacity: onRemove ? 1 : 0.6 }}
            />
            {onRemove && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${name}`}
                hitSlop={8}
                onPress={() => onRemove(id)}
                style={{
                  position: "absolute",
                  top: 4,
                  right: 4,
                  width: 22,
                  height: 22,
                  borderRadius: 11,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.foreground,
                }}
              >
                <Label size={13} bold color={colors.background} allowFontScaling={false}>
                  ✕
                </Label>
              </Pressable>
            )}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}
