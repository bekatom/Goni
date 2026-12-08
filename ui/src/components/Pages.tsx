import { Brain, Hash, Monitor, Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState, Page } from "@/components/Page";
import { Button } from "@/components/ui/button";
import type { ThemePreference } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useTheme } from "@/state/theme";

export function NoRoomsPage({ onNewRoom }: { onNewRoom: () => void }) {
  return (
    <Page title="Goni">
      <EmptyState icon={<Hash />} title="Create your first room">
        <p>Rooms are where you and your agents work together on one thing.</p>
        <Button className="mt-4" onClick={onNewRoom}>
          New room
        </Button>
      </EmptyState>
    </Page>
  );
}

export function MemoryPage() {
  return (
    <Page title="Memory">
      <EmptyState icon={<Brain />} title="Shared memory is empty">
        What your agents learn about you and your work will collect here, for every agent to use.
      </EmptyState>
    </Page>
  );
}

const themeOptions: { value: ThemePreference; label: string; icon: ReactNode }[] = [
  { value: "light", label: "Light", icon: <Sun /> },
  { value: "dark", label: "Dark", icon: <Moon /> },
  { value: "system", label: "System", icon: <Monitor /> },
];

export function SettingsPage() {
  const preference = useTheme((s) => s.preference);
  const setPreference = useTheme((s) => s.setPreference);
  return (
    <Page title="Settings">
      <div className="max-w-xl px-5 py-6">
        <h2 className="text-[13px] font-semibold">Appearance</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">Light is the default.</p>
        <fieldset className="mt-3 inline-flex rounded-lg border border-border p-0.5">
          <legend className="sr-only">Theme</legend>
          {themeOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={preference === option.value}
              onClick={() => setPreference(option.value)}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors duration-150 [&_svg]:size-3.5",
                preference === option.value
                  ? "bg-primary-soft font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.icon}
              {option.label}
            </button>
          ))}
        </fieldset>
      </div>
    </Page>
  );
}
