import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Trash2,
  Wrench,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { commands } from "@/bindings";
import { Page } from "@/components/Page";
import { ProviderBadge } from "@/components/ProviderBadge";
import { type DotTone, StatusDot } from "@/components/StatusDot";
import { LimitBars } from "@/components/Usage";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { usageLimitText } from "@/lib/format";
import type { Account, AccountStatus, AdapterStatus, Provider } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import {
  asksForCode,
  deviceCode,
  findLink,
  GEMINI_KEY_URL,
  PROVIDERS,
  providerName,
  useWorkspace,
} from "@/state/workspace";

export function AccountsPage() {
  const accounts = useWorkspace((s) => s.accounts);
  const [adding, setAdding] = useState(false);

  return (
    <Page
      title="Accounts"
      actions={
        <Button size="sm" onClick={() => setAdding(true)}>
          <Plus /> Add account
        </Button>
      }
    >
      <div className="mx-auto max-w-2xl space-y-6 px-5 py-6">
        <RuntimeCard />
        <section>
          <h2 className="text-[13px] font-semibold">Your accounts</h2>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            Each account is one sign-in to a Claude, ChatGPT or Grok plan, or a Gemini API key. Agents on
            different accounts run side by side.
          </p>
          <div className="mt-3 space-y-2">
            {accounts.map((account) => (
              <AccountCard key={account.id} account={account} />
            ))}
            {accounts.length === 0 && (
              <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-[13px] text-muted-foreground">
                No accounts yet.{" "}
                <button
                  type="button"
                  className="font-medium text-primary hover:underline"
                  onClick={() => setAdding(true)}
                >
                  Add your first account
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
      <AddAccountDialog open={adding} onOpenChange={setAdding} />
    </Page>
  );
}

function RuntimeCard() {
  const runtime = useWorkspace((s) => s.runtime);
  const install = useWorkspace((s) => s.install);
  const refreshRuntime = useWorkspace((s) => s.refreshRuntime);
  const used = useWorkspace(useShallow((s) => s.accounts.map((a) => a.provider)));

  if (!runtime) return null;
  // Gemini and Grok are optional: their adapters are listed once there is such an account (or they
  // are installed).
  const optional = (p: Provider) => p === "gemini" || p === "grok";
  const adapters = runtime.adapters.filter(
    (a) => !optional(a.provider) || a.installed || used.includes(a.provider),
  );
  const busy = PROVIDERS.some((p) => install[p].running || install[p].lines.length > 0 || install[p].error);
  const ready = runtime.claudeCli && !runtime.nodeProblem && adapters.every((a) => a.installed);
  if (ready && !busy) {
    const names = adapters.map((a) => providerName(a.provider));
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
    return (
      <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-[13px] text-muted-foreground">
        <CheckCircle2 className="size-4 text-emerald-500" /> {list} agents are ready to run.
      </div>
    );
  }

  return (
    <section className="rounded-xl border border-border p-4">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-[13px] font-semibold">
          <Wrench className="size-4 text-muted-foreground" /> Set up agents
        </h2>
        <Button variant="ghost" size="icon" onClick={() => void refreshRuntime()} title="Check again">
          <RefreshCw />
          <span className="sr-only">Check again</span>
        </Button>
      </div>
      <ul className="mt-3 space-y-2 text-[13px]">
        <Requirement ok={!runtime.nodeProblem} label="Node.js 22 or newer">
          {runtime.nodeProblem}
        </Requirement>
        <Requirement ok={runtime.claudeCli} label="Claude Code (for Claude accounts)">
          Install it in Terminal:{" "}
          <code className="font-mono text-[12px]">curl -fsSL https://claude.ai/install.sh | bash</code>
        </Requirement>
        {adapters.map((adapter) => (
          <AdapterRequirement key={adapter.provider} adapter={adapter} nodeProblem={!!runtime.nodeProblem} />
        ))}
      </ul>
      {PROVIDERS.map((provider) => (
        <InstallLog key={provider} provider={provider} />
      ))}
    </section>
  );
}

function AdapterRequirement({ adapter, nodeProblem }: { adapter: AdapterStatus; nodeProblem: boolean }) {
  const install = useWorkspace((s) => s.install[adapter.provider]);
  const installAdapter = useWorkspace((s) => s.installAdapter);
  return (
    <Requirement
      ok={adapter.installed}
      label={`${providerName(adapter.provider)} adapter v${adapter.version}`}
    >
      {adapter.provider === "codex"
        ? "Runs OpenAI Codex with your ChatGPT plan. Goni installs its own copy with npm."
        : adapter.provider === "gemini"
          ? "Google's Gemini CLI, for Gemini accounts. Goni installs its own copy with npm."
          : adapter.provider === "grok"
            ? "xAI's Grok Build, for Grok accounts. Goni installs its own copy with npm."
            : "Goni installs its own copy with npm."}
      <Button
        size="sm"
        className="ml-2"
        disabled={install.running || nodeProblem}
        onClick={() => void installAdapter(adapter.provider)}
        aria-label={`Install the ${providerName(adapter.provider)} adapter`}
      >
        {install.running ? "Installing…" : "Install"}
      </Button>
    </Requirement>
  );
}

function InstallLog({ provider }: { provider: Provider }) {
  const install = useWorkspace((s) => s.install[provider]);
  if (install.lines.length === 0 && !install.error) return null;
  return (
    <pre className="selectable mt-3 max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] leading-4 whitespace-pre-wrap">
      {`${providerName(provider)} adapter\n`}
      {install.lines.join("\n")}
      {install.error && <span className="text-destructive">{`\n${install.error}`}</span>}
    </pre>
  );
}

function Requirement({ ok, label, children }: { ok: boolean; label: string; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <span className="mt-1.5">
        <StatusDot tone={ok ? "ok" : "warn"} label={ok ? "Ready" : "Missing"} />
      </span>
      <div>
        <span className="font-medium">{label}</span>
        {!ok && <div className="mt-0.5 text-muted-foreground">{children}</div>}
      </div>
    </li>
  );
}

export function statusView(
  status: AccountStatus | undefined,
  loggingIn: boolean,
): { tone: DotTone; text: string } {
  if (loggingIn) return { tone: "busy", text: "Signing in…" };
  if (!status) return { tone: "idle", text: "Checking…" };
  switch (status.state) {
    case "ready": {
      const plan = status.plan
        ? `${status.plan[0]?.toUpperCase()}${status.plan.slice(1)} plan`
        : status.method
          ? `Signed in with ${status.method}`
          : "Signed in";
      return { tone: "ok", text: [plan, status.email].filter(Boolean).join(" · ") };
    }
    case "signedOut":
      return { tone: "warn", text: "Signed out" };
    case "limited":
      return {
        tone: "warn",
        text: [usageLimitText(status.limitedUntil), status.email].filter(Boolean).join(" · "),
      };
    case "missingCli":
      return { tone: "error", text: status.detail ?? "A required tool is not installed" };
    default:
      return { tone: "error", text: status.detail ?? "Could not check" };
  }
}

function AccountCard({ account }: { account: Account }) {
  const status = useWorkspace((s) => s.statuses[account.id]);
  const login = useWorkspace((s) => s.logins[account.id]);
  const agents = useWorkspace(useShallow((s) => s.agents.filter((a) => a.accountId === account.id)));
  const { startLogin, signOut, deleteAccount, refreshStatus } = useWorkspace.getState();
  const setError = useApp((s) => s.setError);
  const gemini = account.provider === "gemini";
  const [editingKey, setEditingKey] = useState(false);
  const view = gemini ? geminiView(status) : statusView(status, !!login?.running);
  const hasKey = status?.state === "ready" || status?.state === "limited";

  async function run(action: () => Promise<void>) {
    try {
      await action();
    } catch (error) {
      setError(errorMessage(error));
    }
  }

  return (
    <article className="rounded-xl border border-border p-3.5">
      <div className="flex items-center gap-3">
        <StatusDot tone={view.tone} label={view.text} />
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 truncate text-[14px] font-medium">
            {account.label}
            <ProviderBadge provider={account.provider} />
          </h3>
          <p className="truncate text-[12px] text-muted-foreground">
            {view.text}
            {account.sharedConfig &&
              ` · This Mac's ${account.provider === "codex" ? "Codex" : "Claude Code"} login`}
            {agents.length > 0 && ` · ${agents.map((a) => `@${a.name}`).join(", ")}`}
          </p>
        </div>
        <div className="flex items-center gap-1">
          {gemini ? (
            editingKey ? null : hasKey ? (
              <>
                <Button variant="ghost" size="sm" onClick={() => setEditingKey(true)}>
                  <KeyRound /> Replace key
                </Button>
                <Button variant="ghost" size="sm" onClick={() => void run(() => signOut(account.id))}>
                  Remove key
                </Button>
              </>
            ) : (
              status && (
                <Button size="sm" onClick={() => setEditingKey(true)}>
                  <KeyRound /> Add API key
                </Button>
              )
            )
          ) : status?.state === "ready" || status?.state === "limited" ? (
            !account.sharedConfig && (
              <Button variant="ghost" size="sm" onClick={() => void run(() => signOut(account.id))}>
                <LogOut /> Sign out
              </Button>
            )
          ) : (
            <Button
              size="sm"
              disabled={login?.running}
              onClick={() => void run(() => startLogin(account.id))}
            >
              <LogIn /> Sign in
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            title="Check again"
            onClick={() => void refreshStatus(account.id)}
          >
            <RefreshCw />
            <span className="sr-only">Check again</span>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            title={agents.length ? "Move or delete its agents first" : "Remove account"}
            disabled={agents.length > 0}
            onClick={() => void run(() => deleteAccount(account.id))}
          >
            <Trash2 />
            <span className="sr-only">Remove account</span>
          </Button>
        </div>
      </div>
      <div className="pl-5">
        <LimitBars accountId={account.id} />
      </div>
      {login && <LoginPanel accountId={account.id} provider={account.provider} />}
      {editingKey && (
        <KeyPanel accountId={account.id} replacing={hasKey} onDone={() => setEditingKey(false)} />
      )}
    </article>
  );
}

/** A Gemini account's state: whether it has a key, and that its replies cost money. */
function geminiView(status: AccountStatus | undefined): { tone: DotTone; text: string } {
  if (!status) return { tone: "idle", text: "Checking…" };
  if (status.state === "ready" || status.state === "limited") {
    return { tone: "ok", text: "API key saved · paid per reply" };
  }
  if (status.state === "signedOut") return { tone: "warn", text: "No API key yet" };
  return { tone: "error", text: status.detail ?? "Could not check" };
}

/** Where to get a Gemini key, as a link that opens in the browser. */
function KeyLink() {
  const setError = useApp((s) => s.setError);
  return (
    <button
      type="button"
      className="text-primary hover:underline"
      onClick={() => commands.openLink(GEMINI_KEY_URL).catch((e: unknown) => setError(errorMessage(e)))}
    >
      Google AI Studio
    </button>
  );
}

/** The API key field: a password field, so the key isn't shown; it is never read back. */
function ApiKeyField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (key: string) => void;
}) {
  return (
    <div>
      <Label htmlFor={id}>Gemini API key</Label>
      <Input
        id={id}
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Paste your key"
        autoComplete="off"
        spellCheck={false}
      />
      <p className="mt-1 text-[12px] text-muted-foreground">
        Create one in <KeyLink />. Goni keeps it in your Mac's Keychain. Each reply is billed to your Google
        Cloud account; Flash models cost much less than Pro.
      </p>
    </div>
  );
}

function KeyPanel({
  accountId,
  replacing,
  onDone,
}: {
  accountId: string;
  replacing: boolean;
  onDone: () => void;
}) {
  const setApiKey = useWorkspace((s) => s.setApiKey);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      await setApiKey(accountId, key);
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-3 space-y-2 border-t border-border pt-3">
      <ApiKeyField id={`key-${accountId}`} value={key} onChange={setKey} />
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving || !key.trim()}>
          {replacing ? "Replace key" : "Save key"}
        </Button>
      </div>
    </form>
  );
}

function LoginPanel({ accountId, provider }: { accountId: string; provider: Provider }) {
  const login = useWorkspace((s) => s.logins[accountId]);
  const { sendLoginInput, cancelLogin } = useWorkspace.getState();
  const setError = useApp((s) => s.setError);
  const [pasted, setPasted] = useState("");
  if (!login) return null;
  const link = findLink(login.lines);
  const code = provider === "grok" ? deviceCode(login.lines) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      await sendLoginInput(accountId, pasted);
      setPasted("");
    } catch (error) {
      setError(errorMessage(error));
    }
  }

  return (
    <div className="mt-3 space-y-2 border-t border-border pt-3">
      <p className="text-[13px] text-muted-foreground">
        {!login.running
          ? "Sign-in finished."
          : provider === "grok"
            ? "Open the sign-in page, check it shows this code, and approve it with the Grok account this sign-in is for."
            : `Finish signing in in your browser. Choose the ${providerName(provider)} account this sign-in is for.`}
      </p>
      {login.running && code && (
        <p className="text-[13px]">
          Code: <span className="selectable font-mono text-[20px] font-semibold tracking-widest">{code}</span>
        </p>
      )}
      {login.lines.length > 0 && (
        <pre className="selectable max-h-32 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] leading-4 whitespace-pre-wrap">
          {login.lines.join("\n")}
        </pre>
      )}
      {login.running && (
        <div className="flex flex-wrap items-center gap-2">
          {link && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => commands.openLink(link).catch((e: unknown) => setError(errorMessage(e)))}
            >
              <ExternalLink /> Open sign-in page
            </Button>
          )}
          {asksForCode(login.lines) && (
            <form onSubmit={submit} className="flex flex-1 gap-2">
              <Input
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                placeholder="Paste the code from the browser"
                aria-label="Sign-in code"
                autoComplete="off"
                spellCheck={false}
              />
              <Button type="submit" size="sm" disabled={!pasted.trim()}>
                Submit
              </Button>
            </form>
          )}
          <Button variant="ghost" size="sm" onClick={() => void cancelLogin(accountId)}>
            Cancel
          </Button>
        </div>
      )}
      {!login.running && (
        <Button variant="ghost" size="sm" onClick={() => void cancelLogin(accountId)}>
          Close
        </Button>
      )}
    </div>
  );
}

function AddAccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const accounts = useWorkspace((s) => s.accounts);
  const runtime = useWorkspace((s) => s.runtime);
  const createAccount = useWorkspace((s) => s.createAccount);
  const startLogin = useWorkspace((s) => s.startLogin);
  const setApiKey = useWorkspace((s) => s.setApiKey);
  const [key, setKey] = useState("");
  const installAdapter = useWorkspace((s) => s.installAdapter);
  const install = useWorkspace((s) => s.install);
  const [provider, setProvider] = useState<Provider>("claude");
  const [label, setLabel] = useState("");
  const [labelTouched, setLabelTouched] = useState(false);
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const name = providerName(provider);
  const sameProvider = accounts.filter((a) => a.provider === provider);
  const sharedTaken = sameProvider.some((a) => a.sharedConfig);
  const adapter = runtime?.adapters.find((a) => a.provider === provider);
  // ChatGPT sign-in uses the Codex CLI that comes with its adapter; Grok signs in with its own.
  const needsAdapter =
    (provider === "codex" || provider === "grok") && adapter !== undefined && !adapter.installed;
  const gemini = provider === "gemini";
  // Gemini and Grok accounts always get their own folder: no "this Mac's login".
  const canShare = provider === "claude" || provider === "codex";
  // Gemini runs on its own adapter: suggested here, not needed to add the account.
  const suggestAdapter = gemini && adapter !== undefined && !adapter.installed;
  const defaultLabel = sameProvider.length === 0 ? name : `${name} ${sameProvider.length + 1}`;

  useEffect(() => {
    if (open) {
      setProvider("claude");
      setLabelTouched(false);
      setShared(false);
      setKey("");
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!labelTouched) setLabel(defaultLabel);
  }, [defaultLabel, labelTouched]);

  function choose(next: Provider) {
    setProvider(next);
    setShared(false);
    setError(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const account = await createAccount(provider, label, shared && canShare);
      if (gemini) {
        // The account stays if the key is refused; its card offers Add API key.
        await setApiKey(account.id, key);
        onOpenChange(false);
        return;
      }
      onOpenChange(false);
      if (!(shared && canShare)) await startLogin(account.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add an account"
      description="Goni never sees your password or tokens; the provider's own tool keeps them. A Gemini API key stays in your Mac's Keychain."
    >
      <form onSubmit={submit} className="space-y-3.5">
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-medium">Provider</legend>
          <div className="grid grid-cols-2 gap-2">
            {PROVIDERS.map((p) => (
              <label
                key={p}
                className={`cursor-default rounded-lg border px-3 py-2 text-[13px] transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${
                  provider === p ? "border-primary bg-primary/5" : "border-border hover:bg-muted"
                }`}
              >
                <input
                  type="radio"
                  name="provider"
                  value={p}
                  checked={provider === p}
                  onChange={() => choose(p)}
                  className="sr-only"
                />
                <span className="block font-medium">{providerName(p)}</span>
                <span className="block text-[12px] text-muted-foreground">
                  {p === "codex"
                    ? "Plus, Pro or Team plan"
                    : p === "gemini"
                      ? "API key, paid per reply"
                      : p === "grok"
                        ? "SuperGrok or X Premium+"
                        : "Pro or Max plan"}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <Label htmlFor="account-label">Name</Label>
          <Input
            id="account-label"
            value={label}
            onChange={(e) => {
              setLabel(e.target.value);
              setLabelTouched(true);
            }}
            placeholder={`e.g. ${name} — work`}
            maxLength={60}
            autoFocus
          />
        </div>
        {gemini && <ApiKeyField id="account-key" value={key} onChange={setKey} />}
        {!sharedTaken && canShare && (
          <label className="flex items-start gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={shared}
              onChange={(e) => setShared(e.target.checked)}
              className="mt-0.5 accent-[var(--primary)]"
            />
            <span>
              {provider === "codex"
                ? "Use this Mac's existing Codex login"
                : "Use this Mac's existing Claude Code login"}
              <span className="block text-muted-foreground">
                Skips signing in. Leave off to add a separate account.
              </span>
            </span>
          </label>
        )}
        {needsAdapter && (
          <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-[13px]">
            <span className="flex-1">
              {name} accounts need the {name} adapter first.
            </span>
            <Button
              size="sm"
              disabled={install[provider].running || !!runtime?.nodeProblem}
              onClick={() => void installAdapter(provider)}
            >
              {install[provider].running ? "Installing…" : "Install"}
            </Button>
          </div>
        )}
        {suggestAdapter && (
          <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-[13px]">
            <span className="flex-1">Gemini agents run on Google's Gemini CLI. Install it now or later.</span>
            <Button
              size="sm"
              disabled={install.gemini.running || !!runtime?.nodeProblem}
              onClick={() => void installAdapter("gemini")}
            >
              {install.gemini.running ? "Installing…" : "Install"}
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving || !label.trim() || needsAdapter || (gemini && !key.trim())}>
            {(shared && canShare) || gemini ? "Add account" : "Add and sign in"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
