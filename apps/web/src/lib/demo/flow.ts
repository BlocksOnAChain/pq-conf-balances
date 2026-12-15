/**
 * Demo ordering (D-026, user decision): the dependent scenes (0, 3, 4, 5, 6, 7) run strictly in
 * order; the explainer scenes (1, 2, 8) can be opened at any time. UI only: what each step sends
 * on-chain is unchanged.
 */
import { ATTACKS } from "@pqcb/sdk";
import type { DemoSession } from "@/lib/demo/session";

export const SCENE_TITLES = ["Connect", "Today's design", "Q-day replay", "Set up", "Private transfer", "Three views", "Apply", "Attack lab", "The bill"] as const;

/** Real, dependent scenes in the order they must be completed. */
export const SEQUENCE = [0, 3, 4, 5, 6, 7] as const;
export const EXPLAINERS = [1, 2, 8] as const;
export const isExplainer = (id: number) => (EXPLAINERS as readonly number[]).includes(id);

export function sceneDone(s: DemoSession, id: number): boolean {
  switch (id) {
    case 0:
      return s.done("connect") && s.done("pool");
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
    default:
      return false;
  }
}

/** Why a scene is locked, or null when it can be opened. */
export function lockReason(s: DemoSession, id: number): string | null {
  const k = (SEQUENCE as readonly number[]).indexOf(id);
  if (k <= 0) return null;
  for (let j = 0; j < k; j++) {
    const prev = SEQUENCE[j]!;
    if (!sceneDone(s, prev)) return `Complete ${SCENE_TITLES[prev]} first`;
  }
  return null;
}

/** The first dependent scene not yet completed (or the bill when everything is done). */
export function nextUnfinished(s: DemoSession): number {
  return SEQUENCE.find((id) => !sceneDone(s, id)) ?? 8;
}

/** Real steps completed, for the progress bar. */
export function progressCount(s: DemoSession): { done: number; total: number } {
  return { done: SEQUENCE.filter((id) => sceneDone(s, id)).length, total: SEQUENCE.length };
}
