import { CalendarClock, CirclePlay, Copy, Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { LayoutToggle, SearchField, useLayout } from "@/components/LayoutToggle";
import { charCount, MarkdownEditor } from "@/components/MarkdownEditor";
import { EmptyState, Page } from "@/components/Page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
import { formatTime, isSameDay } from "@/lib/format";
import type { Repeat, Schedule, ScheduleForm, When } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";
import { formOf, useSchedules } from "@/state/schedules";
import { useWorkspace } from "@/state/workspace";

/** Longest task, in characters; Rust checks the same limit. */
export const TASK_LIMIT = 50_000;

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

const REPEATS: { value: Repeat; label: string }[] = [
  { value: "once", label: "Once" },
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Weekdays" },
  { value: "weekly", label: "Weekly" },
];

/** "Every weekday at 09:00", "Once on 24 Dec 2026 at 07:15", … */
export function describeWhen(when: When): string {
  switch (when.repeat) {
    case "daily":
      return `Every day at ${when.time}`;
    case "weekdays":
      return `Weekdays at ${when.time}`;
    case "weekly":
      return `Every ${WEEKDAYS[when.weekday ?? 0]} at ${when.time}`;
    default: {
      const date = when.date ? new Date(`${when.date}T00:00`) : null;
      const day = date
        ? date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
        : "";
      return `Once on ${day} at ${when.time}`;
    }
  }
}

/** "Today 09:00", "Tomorrow 09:00", "Mon, 14 Dec 09:00". */
export function describeRun(ms: number, now: number = Date.now()): string {
  const time = formatTime(ms);
  if (isSameDay(ms, now)) return `Today ${time}`;
  if (isSameDay(ms, now + 86_400_000)) return `Tomorrow ${time}`;
  if (isSameDay(ms, now - 86_400_000)) return `Yesterday ${time}`;
  const day = new Date(ms).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  return `${day} ${time}`;
}

/** The task as one line of plain text for a summary: Markdown marks and blank lines dropped. */
export function taskPreview(task: string, max = 240): string {
  const text = task
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "")
        .replace(/(\*\*|__|~~|`)/g, "")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .trim(),
    )
    .filter((line) => line && !/^([-*_=]\s*){3,}$/.test(line))
    .join(" · ");
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/** Jobs whose title, task, agent or room contain every word of the query. */
export function filterJobs(
  jobs: Schedule[],
  query: string,
  agentName: (id: string) => string,
  roomName: (id: string | null) => string,
): Schedule[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return jobs;
  return jobs.filter((job) => {
    const text = [job.title, job.task, agentName(job.agentId), roomName(job.roomId)].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** A new job's starting point: today, at the next full hour. */
function blankForm(agentId: string): ScheduleForm {
  const next = new Date(Date.now() + 3_600_000);
  next.setMinutes(0, 0, 0);
  return {
    agentId,
    roomId: null,
    title: "",
    task: "",
    enabled: true,
    when: {
      repeat: "once",
      time: `${pad(next.getHours())}:00`,
      date: `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`,
      weekday: (next.getDay() + 6) % 7,
    },
  };
}

/** What the job dialog is doing: a new job (blank or a copy of one) or an edit. */
type Editing = { id: string | null; duplicate?: boolean; form: ScheduleForm };

/** "Daily AI (copy)", kept within the 80-character title limit. */
export function copyTitle(title: string): string {
  const suffix = " (copy)";
  return `${title.slice(0, 80 - suffix.length).trimEnd()}${suffix}`;
}

export function SchedulePage() {
  const items = useSchedules((s) => s.items);
  const loaded = useSchedules((s) => s.loaded);
  const error = useSchedules((s) => s.error);
  const agents = useWorkspace((s) => s.agents);
  const setView = useApp((s) => s.setView);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<Schedule | null>(null);
  const [query, setQuery] = useState("");
  const [layout, setLayout] = useLayout("goni.scheduleLayout");
  const rooms = useApp((s) => s.rooms);
  const shown = filterJobs(
    items,
    query,
    (id) => agents.find((a) => a.id === id)?.name ?? "",
    (id) => (id ? (rooms.find((r) => r.id === id)?.name ?? "") : "direct messages"),
  );

  const add = (
    <Button
      size="sm"
      onClick={() => setEditing({ id: null, form: blankForm(agents[0]?.id ?? "") })}
      disabled={agents.length === 0}
    >
      <Plus /> New job
    </Button>
  );

  return (
    <Page title="Schedule" actions={items.length > 0 ? add : undefined}>
      {error && (
        <p role="alert" className="mx-auto mt-4 max-w-2xl px-5 text-[13px] text-destructive">
          {error}
        </p>
      )}
      {loaded && items.length === 0 ? (
        <EmptyState icon={<CalendarClock />} title="No scheduled jobs">
          <p>
            Give an agent a task to do at a set time, once or on repeat. It works on it in a room or in your
            direct messages, and its reply shows up there with the job's title.
          </p>
          {agents.length === 0 ? (
            <Button className="mt-4" onClick={() => setView("agents")}>
              Add an agent first
            </Button>
          ) : (
            <div className="mt-4">{add}</div>
          )}
        </EmptyState>
      ) : (
        <div className={cn("mx-auto px-5 py-5", layout === "cards" ? "max-w-5xl" : "max-w-3xl")}>
          <div className="mb-4 flex items-center gap-2">
            <SearchField value={query} onChange={setQuery} label="Search jobs" />
            <LayoutToggle layout={layout} onChange={setLayout} />
          </div>
          {shown.length === 0 && query.trim() ? (
            <p className="py-10 text-center text-[13px] text-muted-foreground">
              No jobs match “{query.trim()}”.
            </p>
          ) : (
            <ul
              aria-label="Scheduled jobs"
              className={
                layout === "cards"
                  ? "grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3"
                  : "space-y-2"
              }
            >
              {shown.map((job) => {
                const Item = layout === "cards" ? JobCard : JobRow;
                return (
                  <Item
                    key={job.id}
                    job={job}
                    onEdit={() => setEditing({ id: job.id, form: formOf(job) })}
                    onDuplicate={() =>
                      setEditing({
                        id: null,
                        duplicate: true,
                        form: { ...formOf(job), title: copyTitle(job.title) },
                      })
                    }
                    onDelete={() => setDeleting(job)}
                  />
                );
              })}
            </ul>
          )}
        </div>
      )}
      {editing && <JobDialog editing={editing} onClose={() => setEditing(null)} />}
      {deleting && <DeleteJobDialog job={deleting} onClose={() => setDeleting(null)} />}
    </Page>
  );
}

type JobItemProps = { job: Schedule; onEdit: () => void; onDuplicate: () => void; onDelete: () => void };

/** What a job row or card shows besides its title. */
function useJobInfo(job: Schedule) {
  const agent = useWorkspace((s) => s.agents.find((a) => a.id === job.agentId));
  const room = useApp((s) => (job.roomId ? s.rooms.find((r) => r.id === job.roomId) : undefined));
  const done = job.when.repeat === "once" && job.nextRunAt === null && job.lastRunAt !== null;
  return {
    agent,
    where: job.roomId ? `#${room?.name ?? "deleted room"}` : "direct messages",
    done,
    status: job.nextRunAt ? `Next: ${describeRun(job.nextRunAt)}` : done ? "Done" : "Paused",
    dimmed: !job.enabled && !done,
  };
}

function JobActions({ job, onEdit, onDuplicate, onDelete, done }: JobItemProps & { done: boolean }) {
  const { setEnabled, runNow } = useSchedules.getState();
  const [running, setRunning] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        title="Run now"
        disabled={running}
        onClick={() => {
          setRunning(true);
          void runNow(job.id).finally(() => setRunning(false));
        }}
      >
        <Play />
        <span className="sr-only">Run {job.title} now</span>
      </Button>
      {!done && (
        <Button
          variant="ghost"
          size="icon"
          title={job.enabled ? "Pause" : "Resume"}
          onClick={() => void setEnabled(job, !job.enabled)}
        >
          {job.enabled ? <Pause /> : <CirclePlay className="text-primary" />}
          <span className="sr-only">
            {job.enabled ? "Pause" : "Resume"} {job.title}
          </span>
        </Button>
      )}
      <Button variant="ghost" size="icon" title="Edit job" onClick={onEdit}>
        <Pencil />
        <span className="sr-only">Edit {job.title}</span>
      </Button>
      <Button variant="ghost" size="icon" title="Duplicate job" onClick={onDuplicate}>
        <Copy />
        <span className="sr-only">Duplicate {job.title}</span>
      </Button>
      <Button variant="ghost" size="icon" title="Delete job" onClick={onDelete}>
        <Trash2 />
        <span className="sr-only">Delete {job.title}</span>
      </Button>
    </>
  );
}

function LastError({ job }: { job: Schedule }) {
  if (!job.lastError) return null;
  return (
    <p role="alert" className="mt-1 text-[12px] text-destructive">
      Last run could not start: {job.lastError}
    </p>
  );
}

function JobRow(props: JobItemProps) {
  const { job } = props;
  const { agent, where, done, status, dimmed } = useJobInfo(job);
  return (
    <li
      className={cn("flex items-center gap-3 rounded-xl border border-border p-3.5", dimmed && "opacity-70")}
    >
      <AgentAvatar agent={agent} size="lg" />
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-[14px] font-medium">{job.title}</h3>
        <p className="truncate text-[12px] text-muted-foreground">
          @{agent?.name ?? "deleted agent"} · {where} · {describeWhen(job.when)} ·{" "}
          <span className={cn(job.nextRunAt && "text-foreground")}>{status}</span>
          {job.lastRunAt && ` · Last run ${describeRun(job.lastRunAt)}`}
        </p>
        <LastError job={job} />
      </div>
      <div className="flex shrink-0 items-center">
        <JobActions {...props} done={done} />
      </div>
    </li>
  );
}

function JobCard(props: JobItemProps) {
  const { job, onEdit } = props;
  const { agent, where, done, status, dimmed } = useJobInfo(job);
  return (
    <li className={cn("flex flex-col rounded-xl border border-border", dimmed && "opacity-70")}>
      <button
        type="button"
        onClick={onEdit}
        className="flex flex-1 flex-col items-start gap-3 rounded-t-xl p-4 text-left transition-colors duration-150 hover:bg-hover"
      >
        <div className="flex w-full items-center gap-3">
          <AgentAvatar agent={agent} size="lg" />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[14px] font-medium">{job.title}</h3>
            <p className="truncate text-[12px] text-muted-foreground">
              @{agent?.name ?? "deleted agent"} · {where}
            </p>
          </div>
        </div>
        <dl className="grid w-full grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
          <dt className="text-muted-foreground">When</dt>
          <dd className="truncate">{describeWhen(job.when)}</dd>
          <dt className="text-muted-foreground">{job.nextRunAt ? "Next" : "Status"}</dt>
          <dd className="truncate">{job.nextRunAt ? describeRun(job.nextRunAt) : status}</dd>
          {job.lastRunAt && (
            <>
              <dt className="text-muted-foreground">Last run</dt>
              <dd className="truncate">{describeRun(job.lastRunAt)}</dd>
            </>
          )}
        </dl>
        <p className="line-clamp-3 text-[12px] text-muted-foreground">{taskPreview(job.task)}</p>
        <LastError job={job} />
      </button>
      <div className="flex justify-end gap-0.5 border-t border-border px-2 py-1.5">
        <JobActions {...props} done={done} />
      </div>
    </li>
  );
}

function JobDialog({ editing, onClose }: { editing: Editing; onClose: () => void }) {
  const agents = useWorkspace((s) => s.agents);
  const allRooms = useApp((s) => s.rooms);
  // Archived rooms take no jobs, unless this job is already in one.
  const rooms = allRooms.filter(
    (r) => r.dmAgentId === null && (r.archivedAt === null || r.id === editing.form.roomId),
  );
  const save = useSchedules((s) => s.save);
  const [form, setForm] = useState<ScheduleForm>(editing.form);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const when = form.when;
  const setWhen = (change: Partial<ScheduleForm["when"]>) =>
    setForm((f) => ({ ...f, when: { ...f.when, ...change } }));
  const agent = agents.find((a) => a.id === form.agentId);
  const inRoom = form.roomId !== null && form.roomId !== undefined;
  const room = rooms.find((r) => r.id === form.roomId);
  const joins = inRoom && room && agent && !room.agentIds.includes(agent.id);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      // Saving sets a time, so the job is on again (a finished one-off gets a new run).
      await save(editing.id, { ...form, enabled: true });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={editing.id ? "Edit job" : editing.duplicate ? "Duplicate job" : "New scheduled job"}
      className="w-[min(640px,calc(100vw-32px))]"
      description={
        editing.id
          ? undefined
          : editing.duplicate
            ? "A copy of the job: change the agent, the room or the time, then schedule it."
            : "At the time you choose, Goni gives the task to the agent. Only its reply shows, with the title."
      }
    >
      <form onSubmit={submit} className="space-y-3.5">
        <div>
          <Label htmlFor="job-title">Title</Label>
          <Input
            id="job-title"
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            placeholder="e.g. Morning PR review"
            maxLength={80}
            autoFocus
            autoComplete="off"
          />
        </div>
        <div>
          <Label htmlFor="job-agent">Agent</Label>
          <Select
            id="job-agent"
            value={form.agentId}
            onChange={(e) => setForm((f) => ({ ...f, agentId: e.target.value }))}
          >
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.avatar ? `${a.avatar} ` : ""}@{a.name}
              </option>
            ))}
          </Select>
        </div>
        <MarkdownEditor
          id="job-task"
          label="Task"
          value={form.task}
          onChange={(task) => setForm((f) => ({ ...f, task }))}
          placeholder="Describe in detail what the agent should do, e.g. Check the open pull requests in ~/code/app, summarise what each one changes and flag anything risky."
          limit={TASK_LIMIT}
        />
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-medium">When</legend>
          <div
            className="mb-2 flex rounded-md border border-border p-0.5"
            role="radiogroup"
            aria-label="Repeat"
          >
            {REPEATS.map((r) => (
              <label
                key={r.value}
                className={cn(
                  "flex-1 cursor-default rounded px-2 py-1 text-center text-[12px] text-muted-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring",
                  when.repeat === r.value && "bg-hover font-medium text-foreground",
                )}
              >
                <input
                  type="radio"
                  name="job-repeat"
                  checked={when.repeat === r.value}
                  onChange={() => setWhen({ repeat: r.value })}
                  className="sr-only"
                />
                {r.label}
              </label>
            ))}
          </div>
          <div className="flex gap-2">
            {when.repeat === "once" && (
              <div className="flex-1">
                <Label htmlFor="job-date">Date</Label>
                <Input
                  id="job-date"
                  type="date"
                  value={when.date ?? ""}
                  onChange={(e) => setWhen({ date: e.target.value })}
                />
              </div>
            )}
            {when.repeat === "weekly" && (
              <div className="flex-1">
                <Label htmlFor="job-weekday">Day</Label>
                <Select
                  id="job-weekday"
                  value={when.weekday ?? 0}
                  onChange={(e) => setWhen({ weekday: Number(e.target.value) })}
                >
                  {WEEKDAYS.map((day, i) => (
                    <option key={day} value={i}>
                      {day}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            <div className="flex-1">
              <Label htmlFor="job-time">Time</Label>
              <Input
                id="job-time"
                type="time"
                value={when.time}
                onChange={(e) => setWhen({ time: e.target.value })}
              />
            </div>
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-medium">Where the agent replies</legend>
          <div className="space-y-1.5">
            <label className="flex items-center gap-2 text-[13px]">
              <input
                type="radio"
                name="job-where"
                checked={!inRoom}
                onChange={() => setForm((f) => ({ ...f, roomId: null }))}
              />
              {agent?.threaded ? "A new chat with" : "Direct messages with"} @{agent?.name ?? "the agent"}
            </label>
            <label className="flex items-center gap-2 text-[13px]">
              <input
                type="radio"
                name="job-where"
                checked={inRoom}
                disabled={rooms.length === 0}
                onChange={() => setForm((f) => ({ ...f, roomId: rooms[0]?.id ?? null }))}
              />
              A room{rooms.length === 0 && <span className="text-muted-foreground"> (no rooms yet)</span>}
            </label>
            {inRoom && (
              <Select
                aria-label="Room"
                value={form.roomId ?? ""}
                onChange={(e) => setForm((f) => ({ ...f, roomId: e.target.value }))}
                className="ml-6 w-[calc(100%-1.5rem)]"
              >
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    #{r.name}
                  </option>
                ))}
              </Select>
            )}
            {joins && (
              <p className="ml-6 text-[12px] text-muted-foreground">
                @{agent.name} is not in #{room.name} yet; saving invites it.
              </p>
            )}
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
        <div className="sticky bottom-0 -mx-5 flex justify-end gap-2 border-t border-border bg-background px-5 pt-3 pb-0.5">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={
              saving ||
              !form.agentId ||
              !form.title.trim() ||
              !form.task.trim() ||
              charCount(form.task) > TASK_LIMIT ||
              !when.time
            }
          >
            {editing.id ? "Save" : "Schedule"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteJobDialog({ job, onClose }: { job: Schedule; onClose: () => void }) {
  const remove = useSchedules((s) => s.remove);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Delete this job?"
      description="It will not run again. What it already posted stays."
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
          onClick={() => remove(job.id).then(onClose, (e: unknown) => setError(errorMessage(e)))}
        >
          Delete job
        </Button>
      </div>
    </Dialog>
  );
}
