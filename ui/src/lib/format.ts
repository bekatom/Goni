const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const dayWithYearFormat = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "long",
  day: "numeric",
});

export function formatTime(ms: number): string {
  return timeFormat.format(ms);
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** "Today", "Yesterday", "Monday, December 1", or a full date for other years. */
export function formatDay(ms: number, now: number = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (new Date(ms).getFullYear() === new Date(now).getFullYear()) return dayFormat.format(ms);
  return dayWithYearFormat.format(ms);
}

/** "At its usage limit until 3:40 PM" (or "until Monday, December 1, 9:00 AM"). */
export function usageLimitText(until: number | null, now: number = Date.now()): string {
  if (until === null) return "At its usage limit";
  const day = isSameDay(until, now) ? "" : `${formatDay(until, now)}, `;
  return `At its usage limit until ${day}${formatTime(until)}`;
}

export function isSameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

/** Consecutive messages by the same author within this gap share one header. */
export const GROUP_GAP_MS = 5 * 60_000;

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

/** How long something has run: "under a minute", "3 min", "1 h 5 min". */
export function formatElapsed(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}
