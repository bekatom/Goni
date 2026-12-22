import { create } from "zustand";
import { commands, events } from "@/bindings";
import type { PhonesState } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";

type Phones = {
  /** `null` until loaded. */
  state: PhonesState | null;
  load: () => Promise<void>;
  set: (on: boolean, keepAwake: boolean) => Promise<void>;
  /** Throws why it could not. */
  remove: (id: string) => Promise<void>;
  /** My answer to a phone that scanned the code. */
  answer: (id: string, allow: boolean) => Promise<void>;
};

const fail = (error: unknown) => useApp.getState().setError(errorMessage(error));

export const usePhones = create<Phones>()((set, get) => ({
  state: null,

  async load() {
    try {
      set({ state: await commands.listPhones() });
    } catch (error) {
      fail(error);
    }
  },
  async set(on, keepAwake) {
    try {
      set({ state: await commands.setPhones(on, keepAwake) });
    } catch (error) {
      fail(error);
    }
  },
  async remove(id) {
    set({ state: await commands.removePhone(id) });
  },
  async answer(id, allow) {
    try {
      const inTime = await commands.answerPhone(id, allow);
      if (allow && !inTime) useApp.getState().setError("The phone stopped waiting. Scan a new code.");
    } catch (error) {
      fail(error);
    }
    await get().load();
  },
}));

/** Loads my phones and follows their changes. Returns a function that stops listening. */
export async function subscribeToPhones(): Promise<() => void> {
  const stop = await events.phonesChanged.listen(() => void usePhones.getState().load());
  void usePhones.getState().load();
  return () => {
    Promise.resolve()
      .then(stop)
      .catch(() => {});
  };
}
