import { Hash, Monitor, Moon, Sun } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { commands } from "@/bindings";
import { MyAvatar } from "@/components/MyAvatar";
import { EmptyState, Page } from "@/components/Page";
import { PhonesSetting } from "@/components/PhonesSetting";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AVATAR_TYPES, squareAvatar } from "@/lib/avatarImage";
import { DICTATION_LANGUAGES, dictationLanguage, languageName, saveDictationLanguage } from "@/lib/dictation";
import type { ThemePreference } from "@/lib/theme";
import type { Settings } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useTheme } from "@/state/theme";
import { useWorkspace } from "@/state/workspace";

export function NoRoomsPage({ onNewRoom }: { onNewRoom: () => void }) {
  return (
    <Page title="Goni">
      <EmptyState icon={<Hash />} title="Create your first room">
        <p>Rooms are where you and your agents work together on one thing.</p>
        <GettingStarted />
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
        <AvatarSetting />
        <h2 className="mt-8 text-[13px] font-semibold">Appearance</h2>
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
        <PhonesSetting />
        <DictationSetting />
        <HandoffSetting />
      </div>
    </Page>
  );
}

/** The language I speak when dictating; kept on this Mac. */
function DictationSetting() {
  const [language, setLanguage] = useState(() => dictationLanguage());
  const options = DICTATION_LANGUAGES.map((id) => ({ id, name: languageName(id) })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  return (
    <section className="mt-8">
      <h2 className="text-[13px] font-semibold">
        <label htmlFor="dictation-language">Dictation language</label>
      </h2>
      <p className="mt-0.5 text-[13px] text-muted-foreground">
        The language you speak when you use the microphone in a message. macOS turns your speech into text;
        for some languages it sends the audio to Apple to do so. Goni never keeps the audio.
      </p>
      <select
        id="dictation-language"
        value={language}
        onChange={(e) => {
          saveDictationLanguage(e.target.value);
          setLanguage(e.target.value);
        }}
        className="mt-3 h-8 rounded-md border border-input bg-background px-2 text-[13px]"
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </section>
  );
}

/** My photo on my messages: picked, cropped to a square and shrunk on this computer. */
function AvatarSetting() {
  const avatar = useWorkspace((s) => s.myAvatar);
  const setMyAvatar = useWorkspace((s) => s.setMyAvatar);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function pick(file: File | undefined) {
    if (file) void run(async () => setMyAvatar(await squareAvatar(file)));
  }

  return (
    <section>
      <h2 className="text-[13px] font-semibold">Your avatar</h2>
      <p className="mt-0.5 text-[13px] text-muted-foreground">
        Shown next to your messages. It's cropped to a square and stays on this computer; agents never see it.
      </p>
      <div className="mt-3 flex items-center gap-4">
        <MyAvatar size="lg" />
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => input.current?.click()}>
            {avatar ? "Change photo" : "Upload photo"}
          </Button>
          {avatar && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void run(() => setMyAvatar(null))}
            >
              Remove
            </Button>
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept={AVATAR_TYPES.join(",")}
          className="hidden"
          aria-label="Avatar image"
          onChange={(e) => {
            pick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-destructive">
          {error}
        </p>
      )}
    </section>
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

/** The three steps to a first reply, ticked off as they are done. */
function GettingStarted() {
  const hasAccounts = useWorkspace((s) => s.accounts.length > 0);
  const hasAgents = useWorkspace((s) => s.agents.length > 0);
  const { setView, requestAgents } = useApp.getState();
  const steps = [
    { done: hasAccounts, label: "Add your Claude or ChatGPT account", run: () => setView("accounts") },
    { done: hasAgents, label: "Create an agent", run: () => requestAgents({ kind: "new" }) },
    { done: false, label: "Create a room and @mention the agent", run: null },
  ];
  if (hasAccounts && hasAgents) return null;
  return (
    <ol className="mx-auto mt-4 w-fit space-y-1.5 text-left text-[13px]">
      {steps.map((step, i) => (
        <li key={step.label} className="flex items-center gap-2">
          <span
            className={
              step.done
                ? "flex size-5 items-center justify-center rounded-full bg-primary text-[11px] text-primary-foreground"
                : "flex size-5 items-center justify-center rounded-full border border-border text-[11px] text-muted-foreground"
            }
          >
            {step.done ? "✓" : i + 1}
          </span>
          {step.run && !step.done ? (
            <button type="button" className="font-medium text-primary hover:underline" onClick={step.run}>
              {step.label}
            </button>
          ) : (
            <span className={step.done ? "text-muted-foreground line-through" : undefined}>{step.label}</span>
          )}
        </li>
      ))}
    </ol>
  );
}
