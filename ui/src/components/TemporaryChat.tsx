import { MessageCircleDashed } from "lucide-react";
import { Messages } from "@/components/MessageList";
import { Button } from "@/components/ui/button";
import { useTemporary } from "@/state/temporary";

/** A temporary chat's messages, or what it is before the first one. */
export function TemporaryMessages({ roomId, agentName }: { roomId: string; agentName: string }) {
  const id = useTemporary((s) => s.open?.id);
  const messages = useTemporary((s) => s.messages);
  if (messages.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-5 text-center">
        <div className="mb-3 flex size-10 items-center justify-center rounded-xl bg-primary-soft text-primary">
          <MessageCircleDashed className="size-5" aria-hidden />
        </div>
        <h2 className="text-xl font-semibold">Temporary chat with @{agentName}</h2>
        <p className="mt-1 max-w-md text-[13px] text-muted-foreground">
          It isn't saved in Goni or listed anywhere, and @{agentName} doesn't use or add to memory. It's gone
          when you end it, open another conversation or quit.
        </p>
      </div>
    );
  }
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/50 px-5 py-1.5 text-[12px] text-muted-foreground">
        <MessageCircleDashed className="size-3.5 shrink-0" aria-hidden />
        <p className="min-w-0 flex-1">Not saved: gone when you end it, open another conversation or quit.</p>
        <Button variant="secondary" size="sm" onClick={() => useTemporary.getState().end()}>
          End chat
        </Button>
      </div>
      <Messages key={id} roomId={roomId} messages={messages} inChat temporary />
    </>
  );
}
