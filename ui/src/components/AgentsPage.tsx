import { Bot, Pencil, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { commands } from "@/bindings";
import { EmptyState, Page } from "@/components/Page";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import type { Agent } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

export function AgentsPage() {
  const agents = useWorkspace((s) => s.agents);
  const accounts = useWorkspace((s) => s.accounts);
  const setView = useApp((s) => s.setView);
  const [editing, setEditing] = useState<Agent | "new" | null>(null);
  const [deleting, setDeleting] = useState<Agent | null>(null);

  const add = (
    <Button size="sm" onClick={() => setEditing("new")} disabled={accounts.length === 0}>
      <Plus /> New agent
    </Button>
  );

  return (
    <Page title="Agents" actions={agents.length > 0 ? add : undefined}>
      {agents.length === 0 ? (
        <EmptyState icon={<Bot />} title="No agents yet">
          <p>An agent is a Claude teammate you @mention in rooms. Each one runs on one of your accounts.</p>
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
              onEdit={() => setEditing(agent)}
              onDelete={() => setDeleting(agent)}
            />
          ))}
        </ul>
      )}
      <AgentDialog agent={editing} onClose={() => setEditing(null)} />
      {deleting && <DeleteAgentDialog agent={deleting} onClose={() => setDeleting(null)} />}
    </Page>
  );
}

function AgentRow({ agent, onEdit, onDelete }: { agent: Agent; onEdit: () => void; onDelete: () => void }) {
  const account = useWorkspace((s) => s.accounts.find((a) => a.id === agent.accountId));
  const working = useApp((s) => s.activeRuns.filter((r) => r.agentId === agent.id).length);
  return (
    <li className="flex items-center gap-3 rounded-xl border border-border p-3.5">
      <div className="flex size-9 items-center justify-center rounded-lg bg-muted">
        <Bot className="size-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h3 className="text-[14px] font-medium">@{agent.name}</h3>
          <StatusDot
            tone={working ? "busy" : "idle"}
            label={working ? `Working in ${working} room(s)` : "Idle"}
          />
        </div>
        <p className="truncate text-[12px] text-muted-foreground">
          {account?.label ?? "Missing account"} · {agent.workingDir}
          {agent.instructions && ` · ${agent.instructions}`}
        </p>
      </div>
      <Button variant="ghost" size="icon" onClick={onEdit} title="Edit agent">
        <Pencil />
        <span className="sr-only">Edit @{agent.name}</span>
      </Button>
      <Button variant="ghost" size="icon" onClick={onDelete} title="Delete agent">
        <Trash2 />
        <span className="sr-only">Delete @{agent.name}</span>
      </Button>
    </li>
  );
}

function AgentDialog({ agent, onClose }: { agent: Agent | "new" | null; onClose: () => void }) {
  const accounts = useWorkspace((s) => s.accounts);
  const agents = useWorkspace((s) => s.agents);
  const saveAgent = useWorkspace((s) => s.saveAgent);
  const editing = agent && agent !== "new" ? agent : null;
  const [name, setName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [workingDir, setWorkingDir] = useState("");
  const [instructions, setInstructions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!agent) return;
    setError(null);
    if (editing) {
      setName(editing.name);
      setAccountId(editing.accountId);
      setWorkingDir(editing.workingDir);
      setInstructions(editing.instructions);
    } else {
      setName(agents.some((a) => a.name === "claude") ? "" : "claude");
      setAccountId(accounts[0]?.id ?? "");
      setInstructions("");
      commands.defaultWorkingDir().then(setWorkingDir, () => setWorkingDir("~/Goni"));
    }
  }, [agent, editing, accounts, agents]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      await saveAgent(editing?.id ?? null, { name, accountId, instructions, workingDir });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={agent !== null}
      onOpenChange={(open) => !open && onClose()}
      title={editing ? `Edit @${editing.name}` : "New agent"}
      description={editing ? undefined : "Mention it in any room as @name to give it work."}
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
          <Select id="agent-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label}
              </option>
            ))}
          </Select>
        </div>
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
