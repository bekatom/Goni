import { Maximize2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { MessageBody } from "@/components/MessageParts";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const NO_MENTIONS = new Set<string>();

type Props = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Most characters allowed. Longer text is kept (never cut) and the count turns red. */
  limit?: number;
};

/** A text field for Markdown: Write and Preview tabs, and a button that opens it large. */
export function MarkdownEditor({ id, label, value, onChange, placeholder, limit }: Props) {
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [expanded, setExpanded] = useState(false);
  return (
    <div>
      <div className="mb-1 flex items-center gap-1">
        <label htmlFor={id} className="mr-auto text-[13px] font-medium text-muted-foreground">
          {label}
        </label>
        <Tabs mode={mode} setMode={setMode} label={label} />
        <button
          type="button"
          onClick={() => setExpanded(true)}
          title="Open larger"
          className="ml-1 rounded p-1 text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
        >
          <Maximize2 />
          <span className="sr-only">Open {label.toLowerCase()} larger</span>
        </button>
      </div>
      {mode === "write" ? (
        <Textarea
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-invalid={limit !== undefined && charCount(value) > limit}
          className="min-h-56 font-mono text-[12.5px]"
        />
      ) : (
        <Preview value={value} className="min-h-56" />
      )}
      <div className="mt-1 flex items-start justify-between gap-3">
        <p className="text-[11px] text-muted-foreground">
          Markdown works: **bold**, # headings, - lists, `code`, [links](https://…).
        </p>
        <CharacterCount value={value} limit={limit} />
      </div>
      {expanded && (
        <Dialog
          open
          onOpenChange={(open) => !open && setExpanded(false)}
          title={label}
          className="top-[4vh] max-h-[92vh] w-[min(1100px,calc(100vw-32px))]"
        >
          <div className="grid h-[calc(92vh-9rem)] min-h-64 gap-3 md:grid-cols-2">
            <Textarea
              aria-label={`${label} (large)`}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              placeholder={placeholder}
              aria-invalid={limit !== undefined && charCount(value) > limit}
              autoFocus
              className="h-full min-h-0 resize-none font-mono text-[12.5px]"
            />
            <Preview value={value} className="h-full overflow-y-auto" />
          </div>
          <div className="mt-3 flex items-center justify-between">
            <CharacterCount value={value} limit={limit} />
            <Button onClick={() => setExpanded(false)}>Done</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** Characters as Rust counts them (an emoji is one, not two). */
export function charCount(value: string): number {
  let count = 0;
  for (const _ of value) count++;
  return count;
}

/** "1,234 / 50,000 characters", red with how much to cut once over the limit. */
export function CharacterCount({ value, limit }: { value: string; limit?: number }) {
  const count = charCount(value);
  const over = limit !== undefined && count > limit;
  const near = limit !== undefined && !over && count > limit * 0.9;
  return (
    <span
      aria-live="polite"
      className={cn(
        "shrink-0 text-[11px] text-muted-foreground tabular-nums",
        near && "text-amber-600 dark:text-amber-400",
        over && "font-medium text-destructive",
      )}
    >
      {count.toLocaleString("en-US")}
      {limit !== undefined && ` / ${limit.toLocaleString("en-US")}`} characters
      {over && ` · ${(count - (limit ?? 0)).toLocaleString("en-US")} too many`}
    </span>
  );
}

function Tabs({
  mode,
  setMode,
  label,
}: {
  mode: "write" | "preview";
  setMode: (mode: "write" | "preview") => void;
  label: string;
}) {
  const tab = (value: "write" | "preview", text: ReactNode) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === value}
      onClick={() => setMode(value)}
      className={cn(
        "rounded px-2 py-0.5 text-[12px] text-muted-foreground hover:text-foreground",
        mode === value && "bg-hover font-medium text-foreground",
      )}
    >
      {text}
    </button>
  );
  return (
    <div role="tablist" aria-label={`${label} view`} className="flex">
      {tab("write", "Write")}
      {tab("preview", "Preview")}
    </div>
  );
}

function Preview({ value, className }: { value: string; className?: string }) {
  return (
    <section
      aria-label="Preview"
      className={cn("selectable rounded-md border border-border bg-muted/40 px-3 py-2", className)}
    >
      {value.trim() ? (
        <MessageBody body={value} agentNames={NO_MENTIONS} />
      ) : (
        <p className="text-[13px] text-muted-foreground">Nothing to preview yet.</p>
      )}
    </section>
  );
}
