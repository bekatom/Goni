import { Check } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Checkboxes for choosing agents, each with its avatar. */
export function AgentPicker({
  agents,
  selected,
  onChange,
  label,
}: {
  agents: Agent[];
  selected: string[];
  onChange: (ids: string[]) => void;
  label: string;
}) {
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  return (
    <fieldset>
      <div className="mb-1.5 flex items-center justify-between">
        <legend className="text-[13px] font-medium">{label}</legend>
        {agents.length > 1 && (
          <button
            type="button"
            onClick={() => onChange(selected.length === agents.length ? [] : agents.map((a) => a.id))}
            className="text-[12px] text-primary hover:underline"
          >
            {selected.length === agents.length ? "Clear" : "Select all"}
          </button>
        )}
      </div>
      {agents.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">
          No agents yet. You can invite them after creating some.
        </p>
      ) : (
        <ul className="max-h-48 space-y-0.5 overflow-y-auto rounded-lg border border-border p-1">
          {agents.map((agent) => {
            const checked = selected.includes(agent.id);
            return (
              <li key={agent.id}>
                <label
                  className={cn(
                    "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-hover has-focus-visible:ring-2 has-focus-visible:ring-ring",
                    checked && "bg-primary-soft",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(agent.id)}
                    className="sr-only"
                  />
                  <AgentAvatar agent={agent} size="sm" />
                  <span className="flex-1 truncate font-medium">@{agent.name}</span>
                  <span
                    aria-hidden
                    className={cn(
                      "flex size-4 items-center justify-center rounded border border-input [&_svg]:size-3",
                      checked && "border-primary bg-primary text-primary-foreground",
                    )}
                  >
                    {checked && <Check />}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </fieldset>
  );
}
