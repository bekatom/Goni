import { useColorScheme } from "react-native";

/** The Mac app's colours (ui/src/styles.css). */
const light = {
  background: "#ffffff",
  /** Behind the title and the search box. */
  header: "#ecebfa",
  /** Fields and cards on the header. */
  field: "#ffffff",
  foreground: "#161619",
  muted: "#f3f3f5",
  mutedForeground: "#6b6b74",
  border: "#e2e2e5",
  primary: "#5f5cdc",
  onPrimary: "#ffffff",
  primarySoft: "#eaedff",
  destructive: "#db2c2b",
  working: "#10a37f",
};

const dark: typeof light = {
  background: "#17171a",
  header: "#24242b",
  field: "#3a3a43",
  foreground: "#eeeef0",
  muted: "#222226",
  mutedForeground: "#9d9da6",
  border: "#2d2d31",
  primary: "#7e83f7",
  onPrimary: "#ffffff",
  primarySoft: "#282a4b",
  destructive: "#f0574e",
  working: "#34c99a",
};

export type Colors = typeof light;

export const useDark = () => useColorScheme() === "dark";
export const useColors = (): Colors => (useDark() ? dark : light);

/** An agent's colours, by the names the Mac uses. */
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
