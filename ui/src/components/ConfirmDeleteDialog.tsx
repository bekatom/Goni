import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { Room } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

type Props = { room: Room; open: boolean; onOpenChange: (open: boolean) => void };

export function ConfirmDeleteDialog({ room, open, onOpenChange }: Props) {
  const deleteRoom = useApp((s) => s.deleteRoom);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const dm = room.dmAgentId !== null;
  const chats = useWorkspace((s) => s.agents.some((a) => a.id === room.dmAgentId && a.threaded));

  async function confirm() {
    setDeleting(true);
    try {
      await deleteRoom(room.id);
      onOpenChange(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setError(null);
        onOpenChange(next);
      }}
      title={
        chats
          ? `Delete all your chats with @${room.name}?`
          : dm
            ? `Delete your conversation with @${room.name}?`
            : `Delete #${room.name}?`
      }
      description={
        dm
          ? "All its messages are deleted from this Mac. This cannot be undone. The agent stays."
          : "The room and all its messages are deleted from this Mac. This cannot be undone."
      }
    >
      {error && (
        <p role="alert" className="mb-3 text-[13px] text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button variant="destructive" onClick={confirm} disabled={deleting}>
          {chats ? "Delete all chats" : dm ? "Delete conversation" : "Delete room"}
        </Button>
      </div>
    </Dialog>
  );
}
