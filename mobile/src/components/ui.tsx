import type { ReactNode } from "react";
import { Pressable, type PressableProps, Text, type TextProps, View } from "react-native";
import { AVATAR_COLORS, useColors } from "@/lib/theme";
import type { PhoneAgent } from "@/lib/types";

type LabelProps = TextProps & { size?: number; bold?: boolean; muted?: boolean; color?: string };

export function Label({ size = 16, bold, muted, color, style, ...rest }: LabelProps) {
  const colors = useColors();
  return (
    <Text
      {...rest}
      style={[
        {
          fontSize: size,
          fontWeight: bold ? "600" : "400",
          color: color ?? (muted ? colors.mutedForeground : colors.foreground),
        },
        style,
      ]}
    />
  );
}

type ButtonProps = PressableProps & { title: string; quiet?: boolean };

export function Button({ title, quiet, disabled, ...rest }: ButtonProps) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      {...rest}
      style={({ pressed }) => ({
        minHeight: 48,
        paddingHorizontal: 20,
        borderRadius: 12,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: quiet ? colors.muted : colors.primary,
        opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
      })}
    >
      <Label bold color={quiet ? colors.foreground : colors.onPrimary}>
        {title}
      </Label>
    </Pressable>
  );
}

/** Small text to tap, with room for a finger around it. */
export function TextButton({ title, color, ...rest }: PressableProps & { title: string; color?: string }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="button" hitSlop={12} {...rest}>
      {({ pressed }) => (
        <Label size={14} bold color={color ?? colors.primary} style={{ opacity: pressed ? 0.5 : 1 }}>
          {title}
        </Label>
      )}
    </Pressable>
  );
}

/** How many unread messages; nothing when there are none. */
export function Badge({ count }: { count: number }) {
  const colors = useColors();
  if (count === 0) return null;
  return (
    <View
      accessible
      accessibilityLabel={count === 1 ? "1 unread message" : `${count} unread messages`}
      style={{
        minWidth: 22,
        height: 22,
        borderRadius: 11,
        paddingHorizontal: 7,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.primarySoft,
      }}
    >
      <Label size={12} bold color={colors.primary}>
        {count > 99 ? "99+" : count}
      </Label>
    </View>
  );
}

/** An agent's emoji on its colour; a robot when it has none. */
export function Avatar({ agent, size = 32 }: { agent: PhoneAgent | undefined; size?: number }) {
  const colors = useColors();
  const color = agent?.color ? AVATAR_COLORS[agent.color] : undefined;
  return (
    <Tile size={size} color={color ? `${color}33` : colors.muted}>
      <Text allowFontScaling={false} style={{ fontSize: size * 0.55 }}>
        {agent?.avatar ?? "🤖"}
      </Text>
    </Tile>
  );
}

export const Tile = ({ size, color, children }: { size: number; color: string; children: ReactNode }) => (
  <View
    accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants"
    style={{
      width: size,
      height: size,
      borderRadius: size / 4,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: color,
    }}
  >
    {children}
  </View>
);

/** Text in the middle of an otherwise empty screen. */
export function Empty({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 12 }}>
      {title && (
        <Label size={18} bold style={{ textAlign: "center" }}>
          {title}
        </Label>
      )}
      {children}
    </View>
  );
}
