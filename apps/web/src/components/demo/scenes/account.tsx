"use client";
// ------------------------------------------------------------------ 2 Account setup
import { useEffect, useState, type ReactNode } from "react";
import type { Signature } from "@solana/kit";
import { Button, Label } from "@/components/ui";
import { Action, Addr, KV, REF, Stages, Step, WriteMetrics, toOutcome, type WriteOutcome } from "@/components/demo/kit";
import { ApprovalsLabel, DeepDive, OneClickCard, notOneClickNote } from "@/components/demo/wallet-ui";
import { toOneClickOutcome, type Approvals, type OneClickOutcome } from "@/lib/demo/session";
import { CLUSTER_LABEL } from "@/lib/cluster";
import { fmt } from "@/lib/results";
import { connecting, errFor, stateOf, type SceneProps } from "./common";

interface ConfigureOutcome {
  accounts: Record<string, string>;
  signatures: Record<string, string>;
  txCount: number;
  approvals: Approvals;
  /** Owner-signed transactions of Alice's configure, from the SDK result (D-063). Missing in sessions saved before Stage 3a. */
  ownerTransactions?: number;
}
interface DepositOutcome {
  signature: string;
  computeUnits: number;
  approvals: Approvals;
  /** From the SDK result (D-061). Missing in sessions saved before Stage 3a. */
  ownerTransactions?: number;
}
export interface OneClickWriteOutcome extends WriteOutcome {
  approvals: Approvals;
  oneClick: OneClickOutcome;
}

/** Approvals of a one-click operation: from the SDK's report, never typed in. */
export const oneClickApprovals = (r: { walletRequests: number; walletTransactions: number }): Approvals => ({ requests: r.walletRequests, transactions: r.walletTransactions, oneClick: true });

export function AccountSetup({ s, run, busy, err }: SceneProps) {
  const [words24, setWords] = useState<string | null>(null);
  const [pass, setPass] = useState("");
  const ready = !!s.client && !!s.mintConfig;
  const configured = s.done("configure");
  const backedUp = s.done("backup");
  const deposited = s.done("deposit");
  const applied = s.done("applyAlice");
  const conf = s.outcome<ConfigureOutcome>("configure");
  const dep = s.outcome<DepositOutcome>("deposit");
  const app = s.outcome<OneClickWriteOutcome>("applyAlice");

  // The seed backup is shown again on every visit after configure (read from the local wallet).
  useEffect(() => {
    if (!configured || !s.client) return;
    s.handle("Alice")
      .then((a) => a && setWords(s.client!.core.seedToWords(a.seed)))
      .catch(() => undefined);
  }, [configured, s, s.client, s.version]);

  const configure = () =>
    run("configure", "Configuring Alice, Bob and Carol", async () => {
      const accounts: Record<string, string> = {};
      const signatures: Record<string, string> = {};
      let txCount = 0;
      let approvals: Approvals = { requests: 0, transactions: 0, oneClick: false };
      let ownerTransactions: number | undefined;
      for (const name of ["Alice", "Bob", "Carol"] as const) {
        const p = s.personas[name]!;
        if (!p.account) {
          const counted = name === "Alice" ? s.countedOwner() : null;
          const r = await s.client!.configureAccount({ owner: counted ? counted.signer : p.owner, mint: s.mint! });
          if (counted) {
            approvals = { requests: counted.log.requests, transactions: counted.log.transactions, oneClick: false };
            ownerTransactions = r.ownerTransactions;
          }
          p.account = r.account.address;
          const sig = r.signatures[r.signatures.length - 1]!;
          s.record(`${name}: ConfigureAccount + auditor channel (${r.txCount} txs)`, sig as Signature, r.computeUnits);
          signatures[name] = sig;
          txCount += r.txCount;
          s.persist();
        }
        accounts[name] = p.account!;
      }
      s.setOutcome("configure", { accounts, signatures, txCount, approvals, ownerTransactions } satisfies ConfigureOutcome);
      s.mark("configure");
    });

  return (
    <Step
      basis={<>This project&apos;s proposal (implementation design). X-Wing (draft-connolly-cfrg-xwing-kem-11) combines ML-KEM-768 (NIST FIPS 203) with X25519; its use here is part of the proposal (D-044).</>}
      refs={[REF.designState, REF.designEncryption, REF.docsCreateAccount, REF.docsDeposit, REF.docsCrypto, REF.docsOneClick]}
      points={[
        <>
          On-chain the account keeps only hashes and commitments: the balance commitment C, the spend-key commitment K = H(sk), the viewing-key hash and 8 pending-note slots. The
          large post-quantum public keys go to the transaction log.
        </>,
        <>
          Every key derives from one fresh 32-byte seed with HKDF. <b className="font-semibold text-fg">No key comes from an Ed25519 signature</b>, unlike today&apos;s design.
        </>,
        <>
          Apply is <b className="font-semibold text-fg">one-click</b>: Alice&apos;s wallet approves once, a temporary key does the uploads, and every unused lamport comes back.
        </>,
      ]}
      lead={
        <>
          Three confidential accounts are configured: Alice (you), Bob, who will receive, and Carol, who appears in the attack lab. Alice backs up her keys, deposits test tokens and folds them
          into her hidden balance.
        </>
      }
      actions={
        <>
          <Action
            n={1}
            testid="action-configure"
            state={stateOf("configure", configured, ready, busy)}
            reason={connecting(s)}
            error={errFor(err, "configure")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Configure accounts <Label kind="onchain" />
              </span>
            }
            description="ConfigureAccount logs each account's X-Wing public key and stores its hash; each account also opens its channel to the mint's auditor key and commits A = H(k_a)."
            control={
              <Button testid="configure" disabled={!ready || !!busy} onClick={configure}>
                Configure accounts
              </Button>
            }
            outcome={
              configured &&
              conf && (
                <div className="space-y-3" data-testid="outcome-configure">
                  <ul className="grid gap-1.5 text-sm text-muted sm:grid-cols-3">
                    {Object.entries(conf.accounts).map(([name, a]) => (
                      <li key={name}>
                        <span className="mr-2 text-fg">{name}</span>
                        <Addr s={s} value={a} />
                      </li>
                    ))}
                  </ul>
                  {conf.approvals?.requests > 0 && <ApprovalsLabel a={conf.approvals} testid="approvals-configure" note={conf.ownerTransactions !== undefined ? notOneClickNote(conf.ownerTransactions) : undefined} />}
                </div>
              )
            }
          />
          <Action
            n={2}
            testid="action-backup"
            state={stateOf("backup", backedUp, configured, busy)}
            error={errFor(err, "backup")}
            busy={busy}
            title="Back up Alice's keys"
            description="The 24 words encode Alice's seed. The passphrase encrypts it in this browser (PBKDF2-SHA256, 600,000 iterations, then AES-256-GCM); step 6 restores Alice from this backup."
            control={
              configured && (
                <div className="space-y-3">
                  {words24 && <Words words={words24} />}
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <input
                      type="password"
                      placeholder="Passphrase"
                      data-testid="passphrase"
                      className="rounded-md border border-white/10 bg-ink px-3 py-1.5 text-fg placeholder:text-subtle"
                      value={pass}
                      onChange={(e) => setPass(e.target.value)}
                      aria-label="Passphrase"
                    />
                    <Button testid="backup" disabled={!pass || !!busy} onClick={() => run("backup", "Encrypting the backup", () => s.makeBackup(pass))}>
                      Encrypt backup
                    </Button>
                  </div>
                </div>
              )
            }
            outcome={
              backedUp && (
                <div className="space-y-3" data-testid="outcome-backup">
                  {words24 && <Words words={words24} />}
                  <p className="text-xs leading-5 text-ok">
                    Encrypted in this browser. The words never change; the balance opening changes with every payment, so the demo keeps it next to the words, encrypted under a key derived
                    from the seed, and refreshes it after each of Alice&apos;s balance changes.
                  </p>
                </div>
              )
            }
          />
          <Action
            n={3}
            testid="action-deposit"
            state={stateOf("deposit", deposited, backedUp && !!s.client, busy)}
            reason={backedUp ? connecting(s) : null}
            error={errFor(err, "deposit")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Deposit 1,000,000 <Label kind="onchain" />
              </span>
            }
            description="Public amount, no proof: tokens move into the vault and the program adds them to the deposit counter D and Alice's pending deposits. Alice's wallet signs as the owner."
            control={
              <Button
                testid="deposit"
                disabled={!backedUp || !s.client || !!busy}
                onClick={() =>
                  run("deposit", "Depositing", async () => {
                    const a = s.personas.Alice!;
                    const counted = s.countedOwner();
                    const r = await s.client!.deposit({ account: a.account!, owner: counted.signer, amount: 1_000_000n, source: a.token });
                    s.record("Alice: Deposit 1,000,000", r.signature, r.computeUnits);
                    s.setOutcome("deposit", { signature: r.signature, computeUnits: r.computeUnits, approvals: { ...counted.log, oneClick: false }, ownerTransactions: r.ownerTransactions } satisfies DepositOutcome);
                    s.mark("deposit");
                  })
                }
              >
                Deposit
              </Button>
            }
            outcome={
              deposited &&
              dep && (
                <div className="space-y-2" data-testid="outcome-deposit">
                  <p className="text-sm text-muted">
                    Deposited 1,000,000 base units ({fmt(dep.computeUnits)} compute units). Transaction <Addr s={s} value={dep.signature} kind="tx" />
                  </p>
                  {dep.approvals && <ApprovalsLabel a={dep.approvals} testid="approvals-deposit" note={dep.ownerTransactions !== undefined ? notOneClickNote(dep.ownerTransactions) : undefined} />}
                </div>
              )
            }
          />
          <Action
            n={4}
            testid="action-apply-alice"
            state={stateOf("applyAlice", applied, deposited && !!s.client, busy)}
            reason={deposited ? connecting(s) : null}
            error={errFor(err, "applyAlice")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Apply pending balance, one-click <Label kind="onchain" />
              </span>
            }
            description="Folds the pending deposit into Alice's balance commitment C. The STARK is proved in this browser; Alice's wallet approves once and funds a session key with the exact budget."
            control={
              <Button
                testid="apply-alice"
                disabled={!deposited || !s.client || !!busy}
                onClick={() =>
                  run("applyAlice", "Applying", async (p) => {
                    const r = await s.client!.applyPending({ account: s.personas.Alice!.account!, onProgress: p, oneClick: { wallet: s.wallet() } });
                    s.record(`Alice: ApplyPendingBalance, one-click (${r.txCount} txs)`, r.signature, r.computeUnits);
                    await s.refreshBackup();
                    s.setOutcome("applyAlice", { ...toOutcome(r), approvals: oneClickApprovals(r.oneClick!), oneClick: toOneClickOutcome(r.oneClick!) } satisfies OneClickWriteOutcome);
                    s.mark("applyAlice");
                  })
                }
              >
                Prove and apply
              </Button>
            }
            outcome={
              busy?.id === "applyAlice" ? (
                <Stages busy={busy} />
              ) : applied && app ? (
                <div className="space-y-3" data-testid="outcome-apply-alice">
                  <Stages complete />
                  <ApprovalsLabel a={app.approvals} testid="approvals-apply-alice" />
                  <OneClickCard r={app.oneClick} s={s} testid="oneclick-apply-alice" />
                  <WriteMetrics r={app} s={s} />
                </div>
              ) : null
            }
          />
        </>
      }
      exhibit={
        <DeepDive title="X-Wing hybrid encryption" testid="deep-xwing">
          <p>
            Viewing keys, pair channels and the auditor channel use X-Wing (IETF draft-connolly-cfrg-xwing-kem-11): one encapsulation runs ML-KEM-768 and X25519 together and derives a single shared
            secret from both, so an attacker has to break both. Public key 1,216 bytes, ciphertext 1,120 bytes.
          </p>
          <p>
            A 32-byte secret (a channel root or the auditor key) is wrapped as version ‖ X-Wing ciphertext ‖ AES-256-GCM(secret), 1,169 bytes, bound to the mint and the two accounts (or the
            account and the auditor epoch). Implementation: RustCrypto <code>x-wing</code> 0.1.1, used as released and not audited (D-044).
          </p>
        </DeepDive>
      }
      testid="details-2"
      meta={conf ? `${Object.keys(conf.accounts).length} accounts · ${conf.txCount + (dep ? 1 : 0) + (app?.txCount ?? 0)} transactions` : null}
      details={
        <KV
          rows={[
            ["Account size", "About 150 bytes per confidential account (implementation design, On-chain state)"],
            ["Key derivation", "HKDF from a 32-byte seed: spend key sk, X-Wing viewing key, auditor channel key"],
            ...(conf ? Object.entries(conf.signatures).map(([n, sig]) => [`${n}: configure`, <Addr key={n} s={s} value={sig} kind="tx" />] as [ReactNode, ReactNode]) : []),
            ...(conf ? [["Configure transactions", `${fmt(conf.txCount)} in total`] as [ReactNode, ReactNode]] : []),
            ...(app?.signatures ? [["Apply transactions", `${fmt(app.signatures.length)} (proof buffer, chunks, final instruction)`] as [ReactNode, ReactNode]] : []),
          ]}
        />
      }
    />
  );
}

function Words({ words }: { words: string }) {
  return (
    <div className="rounded-lg border border-white/[0.08] bg-ink/50 p-4">
      <div className="text-xs text-subtle">Alice&apos;s seed backup: 24 words, generated for this {CLUSTER_LABEL} demo</div>
      <ol className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 font-mono text-[12px] text-fg sm:grid-cols-4" data-testid="words">
        {words.split(" ").map((w, i) => (
          <li key={i}>
            <span className="inline-block w-6 text-right text-subtle">{i + 1}.</span> {w}
          </li>
        ))}
      </ol>
    </div>
  );
}
