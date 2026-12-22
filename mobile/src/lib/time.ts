const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const dayWithYear = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "long", day: "numeric" });

export const formatTime = (ms: number) => time.format(ms);

const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

export const isSameDay = (a: number, b: number) => startOfDay(a) === startOfDay(b);

/** "Today", "Yesterday", "Monday, December 1", or a full date for other years. */
export function formatDay(ms: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return (new Date(ms).getFullYear() === new Date(now).getFullYear() ? day : dayWithYear).format(ms);
}

/** The time today, else the day: for lists. */
export const formatWhen = (ms: number, now = Date.now()) =>
  isSameDay(ms, now) ? formatTime(ms) : formatDay(ms, now);
