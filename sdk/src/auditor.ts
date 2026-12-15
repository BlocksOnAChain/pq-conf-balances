/**
 * Auditor side: open each account's auditor channel (k_a, checked against A = H(k_a)), decrypt
 * every transfer's auditor ciphertext, and rebuild the supply to reconcile against the vault.
 *
 * Threshold auditor: SPEC §10 fallback "Demo key shares" - the auditor seed is split 2-of-3
 * (Shamir over GF(2^8)); any two shares rebuild it. One process holds all shares in the demo.
 */
import type { Address } from "@solana/kit";
import { decodeMintConfig, tokenAmount } from "./accounts.js";
import { addrBytes, concat, eq, fromB64, u32, words } from "./bytes.js";
import { decodeAmountAndRand, type PqcbCore } from "./core.js";
import { parseEvents, type PqcbEvent } from "./events.js";
import type { SolanaRpc } from "./tx.js";

export interface DecryptedTransfer {
  signature: string;
  slot: bigint;
  sender: Address;
  recipient: Address;
  amount: bigint | null;
  epoch: number | null;
  error?: string;
}

export interface AccountLedger {
  account: Address;
  deposits: bigint;
  received: bigint;
  sent: bigint;
  withdrawn: bigint;
  /** deposits + received − sent − withdrawn, as the auditor sees it. */
  balance: bigint;
  channelOk: boolean;
}

export interface Reconciliation {
  vault: bigint;
  rebuiltTotal: bigint;
  depositsTotal: bigint;
  withdrawalsTotal: bigint;
  ok: boolean;
  flagged: { account: Address; reason: string }[];
  accounts: AccountLedger[];
  transfers: DecryptedTransfer[];
}

export function createAuditor(a: { rpc: SolanaRpc; programId: Address; core: PqcbCore; seed?: Uint8Array; shares?: [Uint8Array, Uint8Array] }) {
  const { rpc, core } = a;
  const seed = a.seed ?? (a.shares ? core.combineShares(a.shares[0], a.shares[1]) : null);
  if (!seed) throw new Error("pqcb auditor: need a seed or two key shares");
  const cache = new Map<string, { slot: bigint; events: PqcbEvent[] }>();

  async function history(mintConfig: Address) {
    const sigs = await rpc.getSignaturesForAddress(mintConfig, { limit: 1000, commitment: "confirmed" }).send();
    const out: { signature: string; slot: bigint; events: PqcbEvent[] }[] = [];
    for (const s of [...sigs].reverse()) {
      if (s.err) continue;
      let c = cache.get(s.signature);
      if (!c) {
        const t = await rpc.getTransaction(s.signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" } as never).send();
        c = { slot: BigInt(t?.slot ?? 0), events: parseEvents((t?.meta?.logMessages ?? []) as string[]) };
        cache.set(s.signature, c);
      }
      out.push({ signature: s.signature, slot: c.slot, events: c.events });
    }
    return out;
  }

  async function mintInfo(mintConfig: Address) {
    const { value } = await rpc.getAccountInfo(mintConfig, { encoding: "base64", commitment: "confirmed" }).send();
    if (!value) throw new Error("pqcb auditor: mint config not found");
    const m = decodeMintConfig(fromB64((value.data as unknown as [string, string])[0]));
    const v = await rpc.getAccountInfo(m.vault, { encoding: "base64", commitment: "confirmed" }).send();
    return { m, vault: v.value ? tokenAmount(fromB64((v.value.data as unknown as [string, string])[0])) : 0n };
  }

  const auditor = {
    publicKey: core.viewPublicKey(seed),

    /** Decrypt every transfer of the mint (optionally only one epoch). */
    async decryptTransfers(o: { mint: Address; epoch?: number }) {
      const h = await history(o.mint);
      const keys = new Map<string, { ka: Uint32Array; epoch: number; ok: boolean }>();
      const out: DecryptedTransfer[] = [];
      for (const tx of h) {
        for (const e of tx.events) {
          if (e.type === "AuditorChannelOpened") {
            try {
              const ka = core.openAuditorChannel(seed, e.payload, concat(addrBytes(e.account), u32(e.epoch)));
              keys.set(e.account, { ka, epoch: e.epoch, ok: eq(core.auditorKeyCommitment(ka), e.a) });
            } catch {
              keys.set(e.account, { ka: new Uint32Array(8), epoch: e.epoch, ok: false });
            }
          } else if (e.type === "Transferred") {
            const k = keys.get(e.sender);
            if (o.epoch !== undefined && k?.epoch !== o.epoch) continue;
            const base = { signature: tx.signature, slot: tx.slot, sender: e.sender, recipient: e.recipient, epoch: k?.epoch ?? null };
            if (!k || !k.ok) {
              out.push({ ...base, amount: null, error: "no valid auditor channel for sender" });
              continue;
            }
            try {
              const d = decodeAmountAndRand(core.auditorDecrypt(k.ka, e.cOld, Uint32Array.from(words(e.ctAud))));
              // The note commitment must open with the decrypted amount and randomness.
              const ok = eq(core.commitNote(d.v, d.r), e.cm);
              out.push({ ...base, amount: ok ? d.v : null, ...(ok ? {} : { error: "decrypted amount does not open cm" }) });
            } catch (err) {
              out.push({ ...base, amount: null, error: String(err) });
            }
          }
        }
      }
      return { transfers: out, channels: [...keys.entries()].map(([account, k]) => ({ account: account as Address, epoch: k.epoch, ok: k.ok })) };
    },

    /** Rebuild every account's balance from public deposits/withdrawals and decrypted transfers. */
    async reconcileSupply(o: { mint: Address }): Promise<Reconciliation> {
      const { m, vault } = await mintInfo(o.mint);
      const h = await history(o.mint);
      const { transfers, channels } = await auditor.decryptTransfers({ mint: o.mint });
      const led = new Map<string, AccountLedger>();
      const get = (acc: Address) => {
        let l = led.get(acc);
        if (!l) {
          l = { account: acc, deposits: 0n, received: 0n, sent: 0n, withdrawn: 0n, balance: 0n, channelOk: false };
          led.set(acc, l);
        }
        return l;
      };
      for (const c of channels) get(c.account).channelOk = c.ok;
      for (const tx of h)
        for (const e of tx.events) {
          if (e.type === "Deposited") get(e.account).deposits += e.amount;
          if (e.type === "Withdrawn") get(e.account).withdrawn += e.amount;
        }
      const flagged: { account: Address; reason: string }[] = [];
      for (const t of transfers) {
        if (t.amount === null) {
          flagged.push({ account: t.sender, reason: `transfer ${t.signature.slice(0, 8)}…: ${t.error}` });
          continue;
        }
        get(t.sender).sent += t.amount;
        get(t.recipient).received += t.amount;
      }
      let total = 0n;
      for (const l of led.values()) {
        l.balance = l.deposits + l.received - l.sent - l.withdrawn;
        total += l.balance;
        if (l.balance < 0n) flagged.push({ account: l.account, reason: `spent ${-l.balance} more than it ever received (forged balance)` });
        if (!l.channelOk) flagged.push({ account: l.account, reason: "auditor channel missing or does not match A" });
      }
      const ok = flagged.length === 0 && total === vault && m.depositsTotal - m.withdrawalsTotal === vault;
      return { vault, rebuiltTotal: total, depositsTotal: m.depositsTotal, withdrawalsTotal: m.withdrawalsTotal, ok, flagged, accounts: [...led.values()], transfers };
    },
  };
  return auditor;
}

export type PqcbAuditor = ReturnType<typeof createAuditor>;
