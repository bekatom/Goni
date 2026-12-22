// The phone's side of Noise IK and IKpsk2 with 25519, ChaChaPoly and SHA-256 (Noise spec revision 34).
// Checked against published test vectors in noise.test.ts; the Mac uses the `snow` crate.
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { type Bytes, join } from "@/lib/bytes";

const NONE = new Uint8Array(0);

/** One direction's key and message counter. */
export class Cipher {
  private count = 0;

  constructor(private readonly key: Bytes) {}

  private nonce(): Bytes {
    if (this.count >= Number.MAX_SAFE_INTEGER) throw new Error("too many messages");
    const out = new Uint8Array(12);
    const view = new DataView(out.buffer);
    view.setUint32(4, this.count >>> 0, true);
    view.setUint32(8, Math.floor(this.count / 2 ** 32), true);
    return out;
  }

  seal(plain: Bytes, ad: Bytes = NONE): Bytes {
    const out = chacha20poly1305(this.key, this.nonce(), ad).encrypt(plain);
    this.count++;
    return out;
  }

  /** Throws when a single bit was changed, or a message is missing or repeated. */
  open(sealed: Bytes, ad: Bytes = NONE): Bytes {
    const out = chacha20poly1305(this.key, this.nonce(), ad).decrypt(sealed);
    this.count++;
    return out;
  }
}

type Keys = {
  /** My private key. */
  me: Bytes;
  /** The Mac's public key. */
  mac: Bytes;
  /** 32 new random bytes for each connection. */
  fresh: Bytes;
  /** The pairing code's secret; `null` once paired. */
  secret: Bytes | null;
  prologue: Bytes;
};

/** The handshake, started by the phone, which already knows the Mac's public key. */
export class Handshake {
  private hash: Bytes;
  private chain: Bytes;
  private cipher: Cipher | null = null;

  constructor(private readonly keys: Keys) {
    const name = new TextEncoder().encode(`Noise_IK${keys.secret ? "psk2" : ""}_25519_ChaChaPoly_SHA256`);
    this.hash = name.length <= 32 ? join(name, new Uint8Array(32 - name.length)) : sha256(name);
    this.chain = this.hash;
    this.mixHash(keys.prologue);
    this.mixHash(keys.mac);
  }

  private mixHash(data: Bytes) {
    this.hash = sha256(join(this.hash, data));
  }

  private mixKey(input: Bytes) {
    const out = hkdf(sha256, input, this.chain, undefined, 64);
    this.chain = out.slice(0, 32);
    this.cipher = new Cipher(out.slice(32));
  }

  private seal(plain: Bytes): Bytes {
    if (!this.cipher) throw new Error("no key yet");
    const out = this.cipher.seal(plain, this.hash);
    this.mixHash(out);
    return out;
  }

  private open(sealed: Bytes): Bytes {
    if (!this.cipher) throw new Error("no key yet");
    const out = this.cipher.open(sealed, this.hash);
    this.mixHash(sealed);
    return out;
  }

  /** Message 1: e, es, s, ss. */
  start(payload: Bytes = NONE): Bytes {
    const { me, mac, fresh, secret } = this.keys;
    const e = x25519.getPublicKey(fresh);
    this.mixHash(e);
    if (secret) this.mixKey(e);
    this.mixKey(x25519.getSharedSecret(fresh, mac));
    const s = this.seal(x25519.getPublicKey(me));
    this.mixKey(x25519.getSharedSecret(me, mac));
    return join(e, s, this.seal(payload));
  }

  /** Message 2: e, ee, se and the pairing secret. Throws unless the Mac has its private key (and the secret). */
  finish(message: Bytes): { payload: Bytes; send: Cipher; receive: Cipher } {
    const { me, fresh, secret } = this.keys;
    const e = message.slice(0, 32);
    if (e.length !== 32) throw new Error("short answer");
    this.mixHash(e);
    if (secret) this.mixKey(e);
    this.mixKey(x25519.getSharedSecret(fresh, e));
    this.mixKey(x25519.getSharedSecret(me, e));
    if (secret) {
      const out = hkdf(sha256, secret, this.chain, undefined, 96);
      this.chain = out.slice(0, 32);
      this.mixHash(out.slice(32, 64));
      this.cipher = new Cipher(out.slice(64));
    }
    const payload = this.open(message.slice(32));
    const keys = hkdf(sha256, NONE, this.chain, undefined, 64);
    return { payload, send: new Cipher(keys.slice(0, 32)), receive: new Cipher(keys.slice(32)) };
  }
}
