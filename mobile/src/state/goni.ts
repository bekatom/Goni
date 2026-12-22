import { create } from "zustand";
import type { Bytes } from "@/lib/bytes";
import type { Photo } from "@/lib/files";
import { connect, type Line, Problem, type ProblemKind, Refused } from "@/lib/line";
import { upsert } from "@/lib/messages";
import { readCode } from "@/lib/pairing";
import type {
  ActiveRun,
  Answer,
  ArtifactContent,
  Ask,
  Chat,
  Event,
  Message,
  PermissionRequest,
  PhoneAgent,
  PhoneRoom,
  SearchHit,
  UnreadMessage,
} from "@/lib/types";
import * as device from "@/state/device";

const PAGE = 40;
const TRY_AGAIN = 5_000;
/** Pages to go back to a message found by searching. */
const PAGES_BACK = 50;
/** Files kept so that scrolling doesn't load them again. */
const FILES = 12;

/** A message on its way to the Mac. */
export type Outgoing = {
  /** Stays the same however often it is sent, so the Mac posts it once. */
  postId: string;
  roomId: string;
  threadId: string | null;
  body: string;
  photos: Photo[];
  /** The photos the Mac has already, in their order. */
  attachmentIds: string[];
  /** Why the Mac would not take it. */
  failed: string | null;
  /** The Mac has it and it is in the chat; only its answer is still on the way. */
  arrived: boolean;
};

/** A room's timeline (`threadId` null), or a thread or chat. */
export type Place = { roomId: string; threadId: string | null };

type Timeline = { messages: Message[]; more: boolean };

type Data = {
  /** `null` until the first answer. */
  rooms: PhoneRoom[] | null;
  agents: PhoneAgent[];
  unread: UnreadMessage[];
  active: ActiveRun[];
  waiting: PermissionRequest[];
  timelines: Record<string, Timeline>;
  /** By the id of the message that started them, which comes first. */
  threads: Record<string, Message[]>;
  /** By room, for agents with separate chats. */
  chats: Record<string, Chat[]>;
  /** The newest message of a room outside threads, for lists; `null` when it has none. */
  latest: Record<string, Message | null>;
};

type Goni = Data & {
  status: "starting" | "unpaired" | "connecting" | "online" | "offline";
  /** Why it is offline. */
  problem: ProblemKind | null;
  mac: device.SavedMac | null;
  /** Counts the times everything must be loaded again; open screens follow it. */
  round: number;
  outbox: Outgoing[];
  notice: string | null;

  start: () => Promise<void>;
  /** Throws what to tell me. */
  pair: (code: string, name: string) => Promise<void>;
  forget: () => Promise<void>;
  /** Goni came to the front. */
  resume: () => void;
  /** Goni went to the background, where iOS would cut the connection anyway. */
  pause: () => void;

  /** What is on the screen counts as read. */
  look: (place: Place | null) => void;
  loadRoom: (roomId: string) => Promise<void>;
  loadOlder: (roomId: string) => Promise<void>;
  loadThread: (threadId: string) => Promise<void>;
  loadChats: (roomId: string) => Promise<void>;
  loadLatest: (roomId: string) => Promise<void>;
  openDm: (agentId: string) => Promise<string | null>;
  /** The message once the Mac has it; `null` if it can't be sent now. */
  post: (place: Place, body: string, photos?: Photo[]) => Promise<Message | null>;
  postAgain: (postId: string) => Promise<void>;
  discard: (postId: string) => void;
  stop: (place: Place) => Promise<void>;
  retry: (messageId: string) => Promise<void>;
  /** Allows once, or declines. Never sent again by itself: after a lost connection I look again. */
  respond: (permissionId: string, allow: boolean) => Promise<void>;
  tick: (listId: string, index: number, done: boolean) => Promise<void>;
  /** Loads older messages until this one is there. */
  reach: (roomId: string, messageId: string) => Promise<boolean>;
  // These throw what to tell me.
  /** What is in a file, as base64. */
  file: (attachmentId: string) => Promise<string>;
  /** Its newest version. */
  artifact: (id: string) => Promise<ArtifactContent>;
  search: (query: string) => Promise<SearchHit[]>;
  say: (notice: string | null) => void;
};

/** One at a time, so that messages don't wait behind many files. */
let filing: Promise<unknown> = Promise.resolve();
const files = new Map<string, Promise<string>>();
function keepFile(id: string, data: Promise<string>) {
  files.set(id, data);
  const [oldest] = files.keys();
  if (files.size > FILES && oldest) files.delete(oldest);
}

/** Nothing from the Mac is kept without the Mac. */
const nothing = (): Data => {
  files.clear();
  return {
    rooms: null,
    agents: [],
    unread: [],
    active: [],
    waiting: [],
    timelines: {},
    threads: {},
    chats: {},
    latest: {},
  };
};

const pairingProblems: Record<ProblemKind, string> = {
  unreachable:
    "Can't reach your Mac. Check that this phone is on the same Wi-Fi and may use the local network.",
  refused: "This code no longer works. Show a new one on your Mac.",
  declined: "You chose not to add this phone on your Mac.",
  update: "Goni on this phone and on your Mac don't match. Update both.",
};

let line: Line | null = null;
let me: { key: Bytes; name: string } | null = null;
/** Goes up when a connection is no longer wanted, so a late one is thrown away. */
let attempt = 0;
let again: ReturnType<typeof setTimeout> | null = null;
let front = true;
let looking: Place | null = null;
/** Marked as read here; the Mac may not know yet. */
const seen = new Set<string>();
/** Changes that arrived while a load was on its way: its answer may be older than they are. */
let loads = 0;
const fresh = new Map<string, Message | null>();
let homeBusy = false;
let homeAgain = false;
let homeSoon: ReturnType<typeof setTimeout> | null = null;
let sending: Promise<unknown> = Promise.resolve();

const inPlace = (place: Place) => (m: UnreadMessage) =>
  m.roomId === place.roomId &&
  (place.threadId === null ? m.threadId === null : (m.threadId ?? m.messageId) === place.threadId);

export type UnreadPlace = Place & { messageId: string; count: number };

/** Where I have unread messages, the newest first, each with its newest one. */
export function unreadPlaces(unread: UnreadMessage[]): UnreadPlace[] {
  const places = new Map<string, UnreadPlace>();
  // Ids sort by time.
  const newestFirst = [...unread].sort((a, b) => (a.messageId < b.messageId ? 1 : -1));
  for (const { roomId, threadId, messageId } of newestFirst) {
    const key = `${roomId}/${threadId}`;
    const place = places.get(key);
    if (place) place.count++;
    else places.set(key, { roomId, threadId, messageId, count: 1 });
  }
  return [...places.values()];
}

export const runsIn = (active: ActiveRun[], { roomId, threadId }: Place) =>
  active.filter((run) => run.roomId === roomId && run.threadId === threadId);

export const useGoni = create<Goni>()((set, get) => {
  async function ask<K extends Answer["kind"]>(what: Ask, kind: K): Promise<Extract<Answer, { kind: K }>> {
    if (!line) throw new Problem("unreachable");
    const answer = await line.ask(what);
    if (answer.kind !== kind) throw new Refused("Your Mac sent something else. Update Goni on both.");
    return answer as Extract<Answer, { kind: K }>;
  }

  /** Losing the connection is shown by the status; anything else is worth a notice. */
  const tell = (error: unknown) => {
    if (!(error instanceof Problem)) set({ notice: error instanceof Error ? error.message : String(error) });
  };

  async function load<T>(what: () => Promise<T>, then: (answer: T) => void) {
    loads++;
    try {
      then(await what());
    } catch (error) {
      tell(error);
    } finally {
      loads--;
      if (loads === 0) fresh.clear();
    }
  }

  /** `messages` with what changed since they were asked for. */
  function current(messages: Message[], belongs: (m: Message) => boolean): Message[] {
    let list = messages.filter((m) => fresh.get(m.id) !== null);
    for (const message of fresh.values()) if (message && belongs(message)) list = upsert(list, message);
    return list;
  }

  function markSeen() {
    const place = looking;
    if (!place || !front || !line) return;
    const ids = get()
      .unread.filter(inPlace(place))
      .map((m) => m.messageId);
    if (ids.length === 0) return;
    for (const id of ids) seen.add(id);
    set((s) => ({ unread: s.unread.filter((m) => !seen.has(m.messageId)) }));
    ask({ op: "markRead", messageIds: ids }, "done").catch(() => {
      // They are unread again when the phone is back.
      for (const id of ids) seen.delete(id);
    });
  }

  async function loadHome() {
    if (homeBusy) {
      homeAgain = true;
      return;
    }
    homeBusy = true;
    try {
      do {
        homeAgain = false;
        const { home } = await ask({ op: "home" }, "home");
        set({ ...home, unread: home.unread.filter((m) => !seen.has(m.messageId)) });
        markSeen();
      } while (homeAgain);
    } catch (error) {
      tell(error);
    } finally {
      homeBusy = false;
    }
  }

  function loadHomeSoon() {
    if (homeBusy) homeAgain = true;
    homeSoon ??= setTimeout(() => {
      homeSoon = null;
      if (line) void loadHome();
    }, 300);
  }

  function put(message: Message) {
    if (loads > 0) fresh.set(message.id, message);
    set((s) => {
      const { roomId, threadId, id } = message;
      const next: Partial<Goni> = {};
      const timeline = s.timelines[roomId];
      if (threadId === null) {
        if ((s.latest[roomId]?.id ?? "") <= id) next.latest = { ...s.latest, [roomId]: message };
        // Older than the oldest one here: it comes with its page.
        const first = timeline?.messages[0];
        if (timeline && !(timeline.more && first && id < first.id)) {
          next.timelines = {
            ...s.timelines,
            [roomId]: { ...timeline, messages: upsert(timeline.messages, message) },
          };
        }
        const thread = s.threads[id];
        if (thread) next.threads = { ...s.threads, [id]: upsert(thread, message) };
      } else {
        const thread = s.threads[threadId];
        const isNew = !thread?.some((m) => m.id === id);
        if (thread) next.threads = { ...s.threads, [threadId]: upsert(thread, message) };
        const root = timeline?.messages.find((m) => m.id === threadId);
        // Without the thread, a reply is new when it begins: mine at once, an agent's as it starts.
        const counts = thread ? isNew : (root?.lastReplyAt ?? 0) < message.createdAt;
        if (timeline && root && counts) {
          const bumped = { ...root, replyCount: root.replyCount + 1, lastReplyAt: message.createdAt };
          next.timelines = {
            ...s.timelines,
            [roomId]: { ...timeline, messages: upsert(timeline.messages, bumped) },
          };
        }
      }
      if (message.author.kind === "me") {
        const sent = s.outbox.find(
          (o) =>
            !o.arrived &&
            o.roomId === roomId &&
            o.threadId === threadId &&
            o.body.trim() === message.body.trim() &&
            o.photos.length === message.attachments.length &&
            message.attachments.every((a, i) => a.id === o.attachmentIds[i]),
        );
        if (sent) next.outbox = s.outbox.map((o) => (o === sent ? { ...o, arrived: true } : o));
      }
      return next;
    });
    if (message.status !== "streaming") {
      loadHomeSoon();
      if (get().chats[message.roomId]) void get().loadChats(message.roomId);
    }
  }

  function drop(id: string, roomId: string, threadId: string | null) {
    if (loads > 0) fresh.set(id, null);
    set((s) => {
      const timeline = s.timelines[roomId];
      const without = (list: Message[]) => list.filter((m) => m.id !== id);
      const threads = { ...s.threads };
      delete threads[id];
      const thread = threadId ? threads[threadId] : undefined;
      if (threadId && thread) threads[threadId] = without(thread);
      return {
        threads,
        timelines: timeline
          ? { ...s.timelines, [roomId]: { ...timeline, messages: without(timeline.messages) } }
          : s.timelines,
        chats: {
          ...s.chats,
          ...(s.chats[roomId] && { [roomId]: s.chats[roomId].filter((c) => c.id !== id) }),
        },
      };
    });
    loadHomeSoon();
    if (get().latest[roomId]?.id === id) void get().loadLatest(roomId);
  }

  function on(event: Event) {
    // Whatever changes while the home screen loads may be missing from its answer.
    if (homeBusy && event.kind !== "message") homeAgain = true;
    switch (event.kind) {
      case "message":
        return put(event.message);
      case "messageDeleted":
        return drop(event.id, event.roomId, event.threadId);
      case "runs":
        return set({ active: event.active });
      case "asked":
        return set((s) => ({
          waiting: [...s.waiting.filter((r) => r.id !== event.request.id), event.request],
        }));
      case "askClosed":
        return set((s) => ({ waiting: s.waiting.filter((r) => r.id !== event.id) }));
      case "room":
        return set((s) => {
          const others = (s.rooms ?? []).filter((r) => r.id !== event.room.id);
          return { rooms: event.room.archived ? others : [event.room, ...others] };
        });
      case "read": {
        const read = new Set(event.messageIds);
        return set((s) => ({ unread: s.unread.filter((m) => !read.has(m.messageId)) }));
      }
      case "reload":
        set((s) => ({ round: s.round + 1 }));
        void loadHome();
    }
  }

  function attach(connected: Line) {
    line = connected;
    connected.onEvent = on;
    connected.onClosed = () => {
      if (line !== connected) return;
      line = null;
      if (front) void reconnect();
    };
    seen.clear();
    set((s) => ({ status: "online", problem: null, round: s.round + 1 }));
    void loadHome();
    for (const item of get().outbox) if (!item.failed) void deliver(item);
  }

  async function reconnect() {
    const { mac } = get();
    if (!mac || !me || line) return;
    if (again) clearTimeout(again);
    again = null;
    const mine = ++attempt;
    // Trying again by itself must not make the screen flicker.
    if (get().status !== "offline") set({ status: "connecting" });
    try {
      const { line: connected, name } = await connect(mac, { ...me, random: device.random });
      if (mine !== attempt) return connected.close();
      if (name !== mac.name) set({ mac: { ...mac, name } });
      attach(connected);
    } catch (error) {
      if (mine !== attempt) return;
      const problem = error instanceof Problem ? error.kind : "unreachable";
      set({ ...nothing(), status: "offline", problem });
      if (problem === "unreachable") again = setTimeout(() => void reconnect(), TRY_AGAIN);
    }
  }

  function hangUp() {
    attempt++;
    if (again) clearTimeout(again);
    again = null;
    if (homeSoon) clearTimeout(homeSoon);
    homeSoon = null;
    const old = line;
    line = null;
    old?.close();
  }

  const change = (postId: string, to: Partial<Outgoing>) =>
    set((s) => ({ outbox: s.outbox.map((o) => (o.postId === postId ? { ...o, ...to } : o)) }));

  /** One after another, so that messages arrive in the order I wrote them. */
  function deliver({ postId }: Outgoing): Promise<Message | null> {
    const turn = sending.then(async () => {
      const item = get().outbox.find((o) => o.postId === postId);
      if (!item || item.failed || !line) return null;
      try {
        const { roomId, threadId, body } = item;
        const attachmentIds = [...item.attachmentIds];
        for (const { name, data } of item.photos.slice(attachmentIds.length)) {
          const { attachment } = await ask({ op: "attach", name, mime: "image/jpeg", data }, "attachment");
          attachmentIds.push(attachment.id);
          keepFile(attachment.id, Promise.resolve(data));
          change(postId, { attachmentIds: [...attachmentIds] });
        }
        // Deleted while its photos were on the way.
        if (!get().outbox.some((o) => o.postId === postId)) return null;
        const post: Ask = { op: "post", postId, roomId, threadId, body, attachmentIds };
        const { message } = await ask(post, "message");
        set((s) => ({ outbox: s.outbox.filter((o) => o.postId !== postId) }));
        // The answer to a repeated post may be older than what is here.
        const here = [...(get().timelines[roomId]?.messages ?? []), ...(get().threads[threadId ?? ""] ?? [])];
        if (!here.some((m) => m.id === message.id)) put(message);
        return message;
      } catch (error) {
        // Lost on the way: it stays and is sent again once the Mac is back.
        // The Mac may no longer have the photos when I send it again.
        if (error instanceof Refused) change(postId, { failed: error.message, attachmentIds: [] });
        return null;
      }
    });
    sending = turn;
    return turn;
  }

  return {
    ...nothing(),
    status: "starting",
    problem: null,
    mac: null,
    round: 0,
    outbox: [],
    notice: null,

    async start() {
      const saved = await device.loadPairing().catch(() => null);
      if (!saved) return set({ status: "unpaired" });
      me = { key: saved.key, name: saved.me };
      set({ mac: saved.mac });
      await reconnect();
    },

    async pair(code, name) {
      const read = readCode(code);
      if (read === "newer") throw new Error(pairingProblems.update);
      if (!read) throw new Error("This is not a code from Goni. Open Settings → Phones on your Mac.");
      hangUp();
      const mine = attempt;
      // A new key for each pairing.
      const key = device.random(32);
      const label = name.trim() || device.phoneName();
      try {
        const connected = await connect(read.mac, { key, name: label, random: device.random }, read.secret);
        if (mine !== attempt) return connected.line.close();
        const mac = { ...read.mac, name: connected.name };
        await device.savePairing(mac, key, label);
        me = { key, name: label };
        set({ mac });
        attach(connected.line);
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        throw new Error(pairingProblems[error.kind]);
      }
    },

    async forget() {
      hangUp();
      await device.forgetPairing();
      me = null;
      looking = null;
      set({ ...nothing(), status: "unpaired", problem: null, mac: null, outbox: [], notice: null });
    },

    resume() {
      front = true;
      if (!line) void reconnect();
    },

    pause() {
      front = false;
      // While pairing I may look at something else for a moment.
      if (get().mac) hangUp();
    },

    look(place) {
      looking = place;
      markSeen();
    },

    loadRoom: (roomId) =>
      load(
        () => ask({ op: "messages", roomId, before: null, limit: PAGE }, "messages"),
        ({ messages }) =>
          set((s) => ({
            timelines: {
              ...s.timelines,
              [roomId]: {
                messages: current(messages, (m) => m.roomId === roomId && m.threadId === null),
                more: messages.length === PAGE,
              },
            },
          })),
      ),

    async loadOlder(roomId) {
      const timeline = get().timelines[roomId];
      const before = timeline?.messages[0]?.id;
      if (!timeline?.more || !before) return;
      await load(
        () => ask({ op: "messages", roomId, before, limit: PAGE }, "messages"),
        ({ messages }) =>
          set((s) => {
            const now = s.timelines[roomId];
            // Loaded again meanwhile.
            if (now?.messages[0]?.id !== before) return s;
            const older = messages.filter((m) => fresh.get(m.id) !== null).map((m) => fresh.get(m.id) ?? m);
            return {
              timelines: {
                ...s.timelines,
                [roomId]: { messages: [...older, ...now.messages], more: messages.length === PAGE },
              },
            };
          }),
      );
    },

    loadThread: (threadId) =>
      load(
        () => ask({ op: "thread", threadId }, "messages"),
        ({ messages }) =>
          set((s) => ({
            threads: {
              ...s.threads,
              [threadId]: current(messages, (m) => m.id === threadId || m.threadId === threadId),
            },
          })),
      ),

    async loadChats(roomId) {
      try {
        const { chats } = await ask({ op: "chats", roomId }, "chats");
        set((s) => ({ chats: { ...s.chats, [roomId]: chats } }));
      } catch (error) {
        tell(error);
      }
    },

    loadLatest: (roomId) =>
      load(
        () => ask({ op: "messages", roomId, before: null, limit: 1 }, "messages"),
        ({ messages }) =>
          set((s) => ({
            latest: {
              ...s.latest,
              [roomId]: current(messages, (m) => m.roomId === roomId && m.threadId === null).at(-1) ?? null,
            },
          })),
      ),

    async openDm(agentId) {
      try {
        const { room } = await ask({ op: "openDm", agentId }, "room");
        on({ kind: "room", room });
        return room.id;
      } catch (error) {
        tell(error);
        return null;
      }
    },

    post(place, body, photos = []) {
      const item: Outgoing = {
        ...place,
        postId: device.newId(),
        body,
        photos,
        attachmentIds: [],
        failed: null,
        arrived: false,
      };
      set((s) => ({ outbox: [...s.outbox, item] }));
      return deliver(item);
    },

    async postAgain(postId) {
      const item = get().outbox.find((o) => o.postId === postId);
      if (!item) return;
      change(postId, { failed: null });
      await deliver(item);
    },

    discard: (postId) => set((s) => ({ outbox: s.outbox.filter((o) => o.postId !== postId) })),

    async stop(place) {
      const runs = runsIn(get().active, place);
      await Promise.all(runs.map((run) => ask({ op: "stop", messageId: run.messageId }, "done").catch(tell)));
    },

    async retry(messageId) {
      await ask({ op: "retry", messageId }, "done").catch(tell);
    },

    async respond(permissionId, allow) {
      try {
        await ask({ op: "respond", permissionId, allow }, "done");
        on({ kind: "askClosed", id: permissionId });
      } catch (error) {
        tell(error);
        // Answered elsewhere, or taken back: show what waits now.
        if (error instanceof Refused) await loadHome();
      }
    },

    async tick(listId, index, done) {
      try {
        const { message } = await ask({ op: "tickTodo", listId, index, done }, "message");
        put(message);
      } catch (error) {
        tell(error);
      }
    },

    async reach(roomId, messageId) {
      for (let page = 0; page < PAGES_BACK; page++) {
        const timeline = get().timelines[roomId];
        if (timeline?.messages.some((m) => m.id === messageId)) return true;
        const first = timeline?.messages[0]?.id;
        // Ids sort by time: it would be here if it still existed.
        if (!timeline?.more || !first || first < messageId) return false;
        await get().loadOlder(roomId);
        if (get().timelines[roomId]?.messages[0]?.id === first) return false;
      }
      return false;
    },

    file(attachmentId) {
      const kept = files.get(attachmentId);
      if (kept) return kept;
      const turn = filing.then(async () => (await ask({ op: "file", attachmentId }, "file")).data);
      filing = turn.catch(() => files.delete(attachmentId));
      keepFile(attachmentId, turn);
      return turn;
    },

    artifact: async (id) => (await ask({ op: "artifact", id, version: null }, "artifact")).content,

    search: async (query) => (await ask({ op: "search", query }, "found")).hits,

    say: (notice) => set({ notice }),
  };
});
