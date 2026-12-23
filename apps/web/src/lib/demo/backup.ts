"use client";
/**
 * Alice's seed backup for the restore step: the 24 words (BIP-39 English encoding of the 32-byte
 * seed, `core.seedToWords`), kept in this browser's storage for the demo so the restore step works
 * after a reload. The balance opening (b, r) needs no backup: every balance change writes it to the
 * account on-chain, encrypted under a key derived from the seed (decryptable_state, D-080), and
 * `restoreAccount` reads it back from the seed alone. No key comes from an Ed25519 signature.
 */
import type { PqcbCore } from "@pqcb/sdk";

export interface Backup {
  /** The 24 words. Devnet/localnet demo keys only. */
  words: string;
}

export function makeBackup(core: PqcbCore, seed: Uint8Array): Backup {
  return { words: core.seedToWords(seed) };
}

/** Words → seed. A wrong or missing word fails the BIP-39 checksum or word-list check. */
export function seedFromWords(core: PqcbCore, words: string): Uint8Array {
  const w = words.trim().split(/\s+/).join(" ");
  if (w.split(" ").length !== 24) throw new Error(`Not a valid backup: expected 24 words, got ${w ? w.split(" ").length : 0}.`);
  try {
    return core.wordsToSeed(w);
  } catch {
    throw new Error("Not a valid backup: a word is wrong (unknown word or failed checksum).");
  }
}
