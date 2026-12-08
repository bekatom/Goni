import { CheckCircle2, ExternalLink, LogIn, LogOut, Plus, RefreshCw, Trash2, Wrench } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { commands } from "@/bindings";
import { Page } from "@/components/Page";
import { type DotTone, StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import type { Account, AccountStatus } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { asksForCode, findLink, useWorkspace } from "@/state/workspace";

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
          <h2 className="text-[13px] font-semibold">Claude accounts</h2>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            Each account is one sign-in to a Claude plan. Agents on different accounts run side by side.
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
                  Add your first Claude account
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
  const installAdapter = useWorkspace((s) => s.installAdapter);
  const refreshRuntime = useWorkspace((s) => s.refreshRuntime);

  if (!runtime) return null;
  const ready = runtime.claudeCli && !runtime.nodeProblem && runtime.adapterInstalled;
  if (ready && !install.running && install.lines.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-[13px] text-muted-foreground">
        <CheckCircle2 className="size-4 text-emerald-500" /> Claude Code and its adapter (v
        {runtime.adapterVersion}) are ready.
      </div>
    );
  }

  return (
    <section className="rounded-xl border border-border p-4">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-[13px] font-semibold">
          <Wrench className="size-4 text-muted-foreground" /> Set up Claude agents
        </h2>
        <Button variant="ghost" size="icon" onClick={() => void refreshRuntime()} title="Check again">
          <RefreshCw />
          <span className="sr-only">Check again</span>
        </Button>
      </div>
      <ul className="mt-3 space-y-2 text-[13px]">
        <Requirement ok={runtime.claudeCli} label="Claude Code">
          Install it in Terminal:{" "}
          <code className="font-mono text-[12px]">curl -fsSL https://claude.ai/install.sh | bash</code>
        </Requirement>
        <Requirement ok={!runtime.nodeProblem} label="Node.js 22 or newer">
          {runtime.nodeProblem}
        </Requirement>
        <Requirement ok={runtime.adapterInstalled} label={`Claude adapter v${runtime.adapterVersion}`}>
          Goni installs its own copy with npm.
          <Button
            size="sm"
            className="ml-2"
            disabled={install.running || !!runtime.nodeProblem}
            onClick={() => void installAdapter()}
          >
            {install.running ? "Installing…" : "Install"}
          </Button>
        </Requirement>
      </ul>
      {(install.lines.length > 0 || install.error) && (
        <pre className="selectable mt-3 max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] leading-4 whitespace-pre-wrap">
          {install.lines.join("\n")}
          {install.error && <span className="text-destructive">{`\n${install.error}`}</span>}
        </pre>
      )}
    </section>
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

function statusView(status: AccountStatus | undefined, loggingIn: boolean): { tone: DotTone; text: string } {
  if (loggingIn) return { tone: "busy", text: "Signing in…" };
  if (!status) return { tone: "idle", text: "Checking…" };
  switch (status.state) {
    case "ready": {
      const plan = status.plan ? `${status.plan[0]?.toUpperCase()}${status.plan.slice(1)} plan` : "Signed in";
      return { tone: "ok", text: [plan, status.email].filter(Boolean).join(" · ") };
    }
    case "signedOut":
      return { tone: "warn", text: "Signed out" };
    case "missingCli":
      return { tone: "error", text: "Claude Code is not installed" };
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
  const view = statusView(status, !!login?.running);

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
          <h3 className="truncate text-[14px] font-medium">{account.label}</h3>
          <p className="truncate text-[12px] text-muted-foreground">
            {view.text}
            {account.sharedConfig && " · This Mac's Claude login"}
            {agents.length > 0 && ` · ${agents.map((a) => `@${a.name}`).join(", ")}`}
          </p>
        </div>
        <div className="flex items-center gap-1">
          {status?.state === "ready" ? (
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
      {login && <LoginPanel accountId={account.id} />}
    </article>
  );
}

function LoginPanel({ accountId }: { accountId: string }) {
  const login = useWorkspace((s) => s.logins[accountId]);
  const { sendLoginInput, cancelLogin } = useWorkspace.getState();
  const setError = useApp((s) => s.setError);
  const [code, setCode] = useState("");
  if (!login) return null;
  const link = findLink(login.lines);

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      await sendLoginInput(accountId, code);
      setCode("");
    } catch (error) {
      setError(errorMessage(error));
    }
  }

  return (
    <div className="mt-3 space-y-2 border-t border-border pt-3">
      <p className="text-[13px] text-muted-foreground">
        {login.running
          ? "Finish signing in in your browser. Choose the Claude account this sign-in is for."
          : "Sign-in finished."}
      </p>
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
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Paste the code from the browser"
                aria-label="Sign-in code"
                autoComplete="off"
                spellCheck={false}
              />
              <Button type="submit" size="sm" disabled={!code.trim()}>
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
  const createAccount = useWorkspace((s) => s.createAccount);
  const startLogin = useWorkspace((s) => s.startLogin);
  const sharedTaken = accounts.some((a) => a.sharedConfig);
  const [label, setLabel] = useState("");
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setLabel(accounts.length === 0 ? "Claude" : `Claude ${accounts.length + 1}`);
      setShared(false);
      setError(null);
    }
  }, [open, accounts.length]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const account = await createAccount(label, shared);
      onOpenChange(false);
      if (!shared) await startLogin(account.id);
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
      title="Add a Claude account"
      description="Sign in with a Claude Pro or Max plan. Goni never sees your password or tokens; Claude Code keeps them."
    >
      <form onSubmit={submit} className="space-y-3.5">
        <div>
          <Label htmlFor="account-label">Name</Label>
          <Input
            id="account-label"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. Claude Max — work"
            maxLength={60}
            autoFocus
          />
        </div>
        {!sharedTaken && (
          <label className="flex items-start gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={shared}
              onChange={(e) => setShared(e.target.checked)}
              className="mt-0.5 accent-[var(--primary)]"
            />
            <span>
              Use this Mac's existing Claude Code login
              <span className="block text-muted-foreground">
                Skips signing in. Leave off to add a separate account.
              </span>
            </span>
          </label>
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
          <Button type="submit" disabled={saving || !label.trim()}>
            {shared ? "Add account" : "Add and sign in"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
