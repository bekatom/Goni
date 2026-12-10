import { X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { Composer } from "@/components/Composer";
import { MessageRow, toRows } from "@/components/MessageList";
import { ResizeHandle, useStoredWidth } from "@/components/ResizeHandle";
import { Button } from "@/components/ui/button";
import type { Room } from "@/lib/types";
import { useApp } from "@/state/app";

/** The open thread, beside the room: its first message, the replies, and a composer for it. */
export const MIN_THREAD_WIDTH = 320;
const DEFAULT_THREAD_WIDTH = 400;

export function ThreadPanel({ room, dmAgentName }: { room: Room; dmAgentName: string | null }) {
  const threadId = useApp((s) => s.openThreadId);
  const root = useApp((s) => s.threadRoot);
  const replies = useApp((s) => (s.openThreadId ? s.threads[s.openThreadId] : undefined));
  const closeThread = useApp((s) => s.closeThread);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useStoredWidth("goni.threadPanelWidth", DEFAULT_THREAD_WIDTH, MIN_THREAD_WIDTH);
  const last = replies?.at(-1);
  const signature = last ? `${last.id}:${last.body.length}:${last.status}` : "";

  // Follow new replies.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the newest reply grows.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [signature]);

  if (!threadId) return null;
  const rows = root ? toRows([root, ...(replies ?? [])]) : [];
  const count = replies?.length ?? 0;

  return (
    <aside
      aria-label="Thread"
      className="relative flex shrink-0 flex-col border-l border-border"
      // The room keeps at least ~360px beside the sidebar.
      style={{ width: `max(${MIN_THREAD_WIDTH}px, min(${width}px, calc(100vw - 600px)))` }}
      onKeyDown={(e) => {
        if (e.key === "Escape") closeThread();
      }}
    >
      <ResizeHandle label="Resize thread" width={width} min={MIN_THREAD_WIDTH} onResize={setWidth} />
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4"
      >
        <h2 className="text-[14px] font-semibold">Thread</h2>
        <span className="truncate text-[12px] text-muted-foreground">
          {dmAgentName ? `@${dmAgentName}` : `#${room.name}`}
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="ml-auto"
          onClick={closeThread}
          title="Close thread (Esc)"
        >
          <X />
          <span className="sr-only">Close thread</span>
        </Button>
      </header>
      <div ref={scrollRef} className="selectable flex-1 overflow-y-auto pb-3">
        {!root && <p className="px-5 py-6 text-[13px] text-muted-foreground">Loading…</p>}
        {rows.map((row, i) => (
          <div key={row.message.id}>
            <MessageRow row={{ ...row, showDay: false, showHeader: i <= 1 || row.showHeader }} inThread />
            {i === 0 && (
              <div className="flex items-center gap-3 px-5 py-2">
                <span className="text-[11px] text-muted-foreground">
                  {count === 0 ? "No replies yet" : count === 1 ? "1 reply" : `${count} replies`}
                </span>
                <div className="h-px flex-1 bg-border" />
              </div>
            )}
          </div>
        ))}
      </div>
      {room.archivedAt === null ? (
        <Composer roomId={room.id} roomName={room.name} threadId={threadId} dmAgentName={dmAgentName} />
      ) : (
        <p className="shrink-0 px-5 pb-5 text-[12px] text-muted-foreground">This room is archived.</p>
      )}
    </aside>
  );
}
