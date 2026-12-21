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

/** Plain-language explanation for transaction errors a visitor can hit (note 9). */
export function explainError(message: string): string {
  if (/InvalidAccountForFee|AccountNotFound|insufficient funds for fee|InsufficientFundsForFee/i.test(message))
    return `A fee payer cannot pay the transaction fee (${/InvalidAccountForFee|AccountNotFound|InsufficientFundsForFee/.exec(message)?.[0] ?? "no SOL"}). The demo key's or Alice's wallet's SOL was spent or returned to the faucet; restart the demo for a funded session.`;
  return message;
}
