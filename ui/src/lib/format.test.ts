import { describe, expect, it } from "vitest";
import { formatDay, formatElapsed, isSameDay } from "./format";

describe("formatDay", () => {
  const now = new Date(2026, 11, 8, 15, 0).getTime();

  it("names today and yesterday", () => {
    expect(formatDay(new Date(2026, 11, 8, 0, 5).getTime(), now)).toBe("Today");
    expect(formatDay(new Date(2026, 11, 7, 23, 59).getTime(), now)).toBe("Yesterday");
  });

  it("adds the year only for other years", () => {
    expect(formatDay(new Date(2026, 0, 2).getTime(), now)).not.toMatch(/2026/);
    expect(formatDay(new Date(2025, 0, 2).getTime(), now)).toMatch(/2025/);
  });

  it("compares calendar days, not 24-hour spans", () => {
    expect(isSameDay(new Date(2026, 11, 8, 0, 1).getTime(), new Date(2026, 11, 8, 23, 59).getTime())).toBe(
      true,
    );
    expect(isSameDay(new Date(2026, 11, 7, 23, 59).getTime(), new Date(2026, 11, 8, 0, 1).getTime())).toBe(
      false,
    );
  });
});

describe("formatElapsed", () => {
  it("says minutes, then hours and minutes", () => {
    expect(formatElapsed(-5)).toBe("under a minute");
    expect(formatElapsed(59_000)).toBe("under a minute");
    expect(formatElapsed(3 * 60_000 + 30_000)).toBe("3 min");
    expect(formatElapsed(60 * 60_000)).toBe("1 h");
    expect(formatElapsed(65 * 60_000)).toBe("1 h 5 min");
  });
});
