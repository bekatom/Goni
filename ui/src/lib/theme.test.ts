import { describe, expect, it } from "vitest";
import { applyTheme, loadThemePreference, resolveTheme, toggledTheme } from "./theme";

describe("theme", () => {
  it("defaults to light", () => {
    expect(loadThemePreference({ getItem: () => null })).toBe("light");
    expect(loadThemePreference({ getItem: () => "purple" })).toBe("light");
    expect(loadThemePreference({ getItem: () => "dark" })).toBe("dark");
  });

  it("follows the system only when asked to", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
  });

  it("toggles between light and dark", () => {
    expect(toggledTheme("light")).toBe("dark");
    expect(toggledTheme("dark")).toBe("light");
  });

  it("applies the dark class and color scheme", () => {
    const root = document.createElement("html");
    applyTheme("dark", root);
    expect(root.classList.contains("dark")).toBe(true);
    expect(root.style.colorScheme).toBe("dark");
    applyTheme("light", root);
    expect(root.classList.contains("dark")).toBe(false);
  });
});
