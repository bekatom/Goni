import { ArrowUp, Bot, Square } from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AgentStatusDot } from "@/components/AgentStatusDot";
import { ProviderBadge } from "@/components/ProviderBadge";
import { Button } from "@/components/ui/button";
import type { Agent } from "@/lib/types";
import { cn, isMac } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useWorkspace } from "@/state/workspace";

const MAX_HEIGHT = 240;
const MAX_SUGGESTIONS = 6;

type Props = {
  roomId: string;
  roomName: string;
  /** Replies go to this thread. */
  threadId?: string | null;
  /** In a DM: the agent's name. Every message goes to it; no @mention needed. */
  dmAgentName?: string | null;
};

/** The @handle being typed just before the caret, if any. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const match = text.slice(0, caret).match(/(^|[\s(])@([a-z0-9_-]{0,32})$/i);
  if (!match) return null;
  const query = match[2] ?? "";
  return { start: caret - query.length - 1, query: query.toLowerCase() };
}

/** Enter sends, Shift+Enter adds a line, @ suggests agents. Drafts are kept per room while the app runs. */
export function Composer({ roomId, roomName, threadId = null, dmAgentName = null }: Props) {
  const sendMessage = useApp((s) => s.sendMessage);
  const stopRoom = useApp((s) => s.stopRoom);
  const working = useApp(
    (s) => s.activeRuns.filter((r) => r.roomId === roomId && (!threadId || r.threadId === threadId)).length,
  );
  const draftKey = threadId ?? roomId;
  const label = threadId
    ? "Reply in thread"
    : dmAgentName
      ? `Message @${dmAgentName}`
      : `Message #${roomName}`;
  const agents = useWorkspace((s) => s.agents);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [caret, setCaret] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const value = drafts[draftKey] ?? "";

  // A DM goes to its agent alone, so there is no one to @mention.
  const mention = dismissed || dmAgentName ? null : mentionAt(value, caret);
  const suggestions: Agent[] = mention
    ? agents.filter((a) => a.name.startsWith(mention.query)).slice(0, MAX_SUGGESTIONS)
    : [];
  const showSuggestions = mention !== null && (suggestions.length > 0 || agents.length === 0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus whenever the room or thread changes.
  useEffect(() => {
    ref.current?.focus();
  }, [draftKey]);

  // Grow with the text up to MAX_HEIGHT, then scroll.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure whenever the text changes.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [value]);

  function setValue(next: string, nextCaret?: number) {
    setDrafts((d) => ({ ...d, [draftKey]: next }));
    if (nextCaret !== undefined) {
      setCaret(nextCaret);
      requestAnimationFrame(() => ref.current?.setSelectionRange(nextCaret, nextCaret));
    }
  }

  function insertMention(agent: Agent) {
    if (!mention) return;
    const before = value.slice(0, mention.start);
    const after = value.slice(caret).replace(/^[a-z0-9_-]*/i, "");
    const inserted = `@${agent.name} `;
    setValue(before + inserted + after.replace(/^ /, ""), before.length + inserted.length);
    setHighlight(0);
  }

  async function send() {
    if (!value.trim() || sending) return;
    setSending(true);
    const ok = await sendMessage(roomId, value, threadId);
    setSending(false);
    if (ok) setValue("", 0);
    ref.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (showSuggestions && suggestions.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setHighlight((h) => (h + step + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const agent = suggestions[Math.min(highlight, suggestions.length - 1)];
        if (agent) insertMention(agent);
        return;
      }
    }
    if (showSuggestions && event.key === "Escape") {
      event.preventDefault();
      setDismissed(true);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <div className="relative shrink-0 px-5 pb-5">
      {showSuggestions && (
        <div
          role="listbox"
          aria-label="Agents"
          className="absolute bottom-full left-5 z-20 mb-1 w-72 overflow-hidden rounded-lg border border-border bg-background p-1 shadow-panel"
        >
          {suggestions.length === 0 ? (
            <p className="px-2 py-1.5 text-[13px] text-muted-foreground">
              No agents yet. Create one in Agents.
            </p>
          ) : (
            suggestions.map((agent, i) => (
              <div
                key={agent.id}
                role="option"
                tabIndex={-1}
                aria-selected={i === highlight}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(agent);
                }}
                onMouseEnter={() => setHighlight(i)}
                className={cn(
                  "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-[13px]",
                  i === highlight && "bg-hover",
                )}
              >
                <Bot className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="font-medium">@{agent.name}</span>
                <AgentStatusDot agentId={agent.id} />
                <AgentDetails agent={agent} />
              </div>
            ))
          )}
        </div>
      )}
      <div className="flex items-end gap-2 rounded-xl border border-input bg-background p-2 pl-3 transition-shadow duration-150 focus-within:border-primary focus-within:ring-3 focus-within:ring-ring/30">
        <textarea
          ref={ref}
          rows={1}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setCaret(e.target.selectionStart);
            setDismissed(false);
            setHighlight(0);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onBlur={() => setDismissed(true)}
          onFocus={() => setDismissed(false)}
          placeholder={agents.length && !dmAgentName ? `${label} — @ to ask an agent` : label}
          aria-label={label}
          aria-autocomplete="list"
          className="max-h-60 min-h-7 flex-1 resize-none bg-transparent py-1 text-[14px] leading-5 outline-none placeholder:text-muted-foreground/70"
        />
        {working > 0 && (
          <Button
            variant="secondary"
            size="icon"
            onClick={() => void stopRoom(roomId)}
            title={`Stop agents (${isMac ? "⌘" : "Ctrl+"}.)`}
          >
            <Square className="fill-current" />
            <span className="sr-only">Stop agents in this room</span>
          </Button>
        )}
        <Button
          size="icon"
          onClick={() => void send()}
          disabled={!value.trim() || sending}
          title="Send (Enter)"
        >
          <ArrowUp />
          <span className="sr-only">Send</span>
        </Button>
      </div>
    </div>
  );
}

/** Provider, account and model, so agents with the same kind of name are easy to tell apart. */
function AgentDetails({ agent }: { agent: Agent }) {
  const account = useWorkspace((s) => s.accounts.find((a) => a.id === agent.accountId));
  if (!account) return <span className="text-[12px] text-destructive">Missing account</span>;
  return (
    <>
      <ProviderBadge provider={account.provider} />
      <span className="truncate text-[12px] text-muted-foreground">
        {account.label}
        {agent.model && ` · ${agent.model}`}
      </span>
    </>
  );
}
