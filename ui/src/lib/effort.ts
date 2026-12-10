/** "xhigh" → "Extra high"; other levels as the adapter spells them, capitalised. */
export function effortName(level: string): string {
  const known: Record<string, string> = { xhigh: "Extra high", max: "Max", ultra: "Ultra" };
  return known[level] ?? level.charAt(0).toUpperCase() + level.slice(1).replace(/[_-]/g, " ");
}
