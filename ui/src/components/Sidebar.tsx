import {
  Archive,
  Bot,
  Brain,
  CalendarClock,
  CheckCheck,
  ChevronRight,
  Files,
  Hash,
  Layers,
  Moon,
  Plug,
  Plus,
  Radar,
  Search,
  Settings,
  Star,
  Sun,
  UserRound,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { type ReactNode, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AgentStatusDot } from "@/components/AgentStatusDot";
import { showChat } from "@/components/Chats";
import { StatusDot } from "@/components/StatusDot";
import { RoomUnread, UnreadBadge } from "@/components/UnreadBadge";
import { Button } from "@/components/ui/button";
import type { Room } from "@/lib/types";
import { cn, isMac } from "@/lib/utils";
import { useApp, type View } from "@/state/app";
import { useFavorites } from "@/state/favorites";
import { useMemory } from "@/state/memory";
import { useNeedsYou } from "@/state/needsYou";
import { useTheme } from "@/state/theme";
import { useUnread } from "@/state/unread";
import { useWorkspace } from "@/state/workspace";

type Props = { onNewRoom: () => void };

export type SectionKey = "favorites" | "rooms" | "dms" | "workspace";
const COLLAPSED_KEY = "goni.sidebarCollapsed";

/** Which sidebar sections are folded, remembered between launches. */
function useCollapsed(): [Set<SectionKey>, (key: SectionKey) => void] {
  const [collapsed, setCollapsed] = useState<Set<SectionKey>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
      return new Set(Array.isArray(saved) ? (saved as SectionKey[]) : []);
    } catch {
      return new Set();
    }
  });
  const toggle = (key: SectionKey) => {
    const next = new Set(collapsed);
    if (!next.delete(key)) next.add(key);
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
    } catch {
      // Not remembered; it still folds now.
    }
  };
  return [collapsed, toggle];
}

export function Sidebar({ onNewRoom }: Props) {
  const allRooms = useApp((s) => s.rooms);
  const favoriteRooms = useFavorites((s) => s.rooms);
  const favoriteAgents = useFavorites((s) => s.agents);
  // Starred rooms and agents move up into Favorites.
  const rooms = allRooms.filter(
    (r) => r.dmAgentId === null && r.archivedAt === null && !favoriteRooms.includes(r.id),
  );
  const dms = allRooms.filter((r) => r.dmAgentId != null && !favoriteAgents.includes(r.dmAgentId));
  const roomsLoaded = useApp((s) => s.roomsLoaded);
  const view = useApp((s) => s.view);
  const selectedRoomId = useApp((s) => s.selectedRoomId);
  const archivedCount = allRooms.filter((r) => r.archivedAt !== null).length;
  const inArchivedRoom =
    view === "room" && allRooms.some((r) => r.id === selectedRoomId && r.archivedAt !== null);
  const selectRoom = useApp((s) => s.selectRoom);
  const setView = useApp((s) => s.setView);
  const suggestions = useMemory((s) => s.suggestions);
  const needsYou = useNeedsYou().count;
  const resolved = useTheme((s) => s.resolved);
  const toggleTheme = useTheme((s) => s.toggle);
  const mod = isMac ? "⌘" : "Ctrl+";
  const openPalette = () => useApp.getState().setPaletteOpen(true);
  const [collapsed, toggle] = useCollapsed();
  const toggleRoom = useFavorites((s) => s.toggleRoom);
  const roomsFolded = collapsed.has("rooms");
  const workspaceFolded = collapsed.has("workspace");
  // A folded section still shows what is open in it.
  const shownRooms = roomsFolded ? rooms.filter((r) => view === "room" && r.id === selectedRoomId) : rooms;
  const workspaceShows = (v: View) => !workspaceFolded || view === v;

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-sidebar">
      {/* Title-bar strip: drags the window and leaves room for the macOS traffic lights. */}
      <div data-tauri-drag-region className="h-11 shrink-0" />

      <div className="px-2 pb-2">
        <button
          type="button"
          onClick={openPalette}
          className="flex h-8 w-full items-center gap-2 rounded-md border border-border bg-background px-2.5 text-[13px] text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          <Search className="size-3.5" />
          <span className="flex-1 text-left">Search</span>
          <kbd className="text-[11px]">{mod}K</kbd>
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-2" aria-label="Workspace">
        <Favorites
          activeRoomId={view === "room" ? selectedRoomId : null}
          collapsed={collapsed.has("favorites")}
          onToggle={() => toggle("favorites")}
        />

        <SectionHeader
          id="rooms"
          collapsed={roomsFolded}
          onToggle={() => toggle("rooms")}
          rooms={{ ids: rooms.map((r) => r.id), name: "Rooms" }}
          action={
            <Button
              variant="ghost"
              size="icon"
              className="size-6"
              onClick={onNewRoom}
              title={`New room (${mod}N)`}
            >
              <Plus />
              <span className="sr-only">New room</span>
            </Button>
          }
        >
          Rooms
        </SectionHeader>
        <ul id="sidebar-rooms" className="space-y-px">
          {shownRooms.map((room) => (
            <li key={room.id}>
              <NavItem
                active={view === "room" && room.id === selectedRoomId}
                onClick={() => selectRoom(room.id)}
                icon={<Hash />}
                badge={<RoomUnread roomId={room.id} />}
                star={{ starred: false, name: `#${room.name}`, toggle: () => toggleRoom(room.id) }}
              >
                {room.name}
              </NavItem>
            </li>
          ))}
          {roomsLoaded && !allRooms.some((r) => r.dmAgentId === null) && !roomsFolded && (
            <li className="px-2 py-1 text-[13px] text-muted-foreground">No rooms yet</li>
          )}
          {archivedCount > 0 && (!roomsFolded || view === "archived" || inArchivedRoom) && (
            <li>
              <NavItem
                active={view === "archived" || inArchivedRoom}
                onClick={() => setView("archived")}
                icon={<Archive />}
              >
                <span className="text-muted-foreground">Archived ({archivedCount})</span>
              </NavItem>
            </li>
          )}
        </ul>

        <DirectMessages
          dms={dms}
          activeRoomId={view === "room" ? selectedRoomId : null}
          collapsed={collapsed.has("dms")}
          onToggle={() => toggle("dms")}
        />

        <SectionHeader
          id="workspace"
          collapsed={workspaceFolded}
          onToggle={() => toggle("workspace")}
          badge={
            workspaceFolded && (
              <>
                <AgentsActivity />
                <NeedsYouBadge count={needsYou} />
              </>
            )
          }
        >
          Workspace
        </SectionHeader>
        <ul id="sidebar-workspace" className="space-y-px">
          {workspaceShows("mission") && (
            <ViewItem
              view="mission"
              current={view === "activity" || view === "briefing" ? "mission" : view}
              setView={setView}
              icon={<Radar />}
            >
              <span className="flex items-center gap-2">
                Mission Control
                <NeedsYouBadge count={needsYou} />
              </span>
            </ViewItem>
          )}
          {workspaceShows("agents") && (
            <ViewItem view="agents" current={view} setView={setView} icon={<Bot />}>
              <span className="flex items-center gap-2">
                Agents
                <AgentsActivity />
              </span>
            </ViewItem>
          )}
          {workspaceShows("schedule") && (
            <ViewItem view="schedule" current={view} setView={setView} icon={<CalendarClock />}>
              Schedule
            </ViewItem>
          )}
          {workspaceShows("files") && (
            <ViewItem view="files" current={view} setView={setView} icon={<Files />}>
              Files
            </ViewItem>
          )}
          {workspaceShows("artifacts") && (
            <ViewItem view="artifacts" current={view} setView={setView} icon={<Layers />}>
              Artifacts
            </ViewItem>
          )}
          {workspaceShows("memory") && (
            <ViewItem view="memory" current={view} setView={setView} icon={<Brain />}>
              <span className="flex items-center gap-2">
                Memory
                {suggestions > 0 && (
                  <span
                    className="rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground tabular-nums"
                    title={`${suggestions} suggestion(s) to review`}
                  >
                    {suggestions}
                  </span>
                )}
              </span>
            </ViewItem>
          )}
          {workspaceShows("connectors") && (
            <ViewItem view="connectors" current={view} setView={setView} icon={<Plug />}>
              Connectors
            </ViewItem>
          )}
        </ul>
      </nav>

      <div className="flex items-center gap-1 border-t border-border p-2">
        <ul className="flex-1">
          <ViewItem view="accounts" current={view} setView={setView} icon={<UserRound />}>
            Accounts
          </ViewItem>
        </ul>
        <Button
          variant="ghost"
          size="icon"
          onClick={toggleTheme}
          title={`${resolved === "dark" ? "Light" : "Dark"} theme (${mod}⇧L)`}
        >
          {resolved === "dark" ? <Sun /> : <Moon />}
          <span className="sr-only">Toggle theme</span>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setView("settings")}
          className={cn(view === "settings" && "bg-hover text-foreground")}
          title={`Settings (${mod},)`}
        >
          <Settings />
          <span className="sr-only">Settings</span>
        </Button>
      </div>
    </aside>
  );
}

/** A section title that folds and unfolds its list; `action` stays to the right. */
function SectionHeader({
  id,
  collapsed,
  onToggle,
  children,
  action,
  badge,
  rooms,
}: {
  id: SectionKey;
  collapsed: boolean;
  onToggle: () => void;
  children: ReactNode;
  action?: ReactNode;
  /** Shown beside the title while folded, for what the hidden items would say. */
  badge?: ReactNode;
  /** The rooms or conversations listed here: their unread messages can all be marked as read. */
  rooms?: { ids: string[]; name: string };
}) {
  const unread = useUnread((s) => (rooms ? s.items.filter((m) => rooms.ids.includes(m.roomId)).length : 0));
  return (
    <div className="group/section mt-4 mb-1 flex h-6 items-center justify-between first:mt-0">
      <h2 className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls={`sidebar-${id}`}
          title={collapsed ? "Show" : "Hide"}
          className="flex h-6 max-w-full items-center gap-1 rounded-md pr-1.5 pl-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase transition-colors duration-150 hover:text-foreground"
        >
          <span className="truncate">{children}</span>
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3 shrink-0 transition-transform duration-150",
              !collapsed &&
                "rotate-90 opacity-0 group-focus-within/section:opacity-100 group-hover/section:opacity-100",
            )}
          />
          {badge && (
            <span className="ml-1 flex items-center gap-1.5 normal-case tracking-normal">{badge}</span>
          )}
          {collapsed && <UnreadBadge count={unread} />}
        </button>
      </h2>
      {rooms && unread > 0 && (
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          onClick={() => useUnread.getState().readRooms(rooms.ids)}
          title="Mark all as read"
        >
          <CheckCheck />
          <span className="sr-only">Mark all in {rooms.name} as read</span>
        </Button>
      )}
      {action}
    </div>
  );
}

type StarProps = { starred: boolean; name: string; toggle: () => void };

/** The star on a room or agent in the sidebar, shown on hover or keyboard focus. */
function StarButton({ starred, name, toggle }: StarProps) {
  const label = starred ? `Remove ${name} from favorites` : `Add ${name} to favorites`;
  return (
    <button
      type="button"
      onClick={toggle}
      title={starred ? "Remove from favorites" : "Add to favorites"}
      className="absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity duration-150 hover:bg-hover hover:text-foreground focus-visible:opacity-100 group-hover/item:opacity-100"
    >
      <Star className={cn("size-3", starred && "fill-current text-amber-500")} aria-hidden />
      <span className="sr-only">{label}</span>
    </button>
  );
}

function NavItem({
  active,
  onClick,
  icon,
  star,
  badge,
  children,
}: {
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  star?: StarProps;
  /** After the name; never cut off by a long one. */
  badge?: ReactNode;
  children: ReactNode;
}) {
  if (star) {
    return (
      <div className="group/item relative [&>button:first-child]:pr-7">
        <NavItem active={active} onClick={onClick} icon={icon} badge={badge}>
          {children}
        </NavItem>
        <StarButton {...star} />
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors duration-150 [&_svg]:size-3.5 [&_svg]:shrink-0",
        active
          ? "bg-primary-soft font-medium text-foreground [&_svg]:text-primary"
          : "text-foreground/80 hover:bg-hover [&_svg]:text-muted-foreground",
      )}
    >
      {icon}
      <span className="truncate">{children}</span>
      {badge}
    </button>
  );
}

/** How many things wait on me in Mission Control's "Needs you"; nothing when there are none. */
function NeedsYouBadge({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span
      role="img"
      className="rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground tabular-nums"
      title={count === 1 ? "1 thing needs you" : `${count} things need you`}
      aria-label={count === 1 ? "1 thing needs you" : `${count} things need you`}
    >
      {count}
    </span>
  );
}

function ViewItem({
  view,
  current,
  setView,
  icon,
  children,
}: {
  view: View;
  current: View;
  setView: (view: View) => void;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <li>
      <NavItem active={current === view} onClick={() => setView(view)} icon={icon}>
        {children}
      </NavItem>
    </li>
  );
}

/** Private conversations with one agent each, and a menu to start one. */
function DirectMessages({
  dms,
  activeRoomId,
  collapsed,
  onToggle,
}: {
  dms: Room[];
  activeRoomId: string | null;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const agents = useWorkspace((s) => s.agents);
  const { selectRoom, openDm } = useApp.getState();
  const toggleAgent = useFavorites((s) => s.toggleAgent);
  // Starred conversations are in Favorites, so this is empty without being "no conversations".
  const hasDms = useApp((s) => s.rooms.some((r) => r.dmAgentId != null));
  const withoutDm = agents.filter((a) => !dms.some((r) => r.dmAgentId === a.id));
  return (
    <>
      <SectionHeader
        id="dms"
        collapsed={collapsed}
        onToggle={onToggle}
        rooms={{ ids: dms.map((r) => r.id), name: "Direct messages" }}
        action={
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-6"
                title="Message an agent"
                disabled={withoutDm.length === 0}
              >
                <Plus />
                <span className="sr-only">Message an agent</span>
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="start"
                sideOffset={4}
                className="z-50 min-w-44 rounded-lg border border-border bg-background p-1 shadow-panel"
              >
                {withoutDm.map((agent) => (
                  <DropdownMenu.Item
                    key={agent.id}
                    onSelect={() => void openDm(agent.id)}
                    className="flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-[13px] outline-none data-highlighted:bg-hover [&_svg]:size-3.5"
                  >
                    <AgentAvatar agent={agent} size="xs" /> @{agent.name}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        }
      >
        Direct messages
      </SectionHeader>
      <ul id="sidebar-dms" className="space-y-px">
        {(collapsed ? dms.filter((r) => r.id === activeRoomId) : dms).map((room) => {
          const agent = agents.find((a) => a.id === room.dmAgentId);
          return (
            <li key={room.id}>
              <NavItem
                active={room.id === activeRoomId}
                onClick={() => (agent?.threaded ? showChat(room.id, null) : selectRoom(room.id))}
                icon={<AgentAvatar agent={agent} size="xs" />}
                badge={<RoomUnread roomId={room.id} chats={agent?.threaded} />}
                star={
                  room.dmAgentId
                    ? {
                        starred: false,
                        name: `@${agent?.name ?? room.name}`,
                        toggle: () => toggleAgent(room.dmAgentId as string),
                      }
                    : undefined
                }
              >
                <span className="flex items-center gap-2">
                  @{agent?.name ?? room.name}
                  {room.dmAgentId && <AgentStatusDot agentId={room.dmAgentId} hideIdle />}
                </span>
              </NavItem>
            </li>
          );
        })}
        {!hasDms && !collapsed && (
          <li className="px-2 py-1 text-[13px] text-muted-foreground">
            {agents.length ? "Message an agent privately with +" : "No conversations yet"}
          </li>
        )}
      </ul>
    </>
  );
}

/** Starred rooms, then starred agents (opening their direct messages). Hidden until something is starred. */
function Favorites({
  activeRoomId,
  collapsed,
  onToggle,
}: {
  activeRoomId: string | null;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const allRooms = useApp((s) => s.rooms);
  const agents = useWorkspace((s) => s.agents);
  const roomIds = useFavorites((s) => s.rooms);
  const agentIds = useFavorites((s) => s.agents);
  const { toggleRoom, toggleAgent } = useFavorites.getState();
  const { selectRoom, openDm } = useApp.getState();
  const rooms = roomIds.flatMap((id) =>
    allRooms.filter((r) => r.id === id && r.dmAgentId === null && r.archivedAt === null),
  );
  const starredAgents = agentIds.flatMap((id) => agents.filter((a) => a.id === id));
  if (rooms.length === 0 && starredAgents.length === 0) return null;
  const dmOf = (agentId: string) => allRooms.find((r) => r.dmAgentId === agentId);
  const show = (roomId: string | undefined) =>
    !collapsed || (roomId !== undefined && roomId === activeRoomId);
  return (
    <>
      <SectionHeader
        id="favorites"
        collapsed={collapsed}
        onToggle={onToggle}
        rooms={{
          ids: [...rooms.map((r) => r.id), ...starredAgents.flatMap((a) => dmOf(a.id)?.id ?? [])],
          name: "Favorites",
        }}
      >
        Favorites
      </SectionHeader>
      <ul id="sidebar-favorites" className="space-y-px">
        {rooms
          .filter((room) => show(room.id))
          .map((room) => (
            <li key={room.id}>
              <NavItem
                active={room.id === activeRoomId}
                onClick={() => selectRoom(room.id)}
                icon={<Hash />}
                badge={<RoomUnread roomId={room.id} />}
                star={{ starred: true, name: `#${room.name}`, toggle: () => toggleRoom(room.id) }}
              >
                {room.name}
              </NavItem>
            </li>
          ))}
        {starredAgents
          .filter((agent) => show(dmOf(agent.id)?.id))
          .map((agent) => {
            const dm = dmOf(agent.id);
            return (
              <li key={agent.id}>
                <NavItem
                  active={dm !== undefined && dm.id === activeRoomId}
                  onClick={() => {
                    if (!dm) void openDm(agent.id);
                    else if (agent.threaded) showChat(dm.id, null);
                    else selectRoom(dm.id);
                  }}
                  icon={<AgentAvatar agent={agent} size="xs" />}
                  badge={<RoomUnread roomId={dm?.id} chats={agent.threaded} />}
                  star={{ starred: true, name: `@${agent.name}`, toggle: () => toggleAgent(agent.id) }}
                >
                  <span className="flex items-center gap-2">
                    @{agent.name}
                    <AgentStatusDot agentId={agent.id} hideIdle />
                  </span>
                </NavItem>
              </li>
            );
          })}
      </ul>
    </>
  );
}

/** One dot for all agents: amber when one waits for my permission, pulsing while any works. */
function AgentsActivity() {
  const working = useApp((s) => new Set(s.activeRuns.map((r) => r.agentId)).size);
  const waiting = useApp((s) => Object.keys(s.permissions).length > 0);
  if (waiting) return <StatusDot tone="warn" label="An agent is waiting for your permission" />;
  if (working === 0) return null;
  return <StatusDot tone="busy" label={working === 1 ? "1 agent working" : `${working} agents working`} />;
}
