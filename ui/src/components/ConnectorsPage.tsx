import { BookOpen, CalendarDays, ExternalLink, Hash, Mail, TriangleAlert } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { commands, type VaultChoice } from "@/bindings";
import { Page } from "@/components/Page";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import type { App, Connector } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { APPS, useConnectors, useOfferedApps } from "@/state/connectors";
import { useWorkspace } from "@/state/workspace";

const ICONS: Record<App, ReactNode> = {
  gmail: <Mail />,
  calendar: <CalendarDays />,
  obsidian: <BookOpen />,
  slack: <Hash />,
};

const nameOf = (app: App) => APPS.find((a) => a.app === app)?.name ?? app;

export function ConnectorsPage() {
  const items = useConnectors((s) => s.items);
  const apps = useOfferedApps();
  const [connecting, setConnecting] = useState<App | null>(null);
  const [disconnecting, setDisconnecting] = useState<App | null>(null);

  return (
    <Page title="Connectors">
      <div className="mx-auto max-w-2xl px-5 py-6">
        <p className="text-[13px] text-muted-foreground">
          Connect your apps, then choose in each agent's settings which of them it may use. Agents never see
          your sign-ins, and nothing is sent or changed until you allow it.
        </p>
        <ul className="mt-4 space-y-2">
          {apps.map(({ app, hint }) => (
            <ConnectorCard
              key={app}
              app={app}
              hint={hint}
              connector={items.find((c) => c.app === app)}
              onConnect={() => setConnecting(app)}
              onDisconnect={() => setDisconnecting(app)}
            />
          ))}
        </ul>
      </div>
      <Dialog
        open={connecting !== null}
        onOpenChange={(open) => {
          if (open || !connecting) return;
          void useConnectors.getState().cancel(connecting);
          setConnecting(null);
        }}
        title={connecting ? `Connect ${nameOf(connecting)}` : ""}
      >
        {connecting === "obsidian" && <VaultForm onDone={() => setConnecting(null)} />}
        {connecting && connecting !== "obsidian" && (
          <SignInForm app={connecting} onDone={() => setConnecting(null)} />
        )}
      </Dialog>
      <Dialog
        open={disconnecting !== null}
        onOpenChange={(open) => !open && setDisconnecting(null)}
        title={disconnecting ? `Disconnect ${nameOf(disconnecting)}?` : ""}
        description={
          disconnecting === "obsidian"
            ? "Agents can no longer open the vault. Your notes stay as they are."
            : "Goni forgets this sign-in. Agents can't use the app until you connect it again."
        }
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setDisconnecting(null)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              if (disconnecting) void useConnectors.getState().disconnect(disconnecting);
              setDisconnecting(null);
            }}
          >
            Disconnect
          </Button>
        </div>
      </Dialog>
    </Page>
  );
}

function ConnectorCard({
  app,
  hint,
  connector,
  onConnect,
  onDisconnect,
}: {
  app: App;
  hint: string;
  connector: Connector | undefined;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const agents = useWorkspace((s) => s.agents);
  const setView = useApp((s) => s.setView);
  const connected = connector?.connected ?? false;
  const again = connected && (connector?.needsSignIn ?? false);
  const using = agents.filter((a) => a.tools.apps[app] !== "off");
  return (
    <li aria-label={nameOf(app)} className="rounded-lg border border-border px-3 py-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <span className="mt-0.5 text-muted-foreground [&_svg]:size-5">{ICONS[app]}</span>
        <div className="min-w-44 flex-1">
          <h2 className="text-[13px] font-semibold">{nameOf(app)}</h2>
          <p className="text-[12px] text-muted-foreground">{hint}</p>
          <p className="mt-1.5 flex items-center gap-1.5 text-[12px]">
            <StatusDot
              tone={again ? "warn" : connected ? "ok" : "idle"}
              label={again ? "Sign in again" : connected ? "Connected" : "Not connected"}
            />
            <span className="min-w-0 truncate" title={connector?.label ?? undefined}>
              {again ? "Sign in again" : connected ? "Connected" : "Not connected"}
              {connected && connector?.label && (
                <span className="text-muted-foreground"> · {connector.label}</span>
              )}
            </span>
          </p>
          {connected && (
            <p className="mt-1 text-[12px] text-muted-foreground">
              {using.length > 0 ? (
                `Used by ${using.map((a) => `@${a.name}`).join(", ")}`
              ) : (
                <>
                  No agent may use it yet.{" "}
                  <button
                    type="button"
                    className="font-medium text-primary hover:underline"
                    onClick={() => setView("agents")}
                  >
                    Choose agents
                  </button>
                </>
              )}
            </p>
          )}
        </div>
        <div className="ml-auto flex shrink-0 gap-1.5">
          {(!connected || again || app === "obsidian") && (
            <Button size="sm" variant={connected && !again ? "secondary" : "primary"} onClick={onConnect}>
              {again ? "Sign in" : connected ? "Change" : "Connect"}
            </Button>
          )}
          {connected && (
            <Button size="sm" variant="secondary" onClick={onDisconnect}>
              Disconnect
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}

/** Pick one of Obsidian's vaults, or give a folder. */
function VaultForm({ onDone }: { onDone: () => void }) {
  const connectVault = useConnectors((s) => s.connectVault);
  const [vaults, setVaults] = useState<VaultChoice[]>([]);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    commands
      .listVaults()
      .then((found) => {
        setVaults(found);
        setPath((now) => now || (found[0]?.path ?? ""));
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const problem = await connectVault(path.trim());
    if (problem) setError(problem);
    else onDone();
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3">
      {vaults.length > 0 && (
        <fieldset className="space-y-1.5">
          <legend className="mb-1.5 text-xs font-medium text-muted-foreground">Your vaults</legend>
          {vaults.map((vault) => (
            <label key={vault.path} className="flex items-center gap-2 text-[13px]">
              <input
                type="radio"
                name="vault"
                className="accent-primary"
                checked={path === vault.path}
                onChange={() => setPath(vault.path)}
              />
              <span className="font-medium">{vault.name}</span>
              <span className="min-w-0 truncate text-[12px] text-muted-foreground">{vault.path}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div>
        <Label htmlFor="vault-path">Vault folder</Label>
        <Input
          id="vault-path"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="~/Documents/My vault"
        />
      </div>
      <p className="text-[12px] text-muted-foreground">
        Agents see only the notes in this folder. Obsidian doesn't need to be open.
      </p>
      <FormError error={error} />
      <div className="flex justify-end">
        <Button type="submit" disabled={!path.trim()}>
          Connect
        </Button>
      </div>
    </form>
  );
}

/** Google and Slack: register Goni once, then sign in through the browser. */
function SignInForm({ app, onDone }: { app: App; onDone: () => void }) {
  const items = useConnectors((s) => s.items);
  const waiting = useConnectors((s) => s.signingIn[app] ?? false);
  const { connect, cancel } = useConnectors.getState();
  const google = app !== "slack";
  const sibling: App = app === "gmail" ? "calendar" : "gmail";
  const saved = items.find((c) => c.app === app)?.clientId;
  const shared = google ? items.find((c) => c.app === sibling)?.clientId : null;
  const [clientId, setClientId] = useState(saved ?? shared ?? "");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const problem = await connect(app, clientId.trim(), secret.trim());
    if (problem) setError(problem);
    else onDone();
  };
  const openPage = () => {
    commands.openConnectorPage(app).catch((e) => setError(errorMessage(e)));
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3">
      <ol className="list-decimal space-y-1.5 pl-4 text-[13px]">
        {google ? (
          <>
            <li>
              Open Google's setup page and follow it to create a <b>Desktop app</b> client for yourself. Gmail
              and Calendar can share one.
            </li>
            <li>Copy its client ID and client secret here.</li>
            <li>Sign in with Google in your browser and allow what Goni asks for.</li>
          </>
        ) : (
          <>
            <li>Open Slack's setup page, pick your workspace and create the app: everything is filled in.</li>
            <li>
              Copy the <b>Client ID</b> from its Basic Information page. Goni doesn't need the secret.
            </li>
            <li>
              Sign in to Slack in your browser. Your workspace's admin may have to approve the app first.
            </li>
          </>
        )}
      </ol>
      <Button type="button" variant="secondary" size="sm" onClick={openPage}>
        <ExternalLink /> Open {google ? "Google's" : "Slack's"} setup page
      </Button>
      <div>
        <Label htmlFor="client-id">Client ID</Label>
        <Input
          id="client-id"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder={google ? "…apps.googleusercontent.com" : "1234567890.1234567890"}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      {google && (
        <div>
          <Label htmlFor="client-secret">Client secret</Label>
          <Input
            id="client-secret"
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={(saved ?? shared) ? "Leave empty to use the saved one" : ""}
            autoComplete="off"
          />
          <p className="mt-1 text-[12px] text-muted-foreground">Kept in your Mac's Keychain.</p>
        </div>
      )}
      <FormError error={error} />
      <div className="flex items-center justify-end gap-2">
        {waiting && (
          <>
            <p role="status" className="mr-auto text-[12px] text-muted-foreground">
              Finish signing in in your browser…
            </p>
            <Button type="button" variant="secondary" onClick={() => void cancel(app)}>
              Cancel
            </Button>
          </>
        )}
        <Button type="submit" disabled={waiting || !clientId.trim()}>
          Sign in
        </Button>
      </div>
    </form>
  );
}

function FormError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="flex items-start gap-1.5 text-[12px] text-destructive">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> {error}
    </p>
  );
}
