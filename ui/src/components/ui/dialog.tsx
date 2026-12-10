import { Dialog as RadixDialog } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
};

export function Dialog({ open, onOpenChange, title, description, children, className }: DialogProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-overlay data-[state=open]:animate-[fade-in_150ms_ease-out]" />
        <RadixDialog.Content
          // Escape in a search with its list open closes the list, not the dialog.
          onEscapeKeyDown={(event) => {
            const target = event.target;
            if (target instanceof HTMLElement && target.closest('[role="combobox"][aria-expanded="true"]')) {
              event.preventDefault();
            }
          }}
          className={cn(
            "fixed left-1/2 top-[12vh] z-50 flex max-h-[76vh] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 flex-col rounded-xl border border-border bg-background p-5 shadow-panel outline-none data-[state=open]:animate-[pop-in_150ms_ease-out]",
            className,
          )}
        >
          <RadixDialog.Title className="shrink-0 text-[15px] font-semibold">{title}</RadixDialog.Title>
          {description ? (
            <RadixDialog.Description className="mt-1 shrink-0 text-[13px] text-muted-foreground">
              {description}
            </RadixDialog.Description>
          ) : (
            <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
          )}
          {/* Long content scrolls inside the dialog, so it always fits the window. */}
          <div className="-mx-5 mt-4 min-h-0 overflow-y-auto px-5">{children}</div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
