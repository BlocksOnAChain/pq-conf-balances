"use client";
/**
 * Alice's backup for the restore step (showcase, D-051): her seed, encrypted with the visitor's
 * passphrase (SDK `encryptSeed`: PBKDF2-SHA256 600,000 iterations, then AES-256-GCM), kept in this
 * browser's storage as a wallet would keep it in its own encrypted backup. The 24 words never change.
 * The balance opening (b, r) needs no backup since Stage 4: every balance change writes it to the
 * account on-chain, encrypted under a key derived from the seed (decryptable_state, D-079), and
 * `restoreAccount` reads it back from the seed alone. No key comes from an Ed25519 signature.
 */
import { decryptSeed, encryptSeed } from "@pqcb/sdk";

export interface Backup {
  /** `encryptSeed` blob (passphrase). */
  seed: string;
}

export async function makeBackup(seed: Uint8Array, passphrase: string): Promise<Backup> {
  return { seed: await encryptSeed(seed, passphrase) };
}

/** Passphrase → seed. A wrong passphrase fails AES-GCM authentication. */
export async function openBackup(b: Backup, passphrase: string): Promise<{ seed: Uint8Array }> {
  try {
    return { seed: await decryptSeed(b.seed, passphrase) };
  } catch {
    throw new Error("Wrong passphrase: the backup did not decrypt.");
  }
}
