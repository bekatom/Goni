import { CalendarRange } from "lucide-react";
import { Popover } from "radix-ui";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ANY_TIME, type DateRange, isAnyTime, isBackwards, rangeLabel } from "@/lib/dateRange";
import { cn } from "@/lib/utils";

/** A list's date filter: From and To, each a date with an optional time. */
export function DateRangeFilter({
  range,
  onChange,
  label,
}: {
  range: DateRange;
  onChange: (range: DateRange) => void;
  /** What the dates are of, such as "Date sent". */
  label: string;
}) {
  const active = !isAnyTime(range);
  const text = rangeLabel(range);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          variant="secondary"
          aria-label={`${label}: ${text}`}
          title={label}
          className={cn("px-2.5 font-normal", active && "border-primary/60 text-primary")}
        >
          <CalendarRange className="size-3.5" />
          {text}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={4}
          aria-label={label}
          className="z-50 w-80 rounded-lg border border-border bg-background p-3 shadow-panel"
        >
          <div className="flex flex-col gap-3">
            <Moment
              name="From"
              date={range.fromDate}
              time={range.fromTime}
              onChange={(fromDate, fromTime) => onChange({ ...range, fromDate, fromTime })}
            />
            <Moment
              name="To"
              date={range.toDate}
              time={range.toTime}
              onChange={(toDate, toTime) => onChange({ ...range, toDate, toTime })}
            />
          </div>
          {isBackwards(range) && (
            <p role="alert" className="mt-2 text-[12px] text-destructive">
              From is later than To.
            </p>
          )}
          <div className="mt-3 flex items-center justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">Without a time, the whole day counts.</p>
            <Button variant="ghost" size="sm" disabled={!active} onClick={() => onChange(ANY_TIME)}>
              Clear
            </Button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Moment({
  name,
  date,
  time,
  onChange,
}: {
  name: string;
  date: string;
  time: string;
  onChange: (date: string, time: string) => void;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted-foreground">
        {name}
      </label>
      <div className="flex gap-2">
        <Input
          id={id}
          type="date"
          value={date}
          // A time means nothing without its date.
          onChange={(e) => onChange(e.target.value, e.target.value ? time : "")}
        />
        <Input
          type="time"
          aria-label={`${name} time`}
          className="w-32 shrink-0"
          value={time}
          disabled={!date}
          onChange={(e) => onChange(date, e.target.value)}
        />
      </div>
    </div>
  );
}
