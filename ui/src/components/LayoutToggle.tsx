import { LayoutGrid, List, Search } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export type Layout = "list" | "cards";

/** A page's list or card view, remembered under `storageKey`. */
export function useLayout(storageKey: string): [Layout, (next: Layout) => void] {
  const [layout, setLayoutState] = useState<Layout>(() => {
    try {
      return localStorage.getItem(storageKey) === "cards" ? "cards" : "list";
    } catch {
      return "list";
    }
  });
  const setLayout = (next: Layout) => {
    setLayoutState(next);
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      // Not remembered; the choice still applies now.
    }
  };
  return [layout, setLayout];
}

export function LayoutToggle({ layout, onChange }: { layout: Layout; onChange: (next: Layout) => void }) {
  return (
    <fieldset className="ml-auto flex shrink-0 rounded-md border border-border p-0.5" aria-label="Layout">
      <LayoutButton active={layout === "list"} onClick={() => onChange("list")} label="List view">
        <List />
      </LayoutButton>
      <LayoutButton active={layout === "cards"} onClick={() => onChange("cards")} label="Card view">
        <LayoutGrid />
      </LayoutButton>
    </fieldset>
  );
}

function LayoutButton({
  active,
  onClick,
  label,
  children,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={label}
      className={cn(
        "flex size-7 items-center justify-center rounded text-muted-foreground transition-colors duration-150 hover:text-foreground [&_svg]:size-3.5",
        active && "bg-hover text-foreground",
      )}
    >
      {children}
      <span className="sr-only">{label}</span>
    </button>
  );
}

/** A search field for a page's list; Escape clears it. */
export function SearchField({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <div className="relative flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onChange("")}
        placeholder={label}
        aria-label={label}
        className="pl-8"
        spellCheck={false}
        autoComplete="off"
      />
    </div>
  );
}
