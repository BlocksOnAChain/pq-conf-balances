"use client";
/* The nine steps of /demo (D-028). On-chain steps send transactions to this build's cluster
   (Solana devnet or localnet) and link to an explorer; simulated parts are labelled on screen.
   Each step leads with its key message; addresses, hashes and sizes sit in "Technical details".
   Actions run in order, once; completed actions show their recorded outcome. Only the attacks
   can be run again, after all five have run, and only while the session keypair can pay. */
import { useEffect, useState, type ReactNode } from "react";
import type { Signature } from "@solana/kit";
import { ATTACKS, ATTACK_EXPECTED, toHex, encryptSeed, type AttackName, type PqcbEvent } from "@pqcb/sdk";
import { Button, Label, LockIcon, Mono, type LabelKind } from "@/components/ui";
import { Action, Addr, Details, Hex, KV, Metrics, Micro, Panel, REF, RunStatus, Stages, Step, WriteMetrics, toOutcome, type ActionState, type Busy, type RunFn, type WriteOutcome } from "@/components/demo/kit";
import { type DemoSession } from "@/lib/demo/session";
import { STEP_TITLES } from "@/lib/demo/flow";
import { BASELINE, BASELINE_DEVNET, E2E, INS, INS_DEVNET_V1, META, T22, TX_SIZE, dash, fmt, projectTxCount } from "@/lib/results";
import { BUILD_CLUSTER, BUILD_TX_VERSION, CLUSTER_LABEL } from "@/lib/cluster";

export interface SceneProps {
  s: DemoSession;
  run: RunFn;
  busy: Busy | null;
  err: { id: string; message: string } | null;
  requestRestart: () => void;
}

/** State of one action: done, running, locked (prerequisite missing) or next. */
function stateOf(id: string, done: boolean, ready: boolean, busy: Busy | null): ActionState {
  if (done) return "done";
  if (busy?.id === id) return "running";
  return ready ? "next" : "locked";
}
const errFor = (err: SceneProps["err"], id: string) => (err?.id === id ? err.message : null);

/** Shown on actions that need the SDK client while the saved session reconnects. */
const connecting = (s: DemoSession) => (s.payer && !s.client ? "Connecting to the cluster…" : null);

const cluster = BUILD_CLUSTER === "devnet" ? "Solana devnet" : "a local validator (localnet)";

/** The amount Alice sends Bob in step 4 unless changed there (base units of the 6-decimal test mint). */
const DEMO_AMOUNT = "250000";

/** One-line provenance note per step (D-029): where what the step shows comes from. */
const PROV = {
  session: <>Transactions go to {cluster}. The session keypair and the three demo accounts are generated in this browser and kept in its local storage.</>,
  today: <>A Token-2022 confidential account recorded on {T22.cluster ?? "localnet"} by bench/token2022-baseline.mjs, not created in this session.</>,
  harvest: <>Simulation: no quantum attack is run. The amount is one the demo already knows.</>,
  setup: <>Three confidential accounts under this session&apos;s pool on {cluster}. Keys are derived and kept in this browser.</>,
  transfer: <>Proved in this browser in a Web Worker, checked by the demo attestor (off-chain attestation), then sent to {cluster}.</>,
  views: <>Read from the program&apos;s events on {cluster} and from the demo auditor service. No transaction is sent.</>,
  apply: <>Proved in this browser. Bob&apos;s balance is read with his local opening; on-chain only his commitment changes.</>,
  attacks: <>Each attack is sent to {cluster} and lands as a failed transaction carrying the program&apos;s error.</>,
  cost: (
    <>
      Figures from bench/results.json, generated {META.generatedAt}, commit {META.commit}.
    </>
  ),
};

// ------------------------------------------------------------------ 0 Session

export function Session({ s, run, busy, err }: SceneProps) {
  const [cfg, setCfg] = useState(s.cfg);
  const connected = s.done("connect");
  const pooled = s.done("pool");
  const conn = s.outcome<{ signature: string; lamports: string }>("connect");
  const pool = s.outcome<{ signature: string; computeUnits: number }>("pool");
  const faucet = s.service?.faucet;
  return (
    <Step
        basis={
          <>
            Demo infrastructure. The program and pool follow this project&apos;s proposal; the session keypair is a demo fallback for a wallet connection (SPEC scene 0).
          </>
        }
        refs={[REF.designInstructions, REF.designState, REF.docsCreateMint]}
        points={[
          <>
            Spend authority is proved inside each STARK, so any fee payer may submit a transaction. The session keypair only pays fees and proof-buffer rent; it holds no
            confidential balance.
          </>,
          <>The pool wraps an ordinary SPL token: underlying tokens sit in a vault owned by the program, and the pool account keeps the deposit and withdrawal counters D and W.</>,
        ]}
        lead={
          <>
        Every action in this demo is an ordinary transaction on {cluster}. This step creates what the later steps use: an <b className="font-semibold text-fg">ephemeral session keypair</b>{" "}
        that pays fees, and a new test token wrapped by a new pool.
          </>
        }
        provenance={PROV.session}

        actions={
          <>
        <Action
          n={1}
          testid="action-connect"
          state={stateOf("connect", connected, true, busy)}
          error={errFor(err, "connect")}
          busy={busy}
          title={
            <span className="flex flex-wrap items-center gap-2">
              Create the session keypair <Label kind="fallback" />
            </span>
          }
          description={
            <>
              {BUILD_CLUSTER === "devnet"
                ? "A proof upload takes many transactions, each of which a browser wallet would ask you to sign, so the demo generates a keypair in this browser and funds it from the demo faucet."
                : "Browser wallets would need v1 (4,096-byte) transaction support, which this localnet build does not use, so the demo generates a keypair in this browser and funds it by airdrop."}{" "}
              Alice, Bob and Carol are separate keypairs, also local.
              {faucet && (
                <span className="mt-1 block text-xs text-subtle" data-testid="faucet-terms">
                  Faucet: {Number(faucet.lamports) / 1e9} devnet SOL per session keypair; at most {faucet.perIpPerDay} per IP address per 24 hours and {faucet.globalPerHour} per hour
                  for all visitors. Devnet SOL has no monetary value.
                </span>
              )}
            </>
          }
          control={
            <Button testid="connect" disabled={!!busy} onClick={() => run("connect", BUILD_CLUSTER === "devnet" ? "Funding from the faucet" : "Requesting airdrop", () => s.connect())}>
              {BUILD_CLUSTER === "devnet" ? "Create and fund from faucet" : "Create and airdrop"}
            </Button>
          }
          outcome={
            connected && (
              <p className="text-sm text-muted" data-testid="outcome-connect">
                Funded with {conn ? `${Number(conn.lamports) / 1e9} SOL` : "SOL"}. Session keypair <Addr s={s} value={s.payer?.address} />
                {conn && (
                  <span className="block text-xs text-subtle">
                    Funding transaction <Addr s={s} value={conn.signature} kind="tx" />
                  </span>
                )}
              </p>
            )
          }
        />
        <Action
          n={2}
          testid="action-pool"
          state={stateOf("pool", pooled, connected && !!s.client, busy)}
          reason={connected ? connecting(s) : "Create the session keypair first"}
          error={errFor(err, "pool")}
          busy={busy}
          title={
            <span className="flex flex-wrap items-center gap-2">
              Create a test mint and pool <Label kind="onchain" />
            </span>
          }
          description="A new SPL mint (6 decimals) with 5,000,000 base units for Alice, then InitializeMint: the pool account (MintConfig) and its vault, with a withdrawal rate limit of 5% of the pool per hour."
          control={
            <Button testid="pool" disabled={!!busy || !connected || !s.client} onClick={() => run("pool", "Creating mint and pool", () => s.createPool())}>
              Create mint and pool
            </Button>
          }
          outcome={
            pooled && (
              <div className="space-y-1 text-sm text-muted" data-testid="outcome-pool">
                <p>
                  Pool <Addr s={s} value={s.mintConfig} /> wraps test mint <Addr s={s} value={s.mint} />.
                </p>
                {pool && (
                  <p className="text-xs text-subtle">
                    InitializeMint used {fmt(pool.computeUnits)} compute units. Transaction <Addr s={s} value={pool.signature} kind="tx" />
                  </p>
                )}
              </div>
            )
          }
        />
          </>
        }

        details={
          <>
      <Details testid="details-0" meta={(() => { const n = [s.service?.programId, s.service?.attestor, s.payer?.address, s.mint, s.mintConfig].filter(Boolean).length; return n ? `${n} accounts and keys` : "Recorded after Create the session keypair"; })()}>
        <KV
          rows={[
            ["Cluster", BUILD_CLUSTER === "devnet" ? "Solana devnet, checked by genesis hash; mainnet is refused" : "localnet (loopback RPC only)"],
            ["Transaction format", BUILD_TX_VERSION === 1 ? `v1, up to ${fmt(TX_SIZE.v1)} bytes` : `legacy, up to ${fmt(TX_SIZE.legacy)} bytes`],
            ["Program", <Addr key="p" s={s} value={s.service?.programId} />],
            ["Attestor key", <Addr key="a" s={s} value={s.service?.attestor} />],
            ["Session keypair", <Addr key="k" s={s} value={s.payer?.address} />],
            ["Test mint", <Addr key="m" s={s} value={s.mint} />],
            ["Pool (MintConfig)", <Addr key="c" s={s} value={s.mintConfig} />],
            ["Services", BUILD_CLUSTER === "devnet" ? "Auditor, attestor and faucet run as serverless functions on this site at /api" : `Auditor and attestor at ${s.cfg.serviceUrl}`],
          ]}
        />
        {BUILD_CLUSTER !== "devnet" && (
          <div className="space-y-3 border-t border-white/[0.08] pt-4">
            <div className="grid gap-3 sm:grid-cols-3">
              {(["rpcUrl", "wsUrl", "serviceUrl"] as const).map((k) => (
                <label key={k} className="text-xs text-muted">
                  {k === "serviceUrl" ? "Auditor and attestor service" : k === "rpcUrl" ? "RPC (localnet)" : "WebSocket"}
                  <input className="mt-1 w-full rounded-md border border-white/10 bg-ink px-2 py-1.5 font-mono text-[12px] text-fg" value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })} />
                </label>
              ))}
            </div>
            <p className="text-xs leading-5 text-subtle">
              Start them with <Mono>pnpm validator</Mono> and <Mono>pnpm auditor</Mono> (after <Mono>pnpm pqcb demo e2e</Mono> once, which writes the service keys). This build refuses
              non-local RPC URLs.
            </p>
            <Button variant="secondary" disabled={!!busy || connected} onClick={() => s.setConfig(cfg)}>
              Save endpoints
            </Button>
          </div>
        )}
      </Details>
          </>
        }
      />
  );
}

// ------------------------------------------------------------------ 1 Today's design

const T22_FIELDS: { key: string; what: string; rests: string }[] = [
  { key: "elgamalPubkey", what: "Twisted ElGamal public key of the account.", rests: "Discrete log: a CRQC recovers the secret key from this public key." },
  { key: "pendingBalanceLo", what: "Incoming amounts, low 16 bits, as an ElGamal ciphertext.", rests: "Discrete log." },
  { key: "pendingBalanceHi", what: "Incoming amounts, remaining high bits, as an ElGamal ciphertext.", rests: "Discrete log." },
  { key: "availableBalance", what: "Spendable balance as an ElGamal ciphertext; range proofs show it never goes negative.", rests: "Discrete log, for both the ciphertext and the range proofs." },
  { key: "decryptableAvailableBalance", what: "The balance for the owner under AES-128-GCM-SIV.", rests: "Symmetric, but its key is derived from an Ed25519 signature (discrete log)." },
];

const t22State = () => T22.parsed?.info.extensions.find((e) => e.extension === "confidentialTransferAccount")?.state ?? {};

export function TodaysDesign({ s }: SceneProps) {
  const st = t22State();
  const where = T22.cluster ?? "localnet";
  return (
    <Step
        basis={
          <>
            Deployed standard: the Token-2022 Confidential Transfer extension. The account below was recorded on {where} by <Mono>bench/token2022-baseline.mjs</Mono>; the quantum
            exposure follows the research paper, section 2.2.
          </>
        }
        refs={[REF.paperExposure, REF.paperThreat, REF.docsThreat]}
        lead={
          <>
        A Token-2022 confidential account stores twisted ElGamal ciphertexts. Their confidentiality, and the soundness of the proofs that keep the supply honest, rest on the
        discrete-logarithm problem. Shor&apos;s algorithm solves that problem on a <b className="font-semibold text-fg">cryptographically relevant quantum computer (CRQC)</b>.
          </>
        }
        provenance={PROV.today}

        exhibit={
          <>
      <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-5 py-3.5">
          <h2 className="text-sm font-semibold">What one confidential account stores</h2>
          <Label kind="sample" text={`Recorded on ${where}`} />
        </div>
        <table className="w-full text-left text-sm">
          <thead className="hidden text-[11px] uppercase tracking-[0.1em] text-subtle sm:table-header-group">
            <tr className="border-b border-white/[0.08]">
              <th className="px-4 py-2.5 font-medium">Field</th>
              <th className="px-4 py-2.5 font-medium">Holds</th>
              <th className="px-4 py-2.5 font-medium">Rests on</th>
            </tr>
          </thead>
          <tbody>
            {T22_FIELDS.map((f) => (
              <tr key={f.key} className="grid border-b border-white/[0.06] px-4 py-3 last:border-0 sm:table-row sm:p-0">
                <td className="font-mono text-[12.5px] text-fg sm:px-4 sm:py-3">{f.key}</td>
                <td className="mt-1 text-muted sm:mt-0 sm:px-4 sm:py-3">{f.what}</td>
                <td className="mt-1 text-fg/85 sm:mt-0 sm:px-4 sm:py-3">{f.rests}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="max-w-3xl text-sm leading-6 text-muted">
        Ciphertexts written today stay on the ledger. Once a CRQC exists, every amount sent this way can be decrypted, and they cannot be re-encrypted after the fact.
      </p>
          </>
        }

        details={
          <>
      <Details testid="details-1" meta={`2 accounts · ${T22_FIELDS.length} fields`}>
        <KV
          rows={[
            ["Account", <Addr key="a" s={s} value={T22.account} explorer={false} />],
            ["Mint", <Addr key="m" s={s} value={T22.mint} explorer={false} />],
            ["How it was read", <span key="h">getAccountInfo with jsonParsed encoding, right after spl-token configure-confidential-transfer-account (bench/token2022-baseline.mjs)</span>],
            ...T22_FIELDS.map((f) => [<span key={f.key} className="font-mono">{f.key}</span>, <Hex key={`${f.key}-v`}>{String(st[f.key] ?? "-")}</Hex>] as [ReactNode, ReactNode]),
          ]}
        />
        <p className="text-xs text-subtle">
          The account was freshly configured, so its ElGamal balance ciphertexts are all-zero bytes (no deposit or transfer reached it: the baseline&apos;s later steps failed on localnet, see
          Cost summary). The ElGamal public key is the account&apos;s real key. The localnet ledger is not public, so there is no explorer link.
        </p>
      </Details>
          </>
        }
      />
  );
}

// ------------------------------------------------------------------ 2 Harvest now, decrypt later (simulation)

export function Harvest({ s }: SceneProps) {
  const [crqc, setCrqc] = useState(s.done("crqc"));
  const sent = s.outcome<{ cm?: string; amount?: string }>("transfer");
  const cm = sent?.cm;
  const amount = Number(sent?.amount ?? DEMO_AMOUNT);
  const pub = String(t22State().elgamalPubkey ?? "");
  const pick = (v: boolean) => {
    setCrqc(v);
    if (v && !s.done("crqc")) s.mark("crqc");
  };
  const seg = (on: boolean) => `rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${on ? "bg-white text-ink" : "text-muted hover:text-fg"}`;
  return (
    <Step
        basis={
          <>
            Simulation. No quantum attack is run. The amount is illustrative: the {fmt(amount)} base units Alice sends Bob in step 4{sent ? " (your transfer)" : ""}. The demo knows it,
            so it can show what a CRQC would reveal. The public key is the real key of the Token-2022 account from step 1. The threat model is the research paper&apos;s harvesting
            adversary (goal G1).
          </>
        }
        refs={[REF.paperThreat, REF.designSecurity, REF.designEncryption, REF.docsThreat]}
        lead={
          <>
        Anything published on-chain can be copied today and kept. What matters is what that copy reveals once a CRQC exists. Switch between the two states to compare today&apos;s design
        with this proposal.
          </>
        }
        provenance={PROV.harvest}

        exhibit={
          <>
      <div className="rounded-2xl border border-white/[0.08] bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="radiogroup" aria-label="Point in time" className="inline-flex rounded-full border border-white/10 bg-ink p-1">
            <button role="radio" aria-checked={!crqc} data-testid="state-today" className={seg(!crqc)} onClick={() => pick(false)}>
              Today
            </button>
            <button role="radio" aria-checked={crqc} data-testid="state-crqc" className={seg(crqc)} onClick={() => pick(true)}>
              A CRQC exists
            </button>
          </div>
          <Label kind="simulation" />
        </div>
        <p className="mt-3 text-xs leading-5 text-subtle">
          {crqc ? "Same recorded data, read by an adversary who now has a CRQC." : "An observer records both ledgers today. Neither amount is readable."}
        </p>

        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <div className={`min-w-0 rounded-xl border p-5 ${crqc ? "border-bad/50 bg-bad/[0.06]" : "border-white/[0.08] bg-ink/50"}`} data-testid="panel-t22">
            <div className="text-xs font-medium text-subtle">Token-2022 Confidential Transfer</div>
            <div className="mt-0.5 text-[11px] text-subtle">Amount encrypted to this twisted ElGamal public key (step 1 account)</div>
            <Mono className="mt-2 block truncate text-[11px] text-muted">{pub || "-"}</Mono>
            <div className={`mt-4 font-mono text-2xl ${crqc ? "text-bad" : "text-fg"}`} data-testid="t22-amount">
              {crqc ? fmt(amount) : "hidden"}
            </div>
            <p className="mt-1 text-xs leading-5 text-muted">
              {crqc
                ? "Decrypted: Shor's algorithm recovers the ElGamal secret key from this public key, so every ciphertext sent to the account opens."
                : "Hidden while discrete logarithms are hard."}
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-ok/30 bg-ink/50 p-5" data-testid="panel-pq">
            <div className="text-xs font-medium text-subtle">This proposal</div>
            <div className="mt-0.5 text-[11px] text-subtle">Poseidon2 note commitment cm = H(v ‖ r_o){cm ? ", from your transfer in step 4" : ""}</div>
            <Mono className="mt-2 block truncate text-[11px] text-muted">{cm ?? "32 bytes; your own commitment from step 4 appears here when you revisit this step"}</Mono>
            <div className="mt-4 font-mono text-2xl text-fg" data-testid="pq-amount">
              hidden
            </div>
            <p className="mt-1 text-xs leading-5 text-muted">
              {crqc
                ? "Still hidden: a hash commitment with 256-bit randomness has no discrete log to solve, and the payload key comes from ML-KEM-768 and X25519 together, so both would have to break."
                : "Hidden: a hash commitment, and a payload under keys from ML-KEM-768 + X25519."}
            </p>
          </div>
        </div>
      </div>
          </>
        }
      />
  );
}

// ------------------------------------------------------------------ 3 Account setup

interface ConfigureOutcome {
  accounts: Record<string, string>;
  signatures: Record<string, string>;
  txCount: number;
}

export function AccountSetup({ s, run, busy, err }: SceneProps) {
  const [words24, setWords] = useState<string | null>(null);
  const [pass, setPass] = useState("");
  const ready = !!s.client && !!s.mintConfig;
  const configured = s.done("configure");
  const deposited = s.done("deposit");
  const applied = s.done("applyAlice");
  const conf = s.outcome<ConfigureOutcome>("configure");
  const dep = s.outcome<{ signature: string; computeUnits: number }>("deposit");
  const app = s.outcome<WriteOutcome>("applyAlice");

  // The seed backup is shown again on every visit after configure (read from the local wallet).
  useEffect(() => {
    if (!configured || !s.client) return;
    s.handle("Alice")
      .then((a) => a && setWords(s.client!.core.seedToWords(a.seed)))
      .catch(() => undefined);
  }, [configured, s, s.client]);

  const configure = () =>
    run("configure", "Configuring Alice, Bob and Carol", async () => {
      const accounts: Record<string, string> = {};
      const signatures: Record<string, string> = {};
      let txCount = 0;
      for (const name of ["Alice", "Bob", "Carol"] as const) {
        const p = s.personas[name]!;
        if (!p.account) {
          const r = await s.client!.configureAccount({ owner: p.owner, mint: s.mint! });
          p.account = r.account.address;
          const sig = r.signatures[r.signatures.length - 1]!;
          s.record(`${name}: ConfigureAccount + auditor channel (${r.txCount} txs)`, sig as Signature, r.computeUnits);
          signatures[name] = sig;
          txCount += r.txCount;
          s.persist();
        }
        accounts[name] = p.account!;
      }
      s.setOutcome("configure", { accounts, signatures, txCount } satisfies ConfigureOutcome);
      s.mark("configure");
    });

  return (
    <Step
        basis={<>This project&apos;s proposal (implementation design). ML-KEM-768 is a NIST standard (FIPS 203); its use here, hybrid with X25519, is part of the proposal.</>}
        refs={[REF.designState, REF.designEncryption, REF.docsCreateAccount, REF.docsDeposit, REF.docsCrypto]}
        points={[
          <>
            On-chain the account keeps only hashes and commitments: the balance commitment C, the spend-key commitment K = H(sk), the viewing-key hash and a pending accumulator P. The
            large post-quantum public keys go to the transaction log.
          </>,
          <>
            Every key derives from one fresh 32-byte seed with HKDF. <b className="font-semibold text-fg">No key comes from an Ed25519 signature</b>, unlike today&apos;s design.
          </>,
        ]}
        lead={
          <>
        Three confidential accounts are configured: Alice, who will send, Bob, who will receive, and Carol, who appears in the attack lab. Alice then deposits test tokens and folds them
        into her hidden balance.
          </>
        }
        provenance={PROV.setup}

        actions={
          <>
        <Action
          n={1}
          testid="action-configure"
          state={stateOf("configure", configured, ready, busy)}
          reason={connecting(s) ?? "Create the pool in Session first"}
          error={errFor(err, "configure")}
          busy={busy}
          title={
            <span className="flex flex-wrap items-center gap-2">
              Configure accounts <Label kind="onchain" />
            </span>
          }
          description="ConfigureAccount logs each account's ML-KEM-768 + X25519 public key and stores its hash; each account also opens its channel to the mint's auditor key and commits A = H(k_a)."
          control={
            <Button testid="configure" disabled={!ready || !!busy} onClick={configure}>
              Configure accounts
            </Button>
          }
          outcome={
            configured && (
              <div className="space-y-4" data-testid="outcome-configure">
                {conf && (
                  <ul className="grid gap-1.5 text-sm text-muted sm:grid-cols-3">
                    {Object.entries(conf.accounts).map(([name, a]) => (
                      <li key={name}>
                        <span className="mr-2 text-fg">{name}</span>
                        <Addr s={s} value={a} />
                      </li>
                    ))}
                  </ul>
                )}
                {words24 && (
                  <div className="rounded-lg border border-white/[0.08] bg-ink/50 p-4">
                    <div className="text-xs text-subtle">Alice&apos;s seed backup: 24 words, generated for this {CLUSTER_LABEL} demo</div>
                    <ol className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 font-mono text-[12px] text-fg sm:grid-cols-4" data-testid="words">
                      {words24.split(" ").map((w, i) => (
                        <li key={i}>
                          <span className="inline-block w-6 text-right text-subtle">{i + 1}.</span> {w}
                        </li>
                      ))}
                    </ol>
                    <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
                      {s.done("seedEncrypted") ? (
                        <span className="text-xs text-ok">Encrypted in this browser (PBKDF2-SHA256, 600,000 iterations, then AES-256-GCM).</span>
                      ) : (
                        <>
                          <input
                            type="password"
                            placeholder="Passphrase"
                            className="rounded-md border border-white/10 bg-ink px-3 py-1.5 text-fg placeholder:text-subtle"
                            value={pass}
                            onChange={(e) => setPass(e.target.value)}
                            aria-label="Passphrase"
                          />
                          <Button
                            variant="secondary"
                            disabled={!pass || !!busy}
                            onClick={async () => {
                              const a = await s.handle("Alice");
                              localStorage.setItem("pqcb-demo:alice-seed-encrypted", await encryptSeed(a!.seed, pass));
                              s.mark("seedEncrypted");
                            }}
                          >
                            Encrypt seed in this browser
                          </Button>
                          <span className="text-xs text-subtle">Optional; does not affect the next action.</span>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          }
        />
        <Action
          n={2}
          testid="action-deposit"
          state={stateOf("deposit", deposited, configured && !!s.client, busy)}
          reason={configured ? connecting(s) : "Configure the accounts first"}
          error={errFor(err, "deposit")}
          busy={busy}
          title={
            <span className="flex flex-wrap items-center gap-2">
              Deposit 1,000,000 <Label kind="onchain" />
            </span>
          }
          description="Moves 1,000,000 base units of the test token into the vault. The amount is public and needs no proof; the program adds it to the deposit counter D and to Alice's pending deposits."
          control={
            <Button
              testid="deposit"
              disabled={!configured || !s.client || !!busy}
              onClick={() =>
                run("deposit", "Depositing", async () => {
                  const a = s.personas.Alice!;
                  const r = await s.client!.deposit({ account: a.account!, owner: a.owner, amount: 1_000_000n, source: a.token });
                  s.record("Alice: Deposit 1,000,000", r.signature, r.computeUnits);
                  s.setOutcome("deposit", { signature: r.signature, computeUnits: r.computeUnits });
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
              <p className="text-sm text-muted" data-testid="outcome-deposit">
                Deposited 1,000,000 base units ({fmt(dep.computeUnits)} compute units). Transaction <Addr s={s} value={dep.signature} kind="tx" />
              </p>
            )
          }
        />
        <Action
          n={3}
          testid="action-apply-alice"
          state={stateOf("applyAlice", applied, deposited && !!s.client, busy)}
          reason={deposited ? connecting(s) : "Deposit first"}
          error={errFor(err, "applyAlice")}
          busy={busy}
          title={
            <span className="flex flex-wrap items-center gap-2">
              Apply pending balance <Label kind="onchain" />
            </span>
          }
          description="Folds the pending deposit into Alice's balance commitment C. The STARK is proved in this browser, in a Web Worker; no key leaves the page."
          control={
            <Button
              testid="apply-alice"
              disabled={!deposited || !s.client || !!busy}
              onClick={() =>
                run("applyAlice", "Applying", async (p) => {
                  const r = await s.client!.applyPending({ account: s.personas.Alice!.account!, onProgress: p });
                  s.record(`Alice: ApplyPendingBalance (${r.txCount} txs)`, r.signature, r.computeUnits);
                  s.setOutcome("applyAlice", toOutcome(r));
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
                <WriteMetrics r={app} s={s} />
              </div>
            ) : null
          }
        />
          </>
        }

        details={
          <>
      <Details testid="details-3" meta={conf ? `${Object.keys(conf.accounts).length} accounts · ${conf.txCount + (dep ? 1 : 0) + (app?.txCount ?? 0)} transactions` : "Recorded after Configure accounts"}>
        <KV
          rows={[
            ["Account size", "About 150 bytes per confidential account (implementation design, On-chain state)"],
            ["Key derivation", "HKDF from a 32-byte seed: spend key sk, ML-KEM-768 and X25519 viewing keys, auditor channel key"],
            ...(conf ? Object.entries(conf.signatures).map(([n, sig]) => [`${n}: configure`, <Addr key={n} s={s} value={sig} kind="tx" />] as [ReactNode, ReactNode]) : []),
            ...(conf ? [["Configure transactions", `${fmt(conf.txCount)} in total`] as [ReactNode, ReactNode]] : []),
            ...(app?.signatures ? [["Apply transactions", `${fmt(app.signatures.length)} (proof buffer, chunks, final instruction)`] as [ReactNode, ReactNode]] : []),
          ]}
        />
      </Details>
          </>
        }
      />
  );
}

// ------------------------------------------------------------------ 4 Private transfer

interface TransferOutcome extends WriteOutcome {
  amount: string;
  cm?: string;
}

export function Transfer({ s, run, busy, err }: SceneProps) {
  const [amount, setAmount] = useState(DEMO_AMOUNT);
  const sent = s.done("transfer");
  const out = s.outcome<TransferOutcome>("transfer");
  const ok = /^\d+$/.test(amount) && BigInt(amount) > 0n && BigInt(amount) <= 1_000_000n;
  const go = () =>
    run("transfer", "Sending private transfer", async (p) => {
      const a = s.personas.Alice!;
      const r = await s.client!.transfer({ from: a.account!, owner: a.owner, to: s.personas.Bob!.account!, amount: BigInt(amount), onProgress: p });
      s.record(`Alice → Bob transfer (${r.txCount} txs)`, r.signature, r.computeUnits);
      s.setOutcome("transfer", { ...toOutcome(r), amount, cm: toHex(r.cm) } satisfies TransferOutcome);
      s.mark("transfer");
    });
  return (
    <Step
        basis={
          <>
            This project&apos;s proposal (implementation design, Circuits). In this demo the proof is verified off-chain by the attestor service and the program checks its signed
            attestation (Verification: off-chain attestation, demo only); the program itself checks that C_old is current and binds the recipient and mint.
          </>
        }
        refs={[REF.designFlow, REF.designCircuits, REF.docsTransfer, REF.docsStatus]}
        points={[
          <>Alice knows sk for her K = H(sk), her old commitment opens to her balance b, and the new commitment holds b − v.</>,
          <>0 ≤ v ≤ b &lt; 2^64, so no amount can wrap around the field.</>,
          <>The auditor ciphertext encrypts the same v, under the key Alice committed to as A.</>,
        ]}
        lead={
          <>
        Alice sends Bob an amount that never appears on-chain. Her browser proves, in one STARK, that the transfer is valid; the transaction replaces her balance commitment and appends a
        note commitment to Bob&apos;s pending chain. The proof shows:
          </>
        }
        provenance={PROV.transfer}

        actions={
          <>
      <Action
        n={1}
        testid="action-transfer"
        state={stateOf("transfer", sent, !!s.client && !!s.personas.Bob?.account, busy)}
        reason={connecting(s) ?? "Complete Account setup first"}
        error={errFor(err, "transfer")}
        busy={busy}
        title={
          <span className="flex flex-wrap items-center gap-2">
            Alice to Bob, amount hidden <Label kind="onchain" />
          </span>
        }
        description={
          BUILD_CLUSTER === "devnet" && BUILD_TX_VERSION === 1 && INS_DEVNET_V1
            ? `The proof (benchmark: ${fmt(INS.transfer.proof_bytes)} bytes) does not fit one transaction, so it is uploaded to a proof buffer in chunks: ${fmt(INS_DEVNET_V1.transfer?.tx_count)} v1 transactions in the recorded devnet run. The first transfer to Bob also opens the channel to him.`
            : `The proof (benchmark: ${fmt(INS.transfer.proof_bytes)} bytes) does not fit one transaction, so it is uploaded to a proof buffer in chunks: about ${fmt(INS.transfer.tx_count)} legacy transactions on localnet. The first transfer to Bob also opens the channel to him.`
        }
        control={
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-subtle">
              Amount (base units, at most 1,000,000)
              <input
                aria-label="Amount"
                inputMode="numeric"
                className="mt-1 block w-40 rounded-md border border-white/10 bg-ink px-3 py-2 font-mono text-sm text-fg disabled:text-subtle"
                value={amount}
                disabled={!!busy}
                onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))}
              />
            </label>
            <Button testid="transfer" disabled={!s.personas.Bob?.account || !s.client || !!busy || !ok} onClick={go}>
              Prove and send
            </Button>
          </div>
        }
        outcome={
          busy?.id === "transfer" ? (
            <Stages busy={busy} />
          ) : sent && out ? (
            <div className="space-y-3" data-testid="outcome-transfer">
              <Stages complete />
              <p className="text-sm text-muted">
                Sent <span className="font-mono text-fg">{fmt(Number(out.amount))}</span> base units. On-chain, the amount appears only inside a commitment and two ciphertexts.
              </p>
              <WriteMetrics r={out} s={s} />
            </div>
          ) : null
        }
      />
          </>
        }

        details={
          <>
      <Details testid="details-4" meta={out ? `${fmt(out.signatures?.length ?? out.txCount)} transactions · 1 commitment` : "Recorded after the transfer"}>
        <KV
          rows={[
            ["Note commitment cm", out?.cm ? <Hex key="cm">{out.cm}</Hex> : "-"],
            ["Transaction size", BUILD_TX_VERSION === 1 ? `v1, up to ${fmt(TX_SIZE.v1)} bytes` : `legacy, up to ${fmt(TX_SIZE.legacy)} bytes`],
            ["Per-transfer payloads", "Recipient payload about 70 B (AES-256-GCM); auditor payload about 40 B (design estimates)"],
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
      </Details>
          </>
        }
      />
  );
}

// ------------------------------------------------------------------ 5 Three views

type Transferred = Extract<PqcbEvent, { type: "Transferred" }>;
interface ViewsOutcome {
  signature?: string;
  fields: [string, string][];
  recipient: string;
  auditor: { amount: string | null; ok: boolean; vault: string; rebuilt: string };
}

export function ThreeViews({ s, run, busy, err }: SceneProps) {
  const loaded = s.done("views");
  const v = s.outcome<ViewsOutcome>("views");
  const load = () =>
    run("views", "Reading events and the auditor service", async () => {
      const bob = s.personas.Bob!.account!;
      const batches = await s.client!.eventsFor(bob);
      let last: Transferred | null = null;
      let sig: string | undefined;
      for (const b of batches)
        for (const e of b.events)
          if (e.type === "Transferred" && e.recipient === bob) {
            last = e;
            sig = b.signature;
          }
      if (!last) throw new Error("No transfer to Bob found in the program's events.");
      const pending = await s.client!.pendingNotes(bob);
      const mine = pending.notes.find((n) => toHex(n.cm) === toHex(last!.cm));
      const recipient = mine?.opening ? mine.opening.v.toString() : pending.notes.length === 0 ? "already applied" : "cannot open";
      const q = `mint=${s.mintConfig}&program=${s.service!.programId}`;
      const tr = (await (await fetch(`${s.cfg.serviceUrl}/transfers?${q}`)).json()) as { transfers: { amount: string | null }[] };
      const rec = (await (await fetch(`${s.cfg.serviceUrl}/reconcile?${q}`)).json()) as { ok: boolean; vault: string; rebuiltTotal: string };
      const lastT = tr.transfers[tr.transfers.length - 1];
      s.setOutcome("views", {
        signature: sig,
        fields: [
          ["C_old", toHex(last.cOld)],
          ["C_new", toHex(last.cNew)],
          ["cm", toHex(last.cm)],
          ["auditor ciphertext", toHex(last.ctAud)],
          ["recipient payload", toHex(last.payload)],
        ],
        recipient,
        auditor: { amount: lastT?.amount ?? null, ok: rec.ok, vault: rec.vault, rebuilt: rec.rebuiltTotal },
      } satisfies ViewsOutcome);
      s.mark("views");
    });
  const bytes = (hex: string) => `${fmt(hex.length / 2)} B`;
  return (
    <Step
        basis={
          <>
            This project&apos;s proposal (implementation design, Encryption and Security properties). The auditor key is split into 2-of-3 demo key shares held by one service process.
          </>
        }
        refs={[REF.designEncryption, REF.designSecurity, REF.docsAuditor]}
        points={[
          <>The public chain sees commitments and ciphertexts, never the amount.</>,
          <>Bob opens his payload with the key ratcheted from his ML-KEM-768 + X25519 channel and checks it against cm.</>,
          <>The auditor opens Alice&apos;s auditor channel and decrypts the ciphertext the proof binds, then checks that rebuilt balances match the vault.</>,
        ]}
        lead={
          <>
        One transfer, three observers. This step reads the program&apos;s events and asks the auditor service; it sends no transactions.
          </>
        }
        provenance={PROV.views}

        actions={
          <>
      <Action
        n={1}
        testid="action-views"
        state={stateOf("views", loaded, !!s.client && !!s.personas.Bob?.account, busy)}
        reason={connecting(s) ?? "Complete Private transfer first"}
        error={errFor(err, "views")}
        busy={busy}
        title="Load the three views of the transfer"
        control={
          <Button testid="views" disabled={!s.personas.Bob?.account || !s.client || !!busy} onClick={load}>
            Load views
          </Button>
        }
      />
          </>
        }

        exhibit={
          <>
      {loaded && v && (
        <div className="grid gap-4 md:grid-cols-3" data-testid="outcome-views">
          <div className="rounded-2xl border border-white/[0.08] bg-surface p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Public chain</h2>
              <Label kind="onchain" />
            </div>
            <ul className="mt-3 space-y-1.5 text-xs">
              {v.fields.map(([k, hex]) => (
                <li key={k} className="flex items-baseline justify-between gap-3">
                  <span className="text-muted">{k}</span>
                  <span className="font-mono text-subtle">{bytes(hex)}</span>
                </li>
              ))}
            </ul>
            <div className="mt-4 font-mono text-3xl text-fg/60">hidden</div>
            {v.signature && (
              <p className="mt-2 text-xs text-subtle">
                Transfer <Addr s={s} value={v.signature} kind="tx" />
              </p>
            )}
          </div>
          <div className="rounded-2xl border border-white/[0.08] bg-surface p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Recipient (Bob)</h2>
              <Label kind="onchain" />
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">Decrypted locally from the logged payload; checked against cm.</p>
            <div className="mt-4 font-mono text-3xl text-fg" data-testid="view-recipient">
              {v.recipient}
            </div>
          </div>
          <div className="rounded-2xl border border-white/[0.08] bg-surface p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Auditor</h2>
              <Label kind="onchain" />
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">Key: 2-of-3 demo key shares. Channel key k_a checked against A.</p>
            <div className="mt-4 font-mono text-3xl text-fg" data-testid="view-auditor">
              {v.auditor.amount ?? "-"}
            </div>
            <div className={`mt-3 rounded-md px-2.5 py-1.5 text-xs ${v.auditor.ok ? "bg-ok/10 text-ok" : "bg-bad/10 text-bad"}`} data-testid="supply-check">
              {v.auditor.ok ? "✓ Supply check" : "✗ Supply check"}: vault {fmt(Number(v.auditor.vault))} = rebuilt {fmt(Number(v.auditor.rebuilt))}
            </div>
          </div>
        </div>
      )}
          </>
        }

        details={
          <>
      <Details testid="details-5" meta={v ? `${v.fields.length} on-chain fields` : "Recorded after Load views"}>
        {v ? <KV rows={v.fields.map(([k, hex]) => [k, <Hex key={k}>{hex}</Hex>] as [ReactNode, ReactNode])} /> : <p className="text-sm text-muted">Load the views to see the raw values.</p>}
      </Details>
          </>
        }
      />
  );
}

// ------------------------------------------------------------------ 6 Apply pending balance

interface ApplyOutcome extends WriteOutcome {
  before: string;
  after: string;
  credited: string;
}

export function Apply({ s, run, busy, err }: SceneProps) {
  const applied = s.done("applyBob");
  const out = s.outcome<ApplyOutcome>("applyBob");
  return (
    <Step
        basis={<>This project&apos;s proposal (implementation design, Circuits: Apply pending balance). Verification: off-chain attestation (demo only).</>}
        refs={[REF.designCircuits, REF.designState, REF.docsApply]}
        points={[
          <>The proof opens the pending notes against the accumulator chain P and sets C_new = H(b + Σv ‖ r&apos;), with the sum below 2^64.</>,
          <>A note Bob cannot open can be skipped and is never credited, so a sender cannot block his account.</>,
          <>The pending chain is a hash chain, so the account never grows and cannot be filled with dust.</>,
        ]}
        lead={
          <>
        Incoming transfers wait in Bob&apos;s pending chain until he folds them into his balance commitment, as in Token-2022&apos;s apply step.
          </>
        }
        provenance={PROV.apply}

        actions={
          <>
      <Action
        n={1}
        testid="action-apply-bob"
        state={stateOf("applyBob", applied, !!s.client && !!s.personas.Bob?.account, busy)}
        reason={connecting(s) ?? "Complete Three views first"}
        error={errFor(err, "applyBob")}
        busy={busy}
        title={
          <span className="flex flex-wrap items-center gap-2">
            Bob applies his pending notes <Label kind="onchain" />
          </span>
        }
        control={
          <Button
            testid="apply-bob"
            disabled={!s.personas.Bob?.account || !s.client || !!busy}
            onClick={() =>
              run("applyBob", "Applying", async (p) => {
                const bob = s.personas.Bob!.account!;
                const before = await s.client!.getBalance({ account: bob });
                const r = await s.client!.applyPending({ account: bob, onProgress: p });
                const after = await s.client!.getBalance({ account: bob });
                s.record(`Bob: ApplyPendingBalance (${r.txCount} txs)`, r.signature, r.computeUnits);
                s.setOutcome("applyBob", { ...toOutcome(r), before: before.balance.toString(), after: after.balance.toString(), credited: r.credited.toString() } satisfies ApplyOutcome);
                s.mark("applyBob");
              })
            }
          >
            Prove and apply
          </Button>
        }
        outcome={
          busy?.id === "applyBob" ? (
            <Stages busy={busy} />
          ) : applied && out ? (
            <div className="space-y-4" data-testid="outcome-apply-bob">
              <Stages complete />
              <div className="flex flex-wrap items-baseline gap-3 font-mono text-2xl" data-testid="bob-balance">
                {fmt(Number(out.before))} <span className="text-subtle">→</span> <span className="text-ok">{fmt(Number(out.after))}</span>
                <span className="text-sm text-muted">(+{fmt(Number(out.credited))})</span>
              </div>
              <p className="text-xs text-subtle">Bob&apos;s balance, decrypted in this browser from his local opening; on-chain only the commitment changed.</p>
              <WriteMetrics r={out} s={s} />
            </div>
          ) : null
        }
      />
          </>
        }

        details={
          <>
      <Details testid="details-6" meta={out?.signatures ? `${fmt(out.signatures.length)} transactions` : "Recorded after the apply"}>
        {out?.signatures ? (
          <ul className="max-h-48 space-y-1 overflow-auto pr-2">
            {out.signatures.map((sig) => (
              <li key={sig}>
                <Addr s={s} value={sig} kind="tx" />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Transaction list appears after the apply.</p>
        )}
      </Details>
          </>
        }
      />
  );
}

// ------------------------------------------------------------------ 7 Attack lab

const ATTACK_TEXT: Record<AttackName, { title: string; what: string; rule: string }> = {
  tamperedProof: {
    title: "Tampered proof",
    what: "Flip one byte of a valid proof and reuse the attestation of the honest proof.",
    rule: "The program recomputes keccak(proof) from the uploaded buffer, so the attestation no longer matches.",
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
};

type AttackOutcome = { got: string; rejected: boolean; rejectedSignature?: string; expected: string };

export function AttackLab({ s, run, busy, err }: SceneProps) {
  const ready = !!s.client && !!s.personas.Carol?.account && !!s.personas.Alice?.account;
  const allDone = ATTACKS.every((a) => s.done(`attack:${a}`));
  const next = ATTACKS.find((a) => !s.done(`attack:${a}`));
  const returned = s.done("returned");
  const rejected = ATTACKS.filter((a) => s.outcome<AttackOutcome>(`attack:${a}`)?.rejected).length;
  return (
    <Step
        basis={
          <>
            This project&apos;s proposal (implementation design, rules the program enforces). Proof verification is an off-chain attestation in this demo, so the tampered proof is caught
            by the attestation check; the other four rules are enforced by the program itself.
          </>
        }
        refs={[REF.designSecurity, REF.designCircuits, REF.docsDefence, REF.docsErrors]}
        lead={
          <>
        Five transactions built to break the rules. Each one lands on-chain as a failed transaction carrying the program&apos;s error. The attacks are independent of each other; the first
        pass runs them in a fixed order so each result can be read in turn. After all five have run, any of them can be run again.
          </>
        }
        provenance={PROV.attacks}

        exhibit={
          <Panel testid="scoreboard">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.06] px-5 py-5">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-fg">Five rules, five attack transactions</h2>
                <p className="mt-1 max-w-xl text-[13px] leading-5 text-muted">One row per rule: what the attack tries, the error the program must return, and the failed transaction once it has run.</p>
              </div>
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
                const running = busy?.id === id;
                const firstPassLocked = !allDone && !ran && a !== next;
                const state: ActionState = running ? "running" : !allDone && ran ? "done" : firstPassLocked || !ready || returned ? "locked" : allDone ? "rerun" : "next";
                const reason = returned
                  ? "The session keypair's SOL was returned to the faucet; restart the demo to run attacks again."
                  : !ready
                    ? (connecting(s) ?? "Complete the earlier steps first")
                    : firstPassLocked
                      ? `Runs after ${ATTACK_TEXT[ATTACKS[ATTACKS.indexOf(a) - 1]!].title}`
                      : null;
                const error = errFor(err, id);
                const status = running ? "Running" : r ? (r.rejected ? "Rejected" : "Not rejected") : state === "next" ? "Ready" : "Waiting";
                return (
                  <li key={a} data-testid={`action-attack-${a}`} data-state={state} className={`px-5 py-4 ${state === "next" || running ? "bg-accent/[0.04]" : ""}`}>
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
                          className={`inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.1em] ${r?.rejected && !running ? "text-ok" : r && !running ? "text-bad" : state === "next" || running ? "text-accent" : "text-subtle"}`}
                        >
                          {state === "locked" && !r ? <LockIcon className="h-3 w-3" /> : <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />}
                          {status}
                        </span>
                        {state !== "done" && (
                          <Button
                            testid={`attack-${a}`}
                            variant={ran ? "secondary" : state === "next" ? "primary" : "secondary"}
                            disabled={(state !== "next" && state !== "rerun") || !!busy}
                            onClick={() =>
                              run(id, `Running attack: ${ATTACK_TEXT[a].title}`, async () => {
                                if (ran) await s.checkFeePayer(); // re-runs: the session keypair must still be able to pay
                                const alice = await s.handle("Alice");
                                if (a !== "tamperedProof" && a !== "drain") await s.client!.ensureChannel(alice!, s.personas.Alice!.owner, s.personas.Bob!.account!);
                                const res = await (await import("@pqcb/sdk")).runAttack(
                                  { client: s.client!, alice: alice!, bob: s.personas.Bob!.account!, carol: s.personas.Carol!.account!, destination: s.personas.Alice!.token! },
                                  a,
                                );
                                if (res.rejectedSignature) s.record(`Attack ${a}: rejected with ${res.got}`, res.rejectedSignature);
                                s.setOutcome(id, { got: res.got, rejected: res.rejected, rejectedSignature: res.rejectedSignature, expected: res.expected } satisfies AttackOutcome);
                                s.mark(id);
                              })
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
                      {running && busy && (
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

// ------------------------------------------------------------------ 8 Cost summary

export function CostSummary({ s, run, busy, err, requestRestart }: SceneProps) {
  const k = ["transfer", "apply", "withdraw"] as const;
  const returned = s.done("returned");
  const back = s.outcome<{ lamports: string; signature: string }>("returned");
  const th = "px-3 py-2.5 font-medium";
  return (
    <Step
        basis={
          <>
            Measured: <Mono>bench/results.json</Mono> (generated {META.generatedAt}, commit {META.commit}). Compute units cover the attestation check, not an on-chain Plonky3 verifier
            (Verification: off-chain attestation, demo only). Columns marked Projection are not measured.
          </>
        }
        refs={[REF.docsCosts, REF.designInstructions]}
        lead={
          <>
        What the proposal costs today. Each STARK proof is tens of kilobytes, so every proof-carrying instruction takes many transactions. Today&apos;s design uses far fewer bytes; this
        proposal pays in proof size for privacy and soundness that hold once a CRQC exists.
          </>
        }
        provenance={PROV.cost}

        exhibit={
          <>
      <div className="space-y-3" data-testid="stat-strip">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Micro>One private transfer</Micro>
          <Label kind="measured" />
        </div>
        <Metrics
          items={[
            { label: "Proof", value: fmt(INS.transfer.proof_bytes), sub: "bytes" },
            { label: "Txs, legacy", value: fmt(INS.transfer.tx_count), sub: `${fmt(TX_SIZE.legacy)}-byte transactions, localnet` },
            { label: "Txs, v1", value: fmt(INS_DEVNET_V1?.transfer?.tx_count), sub: `${fmt(TX_SIZE.v1)}-byte transactions, devnet` },
            { label: "Compute units", value: fmt(INS.transfer.verify_cu), sub: "final instruction, attestation check" },
          ]}
        />
      </div>
      <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-5 py-3.5">
          <h2 className="text-sm font-semibold">Per instruction</h2>
          <Label kind="measured" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-xs text-subtle">
              <tr className="border-b border-white/[0.08]">
                <th className={th}>Instruction</th>
                <th className={th}>Proof bytes</th>
                <th className={th}>Txs, legacy (localnet)</th>
                <th className={th}>Txs, v1 (devnet)</th>
                <th className={th}>CU, final ix</th>
                <th className={th}>Prove, browser</th>
              </tr>
            </thead>
            <tbody className="whitespace-nowrap font-mono text-[13px]">
              {k.map((name) => {
                const i = INS[name];
                return (
                  <tr key={name} className="border-b border-white/[0.06] last:border-0">
                    <td className="px-3 py-2.5 font-sans font-medium">{name}</td>
                    <td className="px-3">{fmt(i.proof_bytes)}</td>
                    <td className="px-3">{fmt(i.tx_count)}</td>
                    <td className="px-3">{fmt(INS_DEVNET_V1?.[name]?.tx_count)}</td>
                    <td className="px-3">{fmt(i.verify_cu)}</td>
                    <td className="px-3">{fmt(i.prove_ms_wasm)} ms</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-5 py-3.5">
          <h2 className="text-sm font-semibold">Token-2022 Confidential Transfers, measured on {BASELINE?.cluster ?? "localnet"}</h2>
          <Label kind="measured" />
        </div>
        {BASELINE ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-subtle">
                <tr className="border-b border-white/[0.08]">
                  <th className={th}>Step</th>
                  <th className={th}>Txs</th>
                  <th className={th}>Bytes</th>
                  <th className={th}>CU (all txs)</th>
                </tr>
              </thead>
              <tbody className="font-mono text-[13px]">
                {["configure", "deposit", "apply", "transfer", "withdraw"].map((key) => {
                  const b = BASELINE?.[key];
                  return (
                    <tr key={key} className="border-b border-white/[0.06] last:border-0">
                      <td className="px-3 py-2.5 font-sans font-medium">{key}</td>
                      {b?.error ? (
                        <td colSpan={3} className="px-3 py-2.5 font-sans text-xs text-warn">
                          not measured: {dash(b.error.slice(0, 120))}…
                        </td>
                      ) : (
                        <>
                          <td className="px-3">{fmt(b?.tx_count)}</td>
                          <td className="px-3">{fmt(b?.total_tx_bytes)}</td>
                          <td className="px-3">{fmt(b?.cu)}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="p-4 text-sm">Not measured yet (run node bench/token2022-baseline.mjs).</p>
        )}
      </div>
      <section className="rounded-2xl border border-accent/25 bg-accent/[0.03] p-5 sm:p-6" aria-labelledby="finish-h">
        <h2 id="finish-h" className="text-base font-semibold">
          End of the demo
        </h2>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-muted">
          Every step can now be reopened to review it, and the attacks can be run again.{" "}
          {BUILD_CLUSTER === "devnet" ? "When you are done, return the session keypair's leftover devnet SOL so the faucet can fund the next visitor. After that no on-chain action can run in this session." : ""}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {BUILD_CLUSTER === "devnet" &&
            (returned ? (
              <span className="text-sm text-ok" data-testid="returned">
                Returned {fmt(Number(back?.lamports ?? 0))} lamports to the faucet{back?.signature ? "." : ""}{" "}
                {back?.signature && <Addr s={s} value={back.signature} kind="tx" />}
              </span>
            ) : (
              <Button testid="return-sol" variant="secondary" disabled={!!busy || !s.client} onClick={() => run("return", "Returning leftover SOL", async () => void (await s.returnLeftover()))}>
                Return leftover SOL
              </Button>
            ))}
          <Button testid="restart-final" variant="ghost" disabled={!!busy} onClick={requestRestart}>
            Restart demo
          </Button>
        </div>
        {busy?.id === "return" && (
          <div className="mt-3">
            <RunStatus busy={busy} />
          </div>
        )}
        {err?.id === "return" && (
          <p role="alert" className="mt-3 text-sm text-bad" data-testid="error">
            {err.message}
          </p>
        )}
      </section>
          </>
        }
        details={
      <Details testid="details-8" title="Wire bytes, native prove time and projections" meta="3 instructions · 2 projected columns">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-left text-sm">
            <thead className="text-xs text-subtle">
              <tr className="border-b border-white/[0.08]">
                <th className={th}>Instruction</th>
                <th className={th}>Bytes on the wire (legacy)</th>
                <th className={th}>Prove, native</th>
                <th className={th}>
                  <span className="flex flex-col items-start gap-1">
                    Txs at 4 KB <Label kind="projection" />
                  </span>
                </th>
                <th className={th}>
                  <span className="flex flex-col items-start gap-1">
                    Txs at 8 KB <Label kind="projection" />
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="whitespace-nowrap font-mono text-[13px]">
              {k.map((name) => {
                const i = INS[name];
                return (
                  <tr key={name} className="border-b border-white/[0.06] last:border-0">
                    <td className="px-3 py-2.5 font-sans font-medium">{name}</td>
                    <td className="px-3">{fmt(i.total_tx_bytes)}</td>
                    <td className="px-3">{fmt(i.prove_ms_native)} ms</td>
                    <td className="px-3 text-muted">{i.proof_bytes ? fmt(projectTxCount(i.proof_bytes, TX_SIZE.v1)) : "-"}</td>
                    <td className="px-3 text-muted">{i.proof_bytes ? fmt(projectTxCount(i.proof_bytes, TX_SIZE.simd0742)) : "-"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs leading-5 text-subtle">
          The legacy columns are the localnet run ({fmt(TX_SIZE.legacy)}-byte transactions; e2e {E2E?.generated_at ?? "-"}); the devnet column is the v1 run on Solana devnet (
          {fmt(TX_SIZE.v1)}-byte transactions, bench/results.json instructions_devnet_v1). Projections divide the measured proof bytes by the payload of a {fmt(TX_SIZE.v1)}-byte (v1) or{" "}
          {fmt(TX_SIZE.simd0742)}-byte (SIMD-0742 draft) transaction.
        </p>
        <p className="text-xs leading-5 text-subtle">{dash(BASELINE?.source)}</p>
        {BASELINE_DEVNET && (
          <p className="text-xs leading-5 text-subtle" data-testid="t22-devnet">
            Re-run on Solana devnet ({BASELINE_DEVNET.measured_at?.slice(0, 10)}):{" "}
            {BASELINE_DEVNET.configure?.error
              ? `not measured; configure failed: ${dash((BASELINE_DEVNET.configure.program_logs ?? []).join("; ") || BASELINE_DEVNET.configure.error.slice(0, 120))}`
              : `configure ${fmt(BASELINE_DEVNET.configure?.tx_count)} txs`}
            . {dash(BASELINE_DEVNET.source)}
          </p>
        )}
      </Details>
        }
      />
  );
}

export const SCENES: { id: number; kind: LabelKind; C: (p: SceneProps) => ReactNode }[] = [
  { id: 0, kind: "onchain", C: Session },
  { id: 1, kind: "sample", C: TodaysDesign },
  { id: 2, kind: "simulation", C: Harvest },
  { id: 3, kind: "onchain", C: AccountSetup },
  { id: 4, kind: "onchain", C: Transfer },
  { id: 5, kind: "onchain", C: ThreeViews },
  { id: 6, kind: "onchain", C: Apply },
  { id: 7, kind: "onchain", C: AttackLab },
  { id: 8, kind: "measured", C: CostSummary },
];
export const sceneTitle = (id: number) => STEP_TITLES[id]!;

/** Plain-language explanation for transaction errors a visitor can hit (note 9). */
export function explainError(message: string): string {
  if (/InvalidAccountForFee|AccountNotFound|insufficient funds for fee|InsufficientFundsForFee/i.test(message))
    return `The session keypair cannot pay the transaction fee (${/InvalidAccountForFee|AccountNotFound|InsufficientFundsForFee/.exec(message)?.[0] ?? "no SOL"}). Its SOL was spent or returned to the faucet; restart the demo for a funded session.`;
  return message;
}

/** Shown under the header so each step's on-chain label is explained once. */
export const LABEL_KEY: ReactNode = (
  <>
    <Label kind="onchain" /> sends or reads transactions on {CLUSTER_LABEL}. <Label kind="simulation" /> and <Label kind="projection" /> are not measured.
  </>
);
