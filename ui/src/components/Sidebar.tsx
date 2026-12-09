import { Bot, Brain, Hash, Moon, Plus, Search, Settings, Sun, UserRound } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import type { ReactNode } from "react";
import { AgentStatusDot } from "@/components/AgentStatusDot";
import { Button } from "@/components/ui/button";
import type { Room } from "@/lib/types";
import { cn, isMac } from "@/lib/utils";
import { useApp, type View } from "@/state/app";
import { useMemory } from "@/state/memory";
import { useTheme } from "@/state/theme";
import { useWorkspace } from "@/state/workspace";

type Props = { onNewRoom: () => void };

export function Sidebar({ onNewRoom }: Props) {
  const allRooms = useApp((s) => s.rooms);
  const rooms = allRooms.filter((r) => r.dmAgentId === null);
  const dms = allRooms.filter((r) => r.dmAgentId !== null);
  const roomsLoaded = useApp((s) => s.roomsLoaded);
  const view = useApp((s) => s.view);
  const selectedRoomId = useApp((s) => s.selectedRoomId);
  const selectRoom = useApp((s) => s.selectRoom);
  const setView = useApp((s) => s.setView);
  const agents = useWorkspace((s) => s.agents);
  const suggestions = useMemory((s) => s.suggestions);
  const resolved = useTheme((s) => s.resolved);
  const toggleTheme = useTheme((s) => s.toggle);
  const mod = isMac ? "⌘" : "Ctrl+";
  const openPalette = () => useApp.getState().setPaletteOpen(true);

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
        <SectionHeader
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
        <ul className="space-y-px">
          {rooms.map((room) => (
            <li key={room.id}>
              <NavItem
                active={view === "room" && room.id === selectedRoomId}
                onClick={() => selectRoom(room.id)}
                icon={<Hash />}
              >
                {room.name}
              </NavItem>
            </li>
          ))}
          {roomsLoaded && rooms.length === 0 && (
            <li className="px-2 py-1 text-[13px] text-muted-foreground">No rooms yet</li>
          )}
        </ul>

        <DirectMessages dms={dms} activeRoomId={view === "room" ? selectedRoomId : null} />

        <SectionHeader
          action={
            <Button
              variant="ghost"
              size="icon"
              className="size-6"
              onClick={() => setView("agents")}
              title="Manage agents"
            >
              <Plus />
              <span className="sr-only">Manage agents</span>
            </Button>
          }
        >
          Agents
        </SectionHeader>
        <ul className="space-y-px">
          {agents.map((agent) => (
            <li key={agent.id}>
              <NavItem
                active={false}
                onClick={() => useApp.getState().requestAgents({ kind: "edit", agentId: agent.id })}
                icon={<Bot />}
              >
                <span className="flex items-center gap-2">
                  {agent.name}
                  <AgentStatusDot agentId={agent.id} hideIdle />
                </span>
              </NavItem>
            </li>
          ))}
          {agents.length === 0 && (
            <li>
              <NavItem active={view === "agents"} onClick={() => setView("agents")} icon={<Bot />}>
                <span className="text-muted-foreground">Add an agent</span>
              </NavItem>
            </li>
          )}
        </ul>

        <SectionHeader>Workspace</SectionHeader>
        <ul className="space-y-px">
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

function SectionHeader({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mt-4 mb-1 flex h-6 items-center justify-between pl-2 first:mt-0">
      <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{children}</h2>
      {action}
    </div>
  );
}

function NavItem({
  active,
  onClick,
  icon,
  children,
}: {
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  children: ReactNode;
}) {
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
    </button>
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
function DirectMessages({ dms, activeRoomId }: { dms: Room[]; activeRoomId: string | null }) {
  const agents = useWorkspace((s) => s.agents);
  const { selectRoom, openDm } = useApp.getState();
  const withoutDm = agents.filter((a) => !dms.some((r) => r.dmAgentId === a.id));
  return (
    <>
      <SectionHeader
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
                    <Bot /> @{agent.name}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        }
      >
        Direct messages
      </SectionHeader>
      <ul className="space-y-px">
        {dms.map((room) => {
          const agent = agents.find((a) => a.id === room.dmAgentId);
          return (
            <li key={room.id}>
              <NavItem active={room.id === activeRoomId} onClick={() => selectRoom(room.id)} icon={<Bot />}>
                <span className="flex items-center gap-2">
                  @{agent?.name ?? room.name}
                  {room.dmAgentId && <AgentStatusDot agentId={room.dmAgentId} hideIdle />}
                </span>
              </NavItem>
            </li>
          );
        })}
        {dms.length === 0 && (
          <li className="px-2 py-1 text-[13px] text-muted-foreground">
            {agents.length ? "Message an agent privately with +" : "No conversations yet"}
          </li>
        )}
      </ul>
    </>
  );
}
