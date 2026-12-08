import { ArrowUp } from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useApp } from "@/state/app";

const MAX_HEIGHT = 240;

type Props = { roomId: string; roomName: string };

/** Enter sends, Shift+Enter adds a line. Drafts are kept per room while the app runs. */
export function Composer({ roomId, roomName }: Props) {
  const sendMessage = useApp((s) => s.sendMessage);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const value = drafts[roomId] ?? "";

  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus whenever the room changes.
  useEffect(() => {
    ref.current?.focus();
  }, [roomId]);

  // Grow with the text up to MAX_HEIGHT, then scroll.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure whenever the text changes.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [value]);

  async function send() {
    if (!value.trim() || sending) return;
    setSending(true);
    const ok = await sendMessage(roomId, value);
    setSending(false);
    if (ok) setDrafts((d) => ({ ...d, [roomId]: "" }));
    ref.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <div className="shrink-0 px-5 pb-5">
      <div className="flex items-end gap-2 rounded-xl border border-input bg-background p-2 pl-3 transition-shadow duration-150 focus-within:border-primary focus-within:ring-3 focus-within:ring-ring/30">
        <textarea
          ref={ref}
          rows={1}
          value={value}
          onChange={(e) => setDrafts((d) => ({ ...d, [roomId]: e.target.value }))}
          onKeyDown={onKeyDown}
          placeholder={`Message #${roomName}`}
          aria-label={`Message #${roomName}`}
          className="max-h-60 min-h-7 flex-1 resize-none bg-transparent py-1 text-[14px] leading-5 outline-none placeholder:text-muted-foreground/70"
        />
        <Button
          size="icon"
          onClick={() => void send()}
          disabled={!value.trim() || sending}
          title="Send (Enter)"
        >
          <ArrowUp />
          <span className="sr-only">Send</span>
        </Button>
      </div>
    </div>
  );
}
