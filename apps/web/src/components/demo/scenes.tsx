"use client";
/* The ten steps of /demo (D-028, showcase D-051). On-chain steps send transactions to this build's
   cluster (Solana devnet or localnet) and link to an explorer; simulated parts are labelled on
   screen. Each step leads with its key message; raw values sit in "Technical details" and longer
   explanations in collapsed deep dives. Actions run in order, once; completed actions show their
   recorded outcome. Only the attacks can be run again. Each step lives in ./scenes/. */
import type { ReactNode } from "react";
import type { LabelKind } from "@/components/ui";
import { STEP_TITLES } from "@/lib/demo/flow";
import type { SceneProps } from "./scenes/common";
import { Setup } from "./scenes/setup";
import { WhyPq } from "./scenes/why";
import { AccountSetup } from "./scenes/account";
import { Transfer } from "./scenes/transfer";
import { ThreeViews } from "./scenes/views";
import { Race } from "./scenes/race";
import { RestoreDisclose } from "./scenes/restore";
import { AttackLab } from "./scenes/attacks";
import { WithdrawRecover } from "./scenes/withdraw";
import { CostSummary } from "./scenes/cost";

export type { SceneProps } from "./scenes/common";

export const SCENES: { id: number; kind: LabelKind; C: (p: SceneProps) => ReactNode }[] = [
  { id: 0, kind: "onchain", C: Setup },
  { id: 1, kind: "simulation", C: WhyPq },
  { id: 2, kind: "onchain", C: AccountSetup },
  { id: 3, kind: "onchain", C: Transfer },
  { id: 4, kind: "onchain", C: ThreeViews },
  { id: 5, kind: "onchain", C: Race },
  { id: 6, kind: "onchain", C: RestoreDisclose },
  { id: 7, kind: "onchain", C: AttackLab },
  { id: 8, kind: "onchain", C: WithdrawRecover },
  { id: 9, kind: "measured", C: CostSummary },
];
export const sceneTitle = (id: number) => STEP_TITLES[id]!;

/** Readable text for the program errors a visitor can hit; the raw error stays in the browser console. */
const PROGRAM_ERRORS: Record<string, string> = {
  StaleCommitment: "The account changed after the proof was made, so the program refused the stale proof (StaleCommitment). Run the action again: it proves against the current balance.",
  ProofInvalid: "The program refused the proof: it does not verify against this transaction's data (ProofInvalid).",
  BufferIncomplete: "The proof upload was incomplete when the program read it (BufferIncomplete). Run the action again.",
  WrongMint: "The proof is for a different token pool (WrongMint).",
  WrongRecipient: "The proof names a different recipient than this transaction (WrongRecipient).",
  CapExceeded: "The withdrawal would take out more than was ever deposited into the pool (CapExceeded).",
  RateLimited: "The pool's withdrawal limit for the current window is used up (RateLimited). Try again later.",
  AccountFrozen: "The account is frozen (AccountFrozen).",
  NotApproved: "The account is not approved for this pool (NotApproved).",
  ConfidentialCreditsDisabled: "The recipient does not accept confidential credits (ConfidentialCreditsDisabled).",
  EpochMismatch: "The auditor key epoch changed since the proof was made (EpochMismatch). Run the action again.",
  PendingFull: "The recipient's pending inbox is full (PendingFull, 8 notes). The recipient must apply pending notes before more payments can land.",
  InboxClosed: "The recipient's inbox is closed to incoming payments (InboxClosed).",
  SenderNotAllowed: "The recipient's inbox accepts payments only from senders on its allow list (SenderNotAllowed).",
  Unauthorized: "The signer is not allowed to perform this action (Unauthorized).",
  Overflow: "The amount would overflow the balance (Overflow).",
  PendingMismatch: "The pending notes changed while the proof was made (PendingMismatch). Run the action again.",
};
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

/**
 * Plain-language explanation for an action's error (note 9). Known program, verifier and system
 * errors get a readable sentence; raw transaction errors never reach the page (they are logged to
 * the console by the caller). Messages the demo itself throws are already plain text and pass through.
 */
export function explainError(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  const named = e as { errorName?: unknown; logs?: unknown; cause?: unknown };
  const logs = Array.isArray(named?.logs) ? (named.logs as string[]) : [];
  const cause = named?.cause as { errorName?: unknown; logs?: unknown } | undefined;
  const name = typeof named?.errorName === "string" ? named.errorName : typeof cause?.errorName === "string" ? cause.errorName : null;
  const allLogs = logs.concat(Array.isArray(cause?.logs) ? (cause.logs as string[]) : []);
  if (/InvalidAccountForFee|AccountNotFound|insufficient funds for fee|InsufficientFundsForFee/i.test(message))
    return "A fee payer has no SOL left to pay the transaction fee. The demo key's or Alice's wallet's SOL was spent or returned to the faucet; restart the demo for a funded session.";
  // System program Transfer / CreateAccount: custom error 1 is "insufficient lamports".
  const systemFailed = allLogs.some((l) => l.startsWith(`Program ${SYSTEM_PROGRAM} failed`)) || allLogs.some((l) => /insufficient lamports/i.test(l));
  if (systemFailed || /insufficient lamports/i.test(message) || (allLogs.length === 0 && /^\{"InstructionError":\[0,\{"Custom":1\}\]\}/.test(name ?? message)))
    return "Alice's wallet or the demo key does not hold enough SOL for this action's budget (the rent for its proof upload, refunded afterwards, plus fees). Restart the demo for a funded session.";
  if (name && PROGRAM_ERRORS[name]) return PROGRAM_ERRORS[name]!;
  if (name?.startsWith("Verifier")) return `The on-chain verifier refused the proof upload (${name}). Run the action again; if it fails again, restart the demo.`;
  if (/^Proof upload to buffer/.test(message)) return "The proof upload failed part-way; its buffer was closed where possible and the rent refunded. Run the action again.";
  // Anything else that looks like a raw transaction or RPC error.
  if (/^\s*[{[]/.test(message) || /InstructionError|custom program error|TransactionError|SolanaError/.test(message))
    return "The transaction failed. The details are in the browser console; run the action again, or restart the demo if it keeps failing.";
  return message;
}
