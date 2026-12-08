import { Hash, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import type { Room } from "@/bindings";
import { Composer } from "@/components/Composer";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { MessageList } from "@/components/MessageList";
import { RoomDialog } from "@/components/RoomDialog";
import { Button } from "@/components/ui/button";

export function RoomView({ room }: { room: Room }) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label={`#${room.name}`}>
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-5"
      >
        <Hash className="size-4 text-muted-foreground" aria-hidden />
        <h1 className="truncate text-[14px] font-semibold">{room.name}</h1>
        {room.topic && (
          <p className="truncate border-l border-border pl-2 text-[13px] text-muted-foreground">
            {room.topic}
          </p>
        )}
        <div className="ml-auto">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button variant="ghost" size="icon" title="Room options">
                <MoreHorizontal />
                <span className="sr-only">Room options</span>
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={4}
                className="z-50 min-w-40 rounded-lg border border-border bg-background p-1 shadow-panel"
              >
                <MenuItem onSelect={() => setEditing(true)}>
                  <Pencil /> Edit room
                </MenuItem>
                <MenuItem onSelect={() => setDeleting(true)} destructive>
                  <Trash2 /> Delete room
                </MenuItem>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </header>

      <MessageList room={room} />
      <Composer roomId={room.id} roomName={room.name} />

      <RoomDialog open={editing} onOpenChange={setEditing} room={room} />
      <ConfirmDeleteDialog open={deleting} onOpenChange={setDeleting} room={room} />
    </section>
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
