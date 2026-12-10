import { Pin, PinOff } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useState } from "react";
import { taskPreview } from "@/components/SchedulePage";
import { Button } from "@/components/ui/button";
import { formatDay, formatTime } from "@/lib/format";
import type { Message } from "@/lib/types";
import { useApp } from "@/state/app";
import { usePinned, usePins } from "@/state/pins";
import { useWorkspace } from "@/state/workspace";

/** The room header's pin button: how many messages are pinned, and a list to jump to them. */
export function PinnedMessages({ roomId }: { roomId: string }) {
  const pinned = usePinned(roomId);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    void usePins.getState().load(roomId);
  }, [roomId]);

  if (pinned.length === 0) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          size="sm"
          title="Pinned messages"
          aria-label={pinned.length === 1 ? "1 pinned message" : `${pinned.length} pinned messages`}
          className="gap-1 px-2 text-muted-foreground"
        >
          <Pin className="size-3.5" />
          <span className="text-[12px] tabular-nums">{pinned.length}</span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={4}
          aria-label="Pinned messages"
          className="z-50 w-96 overflow-hidden rounded-lg border border-border bg-background shadow-panel"
        >
          <h2 className="border-b border-border px-3 py-2 text-[13px] font-semibold">Pinned messages</h2>
          <ul className="max-h-[60vh] overflow-y-auto p-1">
            {pinned.map((message) => (
              <PinnedItem key={message.id} message={message} onOpen={() => setOpen(false)} />
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function PinnedItem({ message, onOpen }: { message: Message; onOpen: () => void }) {
  const agentId = message.author.kind === "agent" ? message.author.id : null;
  const agentName = useWorkspace((s) => (agentId ? s.agents.find((a) => a.id === agentId)?.name : null));
  const author = message.author.kind === "me" ? "You" : agentName ? `@${agentName}` : "Deleted agent";
  const preview = taskPreview(message.body, 200) || (message.attachments.length > 0 ? "Files" : "");
  return (
    <li className="group relative">
      <button
        type="button"
        onClick={() => {
          onOpen();
          void useApp.getState().openMessage(message.roomId, message.id, message.threadId);
        }}
        className="w-full rounded-md px-2.5 py-2 pr-9 text-left hover:bg-hover"
      >
        <div className="flex items-baseline gap-2 text-[12px]">
          <span className="font-semibold">{author}</span>
          {message.scheduleTitle && (
            <span className="truncate text-muted-foreground">{message.scheduleTitle}</span>
          )}
          <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
            {formatDay(message.createdAt)} {formatTime(message.createdAt)}
          </span>
        </div>
        <p className="mt-0.5 line-clamp-2 text-[12.5px] text-foreground/80">{preview}</p>
        {message.threadId && <p className="mt-0.5 text-[11px] text-muted-foreground">In a thread</p>}
      </button>
      <button
        type="button"
        onClick={() => void usePins.getState().setPinned(message, false)}
        title="Unpin"
        className="absolute top-2 right-2 hidden rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground focus-visible:block group-hover:block"
      >
        <PinOff className="size-3.5" />
        <span className="sr-only">Unpin</span>
      </button>
    </li>
  );
}
