import { Search, X } from "lucide-react";
import { type KeyboardEvent, useId, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { providerName, useWorkspace } from "@/state/workspace";

/** The agents in a room, each with Remove, and a search box that invites more. */
export function AgentPicker({
  agents,
  selected,
  onChange,
  label,
  defaultAgentId = null,
}: {
  agents: Agent[];
  selected: string[];
  onChange: (ids: string[]) => void;
  label: string;
  /** Marked "Default" in the list. */
  defaultAgentId?: string | null;
}) {
  const accounts = useWorkspace((s) => s.accounts);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const members = selected.flatMap((id) => agents.filter((a) => a.id === id));
  const term = query.trim().replace(/^@/, "").toLowerCase();
  const others = agents.filter((a) => !selected.includes(a.id) && a.name.toLowerCase().includes(term));
  const showList = open && others.length > 0;
  const accountOf = (agent: Agent) => {
    const account = accounts.find((a) => a.id === agent.accountId);
    return account ? `${account.label} (${providerName(account.provider)})` : "";
  };

  function invite(agent: Agent) {
    onChange([...selected, agent.id]);
    setQuery("");
    setActive(0);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (others.length ? (i + step + others.length) % others.length : 0));
    } else if (event.key === "Enter") {
      // Never submits the dialog from here.
      event.preventDefault();
      const agent = showList ? others[Math.min(active, others.length - 1)] : undefined;
      if (agent) invite(agent);
    } else if (event.key === "Escape" && showList) {
      // Closes the list, not the dialog.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <fieldset>
      <legend className="mb-1.5 flex w-full items-baseline justify-between text-[13px] font-medium">
        {label}
        {members.length > 0 && (
          <span className="text-[12px] font-normal text-muted-foreground">{members.length}</span>
        )}
      </legend>
      {members.length > 0 && (
        <ul aria-label={label} className="mb-2 max-h-48 space-y-0.5 overflow-y-auto">
          {members.map((agent) => (
            <li key={agent.id} className="flex items-center gap-2 rounded-md py-1 pr-1 text-[13px]">
              <AgentAvatar agent={agent} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate font-medium">@{agent.name}</span>
                  {agent.id === defaultAgentId && (
                    <span className="rounded-full bg-primary-soft px-1.5 text-[11px] text-primary">
                      Default
                    </span>
                  )}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">{accountOf(agent)}</span>
              </span>
              <button
                type="button"
                onClick={() => onChange(selected.filter((id) => id !== agent.id))}
                title={`Remove @${agent.name}`}
                className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
              >
                <X />
                <span className="sr-only">Remove @{agent.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {agents.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">
          No agents yet. Create one on the Agents page first.
        </p>
      ) : members.length === agents.length ? (
        <p className="text-[12px] text-muted-foreground">Every agent is in this room.</p>
      ) : (
        <div className="rounded-lg border border-border focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30">
          <div className="flex items-center gap-2 px-2.5">
            <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <input
              role="combobox"
              aria-label="Invite an agent"
              aria-expanded={showList}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={showList ? `${listId}-${others[active]?.id}` : undefined}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setOpen(true);
                setActive(0);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => setOpen(false)}
              onKeyDown={onKeyDown}
              placeholder={members.length ? "Invite another agent…" : "Invite an agent…"}
              autoComplete="off"
              spellCheck={false}
              className="h-8 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/70"
            />
          </div>
          {showList && (
            <div
              id={listId}
              role="listbox"
              aria-label="Agents to invite"
              className="max-h-44 overflow-y-auto border-t border-border p-1"
            >
              {others.map((agent, index) => (
                <div
                  key={agent.id}
                  id={`${listId}-${agent.id}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === active}
                  aria-label={[`@${agent.name}`, accountOf(agent)].filter(Boolean).join(", ")}
                  // Before blur, so the click lands.
                  onMouseDown={(e) => {
                    e.preventDefault();
                    invite(agent);
                  }}
                  onMouseMove={() => setActive(index)}
                  className={cn(
                    "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-[13px]",
                    index === active && "bg-hover",
                  )}
                >
                  <AgentAvatar agent={agent} size="xs" />
                  <span className="truncate font-medium">@{agent.name}</span>
                  <span className="ml-auto truncate text-[11px] text-muted-foreground">
                    {accountOf(agent)}
                  </span>
                </div>
              ))}
            </div>
          )}
          {open && term && others.length === 0 && (
            <p className="border-t border-border px-2.5 py-2 text-[12px] text-muted-foreground">
              No agent outside this room matches “{query.trim()}”.
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}
