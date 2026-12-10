import { Copy, CornerUpRight, TextQuote } from "lucide-react";
import { useEffect, useState } from "react";
import { useApp } from "@/state/app";

type Selected = { text: string; messageId: string; threadId: string; top: number; left: number };

/** The message a node is in, if any. */
function messageOf(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  return element?.closest<HTMLElement>("[data-message-id]") ?? null;
}

/** What is selected inside one message, and where to show the toolbar; null otherwise. */
export function readSelection(selection: Selection | null): Selected | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const message = messageOf(selection.anchorNode);
  if (!message || message !== messageOf(selection.focusNode)) return null;
  const messageId = message.dataset.messageId;
  if (!messageId) return null;
  const range = selection.getRangeAt(0);
  const rect =
    typeof range.getBoundingClientRect === "function"
      ? range.getBoundingClientRect()
      : message.getBoundingClientRect();
  return {
    text,
    messageId,
    // A reply in a thread quotes into that thread; any other message starts or opens its own.
    threadId: message.dataset.threadId || messageId,
    top: Math.max(8, rect.top - 40),
    left: Math.min(Math.max(8, rect.left + rect.width / 2 - 130), window.innerWidth - 268),
  };
}

/** A small bar over text selected in a message: copy it, or quote it in the message's thread. */
export function SelectionToolbar() {
  const [selected, setSelected] = useState<Selected | null>(null);

  useEffect(() => {
    const update = () => setSelected(readSelection(window.getSelection()));
    const onChange = () => {
      // Hide as soon as the selection goes away; show only once the mouse or keys let go.
      if (window.getSelection()?.isCollapsed) setSelected(null);
    };
    const hide = () => setSelected(null);
    document.addEventListener("mouseup", update);
    document.addEventListener("keyup", update);
    document.addEventListener("selectionchange", onChange);
    window.addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("mouseup", update);
      document.removeEventListener("keyup", update);
      document.removeEventListener("selectionchange", onChange);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);

  if (!selected) return null;

  const done = () => {
    window.getSelection()?.removeAllRanges();
    setSelected(null);
  };

  return (
    <div
      role="toolbar"
      aria-label="Selected text"
      style={{ top: selected.top, left: selected.left }}
      // Keep the selection while clicking the buttons.
      onMouseDown={(e) => e.preventDefault()}
      className="fixed z-50 flex items-center gap-px rounded-lg border border-border bg-background p-0.5 shadow-panel animate-[fade-in_100ms_ease-out]"
    >
      <button
        type="button"
        onClick={() => {
          const { setNotice, setError } = useApp.getState();
          navigator.clipboard.writeText(selected.text).then(
            () => setNotice("Copied"),
            () => setError("Could not copy to the clipboard."),
          );
          done();
        }}
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium hover:bg-hover [&_svg]:size-3.5"
      >
        <Copy /> Copy
      </button>
      <button
        type="button"
        onClick={() => {
          void useApp.getState().quoteInThread(selected.threadId, selected.text);
          done();
        }}
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium hover:bg-hover [&_svg]:size-3.5"
      >
        <TextQuote /> Quote in thread
      </button>
      <button
        type="button"
        onClick={() => {
          const message = useApp.getState().findMessage(selected.messageId);
          if (message) useApp.getState().setForwarding({ message, text: selected.text });
          done();
        }}
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium hover:bg-hover [&_svg]:size-3.5"
      >
        <CornerUpRight /> Forward
      </button>
    </div>
  );
}
