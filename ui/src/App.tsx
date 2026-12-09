import { useEffect, useState } from "react";
import { AccountsPage } from "@/components/AccountsPage";
import { AgentsPage } from "@/components/AgentsPage";
import { CommandPalette } from "@/components/CommandPalette";
import { MemoryPage } from "@/components/MemoryPage";
import { NoRoomsPage, SettingsPage } from "@/components/Pages";
import { RoomDialog } from "@/components/RoomDialog";
import { RoomView } from "@/components/RoomView";
import { Sidebar } from "@/components/Sidebar";
import { Toast } from "@/components/Toast";
import { isMac } from "@/lib/utils";
import { subscribeToBackend, useApp } from "@/state/app";
import { subscribeToMemory } from "@/state/memory";
import { useTheme } from "@/state/theme";
import { subscribeToWorkspace, useWorkspace } from "@/state/workspace";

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
    const subscriptions = [subscribeToBackend(), subscribeToWorkspace(), subscribeToMemory()];
    return () => {
      for (const subscription of subscriptions) void subscription.then((stop) => stop());
    };
  }, [loadRooms]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = isMac ? event.metaKey : event.ctrlKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        const { paletteOpen, setPaletteOpen } = useApp.getState();
        setPaletteOpen(!paletteOpen);
      } else if (key === "n" && !event.shiftKey) {
        event.preventDefault();
        setCreating(true);
      } else if (key === "l" && event.shiftKey) {
        event.preventDefault();
        useTheme.getState().toggle();
      } else if (key === ",") {
        event.preventDefault();
        useApp.getState().setView("settings");
      } else if (key === ".") {
        const { selectedRoomId, stopRoom } = useApp.getState();
        if (selectedRoomId) {
          event.preventDefault();
          void stopRoom(selectedRoomId);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  let main: React.ReactNode = null;
  if (view === "agents") main = <AgentsPage />;
  else if (view === "memory") main = <MemoryPage />;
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
      <Toast />
    </div>
  );
}
