import { Bot, Copy, MessageCircle, Pencil, Plus, RefreshCw, Star, Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { commands } from "@/bindings";
import { AgentAvatar, AVATAR_COLORS, AVATAR_EMOJI, AVATAR_EMOJI_GROUPS } from "@/components/AgentAvatar";
import { AgentStatusDot } from "@/components/AgentStatusDot";
import { InstructionsField } from "@/components/InstructionsField";
import { LayoutToggle, SearchField, useLayout } from "@/components/LayoutToggle";
import { EmptyState, Page } from "@/components/Page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
import { effortName } from "@/lib/effort";
import type { Account, Agent, AgentTools, AppLevel } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useConnectors, useOfferedApps } from "@/state/connectors";
import { useFavorites } from "@/state/favorites";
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

/** Agents whose name, account, model, folder or instructions contain every word of the query. */
export function filterAgents(agents: Agent[], accounts: Account[], query: string): Agent[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return agents;
  return agents.filter((agent) => {
    const account = accounts.find((a) => a.id === agent.accountId);
    const text = [
      agent.name,
      `@${agent.name}`,
      account?.label,
      account && providerName(account.provider),
      agent.model,
      agent.workingDir,
      agent.instructions,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export function AgentsPage() {
  const agents = useWorkspace((s) => s.agents);
  const accounts = useWorkspace((s) => s.accounts);
  const setView = useApp((s) => s.setView);
  const [target, setTarget] = useState<DialogTarget | null>(null);
  const [deleting, setDeleting] = useState<Agent | null>(null);
  const [query, setQuery] = useState("");
  const [layout, setLayout] = useLayout("goni.agentsLayout");
  const shown = filterAgents(agents, accounts, query);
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
        <div className={cn("mx-auto px-5 py-5", layout === "cards" ? "max-w-5xl" : "max-w-2xl")}>
          <div className="mb-4 flex items-center gap-2">
            <SearchField value={query} onChange={setQuery} label="Search agents" />
            <LayoutToggle layout={layout} onChange={setLayout} />
          </div>
          {shown.length === 0 ? (
            <p className="py-10 text-center text-[13px] text-muted-foreground">
              No agents match “{query.trim()}”.
            </p>
          ) : (
            <ul
              aria-label="Agent list"
              className={
                layout === "cards"
                  ? "grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3"
                  : "space-y-2"
              }
            >
              {shown.map((agent) => {
                const Item = layout === "cards" ? AgentCard : AgentRow;
                return (
                  <Item
                    key={agent.id}
                    agent={agent}
                    onEdit={() => setTarget({ mode: "edit", agent })}
                    onDuplicate={() => setTarget({ mode: "duplicate", agent })}
                    onDelete={() => setDeleting(agent)}
                  />
                );
              })}
            </ul>
          )}
        </div>
      )}
      <AgentDialog target={target} onClose={() => setTarget(null)} />
      {deleting && <DeleteAgentDialog agent={deleting} onClose={() => setDeleting(null)} />}
    </Page>
  );
}

type AgentItemProps = {
  agent: Agent;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
};

function accountText(account: Account | undefined): string {
  return account ? `${account.label} (${providerName(account.provider)})` : "Missing account";
}

function AgentActions({ agent, onEdit, onDuplicate, onDelete }: AgentItemProps) {
  const otherAccounts = useWorkspace((s) => s.accounts.length > 1);
  const starred = useFavorites((s) => s.agents.includes(agent.id));
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        onClick={() => useFavorites.getState().toggleAgent(agent.id)}
        aria-pressed={starred}
        title={starred ? "Remove from favorites" : "Add to favorites"}
      >
        <Star className={cn(starred && "fill-current text-amber-500")} />
        <span className="sr-only">
          {starred ? `Remove @${agent.name} from favorites` : `Add @${agent.name} to favorites`}
        </span>
      </Button>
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
    </>
  );
}

function AgentRow(props: AgentItemProps) {
  const { agent } = props;
  const account = useWorkspace((s) => s.accounts.find((a) => a.id === agent.accountId));
  return (
    <li className="flex items-center gap-3 rounded-xl border border-border p-3.5">
      <AgentAvatar agent={agent} size="lg" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h3 className="text-[14px] font-medium">@{agent.name}</h3>
          <AgentStatusDot agentId={agent.id} />
        </div>
        <p className="truncate text-[12px] text-muted-foreground">
          {accountText(account)} · {agent.model ?? "default model"} · {agent.workingDir}
          {agent.instructions && ` · ${agent.instructions}`}
        </p>
      </div>
      <AgentActions {...props} />
    </li>
  );
}

function AgentCard(props: AgentItemProps) {
  const { agent, onEdit } = props;
  const account = useWorkspace((s) => s.accounts.find((a) => a.id === agent.accountId));
  return (
    <li className="flex flex-col rounded-xl border border-border">
      <button
        type="button"
        onClick={onEdit}
        className="flex flex-1 flex-col items-start gap-3 rounded-t-xl p-4 text-left transition-colors duration-150 hover:bg-hover"
      >
        <div className="flex w-full items-center gap-3">
          <AgentAvatar agent={agent} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-[14px] font-medium">@{agent.name}</h3>
              <AgentStatusDot agentId={agent.id} />
            </div>
            <p className="truncate text-[12px] text-muted-foreground">{accountText(account)}</p>
          </div>
        </div>
        <dl className="grid w-full grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
          <dt className="text-muted-foreground">Model</dt>
          <dd className="truncate">{agent.model ?? "Default"}</dd>
          <dt className="text-muted-foreground">Effort</dt>
          <dd className="truncate">{agent.effort ? effortName(agent.effort) : "Default"}</dd>
          <dt className="text-muted-foreground">Folder</dt>
          <dd className="truncate">{agent.workingDir}</dd>
        </dl>
        {agent.instructions && (
          <p className="line-clamp-2 text-[12px] text-muted-foreground">{agent.instructions}</p>
        )}
      </button>
      <div className="flex justify-end gap-0.5 border-t border-border px-2 py-1.5">
        <AgentActions {...props} />
      </div>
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
  const [effort, setEffort] = useState("");
  const [fallbackAccountId, setFallbackAccountId] = useState("");
  const [avatar, setAvatar] = useState("");
  const [color, setColor] = useState("");
  const [tools, setTools] = useState<AgentTools>(ALL_TOOLS);
  const [threaded, setThreaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    setError(null);
    setFallbackAccountId(editing?.fallbackAccountId ?? "");
    const look = editing ?? source;
    setAvatar(look?.avatar ?? "");
    setColor(look?.color ?? "");
    setTools(look?.tools ?? ALL_TOOLS);
    setThreaded(look?.threaded ?? false);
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
      const sameProvider = other && other.provider === sourceAccount?.provider;
      setModel(sameProvider ? (source.model ?? "") : "");
      setEffort(sameProvider ? (source.effort ?? "") : "");
    } else if (editing) {
      setName(editing.name);
      setAccountId(editing.accountId);
      setWorkingDir(editing.workingDir);
      setInstructions(editing.instructions);
      setModel(editing.model ?? "");
      setEffort(editing.effort ?? "");
    } else {
      const first = accounts[0];
      const suggested =
        first?.provider === "codex"
          ? "gpt"
          : first?.provider === "gemini"
            ? "gemini"
            : first?.provider === "grok"
              ? "grok"
              : "claude";
      setName(agents.some((a) => a.name === suggested) ? "" : suggested);
      setAccountId(first?.id ?? "");
      setInstructions("");
      setModel("");
      setEffort("");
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
        effort,
        fallbackAccountId: fallback?.id ?? "",
        avatar,
        color,
        tools,
        threaded,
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
              // Models and effort levels differ between accounts (and providers); start from the default.
              setModel("");
              setEffort("");
            }}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label} ({providerName(account.provider)})
              </option>
            ))}
          </Select>
        </div>
        <AvatarField avatar={avatar} color={color} onAvatar={setAvatar} onColor={setColor} />
        {accountId && (
          <ModelField
            accountId={accountId}
            value={model}
            onChange={setModel}
            suggestFlash={!editing && accounts.find((a) => a.id === accountId)?.provider === "gemini"}
          />
        )}
        {accountId && <EffortField accountId={accountId} value={effort} onChange={setEffort} />}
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
        <label className="flex cursor-default items-start gap-2 rounded-lg border border-border px-2.5 py-2 has-checked:border-primary/40 has-checked:bg-primary/5">
          <input
            type="checkbox"
            checked={threaded}
            onChange={(e) => setThreaded(e.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <span className="min-w-0">
            <span className="block text-[13px] font-medium">Multi-threaded</span>
            <span className="block text-[12px] leading-4 text-muted-foreground">
              Direct messages become separate chats, each with its own history. Off: one conversation.
            </span>
          </span>
        </label>
        {editing && editing.threaded !== threaded && (
          <p className="text-[12px] text-muted-foreground">
            {threaded
              ? 'Your conversation so far is kept as one chat, "Earlier messages".'
              : "Nothing is deleted: each chat becomes a thread in the one conversation."}
          </p>
        )}
        <ToolsField tools={tools} onChange={setTools} />
        <AppsField tools={tools} onChange={setTools} />
        <InstructionsField
          id="agent-instructions"
          label="Instructions (optional)"
          value={instructions}
          onChange={setInstructions}
          placeholder="e.g. You review code. Be direct and point to exact lines."
        />
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
        {/* Stays in view while the form scrolls. */}
        <div className="sticky bottom-0 -mx-5 flex justify-end gap-2 border-t border-border bg-background px-5 pt-3 pb-0.5">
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

const ALL_TOOLS: AgentTools = {
  editFiles: true,
  runCommands: true,
  web: true,
  handoffs: true,
  memory: true,
  artifacts: true,
  apps: { gmail: "off", calendar: "off", obsidian: "off", slack: "off" },
};

const TOOL_SWITCHES: { key: Exclude<keyof AgentTools, "apps">; label: string; hint: string }[] = [
  { key: "editFiles", label: "Edit files", hint: "Create, change and delete files in its folder" },
  { key: "runCommands", label: "Run commands", hint: "Use the terminal" },
  { key: "web", label: "Web", hint: "Search and read web pages" },
  { key: "handoffs", label: "Hand-offs", hint: "Post in the room and start other agents" },
  { key: "memory", label: "Shared memory", hint: "Read and suggest memories" },
  { key: "artifacts", label: "Artifacts", hint: "Create and update documents, code, websites and diagrams" },
];

/** What the agent may use. Tools that are off are refused even if the agent tries them. */
function ToolsField({ tools, onChange }: { tools: AgentTools; onChange: (tools: AgentTools) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-medium">Tools</legend>
      <div className="grid grid-cols-2 gap-1.5">
        {TOOL_SWITCHES.map(({ key, label, hint }) => (
          <label
            key={key}
            className="flex cursor-default items-start gap-2 rounded-lg border border-border px-2.5 py-2 has-checked:border-primary/40 has-checked:bg-primary/5"
          >
            <input
              type="checkbox"
              checked={tools[key]}
              onChange={(e) => onChange({ ...tools, [key]: e.target.checked })}
              className="mt-0.5 accent-primary"
            />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium">{label}</span>
              <span className="block text-[11px] leading-4 text-muted-foreground">{hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Which connected apps the agent may use: all off until I choose. */
function AppsField({ tools, onChange }: { tools: AgentTools; onChange: (tools: AgentTools) => void }) {
  const connectors = useConnectors((s) => s.items);
  const apps = useOfferedApps();
  const open = apps.filter(({ app }) => tools.apps[app] !== "off");
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-medium">Connected apps</legend>
      <div className="divide-y divide-border rounded-lg border border-border">
        {apps.map(({ app, name }) => {
          const connected = connectors.some((c) => c.app === app && c.connected);
          return (
            <div key={app} className="flex items-center gap-2 px-2.5 py-1.5">
              <label htmlFor={`agent-app-${app}`} className="min-w-0 flex-1 text-[13px] font-medium">
                {name}
                {!connected && (
                  <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">Not connected</span>
                )}
              </label>
              <Select
                id={`agent-app-${app}`}
                className="w-52"
                value={tools.apps[app]}
                onChange={(e) =>
                  onChange({ ...tools, apps: { ...tools.apps, [app]: e.target.value as AppLevel } })
                }
              >
                <option value="off">Off</option>
                <option value="read">Read</option>
                {app !== "calendar" && <option value="write">Read and make changes</option>}
              </Select>
            </div>
          );
        })}
      </div>
      <p className="mt-1.5 text-[11px] leading-4 text-muted-foreground">
        Goni shows you every change, in full, and makes it only if you allow it.
      </p>
      {open.length > 0 && (tools.web || tools.runCommands) && (
        <p
          role="note"
          className="mt-1.5 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-[12px] leading-4 text-amber-800 dark:text-amber-300"
        >
          This agent can also{" "}
          {tools.web && tools.runCommands
            ? "use the web and the terminal"
            : tools.web
              ? "use the web"
              : "use the terminal"}
          . Text hidden in {open.length === 1 ? `something it reads in ${open[0]?.name}` : "an app it reads"}{" "}
          could trick it into sending your private data there. Turn{" "}
          {tools.web && tools.runCommands ? "Web and Run commands" : tools.web ? "Web" : "Run commands"} off
          unless it needs both.
        </p>
      )}
    </fieldset>
  );
}

/** One emoji on one of Goni's colours. */
function AvatarField({
  avatar,
  color,
  onAvatar,
  onColor,
}: {
  avatar: string;
  color: string;
  onAvatar: (avatar: string) => void;
  onColor: (color: string) => void;
}) {
  // Open the group of the chosen emoji; an emoji typed in by hand shows in the box below.
  const [group, setGroup] = useState(() =>
    Math.max(
      0,
      AVATAR_EMOJI_GROUPS.findIndex((g) => g.emoji.includes(avatar)),
    ),
  );
  const custom = avatar && !AVATAR_EMOJI.includes(avatar) ? avatar : "";
  const shown = AVATAR_EMOJI_GROUPS[group] ?? AVATAR_EMOJI_GROUPS[0];
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-medium">Avatar</legend>
      <div className="flex items-start gap-3">
        <AgentAvatar agent={{ avatar: avatar || null, color: color || null }} size="lg" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Emoji groups">
            {AVATAR_EMOJI_GROUPS.map((g, n) => (
              <button
                key={g.name}
                type="button"
                role="tab"
                aria-selected={n === group}
                onClick={() => setGroup(n)}
                className={cn(
                  "rounded-md px-2 py-0.5 text-[12px] text-muted-foreground transition-colors duration-150 hover:text-foreground",
                  n === group && "bg-hover font-medium text-foreground",
                )}
              >
                {g.name}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Emoji">
            {group === 0 && (
              <EmojiChoice label="Robot (default)" selected={!avatar} onClick={() => onAvatar("")}>
                <Bot className="size-3.5" />
              </EmojiChoice>
            )}
            {shown?.emoji.map((emoji) => (
              <EmojiChoice
                key={emoji}
                label={emoji}
                selected={avatar === emoji}
                onClick={() => onAvatar(emoji)}
              >
                {emoji}
              </EmojiChoice>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Input
              aria-label="Any emoji"
              value={custom}
              onChange={(e) => onAvatar(e.target.value.trim())}
              placeholder="Or type any emoji"
              maxLength={16}
              className={cn("h-7 w-36 text-[13px]", custom && "ring-1 ring-primary")}
              autoComplete="off"
              spellCheck={false}
            />
            <span className="text-[11px] text-muted-foreground" title="Opens the macOS emoji picker">
              ⌃⌘Space for all emoji
            </span>
          </div>
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Colour">
            <ColorChoice name="Default" value="" selected={!color} onClick={() => onColor("")} />
            {Object.entries(AVATAR_COLORS).map(([name, value]) => (
              <ColorChoice
                key={name}
                name={name}
                value={value}
                selected={color === name}
                onClick={() => onColor(name)}
              />
            ))}
          </div>
        </div>
      </div>
    </fieldset>
  );
}

function EmojiChoice({
  label,
  selected,
  onClick,
  children,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <label
      title={label}
      className={cn(
        "flex size-7 cursor-default items-center justify-center rounded-md text-[15px] hover:bg-hover has-focus-visible:ring-2 has-focus-visible:ring-ring",
        selected && "bg-primary/10 ring-1 ring-primary",
      )}
    >
      <input type="radio" name="agent-emoji" checked={selected} onChange={onClick} className="sr-only" />
      <span aria-hidden>{children}</span>
      <span className="sr-only">{label}</span>
    </label>
  );
}

function ColorChoice({
  name,
  value,
  selected,
  onClick,
}: {
  name: string;
  value: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <label
      title={name}
      className={cn(
        "size-[18px] cursor-default rounded-full border border-border has-focus-visible:ring-2 has-focus-visible:ring-ring",
        !value && "bg-muted",
        selected && "ring-2 ring-primary ring-offset-1 ring-offset-background",
      )}
      style={value ? { backgroundColor: value } : undefined}
    >
      <input type="radio" name="agent-color" checked={selected} onChange={onClick} className="sr-only" />
      <span className="sr-only">{name}</span>
    </label>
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
/** The first Flash model offered, the cheap choice for a Gemini agent. */
export function flashModel(ids: string[]): string | undefined {
  return ids.find((id) => /flash/i.test(id) && !/lite/i.test(id)) ?? ids.find((id) => /flash/i.test(id));
}

function ModelField({
  accountId,
  value,
  onChange,
  suggestFlash = false,
}: {
  accountId: string;
  value: string;
  onChange: (model: string) => void;
  /** A new Gemini agent: start on a Flash model rather than Gemini's own default. */
  suggestFlash?: boolean;
}) {
  const models = useWorkspace((s) => s.models[accountId]);
  const loadModels = useWorkspace((s) => s.loadModels);
  const gemini = useWorkspace((s) => s.accounts.find((a) => a.id === accountId)?.provider === "gemini");

  useEffect(() => {
    void loadModels(accountId);
  }, [accountId, loadModels]);

  const list = models?.list ?? [];
  // The account's own "default" entry is what a blank model already means.
  const choices = list.filter((m) => m.id !== "default");
  const flash = suggestFlash ? flashModel(choices.map((m) => m.id)) : undefined;
  // Once per account: choosing "Account default" afterwards sticks.
  const suggestedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!flash || suggestedFor.current === accountId) return;
    suggestedFor.current = accountId;
    if (!value) onChange(flash);
  }, [flash, accountId, value, onChange]);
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
            {gemini
              ? "Each reply is billed to your Google Cloud account: Flash costs much less than Pro. Changing it restarts the agent on its next reply."
              : "The models this account's plan offers. Changing it restarts the agent on its next reply."}
          </p>
        </>
      )}
    </div>
  );
}

/** How hard the agent thinks: the levels the account's adapter offers, plus "Account default". */
function EffortField({
  accountId,
  value,
  onChange,
}: {
  accountId: string;
  value: string;
  onChange: (effort: string) => void;
}) {
  const models = useWorkspace((s) => s.models[accountId]);
  const levels = models?.efforts ?? [];
  const loading = !models || models.loading;
  // The models load (and reload) the levels; this field only shows them.
  if (!loading && levels.length === 0 && !value) return null;
  const unlisted = value && !levels.some((l) => l.id === value);
  return (
    <div>
      <Label htmlFor="agent-effort">Effort</Label>
      <Select id="agent-effort" value={value} onChange={(e) => onChange(e.target.value)} disabled={loading}>
        <option value="">{loading ? "Loading…" : "Account default"}</option>
        {levels.map((l) => (
          <option key={l.id} value={l.id}>
            {effortName(l.id)}
          </option>
        ))}
        {unlisted && <option value={value}>{effortName(value)} (not offered now)</option>}
      </Select>
      <p className="mt-1 text-[12px] text-muted-foreground">
        How long the agent thinks before answering: higher is more thorough, slower, and uses more of your
        plan. A level the chosen model doesn't offer falls back to its default.
      </p>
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
