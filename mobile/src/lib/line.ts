import { type Bytes, join } from "@/lib/bytes";
import { type Cipher, Handshake } from "@/lib/noise";
import type { MacAddress } from "@/lib/pairing";
import type { Answer, Ask, Event, ToPhone } from "@/lib/types";

/** Raised together with `VERSION` in crates/remote/src/protocol.rs. */
const VERSION = 1;
const WRONG_VERSION = 4001;
/** The most text in one encrypted message; the Mac allows no more. */
const PART = 65_000;
const OPEN_TIME = 6_000;
const ANSWER_TIME = 8_000;
/** The Mac hangs up on a phone that is slower than 8 seconds; it refuses one it doesn't know at once. */
const LATE = 6_000;
/** I have a minute to say yes on the Mac. */
const CONFIRM_TIME = 65_000;
/** How long the Mac may be silent while it owes an answer. */
const ASK_TIME = 30_000;
/** Bytes a slow network carries in a millisecond: what I send gets that much more time. */
const SLOW = 100;
/** How long decrypting may keep the screen waiting. */
const BUSY = 8;

export type ProblemKind =
  /** No answer: the Mac is off, asleep, on another network, or Goni isn't running. */
  | "unreachable"
  /** It answered but would not let this phone in: a used code, or a removed phone. */
  | "refused"
  /** I said no on the Mac. */
  | "declined"
  /** One of the two apps is too old. */
  | "update";

export class Problem extends Error {
  constructor(readonly kind: ProblemKind) {
    super(kind);
  }
}

/** The Mac understood but won't do it; the message says why. */
export class Refused extends Error {}

export type Me = {
  /** My private key. */
  key: Bytes;
  name: string;
  random: (length: number) => Bytes;
};

const pause = () => new Promise<void>((done) => setTimeout(done, 0));

/** The messages of a socket, in order, from the moment it is made. */
class Frames {
  private queue: Bytes[] = [];
  private wake: (() => void) | null = null;
  /** The close code once it is closed. */
  closed: number | null = null;
  private readonly since = Date.now();

  constructor(readonly socket: WebSocket) {
    socket.binaryType = "arraybuffer";
    socket.onmessage = (e) => {
      // Text is never sent; an empty message fails to decrypt and ends the connection.
      this.queue.push(e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : new Uint8Array(0));
      this.wake?.();
    };
    socket.onclose = (e) => {
      this.closed = e.code ?? 1006;
      this.wake?.();
    };
  }

  /** Why it closed without a word: a busy phone or Mac must not look like a removed phone. */
  hungUp(): Problem {
    if (this.closed === WRONG_VERSION) return new Problem("update");
    return new Problem(Date.now() - this.since > LATE ? "unreachable" : "refused");
  }

  /** The next message, or `null` once closed. Throws `unreachable` after `ms`. */
  async next(ms?: number): Promise<Bytes | null> {
    const until = ms === undefined ? null : Date.now() + ms;
    for (;;) {
      const first = this.queue.shift();
      if (first) return first;
      if (this.closed !== null) return null;
      const left = until === null ? null : until - Date.now();
      if (left !== null && left <= 0) throw new Problem("unreachable");
      await new Promise<void>((done) => {
        const timer = left === null ? null : setTimeout(done, left);
        this.wake = () => {
          if (timer) clearTimeout(timer);
          done();
        };
      });
      this.wake = null;
    }
  }
}

/** Resolves with the open socket, or `null` when nobody answers there. */
function open(host: string, port: number): { frames: Frames; ready: Promise<boolean> } {
  const socket = new WebSocket(`ws://${host.includes(":") ? `[${host}]` : host}:${port}`);
  const frames = new Frames(socket);
  const ready = new Promise<boolean>((done) => {
    const timer = setTimeout(() => done(false), OPEN_TIME);
    const settle = (ok: boolean) => {
      clearTimeout(timer);
      done(ok);
    };
    const closed = socket.onclose;
    socket.onopen = () => settle(true);
    socket.onerror = () => settle(false);
    socket.onclose = (e) => {
      closed?.call(socket, e);
      settle(false);
    };
  });
  return { frames, ready };
}

/** An encrypted connection to my Mac. */
export class Line {
  private next = 1;
  private waiting = new Map<number, { done: (a: Answer) => void; fail: (e: Error) => void }>();
  private ended = false;
  private busySince = 0;
  private heard = 0;
  private saying: Promise<unknown> = Promise.resolve();
  onEvent: (event: Event) => void = () => {};
  onClosed: () => void = () => {};

  private constructor(
    private readonly frames: Frames,
    private readonly sender: Cipher,
    private readonly receiver: Cipher,
  ) {}

  /** Proves who I am, checks that it is my Mac, and waits to be let in. */
  static async shake(frames: Frames, mac: MacAddress, me: Me, secret: Bytes | null) {
    const start = new Uint8Array([VERSION, secret ? 0 : 1]);
    const shake = new Handshake({ me: me.key, mac: mac.key, fresh: me.random(32), secret, prologue: start });
    frames.socket.send(exact(join(start, shake.start())));
    const answer = await frames.next(ANSWER_TIME);
    if (!answer) throw frames.hungUp();
    let keys: ReturnType<Handshake["finish"]>;
    try {
      keys = shake.finish(answer);
    } catch {
      throw new Problem("refused");
    }
    const line = new Line(frames, keys.send, keys.receive);
    void line.say({ name: me.name });
    const first = await line.read(secret ? CONFIRM_TIME : ANSWER_TIME);
    if (first?.type === "declined") throw new Problem("declined");
    if (!first && !secret) throw frames.hungUp();
    if (first?.type !== "welcome") throw new Problem("refused");
    void line.follow();
    return { line, name: first.mac };
  }

  /** One message after another: the parts of two must not mix. Resolves with its size once it is sent. */
  private say(data: unknown): Promise<number> {
    const turn = this.saying.then(async () => {
      const all = new TextEncoder().encode(JSON.stringify(data));
      let began = Date.now();
      for (let at = 0; at < all.length && !this.ended; at += PART) {
        const more = at + PART < all.length ? 1 : 0;
        const plain = join(new Uint8Array([more]), all.subarray(at, at + PART));
        this.frames.socket.send(exact(this.sender.seal(plain)));
        if (more && Date.now() - began > BUSY) {
          // A photo must not freeze the screen.
          await pause();
          began = Date.now();
        }
      }
      return all.length;
    });
    this.saying = turn.catch(() => {});
    return turn;
  }

  /** `null` once closed. */
  private async read(ms?: number): Promise<ToPhone | null> {
    const parts: Bytes[] = [];
    for (;;) {
      const sealed = await this.frames.next(ms);
      if (!sealed) return null;
      this.heard = Date.now();
      const began = Date.now();
      const plain = this.receiver.open(sealed);
      this.busySince += Date.now() - began;
      if (this.busySince > BUSY) {
        // A long message must not freeze the screen.
        this.busySince = 0;
        await pause();
      }
      parts.push(plain.subarray(1));
      if (plain[0] !== 1) return JSON.parse(new TextDecoder().decode(join(...parts))) as ToPhone;
    }
  }

  private async follow() {
    try {
      for (;;) {
        const message = await this.read();
        if (!message) break;
        if (message.type === "event") {
          this.onEvent(message.event);
        } else if (message.type === "answer" || message.type === "refused") {
          const asked = this.waiting.get(message.id);
          this.waiting.delete(message.id);
          if (message.type === "answer") asked?.done(message.answer);
          else asked?.fail(new Refused(message.message));
        }
      }
    } catch {
      // Something that does not decrypt: this connection can't be trusted any more.
    }
    this.close();
  }

  /** Throws `Refused` with the Mac's reason, or `Problem` when the connection is lost. */
  ask(ask: Ask): Promise<Answer> {
    if (this.ended) return Promise.reject(new Problem("unreachable"));
    const id = this.next++;
    return new Promise((done, fail) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Silence means the connection is dead, even if the phone hasn't noticed. A large file may take long.
      const watch = (patience: number, since: number) => {
        const left = patience - (Date.now() - Math.max(since, this.heard));
        if (left <= 0) this.close();
        else timer = setTimeout(() => watch(patience, since), left);
      };
      const settle =
        <T>(then: (value: T) => void) =>
        (value: T) => {
          clearTimeout(timer);
          then(value);
        };
      this.waiting.set(id, { done: settle(done), fail: settle(fail) });
      this.say({ id, ask }).then(
        (size) => {
          if (this.waiting.has(id)) watch(ASK_TIME + size / SLOW, Date.now());
        },
        () => this.close(),
      );
    });
  }

  close() {
    if (this.ended) return;
    this.ended = true;
    this.frames.socket.close();
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    for (const { fail } of waiting) fail(new Problem("unreachable"));
    this.onClosed();
  }
}

/** The bytes alone: a view may sit in a larger buffer, which must not be sent. */
const exact = (bytes: Bytes): ArrayBuffer => bytes.slice().buffer as ArrayBuffer;

/** Tries every address of the Mac at once and keeps the first that is really my Mac. */
export async function connect(mac: MacAddress, me: Me, secret: Bytes | null = null) {
  const tries = mac.hosts.map((host) => open(host, mac.port));
  const pending = new Map(
    tries.map((t, i) => [i, t.ready.then((ok) => ({ i, ok, frames: t.frames }))] as const),
  );
  let problem = new Problem("unreachable");
  let kept: Frames | null = null;
  try {
    while (pending.size > 0) {
      const { i, ok, frames } = await Promise.race(pending.values());
      pending.delete(i);
      if (!ok) continue;
      try {
        const connected = await Line.shake(frames, mac, me, secret);
        kept = frames;
        return connected;
      } catch (error) {
        const found = error instanceof Problem ? error : new Problem("refused");
        // "Nobody there" says less than an answer from another address.
        if (found.kind !== "unreachable") problem = found;
        // Asking again at another address would not change these.
        if (found.kind === "declined" || found.kind === "update") throw found;
      }
    }
    throw problem;
  } finally {
    for (const { frames } of tries) if (frames !== kept) frames.socket.close();
  }
}
