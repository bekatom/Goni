import { useState } from "react";
import { cn } from "@/lib/utils";

/** A width remembered under `storageKey`, at least `min`. */
export function useStoredWidth(
  storageKey: string,
  fallback: number,
  min: number,
): [number, (w: number) => void] {
  const [width, setState] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      return Number.isFinite(saved) && saved >= min ? saved : fallback;
    } catch {
      return fallback;
    }
  });
  const setWidth = (next: number) => {
    const clamped = Math.max(min, Math.round(next));
    setState(clamped);
    try {
      localStorage.setItem(storageKey, String(clamped));
    } catch {
      // Not remembered; the width still applies now.
    }
  };
  return [width, setWidth];
}

const STEP = 40;

/**
 * The draggable edge of a panel: its left one for a panel on the right (dragging left widens it), or
 * its right one for a panel on the left. Arrow keys work too.
 * The drag is measured from where it started, so the panel need not touch the window's edge.
 */
export function ResizeHandle({
  label,
  width,
  min,
  edge = "left",
  onResize,
}: {
  label: string;
  width: number;
  min: number;
  edge?: "left" | "right";
  onResize: (width: number) => void;
}) {
  const grow = edge === "left" ? -1 : 1;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a draggable splitter, with arrow keys for the keyboard.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      tabIndex={0}
      title="Drag to resize"
      className={cn(
        "absolute inset-y-0 z-10 w-2 cursor-col-resize transition-colors hover:bg-primary/20 focus-visible:bg-primary/30 focus-visible:outline-none",
        edge === "left" ? "-left-1" : "-right-1",
      )}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const handle = e.currentTarget;
        const startX = e.clientX;
        // What is shown, which the window may cap below the remembered width.
        const startWidth = handle.parentElement?.getBoundingClientRect().width || width;
        // Keep getting moves over iframes and editors, and stop text selection meanwhile.
        handle.setPointerCapture?.(e.pointerId);
        const { cursor, userSelect } = document.body.style;
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
        const move = (event: PointerEvent) =>
          onResize(Math.max(min, startWidth + grow * (event.clientX - startX)));
        const up = () => {
          document.body.style.cursor = cursor;
          document.body.style.userSelect = userSelect;
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", up);
          handle.removeEventListener("pointercancel", up);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", up);
        handle.addEventListener("pointercancel", up);
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onResize(Math.max(min, width - grow * STEP));
        if (e.key === "ArrowRight") onResize(Math.max(min, width + grow * STEP));
      }}
    />
  );
}
