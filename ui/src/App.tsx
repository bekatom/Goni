import { useEffect, useState } from "react";
import { AccountsPage } from "@/components/AccountsPage";
import { ActivityPage } from "@/components/ActivityFeed";
import { AgentsPage } from "@/components/AgentsPage";
import { ArchivedRoomsPage } from "@/components/ArchivedRoomsPage";
import { ArtifactsPage } from "@/components/ArtifactsPage";
import { BriefingPage } from "@/components/Briefing";
import { CommandPalette } from "@/components/CommandPalette";
import { ConnectorsPage } from "@/components/ConnectorsPage";
import { FilesPage } from "@/components/FilesPage";
import { ForwardDialog } from "@/components/ForwardDialog";
import { MemoryPage } from "@/components/MemoryPage";
import { MissionControlPage } from "@/components/MissionControlPage";
import { NoRoomsPage, SettingsPage } from "@/components/Pages";
import { PhoneAsksDialog } from "@/components/PhonesSetting";
import { RoomDialog } from "@/components/RoomDialog";
import { RoomView } from "@/components/RoomView";
import { SchedulePage } from "@/components/SchedulePage";
import { Sidebar } from "@/components/Sidebar";
import { Toast } from "@/components/Toast";
import { isMac } from "@/lib/utils";
import { subscribeToActivity } from "@/state/activity";
import { subscribeToBackend, useApp } from "@/state/app";
import { subscribeToArtifacts } from "@/state/artifacts";
import { subscribeToConnectors } from "@/state/connectors";
import { subscribeToMemory } from "@/state/memory";
import { subscribeToMission } from "@/state/mission";
import { subscribeToPhones } from "@/state/phones";
import { subscribeToPins } from "@/state/pins";
import { subscribeToSchedules } from "@/state/schedules";
import { useTheme } from "@/state/theme";
import { subscribeToUnread } from "@/state/unread";
import { subscribeToUsage } from "@/state/usage";
import { subscribeToWorkspace, useWorkspace } from "@/state/workspace";

/** The key a shortcut means. On a non-Latin layout (Georgian, Russian…) `event.key` is that
 * layout's letter, so the physical key decides: ⌘K is the K key whatever the layout. */
export function shortcutKey(event: Pick<KeyboardEvent, "key" | "code">): string {
  const key = event.key.toLowerCase();
  if (/^[a-z0-9,.]$/.test(key)) return key;
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(event.code)) return event.code.slice(5);
  if (event.code === "Comma") return ",";
  if (event.code === "Period") return ".";
  return key;
}

export function App() {
  const loadRooms = useApp((s) => s.loadRooms);
  const roomsLoaded = useApp((s) => s.roomsLoaded);
  const view = useApp((s) => s.view);
  const room = useApp((s) => s.rooms.find((r) => r.id === s.selectedRoomId));
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    void loadRooms();
    useWorkspace
      .getState()
      .load()
      .catch(() => useApp.getState().setError("Could not load accounts and agents."));
    const subscriptions = [
      subscribeToBackend(),
      subscribeToWorkspace(),
      subscribeToMemory(),
      subscribeToConnectors(),
      subscribeToSchedules(),
      subscribeToPins(),
      subscribeToPhones(),
      subscribeToArtifacts(),
      subscribeToMission(),
      subscribeToActivity(),
      subscribeToUsage(),
      subscribeToUnread(),
    ];
    return () => {
      for (const subscription of subscriptions) void subscription.then((stop) => stop());
    };
  }, [loadRooms]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = isMac ? event.metaKey : event.ctrlKey;
      if (!mod) return;
      const key = shortcutKey(event);
      if (key === "k") {
        event.preventDefault();
        const { paletteOpen, setPaletteOpen } = useApp.getState();
        setPaletteOpen(!paletteOpen);
      } else if (key === "n" && !event.shiftKey) {
        event.preventDefault();
        setCreating(true);
      } else if (key === "m" && event.shiftKey) {
        event.preventDefault();
        useApp.getState().setView("mission");
      } else if (key === "l" && event.shiftKey) {
        event.preventDefault();
        useTheme.getState().toggle();
      } else if (key === ",") {
        event.preventDefault();
        useApp.getState().setView("settings");
      } else if (key === ".") {
        const { selectedRoomId, stopHere } = useApp.getState();
        if (selectedRoomId) {
          event.preventDefault();
          void stopHere();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  let main: React.ReactNode = null;
  if (view === "mission") main = <MissionControlPage />;
  else if (view === "activity") main = <ActivityPage />;
  else if (view === "briefing") main = <BriefingPage />;
  else if (view === "agents") main = <AgentsPage />;
  else if (view === "schedule") main = <SchedulePage />;
  else if (view === "files") main = <FilesPage />;
  else if (view === "artifacts") main = <ArtifactsPage />;
  else if (view === "archived") main = <ArchivedRoomsPage />;
  else if (view === "memory") main = <MemoryPage />;
  else if (view === "connectors") main = <ConnectorsPage />;
  else if (view === "accounts") main = <AccountsPage />;
  else if (view === "settings") main = <SettingsPage />;
  else if (room) main = <RoomView key={room.id} room={room} />;
  else if (roomsLoaded) main = <NoRoomsPage onNewRoom={() => setCreating(true)} />;

  return (
    <div className="flex h-full">
      <Sidebar onNewRoom={() => setCreating(true)} />
      <main className="flex min-w-0 flex-1 flex-col">{main}</main>
      <RoomDialog open={creating} onOpenChange={setCreating} />
      <CommandPalette onNewRoom={() => setCreating(true)} />
      <ForwardDialog />
      <PhoneAsksDialog />
      <Toast />
    </div>
  );
}
