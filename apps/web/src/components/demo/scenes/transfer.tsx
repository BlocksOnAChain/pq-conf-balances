"use client";
// ------------------------------------------------------------------ 3 Private transfer (one-click)
import { useEffect, useState } from "react";
import { toHex } from "@pqcb/sdk";
import { Button, Label } from "@/components/ui";
import { Action, Addr, Hex, KV, REF, Stages, Step, WriteMetrics, toOutcome } from "@/components/demo/kit";
import { ApprovalsLabel, OneClickCard } from "@/components/demo/wallet-ui";
import { toOneClickOutcome } from "@/lib/demo/session";
import { BUILD_CLUSTER, BUILD_TX_VERSION } from "@/lib/cluster";
import { INS, INS_DEVNET_V1, TX_SIZE, fmt } from "@/lib/results";
import { oneClickApprovals, type OneClickWriteOutcome } from "./account";
import { DEMO_AMOUNT, TRANSFER_CAP, amountProblem, connecting, errFor, stateOf, type SceneProps } from "./common";

export interface TransferOutcome extends OneClickWriteOutcome {
  amount: string;
  cm?: string;
  channelTxCount: number;
}

export function Transfer({ s, run, busy, err }: SceneProps) {
  const [amount, setAmount] = useState(DEMO_AMOUNT);
  const sent = s.done("transfer");
  const out = s.outcome<TransferOutcome>("transfer");
  // Alice's confidential balance from her wallet state, for the "more than her balance" reason.
  const [balance, setBalance] = useState<bigint | null>(null);
  useEffect(() => {
    if (sent) return;
    let stop = false;
    s.handle("Alice")
      .then((h) => !stop && setBalance(h ? BigInt(h.state.b) : null))
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [s, sent, s.version]);
  const problem = amountProblem(amount, TRANSFER_CAP, balance);
  const ok = problem === null;
  const go = () =>
    run("transfer", "Sending private transfer", async (p) => {
      const a = s.personas.Alice!;
      const r = await s.client!.transfer({ from: a.account!, to: s.personas.Bob!.account!, amount: BigInt(amount.trim()), onProgress: p, oneClick: { wallet: s.wallet() } });
      s.record(`Alice → Bob transfer, one-click (${r.txCount} txs)`, r.signature, r.computeUnits);
      s.setOutcome("transfer", { ...toOutcome(r), amount: BigInt(amount.trim()).toString(), cm: toHex(r.cm), channelTxCount: r.channelTxCount, approvals: oneClickApprovals(r.oneClick!), oneClick: toOneClickOutcome(r.oneClick!) } satisfies TransferOutcome);
      s.mark("transfer");
    });
  return (
    <Step
      basis={
        <>
          Implementation design, Circuits. The proof is verified on-chain by the streaming Plonky3 verifier program, split across transactions; the program then
          checks that C_old is current, binds the recipient and mint, and consumes the verified session. One approval: the wallet funds a per-operation session key, and leftover rent can only go back to the wallet.
        </>
      }
      refs={[REF.designFlow, REF.designCircuits, REF.docsTransfer, REF.docsOneClick, REF.docsStatus]}
      points={[
        <>Alice knows sk for her K = H(sk), her old commitment opens to her balance b, and the new commitment holds b − v.</>,
        <>0 ≤ v ≤ b &lt; 2^64, so no amount can wrap around the field.</>,
        <>The auditor ciphertext encrypts the same v, under the key Alice committed to as A.</>,
        <>
          The first payment to someone new also opens a private channel. <b className="font-semibold text-fg">It is still one approval</b>: the transfer itself logs the channel, bound to the
          proof, so the wallet signs only the funding.
        </>,
      ]}
      lead={
        <>
          Alice sends Bob an amount that never appears on-chain. Her browser proves, in one STARK, that the transfer is valid; the transaction replaces her balance commitment and stores a note
          commitment in Bob&apos;s next pending slot. The proof shows:
        </>
      }
      actions={
        <Action
          n={1}
          testid="action-transfer"
          state={stateOf("transfer", sent, !!s.client && !!s.personas.Bob?.account, busy)}
          reason={connecting(s)}
          error={errFor(err, "transfer")}
          busy={busy}
          title={
            <span className="flex flex-wrap items-center gap-2">
              Alice to Bob, amount hidden, one-click <Label kind="onchain" />
            </span>
          }
          description={
            BUILD_CLUSTER === "devnet" && BUILD_TX_VERSION === 1 && INS_DEVNET_V1
              ? `The ${fmt(INS.transfer.proof_bytes)}-byte proof (benchmark) is uploaded in chunks: ${fmt(INS_DEVNET_V1.transfer?.tx_count)} v1 transactions in the benchmarked devnet run, all signed by a session key.`
              : `The ${fmt(INS.transfer.proof_bytes)}-byte proof (benchmark) is uploaded in chunks: about ${fmt(INS.transfer.tx_count)} legacy transactions, all signed by a session key.`
          }
          control={
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs text-subtle">
                Amount (base units, at most {fmt(Number(TRANSFER_CAP))})
                <input
                  aria-label="Amount"
                  inputMode="numeric"
                  data-testid="transfer-amount"
                  aria-invalid={!ok}
                  aria-describedby={problem ? "transfer-amount-problem" : undefined}
                  className={`mt-1 block w-40 rounded-md border bg-ink px-3 py-2 font-mono text-sm text-fg disabled:text-subtle ${ok ? "border-white/10" : "border-warn/60"}`}
                  value={amount}
                  disabled={!!busy}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
              <Button testid="transfer" disabled={!s.personas.Bob?.account || !s.client || !!busy || !ok} onClick={go}>
                Prove and send
              </Button>
              {problem && !busy && (
                <p id="transfer-amount-problem" role="status" data-testid="transfer-amount-problem" className="basis-full text-xs text-warn">
                  {problem}
                </p>
              )}
            </div>
          }
          outcome={
            busy?.id === "transfer" ? (
              <Stages busy={busy} />
            ) : sent && out ? (
              <div className="space-y-3" data-testid="outcome-transfer">
                <Stages complete />
                <p className="text-sm text-muted">
                  Sent <span className="font-mono text-fg">{fmt(Number(out.amount))}</span> base units. On-chain it exists only inside a commitment and two ciphertexts. Opening Bob&apos;s channel took{" "}
                  {fmt(out.channelTxCount)} of the transactions.
                </p>
                <ApprovalsLabel a={out.approvals} testid="approvals-transfer" />
                <OneClickCard r={out.oneClick} s={s} testid="oneclick-transfer" />
                <WriteMetrics r={out} s={s} />
              </div>
            ) : null
          }
        />
      }
      testid="details-3"
      meta={out ? `${fmt(out.signatures?.length ?? out.txCount)} transactions · 1 commitment` : null}
      details={
        <>
          <KV
            rows={[
              ["Note commitment cm", out?.cm ? <Hex key="cm">{out.cm}</Hex> : "-"],
              ["Transaction size", BUILD_TX_VERSION === 1 ? `v1, up to ${fmt(TX_SIZE.v1)} bytes` : `legacy, up to ${fmt(TX_SIZE.legacy)} bytes`],
              ["Per-transfer payloads", "Recipient payload 61 B (sealed note); auditor ciphertext from the proof"],
            ]}
          />
          {out?.signatures && out.signatures.length > 0 && (
            <div>
              <div className="mb-2 text-xs text-subtle">All {fmt(out.signatures.length)} transactions of this transfer</div>
              <ul className="max-h-48 space-y-1 overflow-auto pr-2" data-testid="chunk-links">
                {out.signatures.map((sig) => (
                  <li key={sig}>
                    <Addr s={s} value={sig} kind="tx" />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      }
    />
  );
}
