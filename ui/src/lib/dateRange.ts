import { formatTime } from "@/lib/format";

/** Two moments as the date and time fields hold them ("2026-12-22", "09:30"); "" for not set. */
export type DateRange = { fromDate: string; fromTime: string; toDate: string; toTime: string };

export const ANY_TIME: DateRange = { fromDate: "", fromTime: "", toDate: "", toTime: "" };

function moment(date: string, time: string): number | null {
  if (!date) return null;
  const ms = new Date(`${date}T${time}`).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** The first and last millisecond of the range in local time; null where it is open. Without a
 * time, From is the start of its day and To the end of its day. */
export function rangeBounds(range: DateRange): { from: number | null; to: number | null } {
  return {
    from: moment(range.fromDate, range.fromTime || "00:00"),
    to: moment(range.toDate, `${range.toTime || "23:59"}:59.999`),
  };
}

export function inRange(ms: number, range: DateRange): boolean {
  const { from, to } = rangeBounds(range);
  return (from === null || ms >= from) && (to === null || ms <= to);
}

export function isAnyTime(range: DateRange): boolean {
  return !range.fromDate && !range.toDate;
}

/** From is later than To, so nothing can match. */
export function isBackwards(range: DateRange): boolean {
  const { from, to } = rangeBounds(range);
  return from !== null && to !== null && from > to;
}

const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const dayWithYear = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

/** "Any date", "From 1 Dec", "Until 22 Dec 3:30 PM", or "1 Dec – 22 Dec". */
export function rangeLabel(range: DateRange, now: number = Date.now()): string {
  const { from, to } = rangeBounds(range);
  const text = (ms: number, time: string) => {
    const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
    return `${(sameYear ? day : dayWithYear).format(ms)}${time ? ` ${formatTime(ms)}` : ""}`;
  };
  if (from !== null && to !== null) {
    const [a, b] = [text(from, range.fromTime), text(to, range.toTime)];
    return a === b ? a : `${a} – ${b}`;
  }
  if (from !== null) return `From ${text(from, range.fromTime)}`;
  if (to !== null) return `Until ${text(to, range.toTime)}`;
  return "Any date";
}
