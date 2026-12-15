/**
 * Attack lab: five real attacks that the program must reject (SPEC scene 7). Each one sends a
 * real transaction and returns the program's error, so callers can show the rejection.
 *
 *   tampered proof  -> ProofInvalid      (one flipped byte; attestation is for the honest proof)
 *   replay          -> StaleCommitment   (resend a transfer that already landed)
 *   redirect        -> WrongRecipient    (proof for Bob, sent to Carol's account)
 *   drain           -> CapExceeded       (withdraw more than deposits − withdrawals)
 *   too fast        -> RateLimited       (withdraw more than this window's share)
 */
import type { Address, Signature } from "@solana/kit";
import type { PqcbClient } from "./client.js";
import { BUFFER_KIND } from "./constants.js";
import { closeProofBufferIx, transferIx, withdrawIx } from "./instructions.js";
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
  /** Signatures of the setup transactions (proof upload etc.) that did land. */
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
 * Run one attack. The rejected transaction leaves its proof buffer open, so afterwards the buffer
 * is closed (CloseProofBuffer) to refund its rent to the payer; on devnet that rent is most of
 * what an attack would otherwise cost.
 */
export async function runAttack(ctx: AttackContext, attack: AttackName): Promise<AttackResult> {
  const leftover: Address[] = [];
  const r = await runAttackInner(ctx, attack, leftover);
  for (const b of leftover) {
    try {
      const sent = await ctx.client.sender.send([closeProofBufferIx(ctx.client.programId, ctx.client.sender.payer, b)]);
      r.signatures.push(sent.signature);
    } catch {
      /* already closed */
    }
  }
  return r;
}

async function runAttackInner(ctx: AttackContext, attack: AttackName, leftover: Address[]): Promise<AttackResult> {
  const { client, alice } = ctx;
  const payer = client.sender.payer.address;
  const pid = client.programId;

  switch (attack) {
    case "tamperedProof":
      return expectReject(attack, async () => {
        const prep = await client.prepareTransfer({ from: alice, to: ctx.bob, amount: 1n });
        const att = await client.attest("transfer", prep.out.proof, prep.out.pubs); // honest proof
        const bad = prep.out.proof.slice();
        bad[bad.length >> 1]! ^= 1;
        const up = await client.sender.upload(BUFFER_KIND.transfer, bad, client.chunkBytes);
        leftover.push(up.buffer);
        await client.sender.send([att, transferIx(pid, { ...prep.args, buffer: up.buffer, payer })], { landFailures: true });
        return { signatures: up.signatures, detail: "tampered proof accepted" };
      });
    case "replay":
      return expectReject(attack, async () => {
        // A real 1-unit transfer lands first; then the identical instruction is sent again.
        const prep = await client.prepareTransfer({ from: alice, to: ctx.bob, amount: 1n });
        const att = await client.attest("transfer", prep.out.proof, prep.out.pubs);
        const up = await client.sender.upload(BUFFER_KIND.transfer, prep.out.proof, client.chunkBytes);
        await client.sender.send([att, transferIx(pid, { ...prep.args, buffer: up.buffer, payer })]);
        await client.commitTransfer(alice, ctx.bob, prep);
        const up2 = await client.sender.upload(BUFFER_KIND.transfer, prep.out.proof, client.chunkBytes);
        leftover.push(up2.buffer);
        await client.sender.send([att, transferIx(pid, { ...prep.args, buffer: up2.buffer, payer })], { landFailures: true });
        return { signatures: [...up.signatures, ...up2.signatures], detail: "replay accepted" };
      });
    case "redirect":
      return expectReject(attack, async () => {
        const prep = await client.prepareTransfer({ from: alice, to: ctx.bob, amount: 1n });
        const att = await client.attest("transfer", prep.out.proof, prep.out.pubs);
        const up = await client.sender.upload(BUFFER_KIND.transfer, prep.out.proof, client.chunkBytes);
        leftover.push(up.buffer);
        // Same proof and claimed recipient (Bob), but Carol's account is passed in.
        await client.sender.send([att, transferIx(pid, { ...prep.args, recipient: ctx.carol, claimedRecipient: ctx.bob, buffer: up.buffer, payer })], { landFailures: true });
        return { signatures: up.signatures, detail: "redirect accepted" };
      });
    case "drain":
      return expectReject(attack, async () => {
        const m = await client.getMint(alice.state.mintConfig);
        const tooMuch = m.depositsTotal - m.withdrawalsTotal + 1n;
        const prep = await client.prepareWithdraw({ account: alice, amount: 1n, destination: ctx.destination });
        const att = await client.attest("withdraw", prep.out.proof, prep.out.pubs);
        const up = await client.sender.upload(BUFFER_KIND.withdraw, prep.out.proof, client.chunkBytes);
        leftover.push(up.buffer);
        await client.sender.send([att, withdrawIx(pid, { ...prep.args, amount: tooMuch, buffer: up.buffer, payer })], { landFailures: true });
        return { signatures: up.signatures, detail: "drain accepted" };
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
        const att = await client.attest("withdraw", prep.out.proof, prep.out.pubs);
        const up = await client.sender.upload(BUFFER_KIND.withdraw, prep.out.proof, client.chunkBytes);
        leftover.push(up.buffer);
        await client.sender.send([att, withdrawIx(pid, { ...prep.args, buffer: up.buffer, payer })], { landFailures: true });
        return { signatures: up.signatures, detail: `withdrew ${amount} past the limit` };
      });
    }
  }
}

export const ATTACKS: AttackName[] = ["tamperedProof", "replay", "redirect", "drain", "tooFast"];
