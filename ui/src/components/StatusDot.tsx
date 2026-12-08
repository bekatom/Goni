import { cn } from "@/lib/utils";

export type DotTone = "ok" | "warn" | "error" | "idle" | "busy";

const tones: Record<DotTone, string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  error: "bg-destructive",
  idle: "bg-muted-foreground/40",
  busy: "bg-primary animate-pulse",
};

export function StatusDot({ tone, label }: { tone: DotTone; label: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn("inline-block size-2 shrink-0 rounded-full", tones[tone])}
    />
  );
}
