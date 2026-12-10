import { CornerUpRight, Hash, Lock, X } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { commands } from "@/bindings";
import { AgentAvatar } from "@/components/AgentAvatar";
import { MessageBody } from "@/components/MessageParts";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { formatDay, formatTime } from "@/lib/format";
import type { Agent, Message, Room } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

/** Where a forward goes: an agent (into its direct messages) or a room. */
export type Recipient = { kind: "agent"; id: string } | { kind: "room"; id: string };

/** What is being forwarded: a whole message, or text selected in it. */
export type ForwardSource = { message: Message; text: string };

const NO_MENTIONS = new Set<string>();
/** Longest message I can post, in characters; Rust checks the same limit (`MESSAGE_BODY_MAX`). */
const MESSAGE_BODY_MAX = 20_000;

/** The message to post: my note, then the forwarded text as a quote saying where it came from. */
export function forwardBody(note: string, text: string, origin: string): string {
  const quoted = text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((line) => (line.trim() ? `> ${line.trimEnd()}` : ">"))
    .join("\n");
  const head = `> ↪ **Forwarded** from ${origin}\n>\n${quoted}`;
  return note.trim() ? `${note.trim()}\n\n${head}` : head;
}

function authorName(message: Message, agents: Agent[]): string {
  if (message.author.kind === "me") return "You";
  const id = message.author.id;
  const agent = agents.find((a) => a.id === id);
  return agent ? `@${agent.name}` : "a deleted agent";
}

function roomLabel(room: Room | undefined, agents: Agent[]): string {
  if (!room) return "a deleted room";
  if (room.dmAgentId) {
    const agent = agents.find((a) => a.id === room.dmAgentId);
    return `direct messages with @${agent?.name ?? room.name}`;
  }
  return `#${room.name}`;
}

export function ForwardDialog() {
  const source = useApp((s) => s.forwarding);
  const setForwarding = useApp((s) => s.setForwarding);
  if (!source) return null;
  return (
    <ForwardForm key={source.message.id + source.text} source={source} onClose={() => setForwarding(null)} />
  );
}

function ForwardForm({ source, onClose }: { source: ForwardSource; onClose: () => void }) {
  const agents = useWorkspace((s) => s.agents);
  const rooms = useApp((s) => s.rooms);
  const [to, setTo] = useState<Recipient[]>([]);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { message, text } = source;
  const fromRoom = rooms.find((r) => r.id === message.roomId);
  const author = authorName(message, agents);
  const when = `${formatDay(message.createdAt)} ${formatTime(message.createdAt)}`;
  const origin = `${author} in ${roomLabel(fromRoom, agents)} · ${when}`;
  const body = forwardBody(note, text, origin);
  const length = [...body].length;
  const tooLong = length > MESSAGE_BODY_MAX;

  const names = to.map((r) =>
    r.kind === "agent"
      ? `@${agents.find((a) => a.id === r.id)?.name ?? "agent"}`
      : `#${rooms.find((x) => x.id === r.id)?.name ?? "room"}`,
  );
  const target = names.length === 0 ? "" : names.length === 1 ? names[0] : `${names.length} places`;

  async function send() {
    setSending(true);
    setError(null);
    const app = useApp.getState();
    try {
      for (const recipient of to) {
        let roomId = recipient.id;
        if (recipient.kind === "agent") {
          const dm = await commands.openDm(recipient.id);
          app.replaceRoom(dm);
          roomId = dm.id;
        }
        app.upsertMessage(await commands.postMessage(roomId, body, null, [], null));
      }
      app.setNotice(`Forwarded to ${names.join(", ")}`);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setSending(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(body);
      useApp.getState().setNotice("Copied as a forward");
    } catch {
      setError("Could not copy to the clipboard.");
    }
  }

  const readers = to
    .filter((r) => !(r.kind === "room" && r.id === message.roomId))
    .map((r) => names[to.indexOf(r)]);

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Forward message"
      description="Send a copy to an agent or a room, with an optional note."
      className="w-[min(560px,calc(100vw-32px))]"
    >
      <RecipientField to={to} onChange={setTo} />
      <label htmlFor="forward-note" className="mt-4 mb-1 block text-[13px] font-medium">
        Note (optional)
      </label>
      <Textarea
        id="forward-note"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Add a message, e.g. Can you dig into this?"
        className="min-h-16"
      />

      <figure className="mt-4 rounded-xl border border-border p-3.5">
        <figcaption className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
          <CornerUpRight className="size-3.5" aria-hidden /> Forwarded
          {text.trim() !== message.body.trim() && <span className="font-normal">· selected text</span>}
        </figcaption>
        <div className="flex items-baseline gap-2 text-[13px]">
          <span className="font-semibold">{author}</span>
          <span className="text-[12px] text-muted-foreground">
            {roomLabel(fromRoom, agents)} · {when}
          </span>
        </div>
        <div className="mt-1 max-h-56 overflow-y-auto">
          <MessageBody body={text} agentNames={NO_MENTIONS} />
        </div>
      </figure>

      {readers.length > 0 && (
        <p className="mt-3 flex items-start gap-2 text-[12px] text-muted-foreground">
          <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {readers.join(", ")} will be able to read this, even without access to where it came from.
          {to.some((r) => r.kind === "room") &&
            " In a room, @mention an agent in the note to have it answer."}
        </p>
      )}
      {tooLong && (
        <p role="alert" className="mt-3 text-[12px] text-destructive">
          Too long to forward: {length.toLocaleString("en-US")} / {MESSAGE_BODY_MAX.toLocaleString("en-US")}{" "}
          characters. Select part of the message and forward that.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-[12px] text-destructive">
          {error}
        </p>
      )}

      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={() => void copy()} className="mr-auto">
          Copy as forward
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={() => void send()} disabled={sending || to.length === 0 || tooLong}>
          {target ? `Forward to ${target}` : "Forward"}
        </Button>
      </div>
    </Dialog>
  );
}

/** "To:" with a chip per recipient and a field that suggests agents and rooms as you type. */
function RecipientField({ to, onChange }: { to: Recipient[]; onChange: (to: Recipient[]) => void }) {
  const agents = useWorkspace((s) => s.agents);
  const allRooms = useApp((s) => s.rooms);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);

  const picked = (r: Recipient) => to.some((x) => x.kind === r.kind && x.id === r.id);
  const q = query.trim().replace(/^[@#]/, "").toLowerCase();
  const options: { recipient: Recipient; label: string; agent?: Agent }[] = [
    ...agents.map((a) => ({
      recipient: { kind: "agent" as const, id: a.id },
      label: `@${a.name}`,
      agent: a,
    })),
    ...allRooms
      .filter((r) => r.dmAgentId === null && r.archivedAt === null)
      .map((r) => ({ recipient: { kind: "room" as const, id: r.id }, label: `#${r.name}` })),
  ].filter((o) => !picked(o.recipient) && o.label.slice(1).toLowerCase().includes(q));

  const add = (recipient: Recipient) => {
    onChange([...to, recipient]);
    setQuery("");
    setActive(0);
  };

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => Math.min(i + 1, options.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter") {
      const option = options[active];
      if (option) {
        event.preventDefault();
        add(option.recipient);
      }
    } else if (event.key === "Backspace" && query === "" && to.length > 0) {
      onChange(to.slice(0, -1));
    }
  }

  return (
    <div className="relative">
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 focus-within:border-primary">
        <span className="text-[13px] text-muted-foreground">To:</span>
        {to.map((r) => {
          const agent = r.kind === "agent" ? agents.find((a) => a.id === r.id) : undefined;
          const label =
            r.kind === "agent"
              ? `@${agent?.name ?? "agent"}`
              : `#${allRooms.find((x) => x.id === r.id)?.name ?? "room"}`;
          return (
            <span
              key={`${r.kind}:${r.id}`}
              className="flex items-center gap-1 rounded-md bg-background py-0.5 pr-0.5 pl-1 text-[13px] shadow-sm"
            >
              {agent ? (
                <AgentAvatar agent={agent} size="xs" />
              ) : (
                <Hash className="size-3.5 text-muted-foreground" />
              )}
              {label.slice(1)}
              <button
                type="button"
                onClick={() => onChange(to.filter((x) => x !== r))}
                className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
                <span className="sr-only">Remove {label}</span>
              </button>
            </span>
          );
        })}
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          placeholder={to.length === 0 ? "Add an agent or a room…" : "Add another…"}
          aria-label="Forward to"
          role="combobox"
          aria-expanded={open && options.length > 0}
          aria-controls="forward-options"
          autoComplete="off"
          spellCheck={false}
          className="h-7 min-w-32 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
        />
      </div>
      {open && options.length > 0 && (
        <div
          id="forward-options"
          role="listbox"
          aria-label="Agents and rooms"
          className="absolute inset-x-0 top-full z-10 mt-1 max-h-56 overflow-y-auto rounded-lg border border-border bg-background p-1 shadow-panel"
        >
          {options.map((o, i) => (
            <div
              key={`${o.recipient.kind}:${o.recipient.id}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              // Pick before the field loses focus.
              onMouseDown={(e) => {
                e.preventDefault();
                add(o.recipient);
              }}
              onMouseEnter={() => setActive(i)}
              className={cn(
                "flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-[13px]",
                i === active && "bg-hover",
              )}
            >
              {o.agent ? (
                <AgentAvatar agent={o.agent} size="sm" />
              ) : (
                <Hash className="size-4 text-muted-foreground" />
              )}
              <span className="truncate">{o.label.slice(1)}</span>
              <span className="ml-auto text-[11px] text-muted-foreground">
                {o.recipient.kind === "agent" ? "Agent · direct message" : "Room"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
