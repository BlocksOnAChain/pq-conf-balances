"use client";
// ------------------------------------------------------------------ 5 Apply, with a payment landing mid-upload (D-042 shown live; D-051)
import { useEffect, useState } from "react";
import { MAX_PENDING } from "@pqcb/sdk";
import { Button, Label } from "@/components/ui";
import { Action, Addr, REF, Stages, Step, WriteMetrics, toOutcome, type Busy, type WriteOutcome } from "@/components/demo/kit";
import { ApprovalsLabel, DeepDive, OneClickCard } from "@/components/demo/wallet-ui";
import { toOneClickOutcome, type Approvals, type DemoSession, type OneClickOutcome } from "@/lib/demo/session";
import { fmt } from "@/lib/results";
import { oneClickApprovals } from "./account";
import { LATE_AMOUNT, LATE_DEPOSIT, connecting, errFor, stateOf, type SceneProps } from "./common";
import type { TransferOutcome } from "./transfer";

export interface Apply1Outcome extends WriteOutcome {
  before: string;
  after: string;
  credited: string;
  applied: number;
  pendingBefore: number;
  pendingMid: number;
  pendingDepositsMid: string;
  pendingAfter: number;
  pendingDepositsAfter: string;
  deposit: boolean;
  late: { signature: string; amount: string; approvals: Approvals; oneClick: OneClickOutcome; txCount: number };
  lateDeposit?: string;
}
export interface Apply2Outcome extends WriteOutcome {
  before: string;
  after: string;
  credited: string;
  applied: number;
  pendingAfter: number;
  /** Pending deposits at the start of this Apply; all of them are credited with the notes. */
  deposits?: string;
}

/** Bob's 8 pending-note slots, read from his account on-chain (pendingCount). */
function useSlots(s: DemoSession, live: boolean): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    const bob = s.personas.Bob?.account;
    if (!s.client || !bob) return;
    let stop = false;
    const read = () =>
      s
        .client!.getAccount(bob)
        .then((a) => !stop && setN(Number(a.pendingCount)))
        .catch(() => undefined);
    read();
    const id = live ? setInterval(read, 1500) : undefined;
    return () => {
      stop = true;
      if (id) clearInterval(id);
    };
  }, [s, s.client, live, s.version]);
  return n;
}

function Slots({ n }: { n: number | null }) {
  return (
    <div className="space-y-2" data-testid="slots">
      <div className="flex items-baseline justify-between gap-2 text-xs text-subtle">
        <span>Bob&apos;s pending-note slots (on-chain)</span>
        <span className="font-mono" data-testid="slot-count">
          {n === null ? "-" : `${n} / ${MAX_PENDING}`}
        </span>
      </div>
      <div className="grid grid-cols-8 gap-1.5">
        {Array.from({ length: MAX_PENDING }, (_, i) => (
          <span key={i} className={`h-7 rounded-md border ${n !== null && i < n ? "border-accent/60 bg-accent/25" : "border-white/[0.1] bg-ink/40"}`} />
        ))}
      </div>
    </div>
  );
}

const STAGE: Record<string, string> = { prepare: "Preparing", prove: "Proving", upload: "Uploading", submit: "Submitting", done: "Landed" };

function Track({ who, t }: { who: string; t: { stage?: string; done?: number; total?: number } | null }) {
  return (
    <div className="rounded-lg border border-white/[0.08] bg-ink/40 px-3 py-2 text-[13px]" data-testid={`track-${who.toLowerCase().split(" ")[0]}`}>
      <span className="text-fg">{who}</span>
      <span className="ml-2 text-muted">{t?.stage ? STAGE[t.stage] ?? t.stage : "waiting"}</span>
      {t?.stage === "upload" && t.total ? <span className="ml-2 font-mono text-xs text-subtle">{`${t.done}/${t.total}`}</span> : null}
    </div>
  );
}

export function Race({ s, run, busy, err }: SceneProps) {
  const [withDeposit, setWithDeposit] = useState(false);
  const [bobTrack, setBobTrack] = useState<Busy | null>(null);
  const [aliceTrack, setAliceTrack] = useState<{ stage?: string; done?: number; total?: number } | null>(null);
  const one = s.done("applyBob");
  const two = s.done("applyBob2");
  const o1 = s.outcome<Apply1Outcome>("applyBob");
  const o2 = s.outcome<Apply2Outcome>("applyBob2");
  const t1 = s.outcome<TransferOutcome>("transfer");
  const racing = busy?.id === "applyBob";
  const slots = useSlots(s, !!busy && (busy.id === "applyBob" || busy.id === "applyBob2"));
  const ready = !!s.client && !!s.personas.Bob?.account;

  const apply1 = () =>
    run("applyBob", "Bob applies while Alice pays him", async (p) => {
      const c = s.client!;
      const bob = s.personas.Bob!;
      setAliceTrack(null);
      const before = await c.getBalance({ account: bob.account! });
      let late: Promise<Awaited<ReturnType<typeof c.transfer>>> | null = null;
      let lateDeposit: Promise<{ signature: string }> | null = null;
      const startLate = () => {
        late = c.transfer({
          from: s.personas.Alice!.account!,
          to: bob.account!,
          amount: LATE_AMOUNT,
          oneClick: { wallet: s.wallet() },
          onProgress: (stage, _pct, info) => setAliceTrack({ stage, done: info?.done, total: info?.total }),
        });
        // Bob's deposit is signed by Bob (owner) and paid by the demo key; no proof.
        if (withDeposit) lateDeposit = c.deposit({ account: bob.account!, owner: bob.owner, amount: LATE_DEPOSIT, source: bob.token });
        late.catch(() => undefined);
      };
      let mid = { pendingNotes: 0, pendingDeposits: 0n };
      const r = await c.applyPending({
        account: bob.account!,
        onProgress: (stage, pct, info) => {
          p(stage, pct, info);
          setBobTrack((b) => ({ ...(b ?? { id: "bob", label: "", t0: 0 }), stage, done: info?.done ?? b?.done, total: info?.total ?? b?.total }));
          if (stage === "upload" && !late) startLate();
        },
        // Runs after every other upload transaction of Bob's proof has landed, right before the one
        // that carries ApplyPendingBalance: wait for Alice's payment (and the optional deposit).
        beforeSubmit: async () => {
          await late;
          await lateDeposit;
          const m = await c.getBalance({ account: bob.account! });
          mid = { pendingNotes: m.pendingNotes, pendingDeposits: m.pendingDeposits };
        },
      });
      const t2 = await late!;
      const dep = withDeposit ? await lateDeposit! : null;
      s.record(`Alice → Bob transfer mid-upload, one-click (${t2.txCount} txs)`, t2.signature, t2.computeUnits);
      if (dep) s.record(`Bob: Deposit ${fmt(Number(LATE_DEPOSIT))} mid-upload`, dep.signature as never);
      s.record(`Bob: ApplyPendingBalance (${r.txCount} txs)`, r.signature, r.computeUnits);
      const after = await c.getBalance({ account: bob.account! });
      s.setOutcome("applyBob", {
        ...toOutcome(r),
        before: before.balance.toString(),
        after: after.balance.toString(),
        credited: r.credited.toString(),
        applied: r.applied,
        pendingBefore: before.pendingNotes,
        pendingMid: mid.pendingNotes,
        pendingDepositsMid: mid.pendingDeposits.toString(),
        pendingAfter: after.pendingNotes,
        pendingDepositsAfter: after.pendingDeposits.toString(),
        deposit: withDeposit,
        late: { signature: t2.signature, amount: LATE_AMOUNT.toString(), approvals: oneClickApprovals(t2.oneClick!), oneClick: toOneClickOutcome(t2.oneClick!), txCount: t2.txCount },
        ...(dep ? { lateDeposit: dep.signature } : {}),
      } satisfies Apply1Outcome);
      s.mark("applyBob");
    });

  const apply2 = () =>
    run("applyBob2", "Bob applies again", async (p) => {
      const c = s.client!;
      const bob = s.personas.Bob!.account!;
      const before = await c.getBalance({ account: bob });
      const r = await c.applyPending({ account: bob, onProgress: p });
      const after = await c.getBalance({ account: bob });
      s.record(`Bob: ApplyPendingBalance again (${r.txCount} txs)`, r.signature, r.computeUnits);
      s.setOutcome("applyBob2", {
        ...toOutcome(r),
        before: before.balance.toString(),
        after: after.balance.toString(),
        credited: r.credited.toString(),
        applied: r.applied,
        pendingAfter: after.pendingNotes,
        deposits: before.pendingDeposits.toString(),
      } satisfies Apply2Outcome);
      s.mark("applyBob2");
    });

  return (
    <Step
      basis={
        <>
          Implementation design, Circuits: Apply pending balance. Apply consumes a fixed prefix of the stored pending slots, so a note that arrives during
          the upload stays pending. The demo holds Bob&apos;s last transaction with the SDK&apos;s <code>beforeSubmit</code> hook until Alice&apos;s payment has landed.
        </>
      }
      refs={[REF.designCircuits, REF.designState, REF.docsApply, REF.docsOneClick]}
      points={[
        <>Bob&apos;s proof covers the notes stored when he starts. It opens them and sets C_new = H(b + Σv ‖ r&apos;), with the sum below 2^64.</>,
        <>A note Bob cannot open can be skipped and is never credited, so a sender cannot block his account.</>,
        <>
          Notes wait in 8 fixed slots, so the account never grows. <b className="font-semibold text-fg">Late arrivals don&apos;t break an Apply</b>: they wait in the next free slot.
        </>,
      ]}
      lead={<>Bob folds his pending notes into his balance. While his proof uploads, Alice sends him a second payment; it lands in the middle of his upload.</>}
      actions={
        <>
          <Action
            n={1}
            testid="action-apply-bob"
            state={stateOf("applyBob", one, ready, busy)}
            reason={connecting(s)}
            error={errFor(err, "applyBob")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Bob applies; Alice pays him {fmt(Number(LATE_AMOUNT))} mid-upload <Label kind="onchain" />
              </span>
            }
            description={
              <>
                Bob&apos;s last transaction waits until Alice&apos;s transfer has landed, so the overlap is certain. On mainnet, arrivals are random. Bob&apos;s Apply is paid by the demo key;
                Alice&apos;s payment is one-click from her wallet.
              </>
            }
            control={
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-xs text-muted">
                  <input type="checkbox" data-testid="race-deposit" checked={withDeposit} disabled={!!busy} onChange={(e) => setWithDeposit(e.target.checked)} />
                  Optional: Bob also deposits {fmt(Number(LATE_DEPOSIT))} during his upload
                </label>
                <Button testid="apply-bob" disabled={!ready || !!busy} onClick={apply1}>
                  Start Bob&apos;s Apply
                </Button>
              </div>
            }
            outcome={
              racing ? (
                <div className="space-y-2">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Track who="Bob's Apply" t={bobTrack} />
                    <Track who="Alice's payment" t={aliceTrack} />
                  </div>
                </div>
              ) : one && o1 ? (
                <div className="space-y-3" data-testid="outcome-apply-bob">
                  <Stages complete />
                  <ul className="space-y-1 text-sm text-muted" data-testid="race-facts">
                    <li>
                      Slots: {fmt(o1.pendingBefore)} pending at the start → {fmt(o1.pendingMid)} when Alice&apos;s payment landed mid-upload
                      {o1.deposit ? ` (and ${fmt(Number(o1.pendingDepositsMid))} in pending deposits)` : ""} → {fmt(o1.pendingAfter)} after the Apply.
                    </li>
                    <li data-testid="race-credited">
                      The Apply applied {fmt(o1.applied)} {o1.applied === 1 ? "note" : "notes"} and credited {fmt(Number(o1.credited))}
                      {t1 ? ` (the ${fmt(Number(t1.amount))} from step 4)` : ""}. The late {fmt(Number(o1.late.amount))} stays pending
                      {BigInt(o1.pendingDepositsAfter || "0") > 0n ? `, and so does Bob's ${fmt(Number(o1.pendingDepositsAfter))} deposit: both arrived after his proof was made` : ""}.
                    </li>
                  </ul>
                  <div className="flex flex-wrap items-baseline gap-3 font-mono text-2xl" data-testid="bob-balance">
                    {fmt(Number(o1.before))} <span className="text-subtle">→</span> <span className="text-ok">{fmt(Number(o1.after))}</span>
                  </div>
                  <div className="space-y-2 rounded-lg border border-white/[0.08] p-3">
                    <p className="text-sm text-muted">
                      Alice&apos;s payment, {fmt(Number(o1.late.amount))}: <Addr s={s} value={o1.late.signature} kind="tx" />
                    </p>
                    <ApprovalsLabel a={o1.late.approvals} testid="approvals-late" />
                    {o1.lateDeposit && (
                      <p className="text-sm text-muted" data-testid="late-deposit">
                        Bob&apos;s deposit, {fmt(Number(LATE_DEPOSIT))}: <Addr s={s} value={o1.lateDeposit} kind="tx" />
                      </p>
                    )}
                    <DeepDive title="One-click details of Alice's payment" testid="deep-late">
                      <OneClickCard r={o1.late.oneClick} s={s} testid="oneclick-late" />
                    </DeepDive>
                  </div>
                  <WriteMetrics r={o1} s={s} />
                </div>
              ) : null
            }
          />
          <Action
            n={2}
            testid="action-apply-bob2"
            state={stateOf("applyBob2", two, one && ready, busy)}
            error={errFor(err, "applyBob2")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Bob applies again <Label kind="onchain" />
              </span>
            }
            description={o1?.deposit ? "Credits the note and the deposit that arrived during the first Apply." : "Credits the note that arrived during the first Apply."}
            control={
              <Button testid="apply-bob2" disabled={!one || !ready || !!busy} onClick={apply2}>
                Apply again
              </Button>
            }
            outcome={
              busy?.id === "applyBob2" ? (
                <Stages busy={busy} />
              ) : two && o2 ? (
                <div className="space-y-3" data-testid="outcome-apply-bob2">
                  <p className="text-sm text-muted" data-testid="race-credited2">
                    Applied {fmt(o2.applied)} {o2.applied === 1 ? "note" : "notes"} and credited {fmt(Number(o2.credited))}. Pending notes left: {fmt(o2.pendingAfter)}.
                    {BigInt(o2.deposits ?? "0") > 0n
                      ? ` The ${fmt(Number(o2.credited))} is ${fmt(Number(BigInt(o2.credited) - BigInt(o2.deposits!)))} from the pending ${o2.applied === 1 ? "note" : "notes"} plus Bob's ${fmt(Number(o2.deposits))} pending deposit.`
                      : ""}
                  </p>
                  <div className="flex flex-wrap items-baseline gap-3 font-mono text-2xl" data-testid="bob-balance2">
                    {fmt(Number(o2.before))} <span className="text-subtle">→</span> <span className="text-ok">{fmt(Number(o2.after))}</span>
                  </div>
                  <p className="text-xs text-subtle">Read in this browser from Bob&apos;s local opening; on-chain only his commitment changed.</p>
                  <WriteMetrics r={o2} s={s} />
                </div>
              ) : null
            }
          />
        </>
      }
      exhibit={<Slots n={slots} />}
      testid="details-5"
      meta={o1?.signatures ? `${fmt(o1.signatures.length + (o2?.signatures?.length ?? 0))} transactions` : null}
      details={
        o1?.signatures ? (
          <ul className="max-h-48 space-y-1 overflow-auto pr-2">
            {[...o1.signatures, ...(o2?.signatures ?? [])].map((sig) => (
              <li key={sig}>
                <Addr s={s} value={sig} kind="tx" />
              </li>
            ))}
          </ul>
        ) : undefined
      }
    />
  );
}
