import {
  Archive,
  ArchiveRestore,
  Folder,
  Hash,
  MoreHorizontal,
  Pencil,
  ScrollText,
  Star,
  Trash2,
  UserPlus,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useEffect, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AgentStatusDot } from "@/components/AgentStatusDot";
import { ArtifactLibrary } from "@/components/artifacts/ArtifactLibrary";
import { ArtifactPanel } from "@/components/artifacts/ArtifactPanel";
import { ChatList, ChatMenu, ChatPage } from "@/components/Chats";
import { Composer } from "@/components/Composer";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { MessageList } from "@/components/MessageList";
import { PinnedMessages } from "@/components/PinnedMessages";
import { RoomDialog } from "@/components/RoomDialog";
import { SelectionToolbar } from "@/components/SelectionToolbar";
import { TemporaryMessages } from "@/components/TemporaryChat";
import { ThreadPanel } from "@/components/ThreadPanel";
import { Button } from "@/components/ui/button";
import type { Room } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useArtifacts } from "@/state/artifacts";
import { useChats } from "@/state/chats";
import { useFavorites } from "@/state/favorites";
import { useTemporaryIn } from "@/state/temporary";
import { useWorkspace } from "@/state/workspace";

export function RoomView({ room }: { room: Room }) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const dmAgent = useWorkspace((s) =>
    room.dmAgentId ? s.agents.find((a) => a.id === room.dmAgentId) : undefined,
  );
  const dmAgentName = room.dmAgentId ? (dmAgent?.name ?? room.name) : null;
  const archived = room.archivedAt !== null;
  const openThreadId = useApp((s) => s.openThreadId);
  const temporary = useTemporaryIn(room.id);
  // A multi-threaded agent: its direct messages are separate chats.
  const chatAgent = dmAgent?.threaded ? dmAgent : null;
  const chat = useChats((s) =>
    chatAgent && openThreadId ? s.byRoom[room.id]?.find((c) => c.id === openThreadId) : undefined,
  );
  const title = dmAgentName ? `@${dmAgentName}` : `#${room.name}`;
  const showLibrary = useArtifacts((s) => s.library[room.id] ?? false);

  useEffect(() => {
    void useArtifacts.getState().load(room.id);
    // The panel belongs to this room: leaving it closes the panel.
    return () => useArtifacts.getState().close();
  }, [room.id]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={title}>
        <header
          data-tauri-drag-region
          className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-5"
        >
          {dmAgentName ? (
            <AgentAvatar agent={dmAgent} size="sm" />
          ) : (
            <Hash className="size-4 text-muted-foreground" aria-hidden />
          )}
          <h1 className="max-w-56 shrink-0 truncate text-[14px] font-semibold">{dmAgentName ?? room.name}</h1>
          {room.dmAgentId && <AgentStatusDot agentId={room.dmAgentId} />}
          <FavoriteButton room={room} name={dmAgentName ? `@${dmAgentName}` : `#${room.name}`} />
          {dmAgentName && (
            <p className="truncate border-l border-border pl-2 text-[13px] text-muted-foreground">
              {temporary
                ? "Temporary chat"
                : chatAgent
                  ? openThreadId
                    ? (chat?.title ?? "Chat")
                    : "New chat"
                  : "Direct messages"}
            </p>
          )}
          {chat && !temporary && <ChatMenu chat={chat} />}
          {!dmAgentName && room.topic && (
            <p className="truncate border-l border-border pl-2 text-[13px] text-muted-foreground">
              {room.topic}
            </p>
          )}
          <div className="ml-auto flex items-center gap-1">
            {!dmAgentName && <RoomSetup room={room} onEdit={() => setEditing(true)} />}
            <RoomTabs room={room} />
            <PinnedMessages roomId={room.id} />
            {!dmAgentName && <RoomMembers room={room} onManage={() => setEditing(true)} />}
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
                  {!dmAgentName && (
                    <MenuItem onSelect={() => void useApp.getState().archiveRoom(room.id, !archived)}>
                      {archived ? <ArchiveRestore /> : <Archive />}
                      {archived ? "Unarchive room" : "Archive room"}
                    </MenuItem>
                  )}
                  <MenuItem onSelect={() => setDeleting(true)} destructive>
                    <Trash2 />{" "}
                    {chatAgent ? "Delete all chats" : dmAgentName ? "Delete conversation" : "Delete room"}
                  </MenuItem>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </header>

        {chatAgent ? (
          <div className="@container flex min-h-0 flex-1">
            <ChatList roomId={room.id} agentName={chatAgent.name} active={!showLibrary && !temporary} />
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {showLibrary ? <ArtifactLibrary room={room} /> : <ChatPage room={room} agent={chatAgent} />}
            </div>
          </div>
        ) : showLibrary ? (
          <ArtifactLibrary room={room} />
        ) : (
          <>
            {temporary && dmAgentName ? (
              <TemporaryMessages roomId={room.id} agentName={dmAgentName} />
            ) : (
              <MessageList room={room} />
            )}
            {archived ? (
              <ArchivedNotice room={room} />
            ) : (
              <Composer roomId={room.id} roomName={room.name} dmAgentName={dmAgentName} />
            )}
          </>
        )}

        <RoomDialog open={editing} onOpenChange={setEditing} room={room} />
        <ConfirmDeleteDialog open={deleting} onOpenChange={setDeleting} room={room} />
      </section>
      {openThreadId !== null && !showLibrary && !chatAgent && !temporary && (
        <ThreadPanel room={room} dmAgentName={dmAgentName} />
      )}
      <ArtifactPanel />
      <SelectionToolbar />
    </div>
  );
}

/** Switches the room between its messages and its artifact library. */
function RoomTabs({ room }: { room: Room }) {
  const showLibrary = useArtifacts((s) => s.library[room.id] ?? false);
  const count = useArtifacts((s) => s.byRoom[room.id]?.filter((a) => a.archivedAt === null).length ?? 0);
  const tab = (library: boolean, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={showLibrary === library}
      onClick={() => useArtifacts.getState().showLibrary(room.id, library)}
      className={cn(
        "h-6 whitespace-nowrap rounded px-2 text-[12px] font-medium text-muted-foreground hover:text-foreground",
        showLibrary === library && "bg-background text-foreground shadow-sm",
      )}
    >
      {label}
    </button>
  );
  return (
    <div
      role="tablist"
      aria-label="Room views"
      className="mr-1 flex items-center gap-px rounded-md bg-muted p-0.5"
    >
      {tab(false, "Messages")}
      {tab(true, count > 0 ? `Artifacts ${count}` : "Artifacts")}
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

/** The agents in a room, as a stack of avatars that opens the room's settings. */
function RoomMembers({ room, onManage }: { room: Room; onManage: () => void }) {
  const agents = useWorkspace((s) => s.agents);
  // The default agent first, marked.
  const members = room.agentIds
    .flatMap((id) => agents.filter((a) => a.id === id))
    .sort((a, b) => Number(b.id === room.defaultAgentId) - Number(a.id === room.defaultAgentId));
  const shown = members.slice(0, 4);
  const fallback = members.find((a) => a.id === room.defaultAgentId);
  const names =
    members.map((a) => `@${a.name}`).join(", ") +
    (fallback ? `. @${fallback.name} answers messages that mention no one.` : "");
  if (members.length === 0) {
    return (
      <Button variant="ghost" size="sm" onClick={onManage} title="Invite agents to this room">
        <UserPlus /> Invite agents
      </Button>
    );
  }
  return (
    <button
      type="button"
      onClick={onManage}
      title={`In this room: ${names}`}
      className="flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground"
    >
      <span className="flex -space-x-1.5">
        {shown.map((agent) => (
          <AgentAvatar
            key={agent.id}
            agent={agent}
            size="sm"
            className={cn(
              "ring-2",
              agent.id === room.defaultAgentId ? "relative z-10 ring-primary" : "ring-background",
            )}
          />
        ))}
      </span>
      {members.length > shown.length && <span>+{members.length - shown.length}</span>}
      <span className="sr-only">Agents in this room: {names}</span>
    </button>
  );
}

/** Stars the room, or for a direct message the agent, so it shows in the sidebar's Favorites. */
function FavoriteButton({ room, name }: { room: Room; name: string }) {
  const agentId = room.dmAgentId;
  const starred = useFavorites((s) => (agentId ? s.agents.includes(agentId) : s.rooms.includes(room.id)));
  const toggle = () => {
    const favorites = useFavorites.getState();
    if (agentId) favorites.toggleAgent(agentId);
    else favorites.toggleRoom(room.id);
  };
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-6 shrink-0"
      onClick={toggle}
      aria-pressed={starred}
      title={starred ? "Remove from favorites" : "Add to favorites"}
    >
      <Star className={cn(starred && "fill-current text-amber-500")} />
      <span className="sr-only">
        {starred ? `Remove ${name} from favorites` : `Add ${name} to favorites`}
      </span>
    </Button>
  );
}

/** In place of the composer in an archived room: it can be read, not written to. */
export function ArchivedNotice({ room }: { room: Room }) {
  return (
    <div className="shrink-0 px-5 pb-5">
      <div className="flex items-center gap-3 rounded-xl border border-border bg-muted/50 px-4 py-3 text-[13px]">
        <Archive className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="flex-1 text-muted-foreground">
          <span className="font-medium text-foreground">#{room.name} is archived.</span> You can read it, but
          no one can post here and its scheduled jobs don't run.
        </p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void useApp.getState().archiveRoom(room.id, false)}
        >
          <ArchiveRestore /> Unarchive
        </Button>
      </div>
    </div>
  );
}

/** Shows that the room has instructions for agents or a working folder of its own; opens them. */
function RoomSetup({ room, onEdit }: { room: Room; onEdit: () => void }) {
  const instructions = room.instructions.trim();
  if (!instructions && !room.workingDir) return null;
  const folder = room.workingDir?.replace(/\/+$/, "").split("/").pop() || room.workingDir;
  const details = [
    instructions &&
      `Instructions for agents: ${instructions.length > 200 ? `${instructions.slice(0, 200)}…` : instructions}`,
    room.workingDir && `Working folder: ${room.workingDir}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return (
    <button
      type="button"
      onClick={onEdit}
      title={`${details}\n\nClick to edit.`}
      aria-label="Room instructions and folder"
      className="flex h-7 max-w-56 items-center gap-2 rounded-md px-2 text-[12px] text-muted-foreground transition-colors duration-150 hover:bg-hover hover:text-foreground"
    >
      {instructions && (
        <span className="flex shrink-0 items-center gap-1">
          <ScrollText className="size-3.5" aria-hidden />
          Instructions
        </span>
      )}
      {room.workingDir && (
        <span className="flex min-w-0 items-center gap-1">
          <Folder className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{folder}</span>
        </span>
      )}
    </button>
  );
}
