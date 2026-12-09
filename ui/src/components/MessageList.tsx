import { useVirtualizer } from "@tanstack/react-virtual";
import { Bot, Hash } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MessageBody, MessageFooter, PermissionCards, Steps } from "@/components/MessageParts";
import { formatDay, formatTime, GROUP_GAP_MS, isSameDay } from "@/lib/format";
import type { Message, Room } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

/** Within this many pixels of the bottom we follow new messages. */
const STICK_THRESHOLD = 80;
/** How long a message found by search stays highlighted. */
const HIGHLIGHT_MS = 2500;

type Row = { message: Message; showHeader: boolean; showDay: boolean };

function toRows(messages: Message[]): Row[] {
  return messages.map((message, i) => {
    const prev = messages[i - 1];
    const showDay = !prev || !isSameDay(prev.createdAt, message.createdAt);
    const sameAuthor =
      prev &&
      prev.author.kind === message.author.kind &&
      (prev.author.kind === "me" ||
        (message.author.kind === "agent" && prev.author.id === message.author.id));
    // A hand-off always gets its own header, so it reads as a separate post.
    const showHeader =
      showDay || !sameAuthor || message.hops > 0 || message.createdAt - (prev?.createdAt ?? 0) > GROUP_GAP_MS;
    return { message, showHeader, showDay };
  });
}

export function MessageList({ room }: { room: Room }) {
  const messages = useApp((s) => s.messages[room.id]);
  const hasOlder = useApp((s) => s.hasOlder[room.id] ?? false);
  const loadingOlder = useApp((s) => s.loadingOlder[room.id] ?? false);
  const loadLatest = useApp((s) => s.loadLatest);
  const loadOlder = useApp((s) => s.loadOlder);

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const rows = messages ? toRows(messages) : [];

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (rows[i]?.showDay ? 96 : rows[i]?.showHeader ? 60 : 28),
    getItemKey: (i) => rows[i]?.message.id ?? i,
    overscan: 10,
    initialRect: { width: 800, height: 600 },
  });

  useEffect(() => {
    stickToBottom.current = true;
    if (!useApp.getState().messages[room.id]) void loadLatest(room.id);
  }, [room.id, loadLatest]);

  // Follow the conversation when we are at the bottom (first load, my own messages, replies).
  // Also follows a streaming reply as it grows.
  const last = rows.at(-1)?.message;
  const lastSignature = last ? `${last.id}:${last.body.length}:${last.steps.length}:${last.status}` : "";
  const pendingPermissions = useApp((s) => Object.keys(s.permissions).length);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the last message or its cards change.
  useLayoutEffect(() => {
    if (lastSignature && stickToBottom.current) virtualizer.scrollToIndex(rows.length - 1, { align: "end" });
  }, [lastSignature, pendingPermissions, rows.length, virtualizer]);

  // Jump to a message picked in search, and highlight it for a moment.
  const focus = useApp((s) => s.focus);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!focus || focus.roomId !== room.id) return;
    const index = rows.findIndex((r) => r.message.id === focus.messageId);
    if (index === -1) return;
    stickToBottom.current = false;
    virtualizer.scrollToIndex(index, { align: "center" });
    setHighlighted(focus.messageId);
    useApp.setState({ focus: null });
  }, [focus, room.id, rows, virtualizer]);
  useEffect(() => {
    if (!highlighted) return;
    const timer = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlighted]);

  const onScroll = useCallback(async () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
    if (el.scrollTop < 200 && hasOlder && !loadingOlder) {
      const added = await loadOlder(room.id);
      // Keep the message that was at the top in place after older ones are prepended.
      if (added > 0) virtualizer.scrollToIndex(added, { align: "start" });
    }
  }, [hasOlder, loadingOlder, loadOlder, room.id, virtualizer]);

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      className="selectable flex-1 overflow-y-auto"
      data-testid="message-list"
    >
      {messages && !hasOlder && <RoomIntro room={room} />}
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          return (
            <div
              key={item.key}
              data-index={item.index}
              ref={virtualizer.measureElement}
              className={cn(
                "absolute top-0 left-0 w-full transition-colors duration-700",
                row.message.id === highlighted && "bg-primary/10",
              )}
              data-highlighted={row.message.id === highlighted || undefined}
              style={{ transform: `translateY(${item.start}px)` }}
            >
              <MessageRow row={row} />
            </div>
          );
        })}
      </div>
      <div className="h-3" />
    </div>
  );
}

function RoomIntro({ room }: { room: Room }) {
  const agents = useWorkspace((s) => s.agents);
  const hasAccounts = useWorkspace((s) => s.accounts.length > 0);
  const loaded = useWorkspace((s) => s.loaded);
  const { setView, requestAgents } = useApp.getState();
  const link = "font-medium text-primary hover:underline";
  let next: React.ReactNode = null;
  if (loaded && !hasAccounts) {
    next = (
      <>
        To bring in agents,{" "}
        <button type="button" className={link} onClick={() => setView("accounts")}>
          add your Claude or ChatGPT account
        </button>
        .
      </>
    );
  } else if (loaded && agents.length === 0) {
    next = (
      <>
        <button type="button" className={link} onClick={() => requestAgents({ kind: "new" })}>
          Add an agent
        </button>
        , then @mention it here to give it work.
      </>
    );
  } else if (agents.length > 0) {
    const names = agents.slice(0, 3).map((a) => `@${a.name}`);
    next = `Mention ${names.join(" or ")} to give it work. Agents can hand work to each other.`;
  }
  return (
    <div className="px-5 pt-10 pb-4">
      <div className="mb-3 flex size-10 items-center justify-center rounded-xl bg-primary-soft text-primary">
        <Hash className="size-5" />
      </div>
      <h2 className="text-xl font-semibold">Welcome to #{room.name}</h2>
      <p className="mt-1 text-[13px] text-muted-foreground">
        {room.topic || "This is the start of the room."}
      </p>
      {next && <p className="mt-1 text-[13px] text-muted-foreground">{next}</p>}
    </div>
  );
}

function MessageRow({ row }: { row: Row }) {
  const { message, showHeader, showDay } = row;
  const agents = useWorkspace((s) => s.agents);
  const isMe = message.author.kind === "me";
  const agentId = message.author.kind === "agent" ? message.author.id : null;
  const agentName = agentId ? agents.find((a) => a.id === agentId)?.name : null;
  const name = isMe ? "You" : agentName ? `@${agentName}` : "Deleted agent";
  const agentNames = new Set(agents.map((a) => a.name));
  const isAgent = !isMe;

  return (
    <div>
      {showDay && (
        <div className="flex items-center gap-3 px-5 pt-4 pb-1">
          <div className="h-px flex-1 bg-border" />
          <span className="text-[11px] font-medium text-muted-foreground">
            {formatDay(message.createdAt)}
          </span>
          <div className="h-px flex-1 bg-border" />
        </div>
      )}
      <article
        className={cn("group flex gap-3 px-5 hover:bg-hover/60", showHeader ? "pt-2.5 pb-0.5" : "py-0.5")}
        aria-label={`${name}${message.status === "streaming" ? ", writing" : ""}`}
      >
        <div className="w-8 shrink-0">
          {showHeader ? (
            <div
              className={cn(
                "flex size-8 items-center justify-center rounded-lg text-[13px] font-semibold",
                isMe ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
              )}
              aria-hidden
            >
              {isMe ? "Y" : <Bot className="size-4" />}
            </div>
          ) : (
            <time className="hidden pt-0.5 text-right text-[10px] leading-5 text-muted-foreground group-hover:block">
              {formatTime(message.createdAt)}
            </time>
          )}
        </div>
        <div className="min-w-0 flex-1">
          {showHeader && (
            <div className="flex items-baseline gap-2">
              <span className="text-[13px] font-semibold">{name}</span>
              {message.hops > 0 && (
                <span
                  className="rounded-full bg-primary-soft px-1.5 py-px text-[11px] font-medium text-primary"
                  title={`Posted with the room tool: hand-off ${message.hops} in this chain`}
                >
                  Hand-off {message.hops}
                </span>
              )}
              <time className="text-[11px] text-muted-foreground">{formatTime(message.createdAt)}</time>
            </div>
          )}
          {isAgent && <Steps steps={message.steps} streaming={message.status === "streaming"} />}
          {message.body && <MessageBody body={message.body} agentNames={agentNames} />}
          {isAgent && <PermissionCards messageId={message.id} />}
          {isAgent && <MessageFooter message={message} />}
        </div>
      </article>
    </div>
  );
}
