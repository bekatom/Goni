import { MoreHorizontal, Pencil, Pin, PinOff, SquarePen, Trash2 } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Composer } from "@/components/Composer";
import { Messages } from "@/components/MessageList";
import { ResizeHandle, useStoredWidth } from "@/components/ResizeHandle";
import { StatusDot } from "@/components/StatusDot";
import { TemporaryMessages } from "@/components/TemporaryChat";
import { ThreadUnread } from "@/components/UnreadBadge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { Agent, Chat, Message, Room } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useArtifacts } from "@/state/artifacts";
import { useChats } from "@/state/chats";
import { useTemporary, useTemporaryIn } from "@/state/temporary";

/** The chat column is at least this wide, unless the window is narrow. */
const MIN_WIDTH = 180;
/** Longest chat title; Rust checks the same. */
const TITLE_MAX = 80;

/** Opens a chat's page, or an empty one for a new chat with null. */
export function showChat(roomId: string, chatId: string | null) {
  const app = useApp.getState();
  const temporary = useTemporary.getState();
  // Back from another page (Accounts, say) to the agent: its temporary chat is still open.
  if (!chatId && temporary.open?.roomId === roomId && app.view !== "room") return app.selectRoom(roomId);
  temporary.end();
  app.selectRoom(roomId);
  useArtifacts.getState().showLibrary(roomId, false);
  if (chatId) void app.openThread(chatId);
  else app.closeThread();
}

/** The page of a multi-threaded agent: the open chat, or an empty one to start. */
export function ChatPage({ room, agent }: { room: Room; agent: Agent }) {
  const temporary = useTemporaryIn(room.id);
  const chatId = useApp((s) => s.openThreadId);
  const root = useApp((s) => (s.threadRoot?.id === s.openThreadId ? s.threadRoot : null));
  const replies = useApp((s) => (s.openThreadId ? s.threads[s.openThreadId] : undefined));
  const messages = useMemo(() => (root ? [root, ...(replies ?? [])] : undefined), [root, replies]);

  // My first message starts the chat, and its page opens, unless I have gone elsewhere meanwhile.
  function onSent(message: Message) {
    const { openThreadId, selectedRoomId, openThread } = useApp.getState();
    if (message.threadId || openThreadId !== null || selectedRoomId !== room.id) return;
    useApp.setState({ openThreadId: message.id, threadRoot: message });
    void openThread(message.id);
  }

  return (
    <>
      {temporary ? (
        <TemporaryMessages roomId={room.id} agentName={agent.name} />
      ) : chatId ? (
        <Messages key={chatId} roomId={room.id} messages={messages} inChat />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center px-5 text-center">
          <AgentAvatar agent={agent} size="lg" className="mb-3" />
          <h2 className="text-xl font-semibold">New chat with @{agent.name}</h2>
          <p className="mt-1 max-w-md text-[13px] text-muted-foreground">
            Each chat has its own history: @{agent.name} doesn't see your other chats here.
          </p>
        </div>
      )}
      <Composer
        roomId={room.id}
        roomName={room.name}
        threadId={chatId}
        dmAgentName={agent.name}
        chat
        onSent={onSent}
      />
    </>
  );
}

/** The column of an agent's chats beside the open one: New chat, pinned chats, then the rest. */
export function ChatList({
  roomId,
  agentName,
  active,
}: {
  roomId: string;
  agentName: string;
  active: boolean;
}) {
  const chats = useChats((s) => s.byRoom[roomId]);
  const openId = useApp((s) => s.openThreadId);
  const [width, setWidth] = useStoredWidth("goni.chatListWidth", 240, MIN_WIDTH);
  useEffect(() => {
    if (!chats) void useChats.getState().load(roomId);
  }, [chats, roomId]);

  const pinned = chats?.filter((c) => c.pinnedAt !== null) ?? [];
  const rest = chats?.filter((c) => c.pinnedAt === null) ?? [];
  const row = (on: boolean) =>
    cn(
      "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors duration-150 [&_svg]:size-3.5 [&_svg]:shrink-0",
      on ? "bg-primary-soft font-medium text-foreground" : "text-foreground/80 hover:bg-hover",
    );
  const item = (chat: Chat) => {
    const on = active && chat.id === openId;
    return (
      <li key={chat.id} className="group/chat relative">
        <button
          type="button"
          onClick={() => showChat(roomId, chat.id)}
          aria-current={on ? "page" : undefined}
          title={chat.title}
          className={cn(row(on), "pr-8")}
        >
          <span className="truncate">{chat.title}</span>
          <ChatDot chatId={chat.id} />
          <ThreadUnread threadId={chat.id} />
        </button>
        <ChatMenu
          chat={chat}
          className="absolute top-1 right-1 opacity-0 focus-visible:opacity-100 group-hover/chat:opacity-100 data-[state=open]:opacity-100"
        />
      </li>
    );
  };
  const isNew = active && openId === null;
  return (
    <nav
      aria-label={`Chats with @${agentName}`}
      className="relative flex shrink-0 flex-col border-r border-border"
      // In a narrow window the chat keeps most of the room.
      style={{ width: `max(140px, min(${width}px, 40cqw))` }}
    >
      <ResizeHandle label="Resize chats" width={width} min={MIN_WIDTH} edge="right" onResize={setWidth} />
      <div className="px-2 pt-2 pb-1">
        <button
          type="button"
          onClick={() => showChat(roomId, null)}
          aria-current={isNew ? "page" : undefined}
          className={row(isNew)}
        >
          <SquarePen className="text-muted-foreground" aria-hidden />
          New chat
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {pinned.length > 0 && (
          <>
            <ListHeading>Pinned</ListHeading>
            <ul aria-label="Pinned chats" className="space-y-px">
              {pinned.map(item)}
            </ul>
          </>
        )}
        {rest.length > 0 && (
          <>
            <ListHeading>Chats</ListHeading>
            <ul aria-label="Chats" className="space-y-px">
              {rest.map(item)}
            </ul>
          </>
        )}
        {chats?.length === 0 && (
          <p className="px-2 py-1 text-[12px] text-muted-foreground">Your chats will be listed here.</p>
        )}
      </div>
    </nav>
  );
}

function ListHeading({ children }: { children: string }) {
  return (
    <h2 className="px-2 pt-3 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
      {children}
    </h2>
  );
}

/** Pulses while the agent answers in this chat; amber while it waits for my permission. */
function ChatDot({ chatId }: { chatId: string }) {
  const state = useApp((s) => {
    const run = s.activeRuns.find((r) => r.threadId === chatId);
    if (!run) return null;
    return Object.values(s.permissions).some((p) => p.messageId === run.messageId) ? "waiting" : "working";
  });
  if (!state) return null;
  return (
    <StatusDot
      tone={state === "waiting" ? "warn" : "busy"}
      label={state === "waiting" ? "Waiting for your permission" : "Replying"}
    />
  );
}

/** Pin, rename and delete, for a chat. */
export function ChatMenu({ chat, className }: { chat: Chat; className?: string }) {
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const item =
    "flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-[13px] outline-none data-highlighted:bg-hover [&_svg]:size-3.5";
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button variant="ghost" size="icon" className={cn("size-6", className)} title="Chat options">
            <MoreHorizontal />
            <span className="sr-only">Options for {chat.title}</span>
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={4}
            className="z-50 min-w-36 rounded-lg border border-border bg-background p-1 shadow-panel"
          >
            <DropdownMenu.Item
              onSelect={() => void useChats.getState().setPinned(chat.id, chat.pinnedAt === null)}
              className={item}
            >
              {chat.pinnedAt === null ? <Pin /> : <PinOff />}
              {chat.pinnedAt === null ? "Pin chat" : "Unpin chat"}
            </DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => setDialog("rename")} className={item}>
              <Pencil /> Rename chat
            </DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => setDialog("delete")} className={cn(item, "text-destructive")}>
              <Trash2 /> Delete chat
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {dialog === "rename" && <RenameChatDialog chat={chat} onClose={() => setDialog(null)} />}
      {dialog === "delete" && <DeleteChatDialog chat={chat} onClose={() => setDialog(null)} />}
    </>
  );
}

function RenameChatDialog({ chat, onClose }: { chat: Chat; onClose: () => void }) {
  const [title, setTitle] = useState(chat.title);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      await useChats.getState().rename(chat.id, title);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title="Rename chat">
      <form onSubmit={submit} className="space-y-3">
        <Input
          aria-label="Chat title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={TITLE_MAX}
          autoFocus
        />
        <DialogError error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!title.trim()}>
            Rename
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteChatDialog({ chat, onClose }: { chat: Chat; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function confirm() {
    setBusy(true);
    try {
      await useChats.getState().remove(chat);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Delete this chat?"
      description={`"${chat.title}" and all its messages are deleted from this Mac. This can't be undone.`}
    >
      <DialogError error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="destructive" onClick={confirm} disabled={busy}>
          Delete chat
        </Button>
      </div>
    </Dialog>
  );
}

function DialogError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="mb-3 text-[13px] text-destructive">
      {error}
    </p>
  );
}
