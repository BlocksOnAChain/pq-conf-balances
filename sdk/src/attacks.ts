/**
 * Attack lab: five real attacks that the program must reject (SPEC scene 7). Each one sends a
 * real transaction and returns the program's error, so callers can show the rejection.
 *
 *   tampered proof  -> ProofInvalid      (one flipped byte; the on-chain verifier rejects the
 *                                         session, so the transfer finds no Verified session)
 *   replay          -> StaleCommitment   (resend a transfer that already landed)
 *   redirect        -> WrongRecipient    (proof for Bob, sent to Carol's account)
 *   drain           -> CapExceeded       (withdraw more than deposits − withdrawals)
 *   too fast        -> RateLimited       (withdraw more than this window's share)
 */
import type { Address, Signature } from "@solana/kit";
import type { PqcbClient } from "./client.js";
import { transferIx, withdrawIx } from "./instructions.js";
import { PqcbTxError } from "./tx.js";
import type { AccountHandle } from "./wallet.js";

export type AttackName = "tamperedProof" | "replay" | "redirect" | "drain" | "tooFast";
export const ATTACK_EXPECTED: Record<AttackName, string> = {
  tamperedProof: "ProofInvalid",
  replay: "StaleCommitment",
  redirect: "WrongRecipient",
  drain: "CapExceeded",
  tooFast: "RateLimited",
};

export interface AttackResult {
  attack: AttackName;
  expected: string;
  got: string;
  rejected: boolean;
  /** Signatures of the setup transactions (proof upload and verification) that did land. */
  signatures: Signature[];
  /** The rejected transaction, landed on-chain as a failed transaction. */
  rejectedSignature?: Signature;
  logs: string[];
  detail: string;
}

async function expectReject(attack: AttackName, run: () => Promise<{ signatures: Signature[]; detail: string }>): Promise<AttackResult> {
  const expected = ATTACK_EXPECTED[attack];
  try {
    const r = await run();
    return { attack, expected, got: "accepted", rejected: false, signatures: r.signatures, logs: [], detail: r.detail };
  } catch (e) {
    if (e instanceof PqcbTxError) return { attack, expected, got: e.errorName, rejected: e.errorName === expected, signatures: [], rejectedSignature: e.signature, logs: e.logs, detail: e.message };
    throw e;
  }
}

export interface AttackContext {
  client: PqcbClient;
  /** Sender account with a balance (and an open channel to `bob`). */
  alice: AccountHandle;
  bob: Address;
  carol: Address;
  /** Alice's token account for withdrawals. */
  destination: Address;
}

/**
 * Run one attack (D-032: every proof goes through the on-chain streaming verifier). Each attack
 * uploads its proof into a verify session; the session is closed afterwards (rent refunded) if
 * the rejected instruction left it open.
 */
export async function runAttack(ctx: AttackContext, attack: AttackName): Promise<AttackResult> {
  return runAttackInner(ctx, attack);
}

async function runAttackInner(ctx: AttackContext, attack: AttackName): Promise<AttackResult> {
  const { client, alice } = ctx;
  const pid = client.programId;
  const land = { landFailures: true };

  switch (attack) {
    case "tamperedProof":
      return expectReject(attack, async () => {
        const prep = await client.prepareTransfer({ from: alice, to: ctx.bob, amount: 1n });
        const bad = prep.out.proof.slice();
        bad[bad.length >> 1]! ^= 1;
        // The honest proof's section table: the verifier itself must find the flipped byte.
        const r = await client.verifyAndSubmit("transfer", bad, prep.out.pubs, (v) => transferIx(pid, { ...prep.args, ...v }), { ...land, sectionsOf: prep.out.proof });
        return { signatures: r.signatures, detail: "tampered proof accepted" };
      });
    case "replay":
      return expectReject(attack, async () => {
        // A real 1-unit transfer lands first; then the same proof and instruction are sent again
        // (the proof verifies again on-chain; the stale commitment stops it).
        const prep = await client.prepareTransfer({ from: alice, to: ctx.bob, amount: 1n });
        const ok = await client.verifyAndSubmit("transfer", prep.out.proof, prep.out.pubs, (v) => transferIx(pid, { ...prep.args, ...v }));
        await client.commitTransfer(alice, ctx.bob, prep);
        const r = await client.verifyAndSubmit("transfer", prep.out.proof, prep.out.pubs, (v) => transferIx(pid, { ...prep.args, ...v }), land);
        return { signatures: [...ok.signatures, ...r.signatures], detail: "replay accepted" };
      });
    case "redirect":
      return expectReject(attack, async () => {
        const prep = await client.prepareTransfer({ from: alice, to: ctx.bob, amount: 1n });
        // Same proof and claimed recipient (Bob), but Carol's account is passed in.
        const r = await client.verifyAndSubmit("transfer", prep.out.proof, prep.out.pubs, (v) => transferIx(pid, { ...prep.args, recipient: ctx.carol, claimedRecipient: ctx.bob, ...v }), land);
        return { signatures: r.signatures, detail: "redirect accepted" };
      });
    case "drain":
      return expectReject(attack, async () => {
        const m = await client.getMint(alice.state.mintConfig);
        const tooMuch = m.depositsTotal - m.withdrawalsTotal + 1n;
        const prep = await client.prepareWithdraw({ account: alice, amount: 1n, destination: ctx.destination });
        const r = await client.verifyAndSubmit("withdraw", prep.out.proof, prep.out.pubs, (v) => withdrawIx(pid, { ...prep.args, amount: tooMuch, ...v }), land);
        return { signatures: r.signatures, detail: "drain accepted" };
      });
    case "tooFast": {
      return expectReject(attack, async () => {
        const m = await client.getMint(alice.state.mintConfig);
        const pool = m.depositsTotal - m.withdrawalsTotal;
        const limit = (pool * BigInt(m.rateLimitBps)) / 10_000n;
        const now = BigInt(Math.floor(Date.now() / 1000));
        const used = now >= m.windowStart + 3600n ? 0n : m.withdrawnInWindow;
        const amount = limit - used + 1n;
        if (amount > alice.balance) throw new Error(`tooFast needs a balance above ${amount}`);
        // A valid proof for an amount the account really holds - only the rate limit stops it.
        const prep = await client.prepareWithdraw({ account: alice, amount, destination: ctx.destination });
        const r = await client.verifyAndSubmit("withdraw", prep.out.proof, prep.out.pubs, (v) => withdrawIx(pid, { ...prep.args, ...v }), land);
        return { signatures: r.signatures, detail: `withdrew ${amount} past the limit` };
      });
    }
  }
}

export const ATTACKS: AttackName[] = ["tamperedProof", "replay", "redirect", "drain", "tooFast"];
