"use client";
/**
 * Alice's backup for the restore step (showcase, D-051). Two parts, both kept in this browser's
 * storage, as a wallet would keep them in its own encrypted backup:
 *  - the seed, encrypted with the visitor's passphrase (SDK `encryptSeed`: PBKDF2-SHA256 600,000
 *    iterations, then AES-256-GCM). The 24 words never change.
 *  - the balance opening (b, r), which changes with every balance update and cannot be rebuilt from
 *    the seed (r is fresh randomness and is never logged; SDK `restoreAccount`). It is encrypted
 *    under a key derived from the seed with HKDF-SHA256 (WebCrypto), so the demo can refresh it after
 *    each of Alice's balance changes without asking for the passphrase again. No key comes from an
 *    Ed25519 signature.
 */
import { decryptSeed, encryptSeed, fromHex, toHex } from "@pqcb/sdk";

const te = new TextEncoder();
const td = new TextDecoder();

export interface Opening {
  b: bigint;
  r: Uint32Array;
}

async function openingKey(seed: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", seed as BufferSource, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: te.encode("pqcb-demo") as BufferSource, info: te.encode("pqcb-demo/opening-backup/v1") as BufferSource },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptOpening(seed: Uint8Array, o: Opening): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const pt = te.encode(JSON.stringify({ b: o.b.toString(), r: Array.from(o.r) }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await openingKey(seed), pt as BufferSource));
  return JSON.stringify({ v: 1, kdf: "hkdf-sha256(seed)", iv: toHex(iv), ct: toHex(ct) });
}

export async function decryptOpening(seed: Uint8Array, blob: string): Promise<Opening> {
  const o = JSON.parse(blob) as { iv: string; ct: string };
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(o.iv) as BufferSource }, await openingKey(seed), fromHex(o.ct) as BufferSource);
  const j = JSON.parse(td.decode(pt)) as { b: string; r: number[] };
  return { b: BigInt(j.b), r: Uint32Array.from(j.r) };
}

export interface Backup {
  /** `encryptSeed` blob (passphrase). */
  seed: string;
  /** `encryptOpening` blob (key from the seed). */
  opening: string;
}

export async function makeBackup(seed: Uint8Array, passphrase: string, o: Opening): Promise<Backup> {
  return { seed: await encryptSeed(seed, passphrase), opening: await encryptOpening(seed, o) };
}

/** Passphrase → seed → opening. A wrong passphrase fails AES-GCM authentication. */
export async function openBackup(b: Backup, passphrase: string): Promise<{ seed: Uint8Array; opening: Opening }> {
  let seed: Uint8Array;
  try {
    seed = await decryptSeed(b.seed, passphrase);
  } catch {
    throw new Error("Wrong passphrase: the backup did not decrypt.");
  }
  return { seed, opening: await decryptOpening(seed, b.opening) };
}
