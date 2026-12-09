import { Bot, Copy, MessageCircle, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { commands } from "@/bindings";
import { AgentStatusDot } from "@/components/AgentStatusDot";
import { EmptyState, Page } from "@/components/Page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import type { Agent } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { providerName, useWorkspace } from "@/state/workspace";

/** What the agent dialog is doing: a blank agent, an edit, or a copy on another account. */
type DialogTarget = { mode: "new" } | { mode: "edit"; agent: Agent } | { mode: "duplicate"; agent: Agent };

/** `name-2`, `name-3`, … : the first that no agent uses, kept within 32 characters. */
export function copyName(name: string, taken: string[]): string {
  const base = name.replace(/-\d+$/, "");
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = base.slice(0, 32 - suffix.length) + suffix;
    if (!taken.includes(candidate)) return candidate;
  }
}

export function AgentsPage() {
  const agents = useWorkspace((s) => s.agents);
  const accounts = useWorkspace((s) => s.accounts);
  const setView = useApp((s) => s.setView);
  const [target, setTarget] = useState<DialogTarget | null>(null);
  const [deleting, setDeleting] = useState<Agent | null>(null);
  const request = useApp((s) => s.agentsRequest);
  const requestAgents = useApp((s) => s.requestAgents);

  // Opens what the palette or sidebar asked for, once.
  useEffect(() => {
    if (!request) return;
    if (request.kind === "new") {
      if (accounts.length > 0) setTarget({ mode: "new" });
    } else {
      const agent = agents.find((a) => a.id === request.agentId);
      if (agent) setTarget({ mode: "edit", agent });
    }
    requestAgents(null);
  }, [request, agents, accounts.length, requestAgents]);

  const add = (
    <Button size="sm" onClick={() => setTarget({ mode: "new" })} disabled={accounts.length === 0}>
      <Plus /> New agent
    </Button>
  );

  return (
    <Page title="Agents" actions={agents.length > 0 ? add : undefined}>
      {agents.length === 0 ? (
        <EmptyState icon={<Bot />} title="No agents yet">
          <p>
            An agent is a Claude or ChatGPT teammate you @mention in rooms. Each one runs on one of your
            accounts, with the model you pick.
          </p>
          {accounts.length === 0 ? (
            <Button className="mt-4" onClick={() => setView("accounts")}>
              Add an account first
            </Button>
          ) : (
            <div className="mt-4">{add}</div>
          )}
        </EmptyState>
      ) : (
        <ul className="mx-auto max-w-2xl space-y-2 px-5 py-6">
          {agents.map((agent) => (
            <AgentRow
              key={agent.id}
              agent={agent}
              onEdit={() => setTarget({ mode: "edit", agent })}
              onDuplicate={() => setTarget({ mode: "duplicate", agent })}
              onDelete={() => setDeleting(agent)}
            />
          ))}
        </ul>
      )}
      <AgentDialog target={target} onClose={() => setTarget(null)} />
      {deleting && <DeleteAgentDialog agent={deleting} onClose={() => setDeleting(null)} />}
    </Page>
  );
}

function AgentRow({
  agent,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  agent: Agent;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const account = useWorkspace((s) => s.accounts.find((a) => a.id === agent.accountId));
  const otherAccounts = useWorkspace((s) => s.accounts.length > 1);
  return (
    <li className="flex items-center gap-3 rounded-xl border border-border p-3.5">
      <div className="flex size-9 items-center justify-center rounded-lg bg-muted">
        <Bot className="size-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h3 className="text-[14px] font-medium">@{agent.name}</h3>
          <AgentStatusDot agentId={agent.id} />
        </div>
        <p className="truncate text-[12px] text-muted-foreground">
          {account ? `${account.label} (${providerName(account.provider)})` : "Missing account"} ·{" "}
          {agent.model ?? "default model"} · {agent.workingDir}
          {agent.instructions && ` · ${agent.instructions}`}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon"
        onClick={() => void useApp.getState().openDm(agent.id)}
        title="Message privately"
      >
        <MessageCircle />
        <span className="sr-only">Message @{agent.name}</span>
      </Button>
      <Button variant="ghost" size="icon" onClick={onEdit} title="Edit agent">
        <Pencil />
        <span className="sr-only">Edit @{agent.name}</span>
      </Button>
      <Button
        variant="ghost"
        size="icon"
        onClick={onDuplicate}
        disabled={!otherAccounts}
        title={otherAccounts ? "Duplicate on another account" : "Add another account to duplicate this agent"}
      >
        <Copy />
        <span className="sr-only">Duplicate @{agent.name} on another account</span>
      </Button>
      <Button variant="ghost" size="icon" onClick={onDelete} title="Delete agent">
        <Trash2 />
        <span className="sr-only">Delete @{agent.name}</span>
      </Button>
    </li>
  );
}

function AgentDialog({ target, onClose }: { target: DialogTarget | null; onClose: () => void }) {
  const accounts = useWorkspace((s) => s.accounts);
  const agents = useWorkspace((s) => s.agents);
  const saveAgent = useWorkspace((s) => s.saveAgent);
  const editing = target?.mode === "edit" ? target.agent : null;
  const source = target?.mode === "duplicate" ? target.agent : null;
  const [name, setName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [workingDir, setWorkingDir] = useState("");
  const [instructions, setInstructions] = useState("");
  const [model, setModel] = useState("");
  const [fallbackAccountId, setFallbackAccountId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    setError(null);
    setFallbackAccountId(editing?.fallbackAccountId ?? "");
    if (source) {
      const sourceAccount = accounts.find((a) => a.id === source.accountId);
      const other = accounts.find((a) => a.id !== source.accountId);
      setName(
        copyName(
          source.name,
          agents.map((a) => a.name),
        ),
      );
      setAccountId(other?.id ?? source.accountId);
      setWorkingDir(source.workingDir);
      setInstructions(source.instructions);
      // The model carries over only to an account of the same provider.
      setModel(other && other.provider === sourceAccount?.provider ? (source.model ?? "") : "");
    } else if (editing) {
      setName(editing.name);
      setAccountId(editing.accountId);
      setWorkingDir(editing.workingDir);
      setInstructions(editing.instructions);
      setModel(editing.model ?? "");
    } else {
      const first = accounts[0];
      const suggested = first?.provider === "codex" ? "gpt" : "claude";
      setName(agents.some((a) => a.name === suggested) ? "" : suggested);
      setAccountId(first?.id ?? "");
      setInstructions("");
      setModel("");
      commands.defaultWorkingDir().then(setWorkingDir, () => setWorkingDir("~/Goni"));
    }
  }, [target, editing, source, accounts, agents]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const provider = accounts.find((a) => a.id === accountId)?.provider;
      const fallback = accounts.find(
        (a) => a.id === fallbackAccountId && a.id !== accountId && a.provider === provider,
      );
      await saveAgent(editing?.id ?? null, {
        name,
        accountId,
        instructions,
        workingDir,
        model,
        fallbackAccountId: fallback?.id ?? "",
      });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => !open && onClose()}
      title={editing ? `Edit @${editing.name}` : source ? `Duplicate @${source.name}` : "New agent"}
      description={
        editing
          ? undefined
          : source
            ? "Same instructions and folder, on another account. Give the copy its own name."
            : "Mention it in any room as @name to give it work."
      }
    >
      <form onSubmit={submit} className="space-y-3.5">
        <div>
          <Label htmlFor="agent-name">Name</Label>
          <div className="flex items-center gap-1">
            <span className="text-[13px] text-muted-foreground">@</span>
            <Input
              id="agent-name"
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase())}
              placeholder="e.g. claude, reviewer"
              maxLength={32}
              autoFocus
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
        <div>
          <Label htmlFor="agent-account">Account</Label>
          <Select
            id="agent-account"
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value);
              // Models differ between accounts (and providers); start from the default.
              setModel("");
            }}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label} ({providerName(account.provider)})
              </option>
            ))}
          </Select>
        </div>
        {accountId && <ModelField accountId={accountId} value={model} onChange={setModel} />}
        <FallbackField accountId={accountId} value={fallbackAccountId} onChange={setFallbackAccountId} />
        <div>
          <Label htmlFor="agent-dir">Working folder</Label>
          <Input
            id="agent-dir"
            value={workingDir}
            onChange={(e) => setWorkingDir(e.target.value)}
            placeholder="~/Goni"
            spellCheck={false}
          />
          <p className="mt-1 text-[12px] text-muted-foreground">
            The agent reads and edits files here, asking you first. Created if missing.
          </p>
        </div>
        <div>
          <Label htmlFor="agent-instructions">Instructions (optional)</Label>
          <Textarea
            id="agent-instructions"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="e.g. You review code. Be direct and point to exact lines."
            maxLength={8000}
          />
        </div>
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving || !name.trim() || !accountId || !workingDir.trim()}>
            {editing ? "Save" : "Create agent"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Another account of the same provider to answer with while the agent's own is at its usage limit. */
function FallbackField({
  accountId,
  value,
  onChange,
}: {
  accountId: string;
  value: string;
  onChange: (accountId: string) => void;
}) {
  const accounts = useWorkspace((s) => s.accounts);
  const provider = accounts.find((a) => a.id === accountId)?.provider;
  const others = accounts.filter((a) => a.id !== accountId && a.provider === provider);
  if (others.length === 0) return null;
  return (
    <div>
      <Label htmlFor="agent-fallback">When this account hits its usage limit</Label>
      <Select
        id="agent-fallback"
        value={others.some((a) => a.id === value) ? value : ""}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Wait until the limit ends</option>
        {others.map((account) => (
          <option key={account.id} value={account.id}>
            Switch to {account.label}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** The models the account offers, from its adapter, plus "Account default". */
function ModelField({
  accountId,
  value,
  onChange,
}: {
  accountId: string;
  value: string;
  onChange: (model: string) => void;
}) {
  const models = useWorkspace((s) => s.models[accountId]);
  const loadModels = useWorkspace((s) => s.loadModels);

  useEffect(() => {
    void loadModels(accountId);
  }, [accountId, loadModels]);

  const list = models?.list ?? [];
  // The account's own "default" entry is what a blank model already means.
  const choices = list.filter((m) => m.id !== "default");
  const defaultInfo = list.find((m) => m.id === "default");
  const unlisted = value && !choices.some((m) => m.id === value);
  const loading = !models || models.loading;

  return (
    <div>
      <div className="flex items-center justify-between">
        <Label htmlFor="agent-model">Model</Label>
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          title="Reload models"
          disabled={loading}
          onClick={() => void loadModels(accountId, true)}
        >
          <RefreshCw className={loading ? "animate-spin" : undefined} />
          <span className="sr-only">Reload models</span>
        </Button>
      </div>
      {models?.error && choices.length === 0 ? (
        <>
          <Input
            id="agent-model"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="Account default"
            spellCheck={false}
            autoComplete="off"
          />
          <p className="mt-1 text-[12px] text-destructive">{models.error} You can still type a model id.</p>
        </>
      ) : (
        <>
          <Select
            id="agent-model"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            disabled={loading}
          >
            <option value="">
              {loading
                ? "Loading models…"
                : `Account default${defaultInfo?.description ? ` (${defaultInfo.description})` : ""}`}
            </option>
            {choices.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.description ? ` — ${m.description}` : ""}
              </option>
            ))}
            {unlisted && <option value={value}>{value} (not offered now)</option>}
          </Select>
          <p className="mt-1 text-[12px] text-muted-foreground">
            The models this account's plan offers. Changing it restarts the agent on its next reply.
          </p>
        </>
      )}
    </div>
  );
}

function DeleteAgentDialog({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const deleteAgent = useWorkspace((s) => s.deleteAgent);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Delete @${agent.name}?`}
      description="Its replies stay in their rooms. Any reply it is writing now stops."
    >
      {error && (
        <p role="alert" className="mb-3 text-[13px] text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          onClick={() => deleteAgent(agent.id).then(onClose, (e: unknown) => setError(errorMessage(e)))}
        >
          Delete agent
        </Button>
      </div>
    </Dialog>
  );
}
