import { type FormEvent, useEffect, useState } from "react";
import { AgentPicker } from "@/components/AgentPicker";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import type { Room } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Edit this room; create a new one when absent. */
  room?: Room;
};

/** Create a room with the agents I invite, or change a room's name, topic and agents. */
export function RoomDialog({ open, onOpenChange, room }: Props) {
  const createRoom = useApp((s) => s.createRoom);
  const updateRoom = useApp((s) => s.updateRoom);
  const setRoomAgents = useApp((s) => s.setRoomAgents);
  const agents = useWorkspace((s) => s.agents);
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setName(room?.name ?? "");
      setTopic(room?.topic ?? "");
      setAgentIds(room?.agentIds ?? []);
      setError(null);
    }
  }, [open, room]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      if (room) {
        await updateRoom(room.id, name, topic);
        const same =
          agentIds.length === room.agentIds.length && agentIds.every((id) => room.agentIds.includes(id));
        if (!same) await setRoomAgents(room.id, agentIds);
      } else {
        await createRoom(name, topic, agentIds);
      }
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
        <AgentPicker
          label={room ? "Agents in this room" : "Invite agents"}
          agents={agents}
          selected={agentIds}
          onChange={setAgentIds}
        />
        <p className="-mt-2 text-[12px] text-muted-foreground">
          Only agents in the room answer here. Mentioning another agent with @ invites it.
        </p>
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
