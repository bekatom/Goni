import { Hash, Monitor, Moon, Sun } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { commands } from "@/bindings";
import { EmptyState, Page } from "@/components/Page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ThemePreference } from "@/lib/theme";
import type { Settings } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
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
        <HandoffSetting />
      </div>
    </Page>
  );
}

const HANDOFF_MAX = 50;

/** Hand-off limit and memory approval: settings that live in the Rust store. */
function HandoffSetting() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [value, setValue] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    commands.getSettings().then(
      (s) => {
        setSettings(s);
        setValue(String(s.maxHandoffs));
      },
      (e: unknown) => setError(errorMessage(e)),
    );
  }, []);

  async function save(next: Settings) {
    try {
      const saved = await commands.saveSettings(next);
      setSettings(saved);
      setValue(String(saved.maxHandoffs));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function saveLimit(text: string) {
    if (!settings) return;
    const n = Number(text);
    if (text.trim() === "" || !Number.isInteger(n) || n < 0 || n > HANDOFF_MAX) {
      setError(`Enter a whole number from 0 to ${HANDOFF_MAX}.`);
      return;
    }
    if (n !== settings.maxHandoffs) void save({ ...settings, maxHandoffs: n });
  }

  return (
    <>
      <section className="mt-8">
        <h2 className="text-[13px] font-semibold">
          <label htmlFor="max-handoffs">Hand-offs between agents</label>
        </h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          Agents can @mention each other to pass work along. After this many hand-offs in a row they stop and
          wait for you, so they never loop forever. 0 turns hand-offs off.
        </p>
        <div className="mt-3 flex items-center gap-2">
          <Input
            id="max-handoffs"
            type="number"
            min={0}
            max={HANDOFF_MAX}
            className="w-20"
            value={value}
            disabled={settings === null}
            onChange={(e) => setValue(e.target.value)}
            onBlur={(e) => saveLimit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveLimit(e.currentTarget.value);
            }}
          />
          <span className="text-[13px] text-muted-foreground">in a row</span>
        </div>
      </section>
      <section className="mt-8">
        <h2 className="text-[13px] font-semibold">Shared memory</h2>
        <label className="mt-2 flex items-start gap-2 text-[13px]">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={settings?.autoApproveMemories ?? false}
            disabled={settings === null}
            onChange={(e) => settings && void save({ ...settings, autoApproveMemories: e.target.checked })}
          />
          <span>
            Save what agents remember without asking me
            <span className="block text-muted-foreground">
              Off: new memories and changes wait in Memory → Suggestions for you to approve.
            </span>
          </span>
        </label>
      </section>
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
