import { ChevronLeft, ChevronRight } from "lucide-react";
import { type RefObject, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";

export const PAGE_SIZES = [25, 50, 100];
const DEFAULT_SIZE = 25;

export type Pages<T> = {
  /** What this page shows. */
  items: T[];
  total: number;
  /** From 0. */
  page: number;
  count: number;
  size: number;
  setPage: (page: number) => void;
  setSize: (size: number) => void;
  /** Goes on something in the list's page, which a new page scrolls back to the top. */
  top: RefObject<HTMLDivElement | null>;
};

function loadSize(storageKey: string): number {
  try {
    const saved = Number(localStorage.getItem(storageKey));
    return PAGE_SIZES.includes(saved) ? saved : DEFAULT_SIZE;
  } catch {
    return DEFAULT_SIZE;
  }
}

/** Splits a list into pages. Starts again from the first when `filters` changes; the page size is
 * remembered under `storageKey`. */
export function usePages<T>(list: T[], filters: string, storageKey: string): Pages<T> {
  const [size, setSizeState] = useState(() => loadSize(storageKey));
  const [at, setAt] = useState({ filters, page: 0 });
  if (at.filters !== filters) setAt({ filters, page: 0 });
  const top = useRef<HTMLDivElement>(null);
  const count = Math.max(1, Math.ceil(list.length / size));
  // Deleting the last item of the last page leaves the page before it.
  const page = at.filters === filters ? Math.min(at.page, count - 1) : 0;
  return {
    items: list.slice(page * size, (page + 1) * size),
    total: list.length,
    page,
    count,
    size,
    setPage(next) {
      setAt({ filters, page: next });
      // Only the page's own scroller: scrollIntoView would move the whole window too.
      const scroller = top.current?.closest(".overflow-y-auto");
      if (scroller) scroller.scrollTop = 0;
    },
    setSize(next) {
      // Keeps what is at the top of this page in view.
      setAt({ filters, page: Math.floor((page * size) / next) });
      setSizeState(next);
      try {
        localStorage.setItem(storageKey, String(next));
      } catch {
        // Not remembered; the choice still applies now.
      }
    },
    top,
  };
}

/** The controls under a list; nothing when everything fits on the smallest page. */
export function Pagination<T>({ pages, label }: { pages: Pages<T>; label: string }) {
  const { page, count, size, total, setPage, setSize } = pages;
  if (total <= DEFAULT_SIZE) return null;
  const first = page * size + 1;
  return (
    <nav
      aria-label={label}
      className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground"
    >
      <p className="mr-auto tabular-nums">
        {first.toLocaleString()}–{Math.min(total, first + size - 1).toLocaleString()} of{" "}
        {total.toLocaleString()}
      </p>
      <Select
        aria-label="Per page"
        className="h-7 w-28 text-[12px]"
        value={size}
        onChange={(e) => setSize(Number(e.target.value))}
      >
        {PAGE_SIZES.map((n) => (
          <option key={n} value={n}>
            {n} per page
          </option>
        ))}
      </Select>
      <Button
        variant="ghost"
        size="icon"
        title="Previous page"
        disabled={page === 0}
        onClick={() => setPage(page - 1)}
      >
        <ChevronLeft />
        <span className="sr-only">Previous page</span>
      </Button>
      <span className="tabular-nums" aria-live="polite">
        Page {page + 1} of {count}
      </span>
      <Button
        variant="ghost"
        size="icon"
        title="Next page"
        disabled={page >= count - 1}
        onClick={() => setPage(page + 1)}
      >
        <ChevronRight />
        <span className="sr-only">Next page</span>
      </Button>
    </nav>
  );
}
