import { X } from "lucide-react";
import { useEffect } from "react";
import { useApp } from "@/state/app";

/** Shows the last error for a few seconds. */
export function Toast() {
  const error = useApp((s) => s.error);
  const setError = useApp((s) => s.setError);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(timer);
  }, [error, setError]);

  if (!error) return null;
  return (
    <div
      role="alert"
      className="fixed right-4 bottom-4 z-50 flex max-w-sm items-start gap-2 rounded-lg border border-border bg-background py-2.5 pr-2 pl-3.5 text-[13px] shadow-panel animate-[fade-in_150ms_ease-out]"
    >
      <span className="mt-0.5 size-2 shrink-0 rounded-full bg-destructive" />
      <p className="flex-1">{error}</p>
      <button
        type="button"
        onClick={() => setError(null)}
        className="rounded p-0.5 text-muted-foreground hover:text-foreground"
      >
        <X className="size-3.5" />
        <span className="sr-only">Dismiss</span>
      </button>
    </div>
  );
}
