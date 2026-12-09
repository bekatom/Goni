import { Bot } from "lucide-react";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Goni's avatar colours, in the order the dialog offers them (the names match Rust's list). */
export const AVATAR_COLORS: Record<string, string> = {
  blue: "#2563eb",
  green: "#16a34a",
  amber: "#d97706",
  rose: "#e11d48",
  violet: "#7c3aed",
  teal: "#0d9488",
  orange: "#ea580c",
  slate: "#475569",
  indigo: "#4f46e5",
  sky: "#0284c7",
  pink: "#db2777",
  lime: "#65a30d",
};

/** Emoji to pick from, in groups; any single emoji can be typed instead. */
export const AVATAR_EMOJI_GROUPS: { name: string; emoji: string[] }[] = [
  {
    name: "Roles",
    emoji: [
      "🤖",
      "🧠",
      "👾",
      "🧙",
      "🦸",
      "🧑‍💻",
      "👩‍🔬",
      "🕵️",
      "🧑‍🎨",
      "🧑‍🏫",
      "🧑‍⚖️",
      "🧑‍🚀",
      "🥷",
      "👻",
      "🎩",
      "👑",
    ],
  },
  {
    name: "Animals",
    emoji: ["🦊", "🐙", "🦉", "🐝", "🐱", "🐶", "🐼", "🦁", "🐯", "🐸", "🐧", "🦄", "🐢", "🦋", "🐳", "🦖"],
  },
  {
    name: "Nature",
    emoji: ["🌱", "🌵", "🍀", "🌸", "🌻", "🍄", "🌊", "🔥", "⚡", "❄️", "🌙", "☀️", "🌈", "⭐", "🪐", "🌍"],
  },
  {
    name: "Work",
    emoji: ["🛠️", "🔍", "✍️", "🎨", "🧪", "📚", "💡", "📊", "📝", "📐", "🔬", "🧭", "🗂️", "📣", "💻", "⚙️"],
  },
  {
    name: "Symbols",
    emoji: ["🚀", "🎯", "💎", "🧩", "🎲", "🔮", "🛡️", "🗝️", "🏆", "❤️", "💬", "✨", "☕", "🍕", "🎵", "🧿"],
  },
];

export const AVATAR_EMOJI = AVATAR_EMOJI_GROUPS.flatMap((g) => g.emoji);

const SIZES = {
  xs: "size-4 rounded text-[10px] [&_svg]:size-3",
  sm: "size-5 rounded-md text-[12px] [&_svg]:size-3.5",
  md: "size-8 rounded-lg text-[16px] [&_svg]:size-4",
  lg: "size-10 rounded-xl text-[20px] [&_svg]:size-5",
};

type Props = {
  agent: Pick<Agent, "avatar" | "color"> | null | undefined;
  size?: keyof typeof SIZES;
  className?: string;
};

/** An agent's emoji on its colour, or the robot when it has none. */
export function AgentAvatar({ agent, size = "md", className }: Props) {
  const color = agent?.color ? AVATAR_COLORS[agent.color] : undefined;
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center leading-none",
        !color && "bg-muted text-foreground",
        SIZES[size],
        className,
      )}
      style={color ? { backgroundColor: `${color}22`, color } : undefined}
    >
      {agent?.avatar ?? <Bot />}
    </span>
  );
}
