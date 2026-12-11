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

describe("usage figures", () => {
  it("formats durations, tokens, dollars and times ahead", async () => {
    const { formatAhead, formatDuration, formatTokens, formatUsd, formatUsdFine } = await import(
      "@/lib/format"
    );
    expect([
      formatDuration(400),
      formatDuration(42_000),
      formatDuration(185_000),
      formatDuration(3_900_000),
    ]).toEqual(["0 s", "42 s", "3 min 5 s", "1 h 5 min"]);
    expect([formatTokens(950), formatTokens(1200), formatTokens(12_345), formatTokens(1_250_000)]).toEqual([
      "950",
      "1.2k",
      "12k",
      "1.3M",
    ]);
    expect([formatUsd(4.2), formatUsd(0.001), formatUsd(0)]).toEqual(["$4.20", "under $0.01", "$0.00"]);
    expect([formatUsdFine(0.0034), formatUsdFine(0.0001), formatUsdFine(0.42)]).toEqual([
      "$0.003",
      "under $0.001",
      "$0.42",
    ]);
    const now = new Date(2026, 11, 11, 13, 0).getTime();
    const at = (d: number, h: number) => new Date(2026, 11, d, h, 30).getTime();
    expect(formatAhead(at(11, 15), now)).toMatch(/^3:30/);
    expect(formatAhead(at(12, 9), now)).toMatch(/^tomorrow 9:30/);
    expect(formatAhead(at(15, 9), now)).toMatch(/^Tue 9:30/);
    expect(formatAhead(at(25, 9), now)).toMatch(/25 Dec|Dec 25/);
  });
});
