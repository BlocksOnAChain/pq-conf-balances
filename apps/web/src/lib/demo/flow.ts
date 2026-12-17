/**
 * Demo ordering (D-028, user decision; replaces D-026's "explainers open any time"): all nine
 * steps, explainers included, are completed in a fixed order. Steps before the current one can be
 * reopened to review them; steps after it are locked. Once the whole flow is complete every step
 * can be opened. UI only: what each step sends on-chain is unchanged.
 */
import { ATTACKS } from "@pqcb/sdk";
import type { DemoSession } from "@/lib/demo/session";

export const STEP_TITLES = [
  "Session",
  "Today's design",
  "Harvest now, decrypt later",
  "Account setup",
  "Private transfer",
  "Three views",
  "Apply pending balance",
  "Attack lab",
  "Cost summary",
] as const;

export const LAST_STEP = STEP_TITLES.length - 1;

/** Explainer steps send no transactions; they are completed by reading them and continuing. */
export const EXPLAINERS = [1, 2, 8] as const;
export const isExplainer = (id: number) => (EXPLAINERS as readonly number[]).includes(id);

export function stepDone(s: DemoSession, id: number): boolean {
  switch (id) {
    case 0:
      return s.done("connect") && s.done("pool");
    case 1:
      return s.done("read:1");
    case 2:
      return s.done("read:2");
    case 3:
      return s.done("configure") && s.done("deposit") && s.done("applyAlice");
    case 4:
      return s.done("transfer");
    case 5:
      return s.done("views");
    case 6:
      return s.done("applyBob");
    case 7:
      return ATTACKS.every((a) => s.done(`attack:${a}`));
    case 8:
      return s.done("read:8");
    default:
      return false;
  }
}

/** The first step not yet completed, or null once the whole flow is complete. */
export function frontier(s: DemoSession): number | null {
  for (let id = 0; id <= LAST_STEP; id++) if (!stepDone(s, id)) return id;
  return null;
}

export const flowComplete = (s: DemoSession) => frontier(s) === null;

/** Why a step cannot be opened yet, or null when it can. */
export function lockReason(s: DemoSession, id: number): string | null {
  const f = frontier(s);
  if (f === null || id <= f) return null;
  return `Complete ${STEP_TITLES[f]} first`;
}

/** Where the demo opens: the current step, or the last step once the flow is complete. */
export const landingStep = (s: DemoSession) => frontier(s) ?? LAST_STEP;

export function progressCount(s: DemoSession): { done: number; total: number } {
  let done = 0;
  for (let id = 0; id <= LAST_STEP; id++) if (stepDone(s, id)) done++;
  return { done, total: LAST_STEP + 1 };
}
