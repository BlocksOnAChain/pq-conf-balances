/**
 * Local wallet state for one confidential account: the seed (all keys derive from it), the
 * current balance opening (b, r), and channel chain keys. Kept client-side only. Everything here is
 * a cache of the seed and the chain: `restoreAccount` rebuilds the channels from the seed and the
 * logs (D-045) and the opening from the account's on-chain decryptable_state (D-079).
 */
import type { Address } from "@solana/kit";
import { fromHex, toHex } from "./bytes.js";

export interface Store {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

export function memoryStore(): Store {
  const m = new Map<string, string>();
  return {
    async get(k) {
      return m.get(k) ?? null;
    },
    async set(k, v) {
      m.set(k, v);
    },
  };
}

/** Browser localStorage store. The seed is encrypted with a passphrase (PBKDF2 + AES-GCM). */
export function localStorageStore(prefix = "pqcb:"): Store {
  return {
    async get(k) {
      return globalThis.localStorage?.getItem(prefix + k) ?? null;
    },
    async set(k, v) {
      globalThis.localStorage?.setItem(prefix + k, v);
    },
  };
}

export interface Channel {
  /** chain_0 as hex (re-derivable from the seed, D-045). Sender side: the root and the next index. */
  chain0: string;
  next: number;
}

export interface AccountState {
  address: Address;
  owner: Address;
  mintConfig: Address;
  underlyingMint: Address;
  seed: string; // hex
  b: string; // bigint decimal
  r: number[]; // 8 field elements
  epoch: number;
  /** Outgoing channels keyed by recipient account. */
  out: Record<string, Channel>;
  /** Incoming channel roots keyed by sender account (cached, reopened from the logged payloads). */
  in: Record<string, string>;
}

export class AccountHandle {
  constructor(public state: AccountState) {}
  get address(): Address {
    return this.state.address;
  }
  get owner(): Address {
    return this.state.owner;
  }
  get seed(): Uint8Array {
    return fromHex(this.state.seed);
  }
  get balance(): bigint {
    return BigInt(this.state.b);
  }
  get r(): Uint32Array {
    return Uint32Array.from(this.state.r);
  }
  setOpening(b: bigint, r: Uint32Array) {
    this.state.b = b.toString();
    this.state.r = Array.from(r);
  }
  toJSON(): string {
    return JSON.stringify(this.state);
  }
  static fromJSON(s: string): AccountHandle {
    return new AccountHandle(JSON.parse(s) as AccountState);
  }
}

export async function saveAccount(store: Store, h: AccountHandle) {
  await store.set(`account:${h.address}`, h.toJSON());
}

export async function loadAccount(store: Store, address: Address): Promise<AccountHandle | null> {
  const s = await store.get(`account:${address}`);
  return s ? AccountHandle.fromJSON(s) : null;
}

export const seedHex = (s: Uint8Array) => toHex(s);

// ------------------------------------------------------------------ passphrase encryption

const te = new TextEncoder();

/** Encrypt a seed with a passphrase: PBKDF2-SHA256 (600,000 iterations) → AES-256-GCM. */
export async function encryptSeed(seed: Uint8Array, passphrase: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, seed as BufferSource));
  return JSON.stringify({ v: 1, kdf: "pbkdf2-sha256-600000", salt: toHex(salt), iv: toHex(iv), ct: toHex(ct) });
}

export async function decryptSeed(blob: string, passphrase: string): Promise<Uint8Array> {
  const o = JSON.parse(blob) as { salt: string; iv: string; ct: string };
  const key = await deriveKey(passphrase, fromHex(o.salt));
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(o.iv) as BufferSource }, key, fromHex(o.ct) as BufferSource));
}

async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", te.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: 600_000 }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
