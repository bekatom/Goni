export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "goni.theme";

export function loadThemePreference(storage: Pick<Storage, "getItem"> = localStorage): ThemePreference {
  const value = storage.getItem(STORAGE_KEY);
  return value === "dark" || value === "system" || value === "light" ? value : "light";
}

export function saveThemePreference(pref: ThemePreference, storage: Pick<Storage, "setItem"> = localStorage) {
  storage.setItem(STORAGE_KEY, pref);
}

export function resolveTheme(pref: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  if (pref === "system") return systemPrefersDark ? "dark" : "light";
  return pref;
}

/** ⌘⇧L: flips between light and dark, leaving "system" for an explicit choice. */
export function toggledTheme(current: ResolvedTheme): ThemePreference {
  return current === "dark" ? "light" : "dark";
}

export function applyTheme(theme: ResolvedTheme, root: HTMLElement = document.documentElement) {
  root.classList.toggle("dark", theme === "dark");
  root.style.colorScheme = theme;
}
