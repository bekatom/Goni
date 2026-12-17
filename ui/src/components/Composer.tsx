import { ArrowUp, Gauge, MessageCircleDashed, Mic, Paperclip, Square, Users } from "lucide-react";
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { commands } from "@/bindings";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AgentStatusDot } from "@/components/AgentStatusDot";
import { DraftAttachments, type DraftFile, readAsBase64 } from "@/components/Attachments";
import { ProviderBadge } from "@/components/ProviderBadge";
import { SoundWave } from "@/components/SoundWave";
import { Button } from "@/components/ui/button";
import { insertSpoken, useDictation } from "@/lib/dictation";
import { effortName } from "@/lib/effort";
import type { Agent, Message } from "@/lib/types";
import { cn, errorMessage, isMac } from "@/lib/utils";
import { useApp } from "@/state/app";
import { useTemporary, useTemporaryIn } from "@/state/temporary";
import { useWorkspace } from "@/state/workspace";

const MAX_HEIGHT = 240;
const MAX_SUGGESTIONS = 6;

/** Mentions every agent in the room; Rust keeps the same word. */
export const MENTION_ALL = "all";

/** A line in the @ list: an agent, or `@all` (no agent). */
type Suggestion = { name: string; agent: Agent | null };
/** Match the limits in Rust (`goni_core::attach`). */
export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

type Props = {
  roomId: string;
  roomName: string;
  /** Replies go to this thread. */
  threadId?: string | null;
  /** In a DM: the agent's name. Every message goes to it; no @mention needed. */
  dmAgentName?: string | null;
  /** Writes in a chat with a multi-threaded agent: the open one, or a new one without `threadId`. */
  chat?: boolean;
  /** Called with my message once it is sent. */
  onSent?: (message: Message) => void;
};

/** The @handle being typed just before the caret, if any. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const match = text.slice(0, caret).match(/(^|[\s(])@([a-z0-9_-]{0,32})$/i);
  if (!match) return null;
  const query = match[2] ?? "";
  return { start: caret - query.length - 1, query: query.toLowerCase() };
}

/**
 * Enter sends, Shift+Enter adds a line, @ suggests agents. Files can be attached with the
 * paperclip, pasted or dropped. Drafts are kept per room while the app runs.
 */
/** Text as a Markdown quote, followed by a blank line to write under it. */
export function quoteMarkdown(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((line) => (line.trim() ? `> ${line.trimEnd()}` : ">"));
  return `${lines.join("\n")}\n\n`;
}

export function Composer({
  roomId,
  roomName,
  threadId: openThread = null,
  dmAgentName = null,
  chat: inChat = false,
  onSent,
}: Props) {
  // A temporary chat takes over the composer of the whole conversation, not a side thread's.
  const offersTemporary = dmAgentName !== null && (inChat || !openThread);
  const temporaryHere = useTemporaryIn(roomId);
  const temporary = offersTemporary ? temporaryHere : null;
  const temporaryStarted = useTemporary((s) => temporary !== null && s.messages.length > 0);
  const threadId = temporary ?? openThread;
  const chat = inChat || temporary !== null;
  const sendMessage = useApp((s) => s.sendMessage);
  const { stopRoom, stopHere } = useApp.getState();
  const working = useApp(
    (s) =>
      s.activeRuns.filter((r) =>
        // A chat minds only its own runs: the agent may be working in another one.
        chat
          ? threadId && r.threadId === threadId
          : r.roomId === roomId && (!threadId || r.threadId === threadId),
      ).length,
  );
  const draftKey = threadId ?? roomId;
  const label =
    threadId && !chat ? "Reply in thread" : dmAgentName ? `Message @${dmAgentName}` : `Message #${roomName}`;
  const agents = useWorkspace((s) => s.agents);
  const defaultAgentId = useApp((s) => s.rooms.find((r) => r.id === roomId)?.defaultAgentId ?? null);
  const defaultAgent = !dmAgentName && !threadId ? agents.find((a) => a.id === defaultAgentId) : undefined;
  const dmAgent = dmAgentName ? agents.find((a) => a.name === dmAgentName) : undefined;
  const [effort, setEffort] = useDmEffort(dmAgent ? roomId : null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [draftFiles, setDraftFiles] = useState<Record<string, DraftFile[]>>({});
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const setError = useApp((s) => s.setError);
  const dictation = useDictation(setError);
  const [sending, setSending] = useState(false);
  const [caret, setCaret] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const value = drafts[draftKey] ?? "";
  const files = draftFiles[draftKey] ?? [];
  const staging = files.some((f) => f.status === "staging");
  const readyIds = files.flatMap((f) => (f.status === "ready" ? [f.attachment.id] : []));
  const canSend = (value.trim() !== "" || readyIds.length > 0) && !staging && !sending;

  // A DM goes to its agent alone, so there is no one to @mention.
  const mention = dismissed || dmAgentName ? null : mentionAt(value, caret);
  // Only the room's agents are offered (typing another's name still invites it).
  const members = useApp((s) => s.rooms.find((r) => r.id === roomId)?.agentIds);
  const isMember = (agent: Agent) => members?.includes(agent.id) ?? true;
  // @all first, when the room has agents: it mentions every one of them.
  const memberCount = members?.length ?? 0;
  const offerAll = mention !== null && memberCount > 0 && MENTION_ALL.startsWith(mention.query);
  const suggestions: Suggestion[] = mention
    ? [
        ...(offerAll ? [{ name: MENTION_ALL, agent: null }] : []),
        ...agents
          .filter((a) => isMember(a) && a.name.startsWith(mention.query))
          .slice(0, MAX_SUGGESTIONS)
          .map((agent) => ({ name: agent.name, agent })),
      ]
    : [];
  // With no one to offer, an empty list says why, but only right after "@".
  const showSuggestions =
    mention !== null && (suggestions.length > 0 || (memberCount === 0 && mention.query === ""));

  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus whenever the room or thread changes.
  useEffect(() => {
    ref.current?.focus();
  }, [draftKey]);

  // What I say belongs to the draft I started in: leaving it turns the microphone off.
  const { cancel: cancelDictation } = dictation;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs whenever the room or thread changes.
  useEffect(() => cancelDictation, [draftKey]);

  // A quote from a selection: added to this thread's draft, with the caret after it.
  const pendingQuote = useApp((s) =>
    threadId && s.pendingQuote?.threadId === threadId ? s.pendingQuote : null,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a quote for this thread arrives.
  useEffect(() => {
    if (!threadId || !pendingQuote) return;
    const text = useApp.getState().takeQuote(threadId);
    if (text === null) return;
    const quote = quoteMarkdown(text);
    const before = value.trimEnd();
    const next = before ? `${before}\n\n${quote}` : quote;
    setValue(next, next.length);
    ref.current?.focus();
  }, [pendingQuote, threadId]);

  // Grow with the text up to MAX_HEIGHT, then scroll.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure whenever the text changes.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [value]);

  // Moves the caret in the same update as the text, so a key pressed right after lands where it should.
  useLayoutEffect(() => {
    const at = pendingCaret.current;
    if (at === null) return;
    pendingCaret.current = null;
    ref.current?.setSelectionRange(at, at);
  });

  function setValue(next: string, nextCaret?: number) {
    setDrafts((d) => ({ ...d, [draftKey]: next }));
    if (nextCaret !== undefined) {
      setCaret(nextCaret);
      pendingCaret.current = nextCaret;
    }
  }

  /** Turns a temporary chat on or off before its first message, keeping what I typed. */
  function toggleTemporary() {
    const from = draftKey;
    if (temporary) useTemporary.getState().end();
    const to = temporary ? (openThread ?? roomId) : useTemporary.getState().start(roomId);
    setDrafts((d) => ({ ...d, [to]: d[from] ?? "", [from]: "" }));
    setDraftFiles((d) => ({ ...d, [to]: d[from] ?? [], [from]: [] }));
  }

  /** Types what I say at the caret, as I say it, until I click again. */
  function toggleDictation() {
    ref.current?.focus();
    if (dictation.listening) {
      dictation.stop();
      return;
    }
    const at = ref.current?.selectionStart ?? value.length;
    const before = value.slice(0, at);
    const after = value.slice(ref.current?.selectionEnd ?? at);
    dictation.start((heard) => {
      const { text, caret: end } = insertSpoken(before, heard, after);
      setValue(text, end);
    });
  }

  function insertMention(name: string) {
    if (!mention) return;
    const before = value.slice(0, mention.start);
    const after = value.slice(caret).replace(/^[a-z0-9_-]*/i, "");
    const inserted = `@${name} `;
    setValue(before + inserted + after.replace(/^ /, ""), before.length + inserted.length);
    setHighlight(0);
  }

  function updateFiles(key: string, change: (files: DraftFile[]) => DraftFile[]) {
    setDraftFiles((d) => ({ ...d, [key]: change(d[key] ?? []) }));
  }

  async function addFiles(list: File[]) {
    const key = draftKey;
    const room = MAX_FILES - files.length;
    if (list.length > room) setError(`A message can have at most ${MAX_FILES} files.`);
    for (const file of list.slice(0, Math.max(room, 0))) {
      if (file.size > MAX_FILE_BYTES) {
        setError(`${file.name} is larger than ${MAX_FILE_BYTES / (1024 * 1024)} MB.`);
        continue;
      }
      const tempKey = `${Date.now()}-${Math.random()}`;
      const name = file.name || "Pasted image.png";
      updateFiles(key, (fs) => [...fs, { key: tempKey, status: "staging", name }]);
      try {
        const attachment = await commands.stageAttachment(name, file.type, await readAsBase64(file));
        updateFiles(key, (fs) => {
          // Removed while it was being added.
          if (!fs.some((f) => f.key === tempKey)) {
            void commands.discardAttachment(attachment.id).catch(() => {});
            return fs;
          }
          return fs.map((f) => (f.key === tempKey ? { key: tempKey, status: "ready", attachment } : f));
        });
      } catch (error) {
        updateFiles(key, (fs) => fs.filter((f) => f.key !== tempKey));
        setError(errorMessage(error));
      }
    }
  }

  function removeFile(fileKey: string) {
    const file = files.find((f) => f.key === fileKey);
    if (file?.status === "ready") void commands.discardAttachment(file.attachment.id).catch(() => {});
    updateFiles(draftKey, (fs) => fs.filter((f) => f.key !== fileKey));
    ref.current?.focus();
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const pasted = Array.from(event.clipboardData.files);
    if (pasted.length === 0) return;
    event.preventDefault();
    void addFiles(pasted);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    setDragging(false);
    const dropped = Array.from(event.dataTransfer.files);
    if (dropped.length === 0) return;
    event.preventDefault();
    void addFiles(dropped);
    ref.current?.focus();
  }

  async function send() {
    if (!canSend) return;
    dictation.cancel();
    setSending(true);
    const asked = dmAgent && effort ? effort : null;
    const sent = temporary
      ? await useTemporary.getState().send(value, readyIds, asked)
      : await sendMessage(roomId, value, threadId, readyIds, asked);
    setSending(false);
    if (sent) {
      setValue("", 0);
      updateFiles(draftKey, () => []);
      if (!temporary) onSent?.(sent);
    }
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
        const pick = suggestions[Math.min(highlight, suggestions.length - 1)];
        if (pick) insertMention(pick.name);
        return;
      }
    }
    if (showSuggestions && event.key === "Escape") {
      event.preventDefault();
      setDismissed(true);
      return;
    }
    if (event.key === "Escape" && dictation.listening) {
      event.preventDefault();
      dictation.stop();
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
              {agents.length === 0
                ? "No agents yet. Create one in Agents."
                : "No agents in this room yet. Invite them from the room header."}
            </p>
          ) : (
            suggestions.map(({ name, agent }, i) => (
              <div
                key={agent?.id ?? name}
                role="option"
                tabIndex={-1}
                aria-selected={i === highlight}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(name);
                }}
                onMouseEnter={() => setHighlight(i)}
                className={cn(
                  "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-[13px]",
                  i === highlight && "bg-hover",
                )}
              >
                {agent ? (
                  <>
                    <AgentAvatar agent={agent} size="sm" />
                    <span className="font-medium">@{agent.name}</span>
                    <AgentStatusDot agentId={agent.id} />
                    <AgentDetails agent={agent} />
                  </>
                ) : (
                  <>
                    <span className="flex size-5 items-center justify-center rounded-md bg-primary-soft text-primary [&_svg]:size-3.5">
                      <Users />
                    </span>
                    <span className="font-medium">@{MENTION_ALL}</span>
                    <span className="ml-auto truncate text-[12px] text-muted-foreground">
                      {memberCount === 1
                        ? "The agent in this room"
                        : `All ${memberCount} agents in this room`}
                    </span>
                  </>
                )}
              </div>
            ))
          )}
        </div>
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: dropping files is a shortcut; the paperclip button does the same. */}
      <div
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={onDrop}
        className={cn(
          "rounded-xl border border-input bg-background p-2 transition-shadow duration-150 focus-within:border-primary focus-within:ring-3 focus-within:ring-ring/30",
          dragging && "border-primary bg-primary/5 ring-3 ring-ring/30",
        )}
      >
        <DraftAttachments files={files} onRemove={removeFile} />
        {dictation.hearing && <SoundWave heard={dictation.heard} />}
        <div className="flex items-end gap-2">
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            aria-hidden
            tabIndex={-1}
            onChange={(e) => {
              void addFiles(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <Button
            variant="ghost"
            size="icon"
            onClick={() => fileInput.current?.click()}
            title="Attach files"
            disabled={files.length >= MAX_FILES}
          >
            <Paperclip />
            <span className="sr-only">Attach files</span>
          </Button>
          {offersTemporary && (
            <button
              type="button"
              aria-pressed={temporary !== null}
              // Files still being added belong to the draft they were dropped on.
              disabled={temporaryStarted || staging}
              onClick={toggleTemporary}
              title={
                temporaryStarted
                  ? "This chat is temporary: it isn't saved"
                  : temporary
                    ? "Turn off temporary chat"
                    : "Temporary chat: not saved, not remembered"
              }
              className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-md transition-colors duration-150",
                temporary ? "bg-primary-soft text-primary" : "text-muted-foreground hover:bg-hover",
              )}
            >
              <MessageCircleDashed className="size-4" aria-hidden />
              <span className="sr-only">Temporary</span>
            </button>
          )}
          {dmAgent && <EffortPicker agent={dmAgent} value={effort} onChange={setEffort} />}
          <textarea
            ref={ref}
            rows={1}
            value={value}
            onChange={(e) => {
              // Typing takes over from dictation, so the two never write over each other.
              dictation.cancel();
              setValue(e.target.value);
              setCaret(e.target.selectionStart);
              setDismissed(false);
              setHighlight(0);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => setDismissed(true)}
            onFocus={() => setDismissed(false)}
            placeholder={
              defaultAgent
                ? `${label} — @${defaultAgent.name} answers unless you @mention someone`
                : agents.length && !dmAgentName
                  ? `${label} — @ to ask an agent`
                  : label
            }
            aria-label={label}
            aria-autocomplete="list"
            className="max-h-60 min-h-7 flex-1 resize-none bg-transparent py-1 text-[14px] leading-5 outline-none placeholder:text-muted-foreground/70"
          />
          {dictation.supported && (
            <Button
              variant="ghost"
              size="icon"
              aria-pressed={dictation.listening}
              onClick={toggleDictation}
              title={dictation.listening ? "Stop dictating (Esc)" : "Dictate"}
              className={cn(
                dictation.listening &&
                  "bg-destructive/10 text-destructive hover:bg-destructive/20 hover:text-destructive",
              )}
            >
              <Mic />
              <span className="sr-only">Dictate</span>
            </Button>
          )}
          {working > 0 && (
            <Button
              variant="secondary"
              size="icon"
              onClick={() => void (chat ? stopHere() : stopRoom(roomId))}
              title={`${chat ? "Stop this reply" : "Stop agents"} (${isMac ? "⌘" : "Ctrl+"}.)`}
            >
              <Square className="fill-current" />
              <span className="sr-only">{chat ? "Stop this reply" : "Stop agents in this room"}</span>
            </Button>
          )}
          <Button size="icon" onClick={() => void send()} disabled={!canSend} title="Send (Enter)">
            <ArrowUp />
            <span className="sr-only">Send</span>
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The effort chosen in a DM, kept per DM until changed; "" for the agent's own. */
function useDmEffort(roomId: string | null): [string, (effort: string) => void] {
  const key = roomId ? `goni.dmEffort.${roomId}` : null;
  const [effort, setEffortState] = useState(() => (key ? (localStorage.getItem(key) ?? "") : ""));
  useEffect(() => setEffortState(key ? (localStorage.getItem(key) ?? "") : ""), [key]);
  const setEffort = useCallback(
    (next: string) => {
      setEffortState(next);
      if (!key) return;
      if (next) localStorage.setItem(key, next);
      else localStorage.removeItem(key);
    },
    [key],
  );
  return [effort, setEffort];
}

/** How hard the DM's agent thinks about my next messages: its own default, or a level its account offers. */
function EffortPicker({
  agent,
  value,
  onChange,
}: {
  agent: Agent;
  value: string;
  onChange: (effort: string) => void;
}) {
  const models = useWorkspace((s) => s.models[agent.accountId]);
  const loadModels = useWorkspace((s) => s.loadModels);
  useEffect(() => {
    void loadModels(agent.accountId);
  }, [agent.accountId, loadModels]);
  const levels = models?.efforts ?? [];
  if (levels.length === 0 && !value) return null;
  const unlisted = value && !levels.some((l) => l.id === value);
  const own = agent.effort ? effortName(agent.effort) : "account default";
  return (
    <label
      className={cn(
        "relative flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[12px] transition-colors duration-150 hover:bg-hover",
        value ? "text-foreground" : "text-muted-foreground",
      )}
      title={`Effort for my messages to @${agent.name}. Default: ${own}.`}
    >
      <Gauge className="size-4" aria-hidden />
      <span>{value ? effortName(value) : "Effort"}</span>
      <select
        aria-label="Effort"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        <option value="">Default ({own})</option>
        {levels.map((l) => (
          <option key={l.id} value={l.id}>
            {effortName(l.id)}
          </option>
        ))}
        {unlisted && <option value={value}>{effortName(value)} (not offered now)</option>}
      </select>
    </label>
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
