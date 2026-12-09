import { Bot, Hash, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import type { Room } from "@/bindings";
import { AgentStatusDot } from "@/components/AgentStatusDot";
import { Composer } from "@/components/Composer";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { MessageList } from "@/components/MessageList";
import { RoomDialog } from "@/components/RoomDialog";
import { ThreadPanel } from "@/components/ThreadPanel";
import { Button } from "@/components/ui/button";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

export function RoomView({ room }: { room: Room }) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const dmAgent = useWorkspace((s) =>
    room.dmAgentId ? s.agents.find((a) => a.id === room.dmAgentId) : undefined,
  );
  const dmAgentName = room.dmAgentId ? (dmAgent?.name ?? room.name) : null;
  const threadOpen = useApp((s) => s.openThreadId !== null);
  const title = dmAgentName ? `@${dmAgentName}` : `#${room.name}`;

  return (
    <div className="flex min-h-0 flex-1">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={title}>
        <header
          data-tauri-drag-region
          className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-5"
        >
          {dmAgentName ? (
            <Bot className="size-4 text-muted-foreground" aria-hidden />
          ) : (
            <Hash className="size-4 text-muted-foreground" aria-hidden />
          )}
          <h1 className="truncate text-[14px] font-semibold">{dmAgentName ?? room.name}</h1>
          {room.dmAgentId && <AgentStatusDot agentId={room.dmAgentId} />}
          {dmAgentName && (
            <p className="truncate border-l border-border pl-2 text-[13px] text-muted-foreground">
              Direct messages
            </p>
          )}
          {!dmAgentName && room.topic && (
            <p className="truncate border-l border-border pl-2 text-[13px] text-muted-foreground">
              {room.topic}
            </p>
          )}
          <div className="ml-auto">
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  title={dmAgentName ? "Conversation options" : "Room options"}
                >
                  <MoreHorizontal />
                  <span className="sr-only">{dmAgentName ? "Conversation options" : "Room options"}</span>
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={4}
                  className="z-50 min-w-40 rounded-lg border border-border bg-background p-1 shadow-panel"
                >
                  {!dmAgentName && (
                    <MenuItem onSelect={() => setEditing(true)}>
                      <Pencil /> Edit room
                    </MenuItem>
                  )}
                  <MenuItem onSelect={() => setDeleting(true)} destructive>
                    <Trash2 /> {dmAgentName ? "Delete conversation" : "Delete room"}
                  </MenuItem>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </header>

        <MessageList room={room} />
        <Composer roomId={room.id} roomName={room.name} dmAgentName={dmAgentName} />

        <RoomDialog open={editing} onOpenChange={setEditing} room={room} />
        <ConfirmDeleteDialog open={deleting} onOpenChange={setDeleting} room={room} />
      </section>
      {threadOpen && <ThreadPanel room={room} dmAgentName={dmAgentName} />}
    </div>
  );
}

function MenuItem({
  children,
  onSelect,
  destructive,
}: {
  children: React.ReactNode;
  onSelect: () => void;
  destructive?: boolean;
}) {
  return (
    <DropdownMenu.Item
      onSelect={onSelect}
      className={`flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-[13px] outline-none data-highlighted:bg-hover [&_svg]:size-3.5 ${destructive ? "text-destructive" : ""}`}
    >
      {children}
    </DropdownMenu.Item>
  );
}
