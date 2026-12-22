import { useMemo } from "react";
import { Linking } from "react-native";
import { EnrichedMarkdownText, type MarkdownStyle } from "react-native-enriched-markdown";
import { type Colors, useColors } from "@/lib/theme";

const styles = ({
  foreground,
  muted,
  mutedForeground,
  border,
  primary,
  background,
}: Colors): MarkdownStyle => {
  const text = { color: foreground, fontSize: 16, lineHeight: 23 };
  const heading = (fontSize: number) => ({ color: foreground, fontSize, lineHeight: fontSize * 1.35 });
  return {
    paragraph: { ...text, marginBottom: 10 },
    h1: heading(22),
    h2: heading(20),
    h3: heading(18),
    h4: heading(16),
    h5: heading(16),
    h6: heading(16),
    list: { ...text, bulletColor: mutedForeground, markerColor: mutedForeground },
    blockquote: { ...text, color: mutedForeground, borderColor: border, backgroundColor: background },
    strong: { color: foreground },
    em: { color: foreground },
    link: { color: primary, underline: true },
    code: { color: foreground, backgroundColor: muted, borderColor: border },
    codeBlock: {
      color: foreground,
      fontSize: 13,
      backgroundColor: muted,
      borderColor: border,
      borderRadius: 8,
    },
    thematicBreak: { color: border },
    table: {
      ...text,
      fontSize: 14,
      headerBackgroundColor: muted,
      headerTextColor: foreground,
      rowEvenBackgroundColor: background,
      rowOddBackgroundColor: background,
      borderColor: border,
    },
  };
};

/** Never answers: an image's address could tell a stranger what an agent read. */
const noImages = () => new Promise<never>(() => {});

function openLink({ url }: { url: string }) {
  if (/^(https?|mailto):/i.test(url)) Linking.openURL(url).catch(() => {});
}

/** Formatted text from an agent or me. Loads nothing by itself. */
export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const colors = useColors();
  const style = useMemo(() => styles(colors), [colors]);
  return (
    <EnrichedMarkdownText
      markdown={text}
      markdownStyle={style}
      flavor="github"
      streamingAnimation={streaming}
      // Holding a message opens its menu, which can copy it.
      selectable={false}
      allowTrailingMargin={false}
      enableLinkPreview={false}
      resolveImageSource={noImages}
      onLinkPress={openLink}
    />
  );
}
