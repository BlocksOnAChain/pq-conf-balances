import Link from "next/link";
import { Badge } from "@/components/Badge";
import { SiteFooter, SiteHeader, DOCS, DESIGN_DOC, RESEARCH_PAPER } from "@/components/site";
import { BASELINE, INS, META, TX_SIZE, fmt, projectTxCount } from "@/lib/results";
import { BUILD_CLUSTER } from "@/lib/cluster";

const kb = (b?: number) => (b ? `${fmt(b / 1000, 1)} KB` : "—");

function Section({ id, eyebrow, title, children }: { id: string; eyebrow: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="mx-auto max-w-6xl px-4 pt-24">
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-teal-300">{eyebrow}</p>
      <h2 id={`${id}-h`} className="mt-2 text-2xl font-semibold sm:text-3xl">
        {title}
      </h2>
      <div className="mt-8">{children}</div>
    </section>
  );
}

const glass = "rounded-2xl border border-white/10 bg-white/[0.03] shadow-[0_0_0_1px_rgba(139,92,246,0.06),0_8px_40px_-20px_rgba(45,212,191,0.25)]";

const BREAKS = [
  { name: "Twisted ElGamal", protects: "Hides every balance and transfer amount.", qday: "Shor's algorithm recovers the secret key from the public key; every stored ciphertext opens, back to the first transfer." },
  { name: "Pedersen commitments", protects: "Binds each amount so it cannot be changed after the fact.", qday: "Binding breaks: a commitment can be opened to a different amount, so balances can be falsified without any signing key." },
  { name: "Bulletproofs / sigma proofs", protects: "Prove amounts are in range and balances never go negative.", qday: "Soundness rests on discrete logs; forged proofs can mint tokens from nothing." },
  { name: "Ed25519", protects: "Owner signatures and, today, the seed for the encryption keys.", qday: "The signing key falls; keys derived from a signature fall with it." },
];

const STEPS = [
  { k: "configure", t: "Configure", proved: "Nothing yet: keys are derived from a fresh 32-byte seed, not a signature.", chain: "K = H(sk), the hash of the ML-KEM + X25519 viewing key, the auditor commitment A." },
  { k: "deposit", t: "Deposit", proved: "No proof: the amount is public because real tokens move into the vault.", chain: "The amount, a note commitment, the deposit counter D." },
  { k: "transfer", t: "Transfer", proved: "Knowledge of sk; old balance − amount = new balance, both in 64-bit range; the note and auditor ciphertext carry the same amount.", chain: "Old and new balance commitments, the note commitment, the auditor ciphertext, a sealed payload." },
  { k: "apply", t: "Apply", proved: "Pending notes open to amounts that add up to the new balance.", chain: "Old and new commitments; the pending chain resets." },
  { k: "withdraw", t: "Withdraw", proved: "Knowledge of sk; balance − amount stays in range.", chain: "The amount (tokens leave the vault) and the withdrawal counter W ≤ D." },
];

const LAYERS = [
  { t: "Pool cap and rate limit", s: "Withdrawals never exceed deposits (W ≤ D), and an hourly limit slows any drain — even with a forged proof." },
  { t: "Continuous supply check", s: "The auditor rebuilds every balance from proved payloads and compares the total with the vault; a mismatch triggers a freeze." },
  { t: "Second verifier", s: "An independently written verifier runs as a shadow, so one verifier bug is not enough to mint." },
  { t: "Post-quantum authority", s: "Upgrade and freeze keys held in a Falcon-512 smart account with a timelock, or no upgrade key at all." },
];

const PHASES = [
  { t: "Containment", s: "Cap value held in today's Confidential Transfers, rotate auditor keys, move authorities to post-quantum accounts.", gate: "Build-or-partner decision" },
  { t: "Design", s: "Fix circuits, Poseidon2 parameters and the auditor cipher; outside cryptographic review.", gate: "Milestone 1: measured proof bytes and verification CU on devnet" },
  { t: "Build", s: "On-chain verifier, SDK, wallet integration, auditor supply-check service, second verifier.", gate: "Verifier fits Solana's compute budget" },
  { t: "Audit", s: "Two independent audits plus formal verification of the circuits.", gate: "Audits closed" },
  { t: "Launch", s: "Mainnet mint with post-quantum or no program authority.", gate: "" },
];

const FAQ = [
  { q: "Why not lattices?", a: "Published lattice confidential-transaction schemes are still larger than a Solana transaction per transfer and have no Solana verifier (see the research paper). This design uses ML-KEM only for encryption, hedged with X25519, so soundness never rests on lattices." },
  { q: "Why not Groth16?", a: "Groth16 needs pairings, and pairings fall to Shor's algorithm; its usual curve, BN254, is also now treated as below target security. A STARK's soundness rests on hash functions." },
  { q: "Why a wrapper, not a Token-2022 change?", a: "The design keeps today's account model and swaps only the cryptography. A separate program holds the underlying tokens in a vault, so it works with an existing mint without changing the Token-2022 program itself, and keeps the same five-step flow." },
  { q: "Is this official?", a: "No. It is a proposal with a devnet demo. It is not audited, not endorsed by the Solana Foundation, and not official Solana documentation." },
];

const SNIPPET = `const pq = createPqcbClient({ rpc, rpcSubscriptions, programId, core, payer, attestor });

await pq.initializeMint({ underlyingMint, auditorPublicKey, rateLimitBps: 500 });
const acct = await pq.configureAccount({ owner, mint });   // creates seed + keys
await pq.deposit({ account: acct.account.address, owner, amount: 1_000_000n, source });

const r = await pq.transfer({ from, owner, to: bob, amount: 250_000n,
  onProgress: (stage, pct) => ui.update(stage, pct) });
// r = { signature, signatures, proofBytes, txCount, computeUnits, proveMs }

await pq.applyPending({ account: bob });
await pq.withdraw({ account: from, owner, amount: 100_000n, destination });
const bal = await pq.getBalance({ account: from });         // decrypted locally

// auditor side
const view = await auditor.decryptTransfers({ mint });
const check = await auditor.reconcileSupply({ mint });     // { vault, rebuiltTotal, ok }`;

export default function Home() {
  const t = INS.transfer;
  const bTransfer = BASELINE?.transfer;
  return (
    <>
      <SiteHeader />
      <main id="main">
        {/* 1 Hero */}
        <section className="relative overflow-hidden">
          <div aria-hidden className="bg-grid pointer-events-none absolute inset-0 opacity-60" />
          <div aria-hidden className="pointer-events-none absolute -top-40 left-1/2 h-[480px] w-[720px] -translate-x-1/2 rounded-full bg-gradient-to-r from-violet-600/30 to-teal-500/20 blur-3xl" />
          <div className="relative mx-auto max-w-6xl px-4 pb-16 pt-20 sm:pt-28">
            <Badge />
            <h1 className="mt-6 max-w-3xl text-4xl font-semibold leading-tight tracking-tight sm:text-6xl">
              Confidential balances that{" "}
              <span className="bg-gradient-to-r from-violet-400 to-teal-300 bg-clip-text text-transparent">outlive quantum computers.</span>
            </h1>
            <p className="mt-6 max-w-2xl text-lg text-white/85">
              A post-quantum design for private token balances on Solana: hash-based proofs, ML-KEM encryption, the same five-step flow.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/demo" className="rounded-xl bg-gradient-to-r from-violet-600 to-teal-600 px-5 py-3 font-medium text-white shadow-lg shadow-violet-900/40">
                Try the devnet demo
              </Link>
              <a href={`${DOCS}/`} className="rounded-xl border border-white/20 px-5 py-3 font-medium">
                Read the docs
              </a>
              <a href={DESIGN_DOC} className="rounded-xl border border-white/20 px-5 py-3 font-medium">
                Read the design
              </a>
            </div>
            <p className="mt-4 text-xs text-white/75">
              {BUILD_CLUSTER === "devnet"
                ? "The demo sends real transactions on Solana devnet from a throwaway burner wallet that the demo faucet funds with devnet SOL (no real funds)."
                : "This build of the demo runs on a local validator (localnet)."}
            </p>
          </div>
        </section>

        {/* 2 Problem */}
        <Section id="problem" eyebrow="The problem" title="Harvest now, decrypt later">
          <div className={`${glass} p-6`}>
            <ol className="timeline grid gap-4 sm:grid-cols-3" aria-label="Timeline">
              <li className="timeline-step">
                <div className="font-mono text-xs text-white/75">Today</div>
                <div className="mt-2 font-medium">Ciphertexts are written to the chain</div>
                <div className="mt-2 font-mono text-[12px] text-violet-200">ElGamal(250 000) → 0x9f3c…a1e0</div>
              </li>
              <li className="timeline-step">
                <div className="font-mono text-xs text-white/75">Every day after</div>
                <div className="mt-2 font-medium">Anyone can copy the full ledger</div>
                <div className="mt-2 font-mono text-[12px] text-violet-200">archive ← every account, every transfer</div>
              </li>
              <li className="timeline-step">
                <div className="font-mono text-xs text-white/75">Q-day</div>
                <div className="mt-2 font-medium">A quantum computer opens them</div>
                <div className="mt-2 font-mono text-[12px] text-rose-200">0x9f3c…a1e0 → 250 000</div>
              </li>
            </ol>
            <p className="mt-6 text-white/85">What&apos;s published can&apos;t be unpublished.</p>
            <p className="mt-1 text-xs text-white/75">Illustration. The demo&apos;s Q-day scene is a labelled simulation.</p>
          </div>
        </Section>

        {/* 3 What breaks */}
        <Section id="breaks" eyebrow="What breaks today" title="Four primitives, one assumption">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {BREAKS.map((b) => (
              <div key={b.name} className={`${glass} p-5`}>
                <h3 className="font-semibold">{b.name}</h3>
                <p className="mt-3 text-xs uppercase tracking-wider text-white/70">Protects</p>
                <p className="mt-1 text-sm text-white/85">{b.protects}</p>
                <p className="mt-3 text-xs uppercase tracking-wider text-rose-200">At Q-day</p>
                <p className="mt-1 text-sm text-white/85">{b.qday}</p>
              </div>
            ))}
          </div>
        </Section>

        {/* 4 How it works */}
        <Section id="how" eyebrow="How it works" title="Same five steps, different cryptography">
          <ol className="grid gap-3 md:grid-cols-5">
            {STEPS.map((s, i) => (
              <li key={s.k} tabIndex={0} className={`${glass} group step p-4 outline-none focus-visible:ring-2 focus-visible:ring-teal-300`} style={{ animationDelay: `${i * 120}ms` }}>
                <div className="flex items-center gap-2">
                  <span className="grid h-7 w-7 place-items-center rounded-full bg-gradient-to-br from-violet-600 to-teal-600 text-sm font-semibold">{i + 1}</span>
                  <span className="font-semibold">{s.t}</span>
                </div>
                <div className="mt-3 text-sm">
                  <p className="text-xs uppercase tracking-wider text-teal-200">Proved</p>
                  <p className="mt-1 text-white/85">{s.proved}</p>
                  <p className="mt-3 text-xs uppercase tracking-wider text-violet-200">On-chain</p>
                  <p className="mt-1 text-white/85">{s.chain}</p>
                </div>
              </li>
            ))}
          </ol>
        </Section>

        {/* 5 Live numbers */}
        <Section id="numbers" eyebrow="Live numbers" title="Measured by this repository, not estimated">
          <div className={`${glass} grid grid-cols-2 gap-6 p-6 md:grid-cols-4`}>
            {[
              { l: "Transfer proof", v: kb(t.proof_bytes), s: "Plonky3 STARK, ZK" },
              { l: "Transactions per transfer", v: fmt(t.tx_count), s: `${fmt(TX_SIZE.legacy)}-byte legacy txs; ${fmt(projectTxCount(t.proof_bytes ?? 0, TX_SIZE.simd0742))} at ${fmt(TX_SIZE.simd0742)} bytes (projection)` },
              { l: "Compute units", v: fmt(t.verify_cu), s: "final instruction; attestation check (demo fallback)" },
              { l: "Prove in the browser", v: t.prove_ms_wasm ? `${fmt(t.prove_ms_wasm)} ms` : "—", s: "WASM, Web Worker, single thread" },
            ].map((x) => (
              <div key={x.l}>
                <div className="text-xs uppercase tracking-wider text-white/75">{x.l}</div>
                <div className="mt-2 font-mono text-3xl text-white">{x.v}</div>
                <div className="mt-1 text-xs text-white/75">{x.s}</div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-white/75">
            From <span className="font-mono">bench/results.json</span> · generated {META.generatedAt} · commit <span className="font-mono">{META.commit}</span> · cluster {META.cluster}. Verification
            today: off-chain attestation (demo only).
          </p>
        </Section>

        {/* 6 Defence in depth */}
        <Section id="defence" eyebrow="Defence in depth" title="Four layers that don't trust the proofs">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {LAYERS.map((l, i) => (
              <div key={l.t} className={`${glass} p-5`}>
                <div className="font-mono text-xs text-teal-200">Layer {i + 1}</div>
                <h3 className="mt-1 font-semibold">{l.t}</h3>
                <p className="mt-2 text-sm text-white/85">{l.s}</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm text-white/80">
            The demo&apos;s attack lab sends five real attacks; the program rejects each one. Layer 3 is not built in the demo; layer 4 uses a classical keypair in the demo.
          </p>
        </Section>

        {/* 7 Side by side */}
        <Section id="compare" eyebrow="Side by side" title="Against Token-2022 Confidential Transfers">
          <div className={`${glass} overflow-x-auto`}>
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-xs uppercase tracking-wider text-white/75">
                <tr>
                  <th scope="col" className="p-4" />
                  <th scope="col" className="p-4">Token-2022 CT</th>
                  <th scope="col" className="p-4">PQCB</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-t border-white/10">
                  <th scope="row" className="p-4 font-medium">Privacy after Q-day</th>
                  <td className="p-4 text-rose-200">No: ElGamal ciphertexts open</td>
                  <td className="p-4 text-emerald-200">Yes: hash commitments; ML-KEM + X25519</td>
                </tr>
                <tr className="border-t border-white/10">
                  <th scope="row" className="p-4 font-medium">Soundness after Q-day</th>
                  <td className="p-4 text-rose-200">No: Pedersen binding and range proofs rest on discrete logs</td>
                  <td className="p-4 text-emerald-200">Yes: STARK over hashes, plus the W ≤ D cap</td>
                </tr>
                <tr className="border-t border-white/10">
                  <th scope="row" className="p-4 font-medium">Transactions per transfer</th>
                  <td className="p-4 font-mono">{bTransfer?.tx_count ? fmt(bTransfer.tx_count) : <span className="font-sans text-xs text-amber-200">not measured: the spl-token CLI&apos;s confidential commands failed on localnet and devnet (demo scene 8)</span>}</td>
                  <td className="p-4 font-mono">
                    {fmt(t.tx_count)} <span className="font-sans text-xs text-white/75">({kb(t.total_tx_bytes)} on the wire)</span>
                  </td>
                </tr>
                <tr className="border-t border-white/10">
                  <th scope="row" className="p-4 font-medium">Compute units</th>
                  <td className="p-4 font-mono">{bTransfer?.cu ? fmt(bTransfer.cu) : <span className="font-sans text-xs text-amber-200">not measured: the spl-token CLI&apos;s confidential commands failed on localnet and devnet (demo scene 8)</span>}</td>
                  <td className="p-4 font-mono">
                    {fmt(t.verify_cu)} <span className="font-sans text-xs text-white/75">(attestation check, not an on-chain STARK verifier)</span>
                  </td>
                </tr>
                <tr className="border-t border-white/10">
                  <th scope="row" className="p-4 font-medium">User flow</th>
                  <td className="p-4">configure · deposit · apply · transfer · withdraw</td>
                  <td className="p-4">the same five steps</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-sm text-white/80">Honestly: today&apos;s design uses fewer bytes per transfer. PQCB pays in proof size for privacy and soundness that survive Q-day.</p>
        </Section>

        {/* 8 For engineers */}
        <Section id="engineers" eyebrow="For engineers" title="A TypeScript SDK on @solana/kit">
          <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
            <pre className={`${glass} overflow-x-auto p-5 font-mono text-[12.5px] leading-relaxed text-white/90`}>
              <code>{SNIPPET}</code>
            </pre>
            <ul className="space-y-3 text-sm">
              <li>
                <a className="underline" href={`${DOCS}/`}>
                  Docs
                </a>{" "}
                — guides, reference, costs
              </li>
              <li>
                <a className="underline" href={`${DOCS}/reference/sdk/`}>
                  SDK reference
                </a>{" "}
                (TypeDoc)
              </li>
              <li>
                <a className="underline" href={DESIGN_DOC}>
                  Implementation design
                </a>
              </li>
              <li>
                <a className="underline" href={RESEARCH_PAPER}>
                  Research paper
                </a>
              </li>
              <li className="text-white/80">
                Repository: run <span className="font-mono">pnpm pqcb demo e2e</span> from the README quick start. Proving happens on the client only.
              </li>
            </ul>
          </div>
        </Section>

        {/* 9 Roadmap */}
        <Section id="roadmap" eyebrow="Roadmap" title="Five phases, four gates">
          <ol className="grid gap-3 md:grid-cols-5">
            {PHASES.map((p, i) => (
              <li key={p.t} className={`${glass} p-4`}>
                <div className="font-mono text-xs text-violet-200">Phase {i + 1}</div>
                <h3 className="mt-1 font-semibold">{p.t}</h3>
                <p className="mt-2 text-sm text-white/85">{p.s}</p>
                {p.gate && (
                  <p className="mt-3 border-t border-white/10 pt-2 text-xs text-teal-200">
                    Gate: <span className="text-white/85">{p.gate}</span>
                  </p>
                )}
              </li>
            ))}
          </ol>
          <p className="mt-3 text-xs text-white/75">Planning outline from the research paper, section 8. Dates there are estimates.</p>
        </Section>

        {/* 10 FAQ */}
        <Section id="faq" eyebrow="FAQ" title="Questions engineers ask first">
          <div className="space-y-3">
            {FAQ.map((f) => (
              <details key={f.q} className={`${glass} group p-5`}>
                <summary className="cursor-pointer list-none font-medium">
                  <span className="mr-2 inline-block text-teal-300 transition-transform group-open:rotate-90">›</span>
                  {f.q}
                </summary>
                <p className="mt-3 text-sm text-white/85">{f.a}</p>
              </details>
            ))}
          </div>
        </Section>
      </main>
      <SiteFooter />
    </>
  );
}
