import { create } from "zustand";
import {
  applyTheme,
  loadThemePreference,
  type ResolvedTheme,
  resolveTheme,
  saveThemePreference,
  type ThemePreference,
  toggledTheme,
} from "@/lib/theme";

type ThemeState = {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (pref: ThemePreference) => void;
  toggle: () => void;
};

const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
const systemDark = () => media?.matches ?? false;

const initial = loadThemePreference();

export const useTheme = create<ThemeState>()((set, get) => ({
  preference: initial,
  resolved: resolveTheme(initial, systemDark()),
  setPreference(preference) {
    saveThemePreference(preference);
    const resolved = resolveTheme(preference, systemDark());
    applyTheme(resolved);
    set({ preference, resolved });
  },
  toggle() {
    get().setPreference(toggledTheme(get().resolved));
  },
}));

/** Applies the saved theme before the first paint and follows the system while set to "system". */
export function initTheme() {
  applyTheme(useTheme.getState().resolved);
  media?.addEventListener("change", () => {
    const { preference } = useTheme.getState();
    if (preference !== "system") return;
    const resolved = resolveTheme(preference, systemDark());
    applyTheme(resolved);
    useTheme.setState({ resolved });
  });
}
