import { Label, Textarea } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** Longest instructions an agent or room may have, as goni-core allows. */
export const INSTRUCTIONS_MAX = 32_000;

/** A textarea for instructions, capped at {@link INSTRUCTIONS_MAX} characters, with a count. */
export function InstructionsField({
  id,
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
}) {
  const count = value.length;
  const near = count >= INSTRUCTIONS_MAX * 0.9;
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <Label htmlFor={id}>{label}</Label>
        <span
          id={`${id}-count`}
          className={cn(
            "text-[11px] tabular-nums",
            count >= INSTRUCTIONS_MAX
              ? "text-destructive"
              : near
                ? "font-medium text-foreground"
                : "text-muted-foreground",
          )}
          aria-live="polite"
        >
          {count.toLocaleString("en-US")} / {INSTRUCTIONS_MAX.toLocaleString("en-US")}
        </span>
      </div>
      <Textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        maxLength={INSTRUCTIONS_MAX}
        aria-describedby={`${id}-count`}
      />
      {hint && <p className="mt-1 text-[12px] text-muted-foreground">{hint}</p>}
    </div>
  );
}
