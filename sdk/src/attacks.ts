/**
 * Attack lab: six real attacks that the program must reject (SPEC scene 7). Each one sends a
 * real transaction and returns the program's error, so callers can show the rejection.
 *
 *   tampered proof  -> ProofInvalid      (one flipped byte; the on-chain verifier rejects the
 *                                         session, so the transfer finds no Verified session)
 *   replay          -> StaleCommitment   (resend a transfer that already landed)
 *   redirect        -> WrongRecipient    (proof for Bob, sent to Carol's account)
 *   drain           -> CapExceeded       (withdraw more than deposits − withdrawals)
 *   too fast        -> RateLimited       (withdraw more than this window's share)
 *   payload swap    -> ProofInvalid      (valid proof, recipient's sealed note replaced after
 *                                         proving: the note is bound through ctx, D-078)
 */
import type { Address, Signature } from "@solana/kit";
import type { PqcbClient } from "./client.js";
import { eq } from "./bytes.js";
import { MAX_PENDING } from "./constants.js";
import { transferIx, withdrawIx } from "./instructions.js";
import { PqcbTxError } from "./tx.js";
import type { AccountHandle } from "./wallet.js";

export type AttackName = "tamperedProof" | "replay" | "redirect" | "drain" | "tooFast" | "payloadSwap";
export const ATTACK_EXPECTED: Record<AttackName, string> = {
  tamperedProof: "ProofInvalid",
  replay: "StaleCommitment",
  redirect: "WrongRecipient",
  drain: "CapExceeded",
  tooFast: "RateLimited",
  payloadSwap: "ProofInvalid",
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

/** A setup step of an attack (prepare, a legitimate transfer) failed: the attack itself never ran. */
export class AttackSetupError extends Error {
  constructor(
    public attack: AttackName,
    public cause: unknown,
  ) {
    super(`Attack "${attack}" could not be set up: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "AttackSetupError";
  }
}

/**
 * Run an attack. `run` receives `final`, which wraps the attack's final transaction; only an
 * error from that transaction counts as the program's answer. Errors before it are setup
 * failures and are thrown as AttackSetupError.
 */
async function expectReject(
  attack: AttackName,
  run: (final: <T>(send: () => Promise<T>) => Promise<T>) => Promise<{ signatures: Signature[]; detail: string }>,
): Promise<AttackResult> {
  const expected = ATTACK_EXPECTED[attack];
  let inFinal = false;
  const final = <T>(send: () => Promise<T>) => {
    inFinal = true;
    return send();
  };
  try {
    const r = await run(final);
    return { attack, expected, got: "accepted", rejected: false, signatures: r.signatures, logs: [], detail: r.detail };
  } catch (e) {
    if (!inFinal) throw new AttackSetupError(attack, e);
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
 * Run one attack (D-035: every proof goes through the on-chain streaming verifier). Each attack
 * uploads its proof into a verify session; verifyAndSubmit closes the session (rent refunded) if
 * the rejected instruction left it open.
 */
export async function runAttack(ctx: AttackContext, attack: AttackName): Promise<AttackResult> {
  await preflight(ctx, attack);
  return runAttackInner(ctx, attack);
}

/**
 * Checks that make attacks safe to run in any order and any number of times (D-031). Nothing is
 * sent when one fails; the AttackSetupError says why.
 *  - Alice's local balance opening must match her on-chain commitment C; otherwise every proof
 *    would carry a stale C_old and the program would answer StaleCommitment for the wrong reason.
 *  - replay lands a real 1-unit transfer to Bob first, which appends a note to Bob's pending queue
 *    (transfer.rs: PendingFull once pending_count >= MAX_PENDING, checked before the session).
 *    A replay runs only while it leaves at least one free slot, so tamperedProof (also a transfer
 *    to Bob) still reaches the proof check and gets ProofInvalid.
 */
async function preflight(ctx: AttackContext, attack: AttackName): Promise<void> {
  const { client, alice } = ctx;
  const a = await client.getAccount(alice.address);
  if (!eq(client.core.commitBalance(alice.balance, alice.r), a.c))
    throw new AttackSetupError(attack, new Error("Alice's saved balance opening does not match her on-chain commitment (stale wallet state). Restart the demo for a fresh session."));
  if (attack === "replay" || attack === "tamperedProof" || attack === "payloadSwap") {
    // transfer.rs checks PendingFull before the proof session, so a full queue would also turn the
    // tampered proof's ProofInvalid into PendingFull. Replays therefore stop one note short.
    const bob = await client.getAccount(ctx.bob);
    const room = BigInt(MAX_PENDING) - bob.pendingCount;
    if ((attack === "tamperedProof" || attack === "payloadSwap") && room < 1n)
      throw new AttackSetupError(attack, new Error(`Bob's pending queue is full (${bob.pendingCount}/${MAX_PENDING} notes); the program would answer PendingFull before checking the proof. Restart the demo to run it again.`));
    if (attack === "replay" && room < 2n)
      throw new AttackSetupError(
        attack,
        new Error(`Bob's pending queue holds ${bob.pendingCount} of ${MAX_PENDING} notes. Each replay adds one, and a full queue would change other attacks' results, so no more replays can run in this session. Restart the demo to run it again.`),
      );
  }
  if (attack === "replay") {
    if (alice.balance < 1n) throw new AttackSetupError(attack, new Error("Alice's confidential balance is 0, so the replay's 1-unit transfer cannot be made."));
  }
}

async function runAttackInner(ctx: AttackContext, attack: AttackName): Promise<AttackResult> {
  const { client, alice } = ctx;
  const pid = client.programId;
  const land = { landFailures: true };

  switch (attack) {
    case "tamperedProof":
      return expectReject(attack, async (final) => {
        const prep = await client.prepareTransfer({ from: alice, to: ctx.bob, amount: 1n });
        const bad = prep.out.proof.slice();
        bad[bad.length >> 1]! ^= 1;
        // The honest proof's section table: the verifier itself must find the flipped byte.
        const r = await final(() => client.verifyAndSubmit("transfer", bad, prep.out.pubs, (v) => transferIx(pid, { ...prep.args, ...v }), { ...land, sectionsOf: prep.out.proof }));
        return { signatures: r.signatures, detail: "tampered proof accepted" };
      });
    case "replay":
      return expectReject(attack, async (final) => {
        // A real 1-unit transfer lands first; then the same proof and instruction are sent again
        // (the proof verifies again on-chain; the stale commitment stops it).
        const prep = await client.prepareTransfer({ from: alice, to: ctx.bob, amount: 1n });
        const ok = await client.verifyAndSubmit("transfer", prep.out.proof, prep.out.pubs, (v) => transferIx(pid, { ...prep.args, ...v }));
        await client.commitTransfer(alice, ctx.bob, prep);
        const r = await final(() => client.verifyAndSubmit("transfer", prep.out.proof, prep.out.pubs, (v) => transferIx(pid, { ...prep.args, ...v }), land));
        return { signatures: [...ok.signatures, ...r.signatures], detail: "replay accepted" };
      });
    case "redirect":
      return expectReject(attack, async (final) => {
        const prep = await client.prepareTransfer({ from: alice, to: ctx.bob, amount: 1n });
        // Same proof and claimed recipient (Bob), but Carol's account is passed in.
        const r = await final(() => client.verifyAndSubmit("transfer", prep.out.proof, prep.out.pubs, (v) => transferIx(pid, { ...prep.args, recipient: ctx.carol, claimedRecipient: ctx.bob, ...v }), land));
        return { signatures: r.signatures, detail: "redirect accepted" };
      });
    case "payloadSwap":
      return expectReject(attack, async (final) => {
        // The proof is valid and verifies on-chain for the honest statement; only the recipient's
        // sealed note is replaced afterwards (what a holder of the Ed25519 session key could do).
        const prep = await client.prepareTransfer({ from: alice, to: ctx.bob, amount: 1n });
        const swapped = prep.args.payload.slice();
        swapped[swapped.length - 1]! ^= 1;
        const r = await final(() => client.verifyAndSubmit("transfer", prep.out.proof, prep.out.pubs, (v) => transferIx(pid, { ...prep.args, payload: swapped, ...v }), land));
        return { signatures: r.signatures, detail: "swapped payload accepted" };
      });
    case "drain":
      return expectReject(attack, async (final) => {
        const m = await client.getMint(alice.state.mintConfig);
        const tooMuch = m.depositsTotal - m.withdrawalsTotal + 1n;
        const prep = await client.prepareWithdraw({ account: alice, amount: 1n, destination: ctx.destination });
        const r = await final(() => client.verifyAndSubmit("withdraw", prep.out.proof, prep.out.pubs, (v) => withdrawIx(pid, { ...prep.args, amount: tooMuch, ...v }), land));
        return { signatures: r.signatures, detail: "drain accepted" };
      });
    case "tooFast": {
      return expectReject(attack, async (final) => {
        const m = await client.getMint(alice.state.mintConfig);
        const pool = m.depositsTotal - m.withdrawalsTotal;
        const limit = (pool * BigInt(m.rateLimitBps)) / 10_000n;
        const now = BigInt(Math.floor(Date.now() / 1000));
        const used = now >= m.windowStart + 3600n ? 0n : m.withdrawnInWindow;
        const amount = limit - used + 1n;
        if (amount > alice.balance) throw new Error(`tooFast needs a balance above ${amount}`);
        // A valid proof for an amount the account really holds - only the rate limit stops it.
        const prep = await client.prepareWithdraw({ account: alice, amount, destination: ctx.destination });
        const r = await final(() => client.verifyAndSubmit("withdraw", prep.out.proof, prep.out.pubs, (v) => withdrawIx(pid, { ...prep.args, ...v }), land));
        return { signatures: r.signatures, detail: `withdrew ${amount} past the limit` };
      });
    }
  }
}

export const ATTACKS: AttackName[] = ["tamperedProof", "replay", "redirect", "drain", "tooFast", "payloadSwap"];
