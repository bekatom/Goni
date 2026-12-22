import {
  Check,
  ChevronRight,
  CircleAlert,
  FileText,
  Globe,
  Loader2,
  Pencil,
  RotateCw,
  Search,
  ShieldQuestion,
  Square,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { commands } from "@/bindings";
import { Button } from "@/components/ui/button";
import { usageLimitText } from "@/lib/format";
import { renderMarkdown } from "@/lib/markdown";
import type { Message, PermissionRequest, ToolStep } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

export function openLink(url: string) {
  commands.openMessageLink(url).catch((e) => useApp.getState().setError(errorMessage(e)));
}

/** Message text, rendered as Markdown, with @mentions of known agents highlighted. */
export function MessageBody({ body, agentNames }: { body: string; agentNames: Set<string> }) {
  const content = useMemo(
    () => renderMarkdown(body, { mentions: agentNames, onLink: openLink }),
    [body, agentNames],
  );
  return <div className="text-[14px] leading-[1.45rem] break-words">{content}</div>;
}

const stepIcons: Record<string, ReactNode> = {
  read: <FileText />,
  edit: <Pencil />,
  delete: <X />,
  search: <Search />,
  execute: <Terminal />,
  fetch: <Globe />,
};

function StepIcon({ step }: { step: ToolStep }) {
  if (step.status === "inProgress" || step.status === "pending") return <Loader2 className="animate-spin" />;
  if (step.status === "failed") return <CircleAlert className="text-destructive" />;
  return stepIcons[step.kind] ?? <Wrench />;
}

/** Tool calls, collapsed to one line once the agent is done. */
export function Steps({ steps, streaming }: { steps: ToolStep[]; streaming: boolean }) {
  const [open, setOpen] = useState(false);
  if (steps.length === 0) return null;
  const expanded = open || streaming;
  const shown = expanded ? steps : [];
  return (
    <div className="my-1 text-[12px] text-muted-foreground">
      {!streaming && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-hover hover:text-foreground"
          aria-expanded={expanded}
        >
          <ChevronRight className={cn("size-3 transition-transform duration-150", expanded && "rotate-90")} />
          {steps.length} {steps.length === 1 ? "step" : "steps"}
        </button>
      )}
      {shown.length > 0 && (
        <ul className="mt-0.5 space-y-0.5 border-l border-border pl-2.5">
          {(streaming ? shown.slice(-6) : shown).map((step) => (
            <li key={step.id} className="flex items-center gap-1.5 [&_svg]:size-3 [&_svg]:shrink-0">
              <StepIcon step={step} />
              <span className="truncate font-mono">{step.title}</span>
            </li>
          ))}
          {streaming && shown.length > 6 && <li className="pl-4">and {shown.length - 6} earlier</li>}
        </ul>
      )}
    </div>
  );
}

/** Permission cards for a message, newest last. */
export function PermissionCards({ messageId }: { messageId: string }) {
  const requests = useApp(
    useShallow((s) => Object.values(s.permissions).filter((p) => p.messageId === messageId)),
  );
  if (requests.length === 0) return null;
  return (
    <div className="my-1.5 space-y-1.5">
      {requests.map((request) => (
        <PermissionCard key={request.id} request={request} />
      ))}
    </div>
  );
}

export function PermissionCard({ request }: { request: PermissionRequest }) {
  const answerPermission = useApp((s) => s.answerPermission);
  const [busy, setBusy] = useState(false);
  const answer = async (optionId: string | null) => {
    setBusy(true);
    await answerPermission(request.id, optionId);
  };
  // Allow options first, as the primary action.
  const options = [...request.options].sort(
    (a, b) => Number(b.kind.startsWith("allow")) - Number(a.kind.startsWith("allow")),
  );
  return (
    <section
      aria-label="Permission request"
      className="max-w-xl rounded-lg border border-primary/40 bg-primary-soft/50 p-2.5"
    >
      <div className="flex items-start gap-2 text-[13px]">
        <ShieldQuestion className="mt-0.5 size-4 shrink-0 text-primary" />
        <p className="min-w-0 flex-1 font-medium break-words">{request.title}</p>
      </div>
      {request.details.length > 0 && (
        // Plain text, whole and never cut or scrolled away: what I read above Allow is what happens.
        <dl className="selectable mt-2 ml-6 space-y-1.5 rounded-md border border-border bg-background p-2 text-[12px] leading-4.5">
          {request.details.map((detail) => (
            <div key={`${detail.label}\n${detail.value}`}>
              <dt className="text-[11px] text-muted-foreground">{detail.label}</dt>
              <dd className="break-words whitespace-pre-wrap">{detail.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5 pl-6">
        {options.map((option, i) => (
          <Button
            key={option.id}
            size="sm"
            variant={i === 0 && option.kind.startsWith("allow") ? "primary" : "secondary"}
            disabled={busy}
            onClick={() => void answer(option.id)}
          >
            {option.kind.startsWith("allow") && <Check />}
            {option.name}
          </Button>
        ))}
        {options.length === 0 && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void answer(null)}>
            Decline
          </Button>
        )}
      </div>
    </section>
  );
}

/** "Writing…", "Stopped" or the error under an agent message. */
export function MessageFooter({ message }: { message: Message }) {
  const stopMessage = useApp((s) => s.stopMessage);
  if (message.status === "streaming") {
    return (
      <div className="mt-1 flex items-center gap-2 text-[12px] text-muted-foreground">
        <span className="flex gap-0.5" aria-hidden>
          <span className="size-1 animate-bounce rounded-full bg-primary [animation-delay:-0.3s]" />
          <span className="size-1 animate-bounce rounded-full bg-primary [animation-delay:-0.15s]" />
          <span className="size-1 animate-bounce rounded-full bg-primary" />
        </span>
        {message.body ? "Writing…" : "Thinking…"}
        <button
          type="button"
          onClick={() => void stopMessage(message.id)}
          className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-hover hover:text-foreground"
        >
          <Square className="size-2.5 fill-current" /> Stop
        </button>
      </div>
    );
  }
  if (message.status === "cancelled") {
    return <p className="mt-0.5 text-[12px] text-muted-foreground">{message.error ?? "Stopped"}</p>;
  }
  if (message.status === "failed") return <ErrorCard message={message} />;
  if (message.error) {
    return (
      <p className="mt-1 flex items-start gap-1.5 text-[12px] text-muted-foreground">
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
        <span className="selectable">{message.error}</span>
      </p>
    );
  }
  return null;
}

const ERROR_TITLES = {
  signIn: "This agent's account is signed out",
  install: "This agent's adapter is not installed",
  usageLimit: "This agent's account hit its usage limit",
  retry: "The reply failed",
} as const;

/** A failed reply: what went wrong in plain words, the fix, and Try again. */
export function ErrorCard({ message, onDismiss }: { message: Message; onDismiss?: () => void }) {
  const action = message.errorAction ?? "retry";
  const agentId = message.author.kind === "agent" ? message.author.id : null;
  const agent = useWorkspace((s) => s.agents.find((a) => a.id === agentId));
  const status = useWorkspace((s) => (agent ? s.statuses[agent.accountId] : undefined));
  const hasSpare = useWorkspace((s) => {
    const own = s.accounts.find((a) => a.id === agent?.accountId);
    return s.accounts.some((a) => a.id !== own?.id && a.provider === own?.provider);
  });
  const busy = useApp((s) => s.activeRuns.some((r) => r.agentId === agentId && r.roomId === message.roomId));
  const { retryMessage, setView, requestAgents } = useApp.getState();
  const until = status?.state === "limited" ? usageLimitText(status.limitedUntil) : null;

  return (
    <section
      aria-label="Reply failed"
      className="mt-1.5 max-w-[620px] rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5"
    >
      <p className="flex items-center gap-1.5 text-[13px] font-medium text-destructive">
        <CircleAlert className="size-3.5 shrink-0" />
        {ERROR_TITLES[action]}
      </p>
      <p className="selectable mt-1 text-[12px] text-muted-foreground">
        {action === "usageLimit" && until ? `${until}. ` : ""}
        {message.error}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {(action === "signIn" || action === "install") && (
          <Button size="sm" onClick={() => setView("accounts")}>
            Open Accounts
          </Button>
        )}
        {action === "usageLimit" && agent && !agent.fallbackAccountId && hasSpare && (
          <Button size="sm" onClick={() => requestAgents({ kind: "edit", agentId: agent.id })}>
            Choose a fallback account
          </Button>
        )}
        {agentId && (
          <Button
            size="sm"
            variant={action === "retry" ? "primary" : "secondary"}
            disabled={busy}
            onClick={() => void retryMessage(message.id)}
          >
            <RotateCw /> Try again
          </Button>
        )}
        {onDismiss && (
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            Dismiss
          </Button>
        )}
      </div>
    </section>
  );
}
