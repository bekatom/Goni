import { type FormEvent, useEffect, useState } from "react";
import type { Room } from "@/bindings";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Edit this room; create a new one when absent. */
  room?: Room;
};

/** Create a room, or rename one and change its topic. */
export function RoomDialog({ open, onOpenChange, room }: Props) {
  const createRoom = useApp((s) => s.createRoom);
  const updateRoom = useApp((s) => s.updateRoom);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setName(room?.name ?? "");
      setTopic(room?.topic ?? "");
      setError(null);
    }
  }, [open, room]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      if (room) await updateRoom(room.id, name, topic);
      else await createRoom(name, topic);
      onOpenChange(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={room ? "Edit room" : "New room"}
      description={room ? undefined : "A room is where you and your agents work on something together."}
    >
      <form onSubmit={submit} className="space-y-3.5">
        <div>
          <Label htmlFor="room-name">Name</Label>
          <Input
            id="room-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. release-planning"
            maxLength={80}
            autoFocus
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div>
          <Label htmlFor="room-topic">Topic (optional)</Label>
          <Input
            id="room-topic"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="What is this room for?"
            maxLength={300}
            autoComplete="off"
          />
        </div>
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving || !name.trim()}>
            {room ? "Save" : "Create room"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
