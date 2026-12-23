import Link from "next/link";
import { Badge } from "@/components/Badge";
import { FlowSteps } from "@/components/landing";
import { SiteFooter, SiteHeader, DOCS, DESIGN_DOC, NAME } from "@/components/site";
import { ATTACKS } from "@pqcb/sdk";
import { BASELINE, DEVNET, DEVNET_META, INS, TXS_12K_LITESVM, TX_SIZE, fmt, measuredOn, numWord } from "@/lib/results";
import { WHY } from "@/lib/why";
import { BUILD_CLUSTER } from "@/lib/cluster";

const kb = (b?: number) => (b ? `${fmt(b / 1000, 1)} KB` : "-");

function Section({ id, eyebrow, title, intro, children, className = "", wide = false }: { id: string; eyebrow: string; title: string; intro?: React.ReactNode; children: React.ReactNode; className?: string; wide?: boolean }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className={`pt-28 sm:pt-36 ${wide ? "" : "mx-auto max-w-6xl px-5"} ${className}`}>
      <div className={wide ? "mx-auto max-w-6xl px-5" : ""}>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">{eyebrow}</p>
        <h2 id={`${id}-h`} className="mt-3 max-w-3xl text-3xl font-semibold tracking-tight sm:text-4xl">
          {title}
        </h2>
        {intro && <div className="mt-4 max-w-2xl text-base leading-relaxed text-muted">{intro}</div>}
      </div>
      <div className="mt-12">{children}</div>
    </section>
  );
}

const BREAKS = [
  { name: "Twisted ElGamal", protects: "Hides every balance and transfer amount.", qday: "Shor's algorithm recovers the secret key from the public key; every stored ciphertext opens, back to the first transfer." },
  { name: "Pedersen commitments", protects: "Binds each amount so it cannot be changed after the fact.", qday: "Binding breaks: a commitment can be opened to a different amount, so balances can be falsified without any signing key." },
  { name: "Bulletproofs / sigma proofs", protects: "Prove amounts are in range and balances never go negative.", qday: "Soundness rests on discrete logs; forged proofs can mint tokens from nothing." },
  { name: "Ed25519", protects: "Owner signatures and, today, the seed for the encryption keys.", qday: "The signing key falls; keys derived from a signature fall with it." },
];

const STEPS = [
  { k: "configure", t: "Configure", proved: "No proof. Keys are derived from a fresh 32-byte seed, not a signature.", chain: "K = H(sk), the hash of the ML-KEM + X25519 viewing key, the auditor commitment A." },
  { k: "deposit", t: "Deposit", proved: "No proof: the amount is public because the underlying tokens move into the vault.", chain: "The amount, the account's pending-deposit total, the deposit counter D." },
  { k: "transfer", t: "Transfer", proved: "Knowledge of sk; old balance − amount = new balance, both in 64-bit range; the note and auditor ciphertext carry the same amount.", chain: "Old and new balance commitments, the note commitment, the auditor ciphertext, a sealed payload." },
  { k: "apply", t: "Apply", proved: "Pending notes open to amounts that add up to the new balance.", chain: "Old and new commitments; the applied notes leave their pending slots." },
  { k: "withdraw", t: "Withdraw", proved: "Knowledge of sk; balance − amount stays in range.", chain: "The amount (tokens leave the vault) and the withdrawal counter W ≤ D." },
];

const LAYERS = [
  { t: "Pool cap and rate limit", s: "Withdrawals never exceed deposits (W ≤ D), and an hourly limit slows any drain, even with a forged proof." },
  { t: "Supply check on request", s: "The auditor rebuilds every balance from public deposits, withdrawals and decrypted transfers and compares the total with the vault. A mismatch is flagged in the result; nothing is frozen automatically." },
  { t: "Manual freeze", s: "The mint's freeze authority can freeze an account, which then cannot deposit, transfer, apply or withdraw. In the demo the authority is a classical keypair." },
];


export default function Home() {
  const t = DEVNET.transfer;
  const bTransfer = BASELINE?.transfer;
  const notMeasured = <span className="font-sans text-xs text-warn">not measured</span>;
  return (
    <>
      <SiteHeader current="home" />
      <main id="main">
        {/* 1 Hero */}
        <section className="relative overflow-hidden border-b border-white/[0.06]">
          <div aria-hidden className="bg-grid pointer-events-none absolute inset-0" />
          <div aria-hidden className="pointer-events-none absolute -top-48 left-[-10%] h-[520px] w-[760px] rounded-full bg-accent-strong/20 blur-3xl" />
          <div className="relative mx-auto max-w-6xl px-5 pb-24 pt-20 sm:pb-32 sm:pt-28">
            <Badge />
            <p className="mt-8 text-sm font-medium text-accent">{NAME}</p>
            <h1 className="mt-3 max-w-4xl text-4xl font-semibold leading-[1.08] tracking-tight sm:text-6xl">Confidential balances that outlive quantum computers.</h1>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-muted">
              A post-quantum design for private token balances on Solana: hash-based proofs, ML-KEM encryption, the same five-step flow.
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-3">
              <Link href="/demo" className="rounded-lg bg-accent-strong px-5 py-3 text-sm font-semibold text-white shadow-[0_8px_30px_-10px_rgba(66,99,235,0.8)] transition hover:brightness-110">
                Try the devnet demo
              </Link>
              <a href={`${DOCS}/`} className="rounded-lg border border-white/15 px-5 py-3 text-sm font-semibold text-fg transition hover:border-white/30 hover:bg-white/[0.04]">
                Read the docs
              </a>
              <a href={DESIGN_DOC} className="px-3 py-3 text-sm font-semibold text-accent hover:underline">
                Read the design →
              </a>
            </div>
            <p className="mt-8 max-w-2xl text-sm text-subtle">
              {BUILD_CLUSTER === "devnet"
                ? "The demo runs on Solana devnet with keys generated in your browser: a demo wallet for Alice and a demo key for everyone else, funded with devnet SOL."
                : "This build of the demo runs on a local validator (localnet)."}
            </p>
          </div>
        </section>

        {/* 2 Problem: a full-width statement over a timeline */}
        <Section id="problem" eyebrow="The problem" title="Harvest now, decrypt later">
          <p className="max-w-3xl text-2xl font-medium leading-snug tracking-tight text-fg sm:text-3xl">
            What is published on-chain cannot be unpublished. <span className="text-muted">Ciphertexts written today can be stored and opened later.</span>
          </p>
          <div className="relative mt-14">
            <div aria-hidden className="absolute left-0 right-0 top-[7px] hidden h-px bg-gradient-to-r from-white/20 via-white/20 to-bad/60 sm:block">
              <span className="timeline-pulse" />
            </div>
            <ol aria-label="Timeline" className="grid gap-10 sm:grid-cols-3 sm:gap-8">
              {[
                { when: "Today", what: "Ciphertexts are written to the chain", code: "ElGamal(250 000) → 0x9f3c…a1e0", bad: false },
                { when: "Every day after", what: "Anyone can copy the full ledger", code: "archive ← every account, every transfer", bad: false },
                { when: "Once a CRQC exists", what: "A cryptographically relevant quantum computer (CRQC) opens them", code: "0x9f3c…a1e0 → 250 000", bad: true },
              ].map((x) => (
                <li key={x.when} className="relative">
                  <span aria-hidden className={`hidden h-[15px] w-[15px] rounded-full border-2 sm:block ${x.bad ? "border-bad bg-bad/30" : "border-white/40 bg-ink"}`} />
                  <p className="font-mono text-xs uppercase tracking-wider text-subtle sm:mt-5">{x.when}</p>
                  <p className="mt-2 text-lg font-medium">{x.what}</p>
                  <p className={`mt-2 font-mono text-[13px] ${x.bad ? "text-bad" : "text-accent"}`}>{x.code}</p>
                </li>
              ))}
            </ol>
          </div>
          <p className="mt-10 text-xs text-subtle">Illustration.</p>
        </Section>

        {/* 3 What breaks: a table of rows, not cards */}
        <Section id="breaks" eyebrow="What breaks today" title="Four primitives, one assumption" intro="Token-2022 Confidential Transfers rest on the discrete-logarithm problem. Shor's algorithm solves it.">
          <div className="border-t border-white/[0.08]">
            <div className="hidden grid-cols-[14rem_1fr_1fr] gap-8 py-3 text-xs font-semibold uppercase tracking-[0.14em] text-subtle md:grid">
              <span>Primitive</span>
              <span>Protects</span>
              <span>With a CRQC</span>
            </div>
            {BREAKS.map((b) => (
              <div key={b.name} className="grid gap-2 border-t border-white/[0.08] py-6 md:grid-cols-[14rem_1fr_1fr] md:gap-8">
                <h3 className="font-semibold text-fg">{b.name}</h3>
                <p className="text-sm leading-relaxed text-muted">
                  <span className="mr-1 font-semibold text-fg md:hidden">Protects:</span>
                  {b.protects}
                </p>
                <p className="text-sm leading-relaxed text-fg/90">
                  <span className="mr-1 font-semibold text-bad md:hidden">With a CRQC:</span>
                  {b.qday}
                </p>
              </div>
            ))}
          </div>
        </Section>

        {/* 4 How it works: interactive stepper */}
        <Section id="how" eyebrow="How it works" title="Same five steps, different cryptography" intro="Select a step to see what its proof shows and what is written on-chain.">
          <FlowSteps steps={STEPS} />
        </Section>

        {/* 5 Live numbers: a full-width band */}
        <Section id="numbers" eyebrow="Live numbers" title="Measured, not estimated" wide>
          <div className="border-y border-white/[0.08] bg-surface">
            <div className="mx-auto grid max-w-6xl grid-cols-2 px-5 md:grid-cols-4">
              {[
                { l: "Transfer proof", v: kb(t.proof_bytes), s: "Plonky3 STARK, ZK" },
                { l: "Transactions per transfer", v: fmt(t.tx_count), s: `${fmt(TX_SIZE.v1)}-byte transactions; ${fmt(TXS_12K_LITESVM.transfer)} at ${fmt(TX_SIZE.simd0784)} bytes (LiteSVM)` },
                { l: "Compute units", v: fmt(t.verify_cu), s: "largest single transaction of the on-chain Plonky3 verifier" },
                { l: "Prove in the browser", v: INS.transfer.prove_ms_wasm ? `${fmt(INS.transfer.prove_ms_wasm)} ms` : "-", s: "WASM, Web Worker, single thread" },
              ].map((x, i) => (
                <div key={x.l} className={`py-10 pr-4 md:px-8 ${i % 2 === 1 ? "pl-4 md:pl-8" : ""} ${i === 0 ? "md:pl-0" : "md:border-l md:border-white/[0.08]"} ${i >= 2 ? "border-t border-white/[0.08] md:border-t-0" : ""}`}>
                  <div className="text-xs font-medium uppercase tracking-[0.12em] text-subtle">{x.l}</div>
                  <div className="mt-3 font-mono text-3xl font-medium text-fg sm:text-4xl">{x.v}</div>
                  <div className="mt-2 text-xs leading-relaxed text-muted">{x.s}</div>
                </div>
              ))}
            </div>
          </div>
          <p className="mx-auto mt-4 max-w-6xl px-5 text-xs text-subtle" data-testid="provenance">
            {measuredOn(DEVNET_META.cluster, DEVNET_META.generatedAt)} <span data-testid="modified-plonky3">Modified Plonky3 proof format.</span>
          </p>
        </Section>

        {/* 6 Defence in depth: split, numbered list */}
        <Section id="defence" eyebrow="Defence in depth" title="Three layers that don't trust the proofs">
          <div className="grid gap-12 lg:grid-cols-[1fr_1.6fr]">
            <div className="text-muted">
              <p className="leading-relaxed">Each layer limits the damage if a proof or verifier is wrong.</p>
              <p className="mt-4 text-sm leading-relaxed">The demo&apos;s attack lab sends {numWord(ATTACKS.length)} attack transactions; the program rejects each one.</p>
              <Link href="/demo" className="mt-6 inline-block text-sm font-semibold text-accent hover:underline">
                Open the attack lab in the demo →
              </Link>
            </div>
            <ol className="border-t border-white/[0.08]">
              {LAYERS.map((l, i) => (
                <li key={l.t} className="grid grid-cols-[3rem_1fr] gap-4 border-b border-white/[0.08] py-6">
                  <span className="font-mono text-sm text-accent">0{i + 1}</span>
                  <div>
                    <h3 className="font-semibold">{l.t}</h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-muted">{l.s}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </Section>

        {/* 7 Side by side */}
        <Section id="compare" eyebrow="Side by side" title="Against Token-2022 Confidential Transfers">
          <div className="overflow-x-auto rounded-2xl border border-white/[0.08]">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="text-xs uppercase tracking-[0.12em] text-subtle">
                  <th scope="col" className="w-[22%] p-5 font-semibold">
                    <span className="sr-only">Property</span>
                  </th>
                  <th scope="col" className="p-5 font-semibold">
                    Token-2022 CT
                  </th>
                  <th scope="col" className="bg-accent/[0.06] p-5 font-semibold text-accent">
                    {NAME}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-t border-white/[0.08]">
                  <th scope="row" className="p-5 font-medium">Privacy once a CRQC exists</th>
                  <td className="p-5 text-muted"><span className="font-medium text-bad">No.</span> ElGamal ciphertexts open</td>
                  <td className="bg-accent/[0.06] p-5"><span className="font-medium text-ok">Yes.</span> Hash commitments; ML-KEM + X25519</td>
                </tr>
                <tr className="border-t border-white/[0.08]">
                  <th scope="row" className="p-5 font-medium">Soundness once a CRQC exists</th>
                  <td className="p-5 text-muted"><span className="font-medium text-bad">No.</span> Pedersen binding and range proofs rest on discrete logs</td>
                  <td className="bg-accent/[0.06] p-5"><span className="font-medium text-ok">Yes.</span> STARK over hashes, plus the W ≤ D cap</td>
                </tr>
                <tr className="border-t border-white/[0.08]">
                  <th scope="row" className="p-5 font-medium">Transactions per transfer</th>
                  <td className="p-5 font-mono">{bTransfer?.tx_count ? fmt(bTransfer.tx_count) : notMeasured}</td>
                  <td className="bg-accent/[0.06] p-5 font-mono">
                    {fmt(t.tx_count)} <span className="font-sans text-xs text-muted">({kb(t.total_tx_bytes)} on the wire, Solana devnet)</span>
                  </td>
                </tr>
                <tr className="border-t border-white/[0.08]">
                  <th scope="row" className="p-5 font-medium">Compute units</th>
                  <td className="p-5 font-mono">{bTransfer?.cu ? fmt(bTransfer.cu) : notMeasured}</td>
                  <td className="bg-accent/[0.06] p-5 font-mono">
                    {fmt(t.verify_cu)} <span className="font-sans text-xs text-muted">(largest transaction of the on-chain STARK verifier, Solana devnet)</span>
                  </td>
                </tr>
                <tr className="border-t border-white/[0.08]">
                  <th scope="row" className="p-5 font-medium">User flow</th>
                  <td className="p-5 text-muted">configure · deposit · apply · transfer · withdraw</td>
                  <td className="bg-accent/[0.06] p-5">The same five steps</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-5 max-w-3xl text-sm leading-relaxed text-muted">
            <span className="font-semibold text-fg">Trade-off.</span> Token-2022 uses fewer bytes per transfer. {NAME} use larger proofs and keep privacy and soundness once a CRQC exists.
          </p>
        </Section>

        {/* 8 Why it's built this way: cards linking to the research pages */}
        <Section id="why" eyebrow="Research" title="Why it's built this way">
          <ul className="grid gap-px overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.08] sm:grid-cols-2 lg:grid-cols-3">
            {WHY.map((c) => (
              <li key={c.href} className="bg-ink">
                <a href={c.href} className="group flex h-full flex-col p-6 transition-colors hover:bg-white/[0.03]">
                  <h3 className="font-semibold text-fg group-hover:text-accent">{c.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{c.line}</p>
                  <p className="mt-4 font-mono text-sm text-accent">{c.number}</p>
                  <span className="mt-auto pt-5 text-sm font-medium text-fg/90 group-hover:text-accent">
                    {c.link} <span aria-hidden>→</span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
          <a href="/research" className="mt-6 inline-block text-sm font-semibold text-accent hover:underline">
            All research →
          </a>
        </Section>
      </main>
      <SiteFooter />
    </>
  );
}
