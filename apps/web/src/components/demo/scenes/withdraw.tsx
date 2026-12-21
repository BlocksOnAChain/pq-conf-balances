"use client";
// ------------------------------------------------------------------ 8 Withdraw, and recover an abandoned one (D-050 findRecoverable / recoverAbandoned; D-051)
import { useEffect, useState, type ReactNode } from "react";
import { Button, Label } from "@/components/ui";
import { Action, Addr, KV, REF, Stages, Step, WriteMetrics, toOutcome } from "@/components/demo/kit";
import { ApprovalsLabel, DeepDive, OneClickCard } from "@/components/demo/wallet-ui";
import { toOneClickOutcome, type Approvals } from "@/lib/demo/session";
import { ONECLICK_DEVNET, fmt } from "@/lib/results";
import { oneClickApprovals, type OneClickWriteOutcome } from "./account";
import { WITHDRAW_AMOUNT, connecting, errFor, stateOf, type SceneProps } from "./common";

/** How many upload transactions land before the demo pauses the withdraw it abandons. */
const ABANDON_AFTER = 3;

interface AbandonOutcome {
  walletBefore: string;
  startedAt: number;
  /** Signing requests Alice's wallet received for the abandoned withdraw (counted in the page before it reloaded). */
  approvals?: Approvals;
  uploads?: number;
}
interface RecoverOutcome {
  found: { kind: string; address: string; lamports: string }[];
  foundLamports: string;
  recoveredLamports: string;
  signatures: string[];
  approvals: Approvals;
  walletFees: string;
  walletBefore: string;
  walletAfter: string;
  left: number;
}
interface WithdrawOutcome extends OneClickWriteOutcome {
  tokensBefore: string;
  tokensAfter: string;
}

export function WithdrawRecover({ s, run, busy, err }: SceneProps) {
  const [paused, setPaused] = useState<number | null>(null);
  const [found, setFound] = useState<{ accounts: { kind: string; address: string; lamports: bigint }[]; lamports: bigint } | null>(null);
  const abandoned = s.done("abandon");
  const recovered = s.done("recover");
  const withdrawn = s.done("withdraw");
  const ab = s.outcome<AbandonOutcome>("abandon");
  const rc = s.outcome<RecoverOutcome>("recover");
  const wd = s.outcome<WithdrawOutcome>("withdraw");
  const ready = !!s.client && !!s.personas.Alice?.account;

  // On load (after the reload too): what Alice's wallet can take back (D-050). Only when nothing runs.
  useEffect(() => {
    if (!s.client || !s.walletAddress || busy || !abandoned || recovered) return;
    let stop = false;
    s.client
      .findRecoverable(s.walletAddress)
      .then((f) => !stop && setFound(f))
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [s, s.client, busy, abandoned, recovered]);

  const abandon = () =>
    run("abandon", "Starting a withdraw to abandon", async (p) => {
      const walletBefore = await s.lamports(s.walletAddress!);
      const req0 = { ...s.walletLog };
      s.setOutcome("abandon", { walletBefore: walletBefore.toString(), startedAt: Date.now() } satisfies AbandonOutcome);
      await s.client!.withdraw({
        account: s.personas.Alice!.account!,
        amount: WITHDRAW_AMOUNT,
        destination: s.personas.Alice!.token!,
        onProgress: p,
        oneClick: { wallet: s.wallet() },
        // Stop after a few upload transactions, as if the tab closed now: the page reload below
        // destroys the in-memory session key, so nothing closes or sweeps its accounts.
        afterUpload: async (done) => {
          if (done < ABANDON_AFTER) return;
          s.setOutcome("abandon", {
            walletBefore: walletBefore.toString(),
            startedAt: Date.now(),
            uploads: done,
            approvals: { requests: s.walletLog.requests - req0.requests, transactions: s.walletLog.transactions - req0.transactions, oneClick: true },
          } satisfies AbandonOutcome);
          setPaused(done);
          await new Promise(() => undefined);
        },
      });
    });

  const closeTab = () => {
    s.mark("abandon");
    location.reload();
  };

  const recover = () =>
    run("recover", "Recovering stranded rent", async () => {
      const c = s.client!;
      const w = s.walletAddress!;
      const f = await c.findRecoverable(w);
      const r = await c.recoverAbandoned({ wallet: s.wallet() });
      for (const sig of r.signatures) s.record(`Alice's wallet: recover ${fmt(Number(r.lamports))} lamports of abandoned rent`, sig);
      const after = await s.lamports(w);
      const left = (await c.findRecoverable(w)).accounts.length;
      if (r.failed.length) throw new Error(`Recovery failed for ${r.failed.length} transaction(s): ${r.failed[0]!.error}`);
      s.setOutcome("recover", {
        found: f.accounts.map((x) => ({ kind: x.kind, address: x.address, lamports: x.lamports.toString() })),
        foundLamports: f.lamports.toString(),
        recoveredLamports: r.lamports.toString(),
        signatures: r.signatures,
        approvals: { requests: r.walletRequests, transactions: r.signatures.length, oneClick: true },
        walletFees: r.walletFees.toString(),
        walletBefore: ab?.walletBefore ?? "0",
        walletAfter: after.toString(),
        left,
      } satisfies RecoverOutcome);
      s.mark("recover");
    });

  const withdraw = () =>
    run("withdraw", "Withdrawing", async (p) => {
      const a = s.personas.Alice!;
      const before = await s.tokenBalance(a.token!);
      const r = await s.client!.withdraw({ account: a.account!, amount: WITHDRAW_AMOUNT, destination: a.token!, onProgress: p, oneClick: { wallet: s.wallet() } });
      s.record(`Alice: Withdraw ${fmt(Number(WITHDRAW_AMOUNT))}, one-click (${r.txCount} txs)`, r.signature, r.computeUnits);
      await s.refreshBackup();
      const after = await s.tokenBalance(a.token!);
      s.setOutcome("withdraw", { ...toOutcome(r), tokensBefore: before.toString(), tokensAfter: after.toString(), approvals: oneClickApprovals(r.oneClick!), oneClick: toOneClickOutcome(r.oneClick!) } satisfies WithdrawOutcome);
      s.mark("withdraw");
    });

  const netLoss = rc ? BigInt(rc.walletBefore) - BigInt(rc.walletAfter) : null;
  const abort = ONECLICK_DEVNET?.abort;

  return (
    <Step
      basis={
        <>
          This project&apos;s proposal. Verify sessions and proof buffers record the funding wallet as their refund address, and the refund key may only close them (D-050). The demo pauses the
          withdraw with the SDK&apos;s <code>afterUpload</code> hook so the reload happens mid-upload (D-051).
        </>
      }
      refs={[REF.docsWithdraw, REF.docsOneClick, REF.docsLimitations, REF.designSecurity]}
      points={[
        <>
          If the page dies mid-operation, the session key is gone with it. <b className="font-semibold text-fg">The rent is not lost</b>: Alice&apos;s wallet finds it and takes it back with one
          approval.
        </>,
        <>What stays lost is the session key&apos;s own small leftover (unspent fees and the rent-exempt minimum).</>,
        <>Then a real withdraw: the cap (W + v ≤ D) and the rate limit are checked before any token leaves the vault.</>,
      ]}
      lead={<>Alice starts a withdraw and closes the tab halfway through. After the reload her wallet recovers the stranded rent; then she withdraws for real.</>}
      actions={
        <>
          <Action
            n={1}
            testid="action-abandon"
            state={stateOf("abandon", abandoned, ready, busy)}
            reason={connecting(s)}
            error={errFor(err, "abandon")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Start a withdraw, then close the tab <Label kind="onchain" />
              </span>
            }
            description={`A one-click withdraw of ${fmt(Number(WITHDRAW_AMOUNT))}. The demo pauses it after ${ABANDON_AFTER} upload transactions; then you reload the page, which destroys the session key exactly as a closed tab would.`}
            control={
              <div className="flex flex-wrap items-center gap-3">
                <Button testid="abandon" disabled={!ready || !!busy} onClick={abandon}>
                  Start the withdraw
                </Button>
                {paused !== null && (
                  <Button testid="close-tab" variant="danger" onClick={closeTab}>
                    Close this tab now (reload)
                  </Button>
                )}
              </div>
            }
            outcome={
              busy?.id === "abandon" ? (
                <div className="space-y-2">
                  <Stages busy={busy} />
                  {paused !== null && (
                    <p className="text-sm text-warn" data-testid="paused">
                      Paused after {fmt(paused)} upload transactions. The session key holds the budget; its verify session holds most of it as rent.
                    </p>
                  )}
                </div>
              ) : abandoned && ab ? (
                <div className="space-y-2" data-testid="outcome-abandon">
                  <p className="text-sm text-muted">The page was reloaded mid-upload{ab.uploads ? `, after ${fmt(ab.uploads)} upload transactions` : ""}. The session key no longer exists anywhere.</p>
                  {ab.approvals && <ApprovalsLabel a={ab.approvals} testid="approvals-abandon" />}
                </div>
              ) : null
            }
          />
          <Action
            n={2}
            testid="action-recover"
            state={stateOf("recover", recovered, abandoned && ready, busy)}
            reason={abandoned ? connecting(s) : null}
            error={errFor(err, "recover")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Recover the stranded rent <Label kind="onchain" />
              </span>
            }
            description="findRecoverable lists the verify sessions and proof buffers whose refund address is Alice's wallet; recoverAbandoned closes them in one wallet request."
            control={
              <div className="space-y-3">
                {found && (
                  <p className="text-sm text-fg" data-testid="recoverable">
                    {found.accounts.length > 0
                      ? `${fmt(Number(found.lamports))} lamports stranded in ${found.accounts.length} account${found.accounts.length === 1 ? "" : "s"}, recoverable.`
                      : "Nothing stranded (no account names Alice's wallet as refund address)."}
                  </p>
                )}
                <Button testid="recover" disabled={!abandoned || !ready || !!busy} onClick={recover}>
                  Recover
                </Button>
              </div>
            }
            outcome={
              recovered &&
              rc && (
                <div className="space-y-2" data-testid="outcome-recover">
                  <KV
                    rows={[
                      ["Found", `${fmt(Number(rc.foundLamports))} lamports in ${rc.found.length} account(s): ${rc.found.map((f) => f.kind).join(", ") || "none"}`],
                      ["Recovered", <span key="r" data-testid="recovered-lamports">{fmt(Number(rc.recoveredLamports))} lamports</span>],
                      ["Alice's wallet", `${fmt(Number(rc.walletBefore))} before the withdraw → ${fmt(Number(rc.walletAfter))} now (lamports)`],
                      ["Lost in total", <span key="l" data-testid="net-loss">{netLoss !== null ? `${fmt(Number(netLoss))} lamports: the session key's leftover plus the wallet's own fees` : "-"}</span>],
                      ["Still recoverable", <span key="s" data-testid="recover-left">{fmt(rc.left)} accounts</span>],
                      ...rc.signatures.map((sig, i) => [`Recovery tx ${i + 1}`, <Addr key={sig} s={s} value={sig} kind="tx" />] as [ReactNode, ReactNode]),
                    ]}
                  />
                  {rc.approvals.requests > 0 && <ApprovalsLabel a={rc.approvals} testid="approvals-recover" />}
                </div>
              )
            }
          />
          <Action
            n={3}
            testid="action-withdraw"
            state={stateOf("withdraw", withdrawn, recovered && ready, busy)}
            error={errFor(err, "withdraw")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Withdraw {fmt(Number(WITHDRAW_AMOUNT))} for real, one-click <Label kind="onchain" />
              </span>
            }
            description="Proves the withdraw of a public amount to Alice's token account; tokens leave the vault."
            control={
              <Button testid="withdraw" disabled={!recovered || !ready || !!busy} onClick={withdraw}>
                Prove and withdraw
              </Button>
            }
            outcome={
              busy?.id === "withdraw" ? (
                <Stages busy={busy} />
              ) : withdrawn && wd ? (
                <div className="space-y-3" data-testid="outcome-withdraw">
                  <Stages complete />
                  <div className="flex flex-wrap items-baseline gap-3 font-mono text-2xl" data-testid="token-balance">
                    {fmt(Number(wd.tokensBefore))} <span className="text-subtle">→</span> <span className="text-ok">{fmt(Number(wd.tokensAfter))}</span>
                    <span className="text-sm text-muted">test tokens in Alice&apos;s token account</span>
                  </div>
                  <ApprovalsLabel a={wd.approvals} testid="approvals-withdraw" />
                  <OneClickCard r={wd.oneClick} s={s} testid="oneclick-withdraw" />
                  <WriteMetrics r={wd} s={s} />
                </div>
              ) : null
            }
          />
        </>
      }
      exhibit={
        <DeepDive title="Cancel instead of closing the tab" testid="deep-cancel">
          <p>
            A cancel (an AbortSignal) keeps the session key alive: it closes its verify session, whose rent goes to the wallet, and sweeps its own leftover back, so nothing is lost but fees.
          </p>
          {abort ? (
            <p data-testid="abort-measured">
              Measured on devnet (bench/results.json oneclick_devnet_v1.abort): funded {fmt(Number(abort.funded_lamports))}, rent returned {fmt(Number(abort.rent_returned_lamports))}, swept back{" "}
              {fmt(Number(abort.refunded_lamports))}, wallet net cost {fmt(Number(abort.wallet_net_cost_lamports))} lamports; session key at {fmt(Number(abort.session_key_final_lamports))}.
            </p>
          ) : null}
        </DeepDive>
      }
      testid="details-8"
      meta={rc ? `${rc.signatures.length} recovery transaction(s)` : null}
    />
  );
}
