import { useVirtualizer } from "@tanstack/react-virtual";
import {
  CalendarClock,
  Copy,
  CornerUpRight,
  Download,
  Gauge,
  Hash,
  MessageSquareReply,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { commands } from "@/bindings";
import { AgentAvatar } from "@/components/AgentAvatar";
import { MessageAttachments } from "@/components/Attachments";
import { ArtifactCards } from "@/components/artifacts/ArtifactCard";
import { MENTION_ALL } from "@/components/Composer";
import { MessageBody, MessageFooter, PermissionCards, Steps } from "@/components/MessageParts";
import { MyAvatar } from "@/components/MyAvatar";
import { TodoLists } from "@/components/TodoLists";
import { ThreadUnread } from "@/components/UnreadBadge";
import { ReplyUsageButton } from "@/components/Usage";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { effortName } from "@/lib/effort";
import { formatDay, formatTime, GROUP_GAP_MS, isSameDay } from "@/lib/format";
import type { Message, Room } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { usePins } from "@/state/pins";
import { useWorkspace } from "@/state/workspace";

/** Within this many pixels of the bottom we follow new messages. */
const STICK_THRESHOLD = 80;
/** How long a message found by search stays highlighted. */
const HIGHLIGHT_MS = 2500;

export type Row = { message: Message; showHeader: boolean; showDay: boolean };

export function toRows(messages: Message[]): Row[] {
  return messages.map((message, i) => {
    const prev = messages[i - 1];
    const showDay = !prev || !isSameDay(prev.createdAt, message.createdAt);
    const sameAuthor =
      prev &&
      prev.author.kind === message.author.kind &&
      (prev.author.kind === "me" ||
        (message.author.kind === "agent" && prev.author.id === message.author.id));
    // A hand-off or a scheduled job's reply always gets its own header, so it reads as a separate post.
    const showHeader =
      showDay ||
      !sameAuthor ||
      message.hops > 0 ||
      message.scheduleTitle !== null ||
      message.effort !== null ||
      message.pinnedAt !== null ||
      message.createdAt - (prev?.createdAt ?? 0) > GROUP_GAP_MS;
    return { message, showHeader, showDay };
  });
}

/** A room's timeline. */
export function MessageList({ room }: { room: Room }) {
  const messages = useApp((s) => s.messages[room.id]);
  const hasOlder = useApp((s) => s.hasOlder[room.id] ?? false);
  const loadingOlder = useApp((s) => s.loadingOlder[room.id] ?? false);
  const loadLatest = useApp((s) => s.loadLatest);
  const loadOlder = useApp((s) => s.loadOlder);
  useEffect(() => {
    if (!useApp.getState().messages[room.id]) void loadLatest(room.id);
  }, [room.id, loadLatest]);
  return (
    <Messages
      key={room.id}
      roomId={room.id}
      messages={messages}
      intro={messages && !hasOlder && <RoomIntro room={room} />}
      loadOlder={hasOlder && !loadingOlder ? () => loadOlder(room.id) : undefined}
    />
  );
}

/** A scrolling list of messages that follows new ones and jumps to a message picked elsewhere. */
export function Messages({
  roomId,
  messages,
  intro,
  loadOlder,
  inChat = false,
  temporary = false,
}: {
  roomId: string;
  messages: Message[] | undefined;
  intro?: React.ReactNode;
  /** Loads an older page and returns its length; missing when there is none (or one is coming). */
  loadOlder?: () => Promise<number>;
  /** The messages are one chat with a multi-threaded agent. */
  inChat?: boolean;
  /** They are not saved: they can be copied, and nothing else. */
  temporary?: boolean;
}) {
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
    if (!focus || focus.roomId !== roomId) return;
    const index = rows.findIndex((r) => r.message.id === focus.messageId);
    if (index === -1) return;
    stickToBottom.current = false;
    virtualizer.scrollToIndex(index, { align: "center" });
    setHighlighted(focus.messageId);
    useApp.setState({ focus: null });
  }, [focus, roomId, rows, virtualizer]);
  useEffect(() => {
    if (!highlighted) return;
    const timer = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlighted]);

  const onScroll = useCallback(async () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
    if (el.scrollTop < 200 && loadOlder) {
      const added = await loadOlder();
      // Keep the message that was at the top in place after older ones are prepended.
      if (added > 0) virtualizer.scrollToIndex(added, { align: "start" });
    }
  }, [loadOlder, virtualizer]);

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      className="selectable flex-1 overflow-y-auto"
      data-testid="message-list"
    >
      {intro}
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
              <MessageRow row={row} inThread={inChat} inChat={inChat} temporary={temporary} />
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
  if (room.dmAgentId) {
    const dmAgent = agents.find((a) => a.id === room.dmAgentId);
    const name = dmAgent?.name ?? room.name;
    return (
      <div className="px-5 pt-10 pb-4">
        <AgentAvatar agent={dmAgent} size="lg" className="mb-3" />
        <h2 className="text-xl font-semibold">@{name}</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">
          Your private conversation with @{name}. Everything you write here goes to it, no @mention needed,
          and no other agent sees it.
        </p>
      </div>
    );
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

export function MessageRow({
  row,
  inThread = false,
  inChat = false,
  temporary = false,
}: {
  row: Row;
  inThread?: boolean;
  inChat?: boolean;
  temporary?: boolean;
}) {
  const { message, showHeader, showDay } = row;
  const openThread = useApp((s) => s.openThread);
  const threadOpen = useApp((s) => !inChat && s.openThreadId === message.id);
  const canThread = !inThread && !message.threadId && message.status !== "streaming";
  // A reply being written can only be stopped; it can be deleted once it ends.
  const canDelete = !temporary && message.status !== "streaming";
  const [deleting, setDeleting] = useState(false);
  const agents = useWorkspace((s) => s.agents);
  const isMe = message.author.kind === "me";
  const agentId = message.author.kind === "agent" ? message.author.id : null;
  const author = agentId ? agents.find((a) => a.id === agentId) : undefined;
  const agentName = author?.name;
  const name = isMe ? "You" : agentName ? `@${agentName}` : "Deleted agent";
  const agentNames = new Set([...agents.map((a) => a.name), MENTION_ALL]);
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
        data-message-id={message.id}
        data-thread-id={message.threadId ?? undefined}
        className={cn(
          "group relative flex gap-3 px-5 hover:bg-hover/60",
          showHeader ? "pt-2.5 pb-0.5" : "py-0.5",
          threadOpen && "bg-primary/5",
        )}
        aria-label={`${name}${message.status === "streaming" ? ", writing" : ""}`}
      >
        <div className="w-8 shrink-0">
          {showHeader ? (
            isMe ? (
              <MyAvatar />
            ) : (
              <AgentAvatar agent={author} />
            )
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
              {message.pinnedAt !== null && (
                <span
                  className="inline-flex items-center gap-1 self-center rounded-full bg-amber-500/10 px-1.5 py-px text-[11px] font-medium text-amber-700 dark:text-amber-400"
                  title="Pinned to this room"
                >
                  <Pin className="size-3" aria-hidden />
                  Pinned
                </span>
              )}
              {message.scheduleTitle !== null && (
                <span
                  className="inline-flex max-w-72 items-center gap-1 self-center rounded-full bg-muted px-1.5 py-px text-[11px] font-medium text-muted-foreground"
                  title={`Scheduled job: ${message.scheduleTitle}`}
                >
                  <CalendarClock className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{message.scheduleTitle}</span>
                </span>
              )}
              {message.effort !== null && (
                <span
                  className="inline-flex items-center gap-1 self-center rounded-full bg-muted px-1.5 py-px text-[11px] font-medium text-muted-foreground"
                  title="The effort I asked the agent to reply with"
                >
                  <Gauge className="size-3 shrink-0" aria-hidden />
                  {effortName(message.effort)} effort
                </span>
              )}
              <time className="text-[11px] text-muted-foreground">{formatTime(message.createdAt)}</time>
            </div>
          )}
          {isAgent && <Steps steps={message.steps} streaming={message.status === "streaming"} />}
          {message.body && <MessageBody body={message.body} agentNames={agentNames} />}
          <MessageAttachments attachments={message.attachments} />
          {!isAgent && !message.body && message.attachments.length === 0 && (
            <p className="text-[13px] text-muted-foreground italic">
              The files in this message were deleted.
            </p>
          )}
          <ArtifactCards artifacts={message.artifacts} />
          {isAgent && <TodoLists lists={message.todos} />}
          {isAgent && <PermissionCards messageId={message.id} />}
          {isAgent && <MessageFooter message={message} />}
          {!inThread && message.replyCount > 0 && (
            <button
              type="button"
              onClick={() => void openThread(message.id)}
              className="mt-1 flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[12px] font-medium text-primary hover:bg-hover"
            >
              <MessageSquareReply className="size-3.5" />
              {message.replyCount === 1 ? "1 reply" : `${message.replyCount} replies`}
              {message.lastReplyAt && (
                <span className="font-normal text-muted-foreground">
                  · Last reply {formatTime(message.lastReplyAt)}
                </span>
              )}
              <ThreadUnread threadId={message.id} />
            </button>
          )}
        </div>
        {temporary && message.status !== "streaming" && message.body.trim() && (
          <div className="absolute top-1 right-4 hidden items-center gap-px rounded-md border border-border bg-background p-px shadow-sm focus-within:flex group-hover:flex">
            <ToolbarButton label="Copy as Markdown" onClick={() => void copyMarkdown(message.body)}>
              <Copy />
            </ToolbarButton>
          </div>
        )}
        {(canThread || canDelete) && (
          <div className="absolute top-1 right-4 hidden items-center gap-px rounded-md border border-border bg-background p-px shadow-sm focus-within:flex group-hover:flex">
            {isAgent && message.status !== "streaming" && <ReplyUsageButton messageId={message.id} />}
            {canThread && (
              <ToolbarButton label="Reply in thread" onClick={() => void openThread(message.id)}>
                <MessageSquareReply />
              </ToolbarButton>
            )}
            {canDelete && (
              <ToolbarButton
                label={message.pinnedAt === null ? "Pin to room" : "Unpin"}
                onClick={() => void usePins.getState().setPinned(message, message.pinnedAt === null)}
              >
                {message.pinnedAt === null ? <Pin /> : <PinOff />}
              </ToolbarButton>
            )}
            {canDelete && message.body.trim() && (
              <>
                <ToolbarButton
                  label="Forward"
                  onClick={() => useApp.getState().setForwarding({ message, text: message.body })}
                >
                  <CornerUpRight />
                </ToolbarButton>
                <ToolbarButton label="Copy as Markdown" onClick={() => void copyMarkdown(message.body)}>
                  <Copy />
                </ToolbarButton>
                <ToolbarButton label="Export to a file" onClick={() => void exportMessage(message.id)}>
                  <Download />
                </ToolbarButton>
              </>
            )}
            {canDelete && (
              <ToolbarButton label="Delete message" onClick={() => setDeleting(true)} destructive>
                <Trash2 />
              </ToolbarButton>
            )}
          </div>
        )}
        {deleting && (
          <DeleteMessageDialog message={message} inChat={inChat} onClose={() => setDeleting(false)} />
        )}
      </article>
    </div>
  );
}

function DeleteMessageDialog({
  message,
  inChat,
  onClose,
}: {
  message: Message;
  inChat: boolean;
  onClose: () => void;
}) {
  const deleteMessage = useApp((s) => s.deleteMessage);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const replies = message.threadId ? 0 : message.replyCount;
  const description =
    inChat && !message.threadId
      ? "It started this chat, so the whole chat goes too. This can't be undone."
      : replies > 0
        ? `Its thread goes too: ${replies === 1 ? "1 reply" : `${replies} replies`}. This can't be undone.`
        : "It goes for good, with any files attached to it. This can't be undone.";
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Delete this message?"
      description={description}
    >
      {error && (
        <p role="alert" className="mb-3 text-[13px] text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            deleteMessage(message).then(onClose, (e: unknown) => {
              setError(errorMessage(e));
              setBusy(false);
            });
          }}
        >
          Delete
        </Button>
      </div>
    </Dialog>
  );
}

function ToolbarButton({
  label,
  onClick,
  destructive,
  children,
}: {
  label: string;
  onClick: () => void;
  destructive?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className={cn(
        "rounded p-1 text-muted-foreground hover:bg-hover [&_svg]:size-3.5",
        destructive ? "hover:text-destructive" : "hover:text-foreground",
      )}
    >
      {children}
      <span className="sr-only">{label}</span>
    </button>
  );
}

/** Puts a message's text, Markdown and all, on the clipboard. */
export async function copyMarkdown(body: string) {
  const { setNotice, setError } = useApp.getState();
  try {
    await navigator.clipboard.writeText(body);
    setNotice("Copied as Markdown");
  } catch {
    setError("Could not copy to the clipboard.");
  }
}

async function exportMessage(id: string) {
  const { setNotice, setError } = useApp.getState();
  try {
    const path = await commands.exportMessage(id);
    setNotice(`Saved to Downloads: ${path.split("/").pop() ?? path}`);
  } catch (error) {
    setError(errorMessage(error));
  }
}
