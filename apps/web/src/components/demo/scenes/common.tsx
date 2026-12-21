"use client";
/* Shared helpers of the demo steps (D-028, D-051). */
import type { Busy, RunFn } from "@/components/demo/kit";
import type { ActionState } from "@/components/demo/kit";
import type { DemoSession } from "@/lib/demo/session";
import { BUILD_CLUSTER } from "@/lib/cluster";

export interface SceneProps {
  s: DemoSession;
  run: RunFn;
  busy: Busy | null;
  err: { id: string; message: string } | null;
  requestRestart: () => void;
}

/** State of one action: done, running, locked (prerequisite missing) or next. */
export function stateOf(id: string, done: boolean, ready: boolean, busy: Busy | null): ActionState {
  if (done) return "done";
  if (busy?.id === id) return "running";
  return ready ? "next" : "locked";
}
export const errFor = (err: SceneProps["err"], id: string) => (err?.id === id ? err.message : null);

/** Shown on actions that need the SDK client while the saved session reconnects. */
export const connecting = (s: DemoSession) => (s.payer && !s.client ? "Connecting to the cluster…" : null);

export const cluster = BUILD_CLUSTER === "devnet" ? "Solana devnet" : "a local validator (localnet)";

/** The amount Alice sends Bob in step 3 unless changed there (base units of the 6-decimal test mint). */
export const DEMO_AMOUNT = "250000";
/** Alice's second transfer, which lands while Bob's Apply uploads (step 5). */
export const LATE_AMOUNT = 40_000n;
/** Bob's optional deposit during his upload (step 5). */
export const LATE_DEPOSIT = 20_000n;
/** Alice's transfer after the restore (step 6). */
export const AGAIN_AMOUNT = 10_000n;
/** Each withdraw of step 8. */
export const WITHDRAW_AMOUNT = 10_000n;
