import { Coins } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { commands } from "@/bindings";
import { formatAhead, formatDuration, formatTokens, formatUsd, formatUsdFine } from "@/lib/format";
import type { AccountLimit, RunUsage, UsageTotals } from "@/lib/types";
import { cn } from "@/lib/utils";
import { whenText } from "@/lib/where";
import { useUsage } from "@/state/usage";
import { useWorkspace } from "@/state/workspace";

/** Explains the cost figures wherever they appear. */
export const COST_NOTE =
  "What the same tokens would cost on Anthropic's API. Your subscription doesn't charge per reply; Claude reports this, ChatGPT doesn't.";

/** Explains the estimated charge (Gemini, billed per token). */
export const CHARGE_NOTE =
  "Estimated from Google's prices for the tokens Gemini reported, at the price for prompts up to 200k tokens. Your Google Cloud bill has the exact amount.";

/** A window's name: "5-hour", "7-day", "7-day Opus", … */
export function windowLabel(window: string): string {
  const known: Record<string, string> = {
    five_hour: "5-hour",
    seven_day: "7-day",
    seven_day_opus: "7-day Opus",
    seven_day_sonnet: "7-day Sonnet",
    seven_day_overage_included: "7-day with extra usage",
    overage: "Extra usage",
  };
  const match = /^(\d+)_(day|hour|minute)$/.exec(window);
  return known[window] ?? (match ? `${match[1]}-${match[2]}` : window.replaceAll("_", " "));
}

/** Windows in a steady order: shortest first. */
const WINDOW_ORDER = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];

/** One bar per usage-limit window of an account: % used, when it resets, and how old the figures are. */
export function LimitBars({ accountId }: { accountId: string }) {
  const limits = useUsage((s) => s.limits[accountId]);
  if (!limits?.length) return null;
  const sorted = [...limits].sort((a, b) => {
    const i = (l: AccountLimit) => {
      const n = WINDOW_ORDER.indexOf(l.window.window);
      return n === -1 ? WINDOW_ORDER.length : n;
    };
    return i(a) - i(b) || a.window.window.localeCompare(b.window.window);
  });
  const seen = Math.max(...limits.map((l) => l.seenAt));
  const plan = limits.find((l) => l.plan)?.plan;
  const now = Date.now();
  return (
    <div className="mt-1.5 space-y-1">
      {sorted.map((limit) => {
        const { window, status, usedPercent, resetsAt } = limit.window;
        // A window that has started again since Goni last heard about it is back to 0.
        const over = resetsAt !== null && resetsAt <= now;
        const percent = over ? 0 : usedPercent;
        const atLimit = !over && (status === "rejected" || (percent ?? 0) >= 100);
        const label = windowLabel(window);
        const text =
          percent === null ? (atLimit ? "at its limit" : "no figure yet") : `${Math.round(percent)}% used`;
        return (
          <div key={window} className="text-[12px]">
            <div className="flex items-baseline gap-2">
              <span className="shrink-0 text-muted-foreground">{label}</span>
              <span className="ml-auto truncate text-muted-foreground tabular-nums">
                {text}
                {resetsAt !== null && !over && ` · resets ${formatAhead(resetsAt, now)}`}
              </span>
            </div>
            <meter
              className="sr-only"
              aria-label={`${label} limit`}
              aria-valuetext={text}
              min={0}
              max={100}
              value={percent ?? 0}
            />
            <div aria-hidden className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className={cn(
                  "h-full rounded-full",
                  atLimit ? "bg-destructive" : (percent ?? 0) >= 80 ? "bg-amber-500" : "bg-primary",
                )}
                style={{ width: `${Math.min(100, percent ?? (atLimit ? 100 : 0))}%` }}
              />
            </div>
          </div>
        );
      })}
      <p className="text-[11px] text-muted-foreground">
        {plan ? `${plan[0]?.toUpperCase()}${plan.slice(1)} plan · ` : ""}As of {whenText(seen, now)}
      </p>
    </div>
  );
}

function TotalsLine({ totals }: { totals: UsageTotals }) {
  const parts = [
    totals.replies === 1 ? "1 reply" : `${totals.replies} replies`,
    `${formatTokens(totals.tokens.total)} tokens`,
    `${formatDuration(totals.durationMs)} running`,
  ];
  return (
    <span>
      {parts.join(" · ")}
      {totals.costUsd !== null && (
        <span title={COST_NOTE}> · {formatUsd(totals.costUsd)} API-equivalent</span>
      )}
      {totals.chargeUsd !== null && (
        <span title={CHARGE_NOTE}> · {formatUsdFine(totals.chargeUsd)} est. charge</span>
      )}
    </span>
  );
}

function TotalsTable({
  label,
  rows,
  nameOf,
}: {
  label: string;
  rows: UsageTotals[];
  nameOf: (key: string) => string;
}) {
  if (rows.length === 0) return null;
  // Only Gemini replies have a charge: the column shows once one does.
  const charges = rows.some((row) => row.chargeUsd !== null);
  return (
    <table aria-label={label} className="w-full table-fixed text-[12px] tabular-nums">
      <colgroup>
        <col />
        <col className="w-16" />
        <col className="w-20" />
        <col className="w-28" />
        <col className="w-28" />
        {charges && <col className="w-24" />}
      </colgroup>
      <thead>
        <tr className="text-left text-[11px] text-muted-foreground">
          <th className="py-1 pr-2 font-medium">{label}</th>
          <th className="px-2 py-1 text-right font-medium">Replies</th>
          <th className="px-2 py-1 text-right font-medium">Tokens</th>
          <th className="px-2 py-1 text-right font-medium">Running</th>
          <th className="py-1 pl-2 text-right font-medium" title={COST_NOTE}>
            API-equivalent
          </th>
          {charges && (
            <th className="py-1 pl-2 text-right font-medium" title={CHARGE_NOTE}>
              Est. charge
            </th>
          )}
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {rows.map((row) => (
          <tr key={row.key}>
            <td className="truncate py-1 pr-2">{nameOf(row.key)}</td>
            <td className="px-2 py-1 text-right">{row.replies}</td>
            <td
              className="px-2 py-1 text-right"
              title={`${row.tokens.input} input, ${row.tokens.output} output, ${row.tokens.cachedRead} cache reads, ${row.tokens.cachedWrite} cache writes${row.tokens.reasoning ? `, ${row.tokens.reasoning} reasoning` : ""}`}
            >
              {row.repliesWithTokens ? formatTokens(row.tokens.total) : "—"}
            </td>
            <td className="px-2 py-1 text-right">{formatDuration(row.durationMs)}</td>
            <td className="py-1 pl-2 text-right">{row.costUsd === null ? "—" : formatUsd(row.costUsd)}</td>
            {charges && (
              <td className="py-1 pl-2 text-right">
                {row.chargeUsd === null ? "—" : formatUsdFine(row.chargeUsd)}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Usage today or over the last 7 days: in all, by agent and by account. */
export function UsagePanel() {
  const range = useUsage((s) => s.range);
  const summary = useUsage((s) => s.summary);
  const agents = useWorkspace((s) => s.agents);
  const accounts = useWorkspace((s) => s.accounts);
  useEffect(() => {
    void useUsage.getState().loadSummary();
  }, []);

  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <div className="mb-1 flex items-center gap-2 text-[12px]">
        <fieldset aria-label="Period" className="flex rounded-md bg-muted p-0.5">
          {(["today", "week"] as const).map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={range === r}
              onClick={() => useUsage.getState().setRange(r)}
              className={cn(
                "rounded px-2 py-0.5 text-[12px]",
                range === r
                  ? "bg-background font-medium shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {r === "today" ? "Today" : "Last 7 days"}
            </button>
          ))}
        </fieldset>
        {summary && summary.total.replies > 0 && (
          <span className="truncate text-muted-foreground">
            <TotalsLine totals={summary.total} />
          </span>
        )}
      </div>
      {!summary ? (
        <p className="py-2 text-[13px] text-muted-foreground">Loading…</p>
      ) : summary.total.replies === 0 ? (
        <p className="py-2 text-[13px] text-muted-foreground">
          {range === "today" ? "No replies yet today." : "No replies in the last 7 days."} Usage is counted
          from replies agents finish from now on.
        </p>
      ) : (
        <div className="space-y-2">
          <TotalsTable
            label="Agent"
            rows={summary.byAgent}
            nameOf={(id) => {
              const agent = agents.find((a) => a.id === id);
              return agent ? `@${agent.name}` : "Deleted agent";
            }}
          />
          <TotalsTable
            label="Account"
            rows={summary.byAccount}
            nameOf={(id) => accounts.find((a) => a.id === id)?.label ?? "Removed account"}
          />
        </div>
      )}
    </div>
  );
}

/** A finished reply's usage, on request: tokens, running time and cost. */
export function ReplyUsageButton({ messageId }: { messageId: string }) {
  const [open, setOpen] = useState(false);
  const [usage, setUsage] = useState<RunUsage | null | undefined>(undefined);
  const id = useId();

  async function show() {
    setOpen(true);
    if (usage !== undefined) return;
    try {
      setUsage(await commands.getRunUsage(messageId));
    } catch {
      setUsage(null);
    }
  }

  return (
    <span className="relative flex">
      <button
        type="button"
        aria-label="Usage"
        title={open ? undefined : "Usage"}
        aria-expanded={open}
        aria-controls={id}
        onMouseEnter={() => void show()}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => void show()}
        onBlur={() => setOpen(false)}
        className="rounded p-1 text-muted-foreground hover:bg-hover hover:text-foreground"
      >
        <Coins className="size-3.5" aria-hidden />
      </button>
      {open && (
        <span
          id={id}
          role="note"
          className="absolute top-7 right-0 z-20 w-60 rounded-lg border border-border bg-background px-3 py-2 text-[12px] font-normal shadow-md"
        >
          {usage === undefined ? (
            "Loading…"
          ) : usage === null ? (
            "Goni has no usage for this reply: it was written before Goni counted usage."
          ) : (
            <span className="block space-y-0.5 tabular-nums">
              <span className="block">Running time: {formatDuration(usage.durationMs)}</span>
              {usage.tokens ? (
                <>
                  <span className="block">Tokens: {usage.tokens.total.toLocaleString()}</span>
                  <span className="block text-muted-foreground">
                    {usage.tokens.input.toLocaleString()} input · {usage.tokens.output.toLocaleString()}{" "}
                    output
                    {usage.tokens.cachedRead > 0 &&
                      ` · ${usage.tokens.cachedRead.toLocaleString()} cache reads`}
                    {usage.tokens.cachedWrite > 0 &&
                      ` · ${usage.tokens.cachedWrite.toLocaleString()} cache writes`}
                    {usage.tokens.reasoning > 0 && ` · ${usage.tokens.reasoning.toLocaleString()} reasoning`}
                  </span>
                </>
              ) : (
                <span className="block text-muted-foreground">The agent didn't report tokens.</span>
              )}
              {usage.costUsd !== null && (
                <span className="block" title={COST_NOTE}>
                  API-equivalent: {formatUsd(usage.costUsd)}
                </span>
              )}
              {usage.chargeUsd !== null && (
                <span className="block" title={CHARGE_NOTE}>
                  Estimated charge: {formatUsdFine(usage.chargeUsd)}
                </span>
              )}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
