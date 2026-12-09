import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { Schedule, ScheduleForm } from "@/lib/types";
import { errorMessage } from "@/lib/utils";

type SchedulesState = {
  /** Jobs, the next to run first. */
  items: Schedule[];
  loaded: boolean;
  error: string | null;

  load: () => Promise<void>;
  save: (id: string | null, form: ScheduleForm) => Promise<Schedule>;
  remove: (id: string) => Promise<void>;
  setEnabled: (job: Schedule, enabled: boolean) => Promise<void>;
  runNow: (id: string) => Promise<void>;
};

/** The form for an existing job, to change one thing and save it again. */
export function formOf(job: Schedule): ScheduleForm {
  return {
    agentId: job.agentId,
    roomId: job.roomId,
    title: job.title,
    task: job.task,
    when: job.when,
    enabled: job.enabled,
  };
}

export const useSchedules = create<SchedulesState>()((set, get) => ({
  items: [],
  loaded: false,
  error: null,

  async load() {
    try {
      set({ items: await commands.listSchedules(), loaded: true, error: null });
    } catch (error) {
      set({ loaded: true, error: errorMessage(error) });
    }
  },

  async save(id, form) {
    const job = id ? await commands.updateSchedule(id, form) : await commands.createSchedule(form);
    await get().load();
    return job;
  },

  async remove(id) {
    await commands.deleteSchedule(id);
    set((s) => ({ items: s.items.filter((j) => j.id !== id) }));
  },

  async setEnabled(job, enabled) {
    try {
      await commands.updateSchedule(job.id, { ...formOf(job), enabled });
      set({ error: null });
    } catch (error) {
      set({ error: errorMessage(error) });
    }
    await get().load();
  },

  async runNow(id) {
    try {
      await commands.runScheduleNow(id);
      set({ error: null });
    } catch (error) {
      set({ error: errorMessage(error) });
    }
    await get().load();
  },
}));

/** Loads jobs and follows their runs. Returns a function that stops listening. */
export async function subscribeToSchedules(): Promise<() => void> {
  const stop = await events.schedulesChanged.listen(() => void useSchedules.getState().load());
  void useSchedules.getState().load();
  return () => {
    Promise.resolve()
      .then(stop)
      .catch(() => {});
  };
}
