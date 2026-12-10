import { type FormEvent, useEffect, useState } from "react";
import { AgentPicker } from "@/components/AgentPicker";
import { InstructionsField } from "@/components/InstructionsField";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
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

/** Create a room with the agents I invite, or change a room's name, topic, agents, instructions
 * and working folder. */
export function RoomDialog({ open, onOpenChange, room }: Props) {
  const createRoom = useApp((s) => s.createRoom);
  const updateRoom = useApp((s) => s.updateRoom);
  const setRoomAgents = useApp((s) => s.setRoomAgents);
  const agents = useWorkspace((s) => s.agents);
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [instructions, setInstructions] = useState("");
  const [workingDir, setWorkingDir] = useState("");
  const [defaultAgentId, setDefaultAgentId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setName(room?.name ?? "");
      setTopic(room?.topic ?? "");
      setInstructions(room?.instructions ?? "");
      setWorkingDir(room?.workingDir ?? "");
      setDefaultAgentId(room?.defaultAgentId ?? "");
      setAgentIds(room?.agentIds ?? []);
      setError(null);
    }
  }, [open, room]);

  const members = agentIds.filter((id) => agents.some((a) => a.id === id));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    // Only an agent in the room can be its default.
    const form = {
      name,
      topic,
      instructions,
      workingDir,
      defaultAgentId: members.includes(defaultAgentId) ? defaultAgentId : "",
    };
    try {
      if (room) {
        await updateRoom(room.id, form);
        const same =
          agentIds.length === room.agentIds.length && agentIds.every((id) => room.agentIds.includes(id));
        if (!same) await setRoomAgents(room.id, agentIds);
      } else {
        await createRoom(form, agentIds);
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
          label="Agents in this room"
          agents={agents}
          selected={agentIds}
          onChange={setAgentIds}
          defaultAgentId={members.includes(defaultAgentId) ? defaultAgentId : null}
        />
        <p className="-mt-1.5 text-[12px] text-muted-foreground">
          Only agents in the room answer here. Mentioning another agent with @ invites it.
        </p>
        <div>
          <Label htmlFor="room-default-agent">Default agent</Label>
          <Select
            id="room-default-agent"
            value={members.includes(defaultAgentId) ? defaultAgentId : ""}
            onChange={(e) => setDefaultAgentId(e.target.value)}
            disabled={members.length === 0}
          >
            <option value="">None: only the agents I mention answer</option>
            {members.map((id) => (
              <option key={id} value={id}>
                @{agents.find((a) => a.id === id)?.name}
              </option>
            ))}
          </Select>
          <p className="mt-1 text-[12px] text-muted-foreground">
            Answers your messages here that mention no one. Each of those replies uses your plan.
          </p>
        </div>
        <InstructionsField
          id="room-instructions"
          label="Instructions for agents (optional)"
          value={instructions}
          onChange={setInstructions}
          placeholder="e.g. Follow RELEASE.md. Run the tests before saying something is done."
          hint="Every agent gets these with each message here, on top of its own instructions. Where they disagree, the room's win."
        />
        <div>
          <Label htmlFor="room-dir">Working folder (optional)</Label>
          <Input
            id="room-dir"
            value={workingDir}
            onChange={(e) => setWorkingDir(e.target.value)}
            placeholder="Each agent's own folder"
            maxLength={1000}
            autoComplete="off"
            spellCheck={false}
          />
          <p className="mt-1 text-[12px] text-muted-foreground">
            Agents read and edit files here in this room, instead of their own folder. Created if missing.
            Changing it starts their conversation here afresh.
          </p>
        </div>
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
        {/* Stays in view while the form scrolls. */}
        <div className="sticky bottom-0 -mx-5 flex justify-end gap-2 border-t border-border bg-background px-5 pt-3 pb-0.5">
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
