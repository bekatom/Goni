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

/** A running time to the second: "42 s", "3 min 5 s", "1 h 5 min". */
export function formatDuration(ms: number): string {
  const seconds = Math.round(Math.max(0, ms) / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
  return formatElapsed(ms);
}

/** A token count: "950", "12.3k", "1.2M". */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** US dollars: "$4.20", or "under $0.01". */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.005) return "under $0.01";
  return `$${usd.toFixed(2)}`;
}

/** A small amount in USD with enough digits to see it: "$0.003", "$0.42", "under $0.001". */
export function formatUsdFine(usd: number): string {
  if (usd > 0 && usd < 0.0005) return "under $0.001";
  return usd < 0.01 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`;
}

/** When something ahead happens, briefly: "3:23 PM", "tomorrow 3:23 PM", "Tue 3:23 PM", "15 Dec". */
export function formatAhead(ms: number, now = Date.now()): string {
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / 86_400_000);
  if (days <= 0) return formatTime(ms);
  if (days === 1) return `tomorrow ${formatTime(ms)}`;
  if (days < 7)
    return `${new Date(ms).toLocaleDateString(undefined, { weekday: "short" })} ${formatTime(ms)}`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
