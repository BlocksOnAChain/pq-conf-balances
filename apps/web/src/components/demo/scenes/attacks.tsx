"use client";
// ------------------------------------------------------------------ 7 Attack lab (D-031; "Run all", D-051; six since Stage 4)
import { useState } from "react";
import { ATTACKS, ATTACK_EXPECTED, type AttackName } from "@pqcb/sdk";
import { Button, LockIcon } from "@/components/ui";
import { Addr, Micro, Panel, REF, RunStatus, Step, type ActionState } from "@/components/demo/kit";
import type { DemoSession } from "@/lib/demo/session";
import { NumWord, numWord } from "@/lib/results";
import { connecting, errFor, type SceneProps } from "./common";

const ATTACK_TEXT: Record<AttackName, { title: string; what: string; rule: string }> = {
  tamperedProof: {
    title: "Tampered proof",
    what: "Flip one byte of a valid proof and upload it for the honest statement.",
    rule: "The on-chain verifier rejects the proof, so the transfer finds no verified session.",
  },
  replay: {
    title: "Replay",
    what: "Send a 1-unit transfer, then send the identical instruction again.",
    rule: "The program rejects any proof whose C_old is not the account's current commitment.",
  },
  redirect: {
    title: "Redirect",
    what: "Submit a proof made for Bob with Carol's account as the recipient.",
    rule: "The recipient and mint are bound into the proof's public inputs.",
  },
  drain: {
    title: "Drain beyond deposits",
    what: "Withdraw more than deposits minus withdrawals.",
    rule: "W + v ≤ D is checked before any token leaves the vault, independently of the proof.",
  },
  tooFast: {
    title: "Withdraw too fast",
    what: "A valid proof for more than this hour's 5% share of the pool.",
    rule: "The per-window rate limit is checked before any token leaves the vault.",
  },
  payloadSwap: {
    title: "Swap the recipient's note",
    what: "Replace Bob's sealed note in a transfer whose proof verified for the original note.",
    rule: "Every non-proof byte, the sealed note included, is hashed into the proof's public input ctx.",
  },
};

type AttackOutcome = { got: string; rejected: boolean; rejectedSignature?: string; expected: string };

/** One attack, paid by the demo key; its outcome is recorded. */
async function runOne(s: DemoSession, a: AttackName) {
  await s.checkFeePayer(); // every run: the demo key must be able to pay rent and fees
  const alice = await s.handle("Alice");
  if (a !== "tamperedProof" && a !== "drain") await s.client!.ensureChannel(alice!, s.personas.Alice!.owner, s.personas.Bob!.account!);
  const res = await (await import("@pqcb/sdk")).runAttack({ client: s.client!, alice: alice!, bob: s.personas.Bob!.account!, carol: s.personas.Carol!.account!, destination: s.personas.Alice!.token! }, a);
  if (res.rejectedSignature) s.record(`Attack ${a}: rejected with ${res.got}`, res.rejectedSignature);
  s.setOutcome(`attack:${a}`, { got: res.got, rejected: res.rejected, rejectedSignature: res.rejectedSignature, expected: res.expected } satisfies AttackOutcome);
  s.mark(`attack:${a}`);
}

export function AttackLab({ s, run, busy, err }: SceneProps) {
  const [current, setCurrent] = useState<AttackName | null>(null);
  const runningAll = busy?.id === "attack:all";
  const ready = !!s.client && !!s.personas.Carol?.account && !!s.personas.Alice?.account;
  const returned = s.done("returned");
  const rejected = ATTACKS.filter((a) => s.outcome<AttackOutcome>(`attack:${a}`)?.rejected).length;
  return (
    <Step
        basis={
          <>
            Implementation design, Security properties. The tampered proof is caught by the on-chain Plonky3 verifier; the other rules are enforced by the program
            itself.
          </>
        }
        refs={[REF.designSecurity, REF.designCircuits, REF.docsDefence, REF.docsErrors]}
        lead={
          <>
        {NumWord(ATTACKS.length)} transactions built to break the rules. Each lands on-chain as a failed transaction carrying the program&apos;s error.
          </>
        }

        testid="details-7"
        exhibit={
          <Panel testid="scoreboard">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
              <p className="text-sm text-muted">Run the {numWord(ATTACKS.length)} in a row, or one at a time.</p>
              <Button
                testid="attack-all"
                disabled={!ready || returned || !!busy}
                onClick={() =>
                  run("attack:all", `Running all ${numWord(ATTACKS.length)} attacks`, async (p) => {
                    try {
                      for (const [i, a] of ATTACKS.entries()) {
                        setCurrent(a);
                        p("prepare", i / ATTACKS.length, { label: `Attack ${i + 1} of ${ATTACKS.length}: ${ATTACK_TEXT[a].title}` });
                        await runOne(s, a);
                      }
                    } finally {
                      setCurrent(null);
                    }
                  })
                }
              >
                Run all {numWord(ATTACKS.length)}
              </Button>
            </div>
            {runningAll && busy && (
              <div className="border-b border-white/[0.06] px-5 py-3">
                <RunStatus busy={busy} />
              </div>
            )}
            {errFor(err, "attack:all") && (
              <div role="alert" className="mx-5 my-3 rounded-md border border-bad/40 bg-bad/[0.08] px-3 py-2 text-sm text-bad" data-testid="error">
                {errFor(err, "attack:all")}
              </div>
            )}
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.06] px-5 py-5">
              <h2 className="min-w-0 text-base font-semibold text-fg">{NumWord(ATTACKS.length)} rules, {numWord(ATTACKS.length)} attack transactions</h2>
              <div className="text-right">
                <div className="font-mono text-4xl leading-none text-fg" data-testid="attack-count">
                  {rejected}
                  <span className="text-subtle"> / {ATTACKS.length}</span>
                </div>
                <Micro className="mt-1.5">Rejected</Micro>
              </div>
            </div>
            <ol className="divide-y divide-white/[0.06]">
              {ATTACKS.map((a, i) => {
                const id = `attack:${a}` as const;
                const ran = s.done(id);
                const r = s.outcome<AttackOutcome>(id);
                const running = busy?.id === id || (runningAll && current === a);
                // Any order (D-031): every attack is available once the step is open; one runs at a time (busy).
                const state: ActionState = running ? "running" : !ready || returned ? "locked" : ran ? "rerun" : "next";
                const reason = returned ? "The demo key's SOL was returned to the faucet; restart the demo to run attacks again." : !ready ? connecting(s) : null;
                const error = errFor(err, id);
                const status = running ? "Running" : r ? (r.rejected ? "Rejected" : "Not rejected") : state === "next" ? "Ready" : "Waiting";
                return (
                  <li key={a} data-testid={`action-attack-${a}`} data-state={state} className={`px-5 py-4 ${running ? "bg-accent/[0.04]" : ""}`}>
                    <div className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 sm:grid-cols-[1.75rem_minmax(0,1fr)_auto]">
                      <span className="pt-0.5 font-mono text-[11px] text-subtle">{String(i + 1).padStart(2, "0")}</span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <h3 className={`text-[15px] font-semibold ${state === "locked" ? "text-muted" : "text-fg"}`}>{ATTACK_TEXT[a].title}</h3>
                          <span className="inline-flex items-center gap-1.5 text-[11px] text-subtle">
                            expects
                            <code className="rounded border border-white/[0.1] bg-ink px-1.5 py-0.5 font-mono text-[11.5px] text-fg/90">{ATTACK_EXPECTED[a]}</code>
                          </span>
                        </div>
                        <p className="mt-1 text-[13.5px] leading-6 text-muted">
                          {ATTACK_TEXT[a].what} {ATTACK_TEXT[a].rule}
                        </p>
                      </div>
                      <div className="col-start-2 mt-3 flex flex-wrap items-center gap-3 sm:col-start-3 sm:row-start-1 sm:mt-0 sm:justify-end">
                        <span
                          className={`inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.1em] ${r?.rejected && !running ? "text-ok" : r && !running ? "text-bad" : running ? "text-accent" : "text-subtle"}`}
                        >
                          {state === "locked" && !r ? <LockIcon className="h-3 w-3" /> : <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />}
                          {status}
                        </span>
                        {(
                          <Button
                            testid={`attack-${a}`}
                            variant={ran ? "secondary" : "primary"}
                            disabled={(state !== "next" && state !== "rerun") || !!busy}
                            onClick={() =>
                              run(id, `Running attack: ${ATTACK_TEXT[a].title}`, () => runOne(s, a))
                            }
                          >
                            {ran ? "Run again" : "Send attack"}
                          </Button>
                        )}
                      </div>
                    </div>
                    <div className="ml-[2.5rem] space-y-2 empty:hidden">
                      {state === "locked" && reason && (
                        <p className="mt-2 flex items-center gap-1.5 text-xs text-subtle">
                          <LockIcon className="h-3 w-3" /> {reason}
                        </p>
                      )}
                      {running && busy && !runningAll && (
                        <div className="mt-3">
                          <RunStatus busy={busy} />
                        </div>
                      )}
                      {error && (
                        <div role="alert" className="mt-3 rounded-md border border-bad/40 bg-bad/[0.08] px-3 py-2 text-sm text-bad" data-testid="error">
                          {error}
                        </div>
                      )}
                      {r && !running && (
                        <div className={`mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] ${r.rejected ? "text-ok" : "text-bad"}`} data-testid={`attack-result-${a}`}>
                          <span>
                            {r.rejected ? "✓ Rejected" : "✗ Not rejected"} with <span className="font-mono">{r.got}</span>
                          </span>
                          {r.rejectedSignature && (
                            <span className="text-xs text-muted">
                              Failed transaction <Addr s={s} value={r.rejectedSignature} kind="tx" />
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </Panel>
        }
      />
  );
}
