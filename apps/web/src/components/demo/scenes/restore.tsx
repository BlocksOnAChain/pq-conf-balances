"use client";
// ------------------------------------------------------------------ 6 (shown as 7) Restore and disclose (SDK restoreAccount D-045, disclosure D-046; D-051)
import { useEffect, useState } from "react";
import { verifyDisclosure, type Disclosure, type PqcbEvent } from "@pqcb/sdk";
import { Button, Label } from "@/components/ui";
import { Action, Addr, REF, Stages, Step, toOutcome } from "@/components/demo/kit";
import { ApprovalsLabel, DeepDive, OneClickCard } from "@/components/demo/wallet-ui";
import { toOneClickOutcome } from "@/lib/demo/session";
import { BUILD_CLUSTER } from "@/lib/cluster";
import { fmt } from "@/lib/results";
import { oneClickApprovals, type OneClickWriteOutcome } from "./account";
import { AGAIN_AMOUNT, connecting, errFor, stateOf, type SceneProps } from "./common";
import type { Apply1Outcome } from "./race";
import type { TransferOutcome } from "./transfer";

interface RestoreOutcome {
  account: string;
  channels: number;
  openingRestored: boolean;
  balance: string;
}
interface AgainOutcome extends OneClickWriteOutcome {
  channelTxCount: number;
  amount: string;
}
interface DiscloseOutcome {
  disclosure: Disclosure;
  verified: { amount: string; slot: string; sender: string; recipient: string };
  negatives: { name: string; refused: boolean; error: string }[];
}

const FIELD_TEXT: Record<string, string> = {
  pqcbDisclosure: "format version",
  cluster: "informational",
  program: "the program that wrote the transfer",
  mintConfig: "the pool",
  signature: "the transfer transaction",
  sender: "Alice's account",
  recipient: "Bob's account",
  pendingIndex: "Bob's pending slot index",
  cm: "note commitment, on-chain",
  n: "ratchet index, clear in the sealed note",
  kn: "note key: opens this one payment only",
  amount: "the claimed amount; the verifier recomputes it",
};

export function RestoreDisclose({ s, run, busy, err }: SceneProps) {
  const [words, setWords] = useState("");
  const [local, setLocal] = useState<"open" | "missing" | null>(null);
  const wiped = s.done("wipe");
  const restored = s.done("restore");
  const again = s.done("sendAgain");
  const disclosed = s.done("disclose");
  const ro = s.outcome<RestoreOutcome>("restore");
  const ao = s.outcome<AgainOutcome>("sendAgain");
  const dz = s.outcome<DiscloseOutcome>("disclose");
  const t1 = s.outcome<TransferOutcome>("transfer");
  const late = s.outcome<Apply1Outcome>("applyBob")?.late;
  const ready = !!s.client && !!s.personas.Alice?.account;

  // What this browser can open of Alice right now (her local wallet state).
  useEffect(() => {
    s.handle("Alice")
      .then((h) => setLocal(h ? "open" : "missing"))
      .catch(() => setLocal(null));
  }, [s, s.version]);

  const restore = () =>
    run("restore", "Restoring Alice from her 24 words", async () => {
      const seed = await s.seedFromWords(words);
      // Seed only: the balance opening comes from the account's on-chain decryptable_state (D-080).
      const r = await s.client!.restoreAccount({ owner: s.walletAddress!, mint: s.mint!, seed });
      s.setOutcome("restore", { account: r.account.address, channels: r.channels, openingRestored: r.openingRestored, balance: r.account.balance.toString() } satisfies RestoreOutcome);
      s.mark("restore");
    });

  const sendAgain = () =>
    run("sendAgain", "Sending Bob a payment from the restored account", async (p) => {
      const r = await s.client!.transfer({ from: s.personas.Alice!.account!, to: s.personas.Bob!.account!, amount: AGAIN_AMOUNT, onProgress: p, oneClick: { wallet: s.wallet() } });
      s.record(`Alice → Bob after restore, one-click (${r.txCount} txs)`, r.signature, r.computeUnits);
      s.setOutcome("sendAgain", { ...toOutcome(r), amount: AGAIN_AMOUNT.toString(), channelTxCount: r.channelTxCount, approvals: oneClickApprovals(r.oneClick!), oneClick: toOneClickOutcome(r.oneClick!) } satisfies AgainOutcome);
      s.mark("sendAgain");
    });

  const disclose = () =>
    run("disclose", "Exporting and verifying a disclosure", async () => {
      const c = s.client!;
      if (!t1) throw new Error("No transfer from step 4 recorded.");
      const d = await c.exportDisclosure({ account: s.personas.Alice!.account!, signature: t1.signature, cluster: BUILD_CLUSTER });
      // As a stranger would: only an RPC, the WASM core and the program id. No wallet, no seed.
      const v = await verifyDisclosure({ rpc: c.sender.rpc, core: c.core, programId: c.programId, disclosure: d });
      const negatives: DiscloseOutcome["negatives"] = [];
      const refuse = async (name: string, x: Disclosure) => {
        try {
          await verifyDisclosure({ rpc: c.sender.rpc, core: c.core, programId: c.programId, disclosure: x });
          negatives.push({ name, refused: false, error: "accepted" });
        } catch (e) {
          negatives.push({ name, refused: true, error: e instanceof Error ? e.message : String(e) });
        }
      };
      // The same key against Alice's second payment (step 6), built from that transfer's public on-chain fields.
      if (late) {
        const batch = (await c.eventsFor(s.personas.Alice!.account!)).find((b) => b.signature === late.signature);
        const ev = batch?.events.find((e): e is Extract<PqcbEvent, { type: "Transferred" }> => e.type === "Transferred");
        if (ev) {
          const { toHex } = await import("@pqcb/sdk");
          await refuse("The same key on Alice's second payment", { ...d, signature: late.signature, cm: toHex(ev.cm), pendingIndex: ev.pendingIndex.toString(), n: c.core.sealedIndex(ev.payload), amount: late.amount });
        }
      }
      await refuse("An edited amount", { ...d, amount: (BigInt(d.amount) + 1n).toString() });
      s.setOutcome("disclose", { disclosure: d, verified: { amount: v.amount.toString(), slot: v.slot.toString(), sender: v.sender, recipient: v.recipient }, negatives } satisfies DiscloseOutcome);
      s.mark("disclose");
    });

  const download = () => {
    if (!dz) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(dz.disclosure, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "pqcb-disclosure.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Step
      basis={
        <>
          Implementation design, Encryption. SDK <code>restoreAccount</code>, <code>exportDisclosure</code> and <code>verifyDisclosure</code>.
        </>
      }
      refs={[REF.docsDisclosure, REF.docsCrypto, REF.docsIntegration, REF.docsOneClick]}
      points={[
        <>
          <b className="font-semibold text-fg">Your 24 words rebuild everything</b>: the spend key, the viewing key, the balance opening (decrypted from the account&apos;s on-chain state) and every channel to people Alice paid before, so no new channel is needed.
        </>,
        <>Share one payment with an auditor or a counterparty without showing any other: a note key opens exactly one note.</>,
      ]}
      lead={<>Alice loses this browser&apos;s copy of her account, restores it from her 24 words, pays Bob again, and proves one earlier payment to a third party.</>}
      actions={
        <>
          <Action
            n={1}
            testid="action-wipe"
            state={stateOf("wipe", wiped, ready, busy)}
            error={errFor(err, "wipe")}
            busy={busy}
            title="Wipe this browser's copy of Alice"
            description="Deletes this browser's copy of Alice: seed, balance opening, channel cache and the stored 24 words. Her account on-chain stays. Until a reload, the paste button below still has the words."
            control={
              <Button
                testid="wipe"
                disabled={!ready || !!busy}
                onClick={() =>
                  run("wipe", "Wiping", async () => {
                    s.wipeAlice();
                    s.mark("wipe");
                  })
                }
              >
                Wipe local state
              </Button>
            }
            outcome={
              wiped && (
                <p className="text-sm text-muted" data-testid="outcome-wipe">
                  Alice&apos;s balance in this browser:{" "}
                  <span className="font-mono text-fg" data-testid="alice-local">
                    {local === "missing" ? "cannot open (no local state)" : local === "open" ? "open again (restored)" : "-"}
                  </span>
                </p>
              )
            }
          />
          <Action
            n={2}
            testid="action-restore"
            state={stateOf("restore", restored, wiped && ready, busy)}
            reason={wiped ? connecting(s) : null}
            error={errFor(err, "restore")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Restore from the 24 words <Label kind="onchain" />
              </span>
            }
            description="The 24 words give back the seed. restoreAccount checks it against Alice's K and viewing-key hash on-chain, decrypts her balance opening from the account's encrypted on-chain state with a key derived from the seed, checks that it opens C, and re-derives her channels from the logs."
            control={
              <div className="space-y-2 text-sm">
                <textarea
                  rows={3}
                  placeholder="Alice's 24 words from step 3"
                  data-testid="restore-words"
                  className="w-full rounded-md border border-white/10 bg-ink px-3 py-1.5 font-mono text-[12px] text-fg placeholder:text-subtle"
                  value={words}
                  onChange={(e) => setWords(e.target.value)}
                  aria-label="Alice's 24 words"
                  spellCheck={false}
                  autoComplete="off"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button testid="paste-words" variant="secondary" disabled={!s.pasteableWords() || !!busy} onClick={() => setWords(s.pasteableWords() ?? "")}>
                    Paste the words from step 3
                  </Button>
                  <Button testid="restore" disabled={!wiped || !words.trim() || !ready || !!busy} onClick={restore}>
                    Restore
                  </Button>
                </div>
              </div>
            }
            outcome={
              restored &&
              ro && (
                <ul className="space-y-1 text-sm text-muted" data-testid="outcome-restore">
                  <li className="text-ok">✓ Seed matches the spend-key commitment K on-chain</li>
                  <li className="text-ok">✓ Seed matches the viewing-key hash on-chain</li>
                  <li className="text-ok">✓ Opening decrypted from the on-chain state matches the balance commitment C ({fmt(Number(ro.balance))})</li>
                  <li className="text-ok" data-testid="restore-channels">
                    ✓ Channels re-derived from the seed and the logs: {fmt(ro.channels)} (to Bob)
                  </li>
                </ul>
              )
            }
          />
          <Action
            n={3}
            testid="action-send-again"
            state={stateOf("sendAgain", again, restored && ready, busy)}
            error={errFor(err, "sendAgain")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Send Bob {fmt(Number(AGAIN_AMOUNT))} again, one-click <Label kind="onchain" />
              </span>
            }
            description="The channel to Bob already exists on-chain, so no new channel payload is uploaded."
            control={
              <Button testid="send-again" disabled={!restored || !ready || !!busy} onClick={sendAgain}>
                Prove and send
              </Button>
            }
            outcome={
              busy?.id === "sendAgain" ? (
                <Stages busy={busy} />
              ) : again && ao ? (
                <div className="space-y-3" data-testid="outcome-send-again">
                  <p className="text-sm text-muted" data-testid="again-channel">
                    Channel transactions: {fmt(ao.channelTxCount)} (no new channel). Final transaction <Addr s={s} value={ao.signature} kind="tx" />
                  </p>
                  <ApprovalsLabel a={ao.approvals} testid="approvals-send-again" />
                  <DeepDive title="One-click details" testid="deep-again">
                    <OneClickCard r={ao.oneClick} s={s} testid="oneclick-send-again" />
                  </DeepDive>
                </div>
              ) : null
            }
          />
          <Action
            n={4}
            testid="action-disclose"
            state={stateOf("disclose", disclosed, again && ready, busy)}
            error={errFor(err, "disclose")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Disclose transfer 1, then verify it as a stranger <Label kind="onchain" />
              </span>
            }
            description="exportDisclosure gives the note key of the step 4 transfer. verifyDisclosure checks it with only an RPC and the WASM core: right program, the transaction succeeded with one matching event, note index, the key opens the note, H(v, r_o) = cm, and the mint."
            control={
              <Button testid="disclose" disabled={!again || !ready || !!busy} onClick={disclose}>
                Export and verify
              </Button>
            }
            outcome={
              disclosed &&
              dz && (
                <div className="space-y-3" data-testid="outcome-disclose">
                  <p className="text-sm text-ok" data-testid="disclosure-verified">
                    ✓ Verified: amount {fmt(Number(dz.verified.amount))}, from <Addr s={s} value={dz.verified.sender} /> to <Addr s={s} value={dz.verified.recipient} />
                  </p>
                  <dl className="grid grid-cols-1 gap-x-4 gap-y-1 rounded-lg border border-white/[0.08] bg-ink/40 p-3 text-xs sm:grid-cols-[8rem_minmax(0,1fr)]" data-testid="disclosure-json">
                    {Object.entries(dz.disclosure).map(([k, v]) => (
                      <div key={k} className="contents">
                        <dt className="font-mono text-subtle">{k}</dt>
                        <dd className="min-w-0 break-all">
                          <span className="font-mono text-fg/90">{String(v)}</span> <span className="text-subtle">· {FIELD_TEXT[k] ?? ""}</span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <Button variant="secondary" onClick={download}>
                    Download JSON
                  </Button>
                  <DeepDive title="It reveals nothing else: real refusals" testid="deep-disclosure">
                    <ul className="space-y-1" data-testid="disclosure-negatives">
                      {dz.negatives.map((n) => (
                        <li key={n.name} className={n.refused ? "text-ok" : "text-bad"}>
                          {n.refused ? "✓ Refused" : "✗ Accepted"}: {n.name}. <span className="font-mono text-xs text-muted">{n.error}</span>
                        </li>
                      ))}
                    </ul>
                    <p>The export never contains the seed or the chain key; k_n is a one-way function of the chain key and cm.</p>
                  </DeepDive>
                </div>
              )
            }
          />
        </>
      }
      testid="details-6"
      meta={ro ? `${fmt(ro.channels)} channel re-derived` : null}
    />
  );
}
