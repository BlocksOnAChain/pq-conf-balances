/** `pqcb demo …` — scripted end-to-end flows on localnet or devnet (forge: localnet only). */
import path from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { generateKeyPairSigner, type Address, type KeyPairSigner, type TransactionPartialSigner } from "@solana/kit";
import {
  ATTACKS,
  createAuditor,
  createPqcbClient,
  createTestMint,
  fundTokens,
  memoryStore,
  runAttack,
  toHex,
  PQCB_BADGE,
  VERIFICATION_LABEL,
  AUTHORITY_LABEL,
  balanceAt,
  keypairWalletStandard,
  OneClickError,
  slotOf,
  sweep,
  transferSolIx,
  type AccountHandle,
  type OneClickReport,
  type WriteResult,
  type PqcbClient,
  type PqcbCore,
  type Reconciliation,
} from "@pqcb/sdk";
import { fileStore, loadNodeCore } from "@pqcb/sdk/node";
import { airdrop, auditorSeed, currentCluster, explorerTx, FORGE_PROGRAM_ID, newSecretHex, PROGRAM_ID, readState, REPO, rpcLabel, rpcs, signerFromHex, sweepBack, txVersion, VERIFIER_ID, writeState, type DemoState } from "./env.js";

const fmt = (n: bigint | number) => n.toLocaleString("en-US");
const log = (s = "") => console.log(s);

interface Row {
  step: string;
  txBytes?: number;
  txCount: number;
  computeUnits: number;
  proofBytes: number;
  proveMs: number;
  signature: string;
  verify?: { txCount: number; maxComputeUnits: number; folded: boolean; cranks: number; chunkBytes: number; programComputeUnits: number | null };
}

export interface Setup {
  core: PqcbCore;
  client: PqcbClient;
  payer: KeyPairSigner;
  state: DemoState;
  auditorSeed: Uint8Array;
  mint: Address;
  mintConfig: Address;
  /** Lamports sent to the burner payer (devnet: from PQCB_FUNDER). */
  funded: bigint;
}

/** Fresh mint + MintConfig + funded payer. Writes .pqcb/localnet.json for the services. */
export async function setup(opts: { programId?: Address; rateLimitBps?: number; label?: string } = {}): Promise<Setup> {
  const core = loadNodeCore();
  const { rpc, rpcSubscriptions } = rpcs();
  const programId = opts.programId ?? PROGRAM_ID();
  const prev = readState();
  // Keep the auditor keys across runs so a running auditor service stays valid.
  const state: DemoState = {
    programId,
    payer: newSecretHex(),
    verifier: VERIFIER_ID(),
    auditorShares: prev?.auditorShares ?? (() => {
      const s = core.splitShares(core.newSeed());
      return [0, 1, 2].map((i) => toHex(s.slice(33 * i, 33 * i + 33)));
    })(),
  };
  const payer = await signerFromHex(state.payer);
  const funded = await airdrop(rpc, rpcSubscriptions, payer.address, 100);
  const audSeed = auditorSeed(core, state.auditorShares);
  const client = createPqcbClient({
    rpc,
    rpcSubscriptions,
    programId,
    core,
    payer,
    verifierProgram: VERIFIER_ID(),
    txVersion: txVersion(),
    store: fileStore(path.join(REPO, `.pqcb/wallets-${currentCluster()}-${opts.label ?? "demo"}.json`)),
    auditorPublicKey: core.viewPublicKey(audSeed),
  });
  const { mint } = await createTestMint(client.sender, 6);
  const init = await client.initializeMint({ underlyingMint: mint.address, authority: payer, auditorPublicKey: core.viewPublicKey(audSeed), rateLimitBps: opts.rateLimitBps ?? 500 });
  state.underlyingMint = mint.address;
  state.mintConfig = init.mintConfig;
  state.initializeMint = { signature: init.signature, computeUnits: init.computeUnits };
  return { core, client, payer, state, auditorSeed: audSeed, mint: mint.address, mintConfig: init.mintConfig, funded };
}

/**
 * The owner key behind a signer that counts signing requests (one wallet approval each, D-061),
 * so configure and deposit report the owner approvals they would ask a wallet for.
 */
function countingSigner(k: KeyPairSigner) {
  const log = { requests: 0, transactions: 0 };
  const signer: TransactionPartialSigner = {
    address: k.address,
    async signTransactions(txs, config) {
      log.requests++;
      log.transactions += txs.length;
      return k.signTransactions(txs, config);
    },
  };
  return { signer, log };
}

async function persona(s: Setup, name: string, tokens: bigint) {
  const owner = await generateKeyPairSigner();
  const token = await fundTokens(s.client.sender, s.mint, owner.address, tokens);
  const counted = countingSigner(owner);
  const cfg = await s.client.configureAccount({ owner: counted.signer, mint: s.mint });
  const configureApprovals = { ...counted.log };
  log(`  ${name.padEnd(6)} account ${cfg.account.address}  (${cfg.txCount} txs, ${fmt(cfg.computeUnits)} CU, owner approvals ${configureApprovals.requests})`);
  return { owner, token, handle: cfg.account, configure: cfg, configureApprovals };
}

/** devnet: return the burner's leftover SOL to the funder and report what the run cost. */
async function runCost(s: Setup): Promise<bigint> {
  if (currentCluster() !== "devnet") return 0n;
  const back = await sweepBack(s.client.sender.rpc, s.payer);
  const cost = s.funded - back;
  log(`  devnet cost of this run: ${fmt(cost)} lamports (funded ${fmt(s.funded)}, returned ${fmt(back)})`);
  return cost;
}

function printReconcile(r: Reconciliation) {
  log(`  vault            ${fmt(r.vault)}`);
  log(`  rebuilt total    ${fmt(r.rebuiltTotal)}   (deposits ${fmt(r.depositsTotal)} − withdrawals ${fmt(r.withdrawalsTotal)})`);
  for (const a of r.accounts) log(`    ${a.account}  balance ${fmt(a.balance)}  (dep ${fmt(a.deposits)}, in ${fmt(a.received)}, out ${fmt(a.sent)}, wd ${fmt(a.withdrawn)})${a.channelOk ? "" : "  [no channel]"}`);
  for (const f of r.flagged) log(`  FLAG ${f.account}: ${f.reason}`);
  log(`  supply check     ${r.ok ? "OK" : "FAILED"}`);
}

/** Run `body` on a fresh setup; on devnet, if it throws, still return the burner's SOL to the funder. */
async function withSetup<T>(opts: Parameters<typeof setup>[0], body: (s: Setup) => Promise<T>): Promise<T> {
  const s = await setup(opts);
  try {
    return await body(s);
  } catch (e) {
    await runCost(s).catch(() => undefined);
    throw e;
  }
}

export async function e2e(): Promise<boolean> {
  log(`pqcb demo e2e — ${PQCB_BADGE}`);
  const t0 = Date.now();
  return withSetup({ label: "e2e" }, async (s) => {
    log(`${VERIFICATION_LABEL} · ${AUTHORITY_LABEL} · ${rpcLabel()} · ${txVersion() === 1 ? "v1" : "legacy"} (${(await s.client.maxTxBytes()).toLocaleString("en-US")}-byte) transactions`);
    log();
    return e2eBody(s, t0);
  });
}

async function e2eBody(s: Setup, t0: number): Promise<boolean> {
  log(`program      ${s.client.programId}`);
  log(`mint         ${s.mint}  (test SPL mint, 6 decimals)`);
  log(`mint config  ${s.mintConfig}  rate limit 5% / hour`);
  log();
  log("1. Configure accounts (seed → spend key, X-Wing viewing key, auditor channel)");
  const alice = await persona(s, "Alice", 5_000_000n);
  const bob = await persona(s, "Bob", 0n);
  const rows: Row[] = [];
  const row = (step: string, r: { txCount: number; computeUnits: number; proofBytes: number; proveMs: number; signature: string; txBytes?: number; verify?: Row["verify"] }) => {
    rows.push({ step, txCount: r.txCount, computeUnits: r.computeUnits, proofBytes: r.proofBytes, proveMs: r.proveMs, signature: r.signature, txBytes: r.txBytes, verify: r.verify });
    log(`  ✓ ${step}: ${r.txCount} txs${r.txBytes ? ` (${fmt(r.txBytes)} B)` : ""}, ${fmt(r.computeUnits)} CU${r.proofBytes ? `, proof ${fmt(r.proofBytes)} B, proved in ${fmt(Math.round(r.proveMs))} ms` : ""}`);
    if (r.verify) log(`    verified on-chain: max ${fmt(r.verify.maxComputeUnits)} CU per transaction, pqcb instruction ${r.verify.programComputeUnits === null ? "?" : fmt(r.verify.programComputeUnits)} CU, ${r.verify.folded ? "state change in the last verification transaction" : `state change in its own transaction, ${r.verify.cranks} cranks`}`);
    log(`    ${explorerTx(r.signature)}`);
  };
  row("configure", { txCount: alice.configure.txCount, computeUnits: alice.configure.computeUnits, proofBytes: 0, proveMs: 0, signature: alice.configure.signature });

  log("2. Deposit 1,000,000 (public) and apply it");
  row("deposit", await s.client.deposit({ account: alice.handle, owner: alice.owner, amount: 1_000_000n, source: alice.token }));
  row("apply (deposit)", await s.client.applyPending({ account: alice.handle }));

  log("3. Confidential transfer 250,000 Alice → Bob");
  const tr = await s.client.transfer({ from: alice.handle, owner: alice.owner, to: bob.handle.address, amount: 250_000n });
  row("transfer", tr);
  log(`    (includes ${tr.channelTxCount} txs to open the Alice→Bob channel, once per counterparty; channel payload ${fmt(tr.channelPayloadBytes)} B)`);

  log("4. Bob applies the pending note");
  const bApply = await s.client.applyPending({ account: bob.handle });
  row("apply (note)", bApply);
  log(`    Bob decrypted ${fmt(bApply.credited)} from the note`);

  log("5. Withdraw 40,000 to Alice's token account");
  row("withdraw", await s.client.withdraw({ account: alice.handle, amount: 40_000n, destination: alice.token }));

  const ab = await s.client.getBalance({ account: alice.handle });
  const bb = await s.client.getBalance({ account: bob.handle });
  log();
  log(`Balances (decrypted locally, checked against on-chain commitments):`);
  log(`  Alice ${fmt(ab.balance)} ${ab.inSync ? "✓" : "✗ out of sync"}   Bob ${fmt(bb.balance)} ${bb.inSync ? "✓" : "✗ out of sync"}`);

  log();
  log("6. Auditor (2-of-3 demo key shares) decrypts transfers and reconciles supply");
  const auditor = createAuditor({ rpc: s.client.sender.rpc, programId: s.client.programId, core: s.core, seed: s.auditorSeed });
  const dec = await auditor.decryptTransfers({ mint: s.mintConfig });
  for (const t of dec.transfers) log(`  transfer ${t.sender.slice(0, 6)}… → ${t.recipient.slice(0, 6)}…: ${t.amount === null ? `UNREADABLE (${t.error})` : fmt(t.amount)}`);
  const rec = await auditor.reconcileSupply({ mint: s.mintConfig });
  printReconcile(rec);

  const ok = ab.balance === 710_000n && bb.balance === 250_000n && ab.inSync && bb.inSync && rec.ok && dec.transfers[0]?.amount === 250_000n;
  log();
  log(`e2e ${ok ? "PASSED" : "FAILED"} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  s.state.accounts = {
    alice: { address: alice.handle.address, owner: alice.owner.address, ownerKey: "", token: alice.token },
    bob: { address: bob.handle.address, owner: bob.owner.address, ownerKey: "", token: bob.token },
  };
  writeState(s.state);
  const cost = await runCost(s);
  if (ok) {
    const resultsPath = path.join(REPO, "bench/results.json");
    const res = JSON.parse(readFileSync(resultsPath, "utf8")) as Record<string, unknown>;
    const cl = currentCluster();
    const v1 = txVersion() === 1;
    // The size the SDK used: detected from the cluster's feature gates (D-040).
    const maxTx = (await s.client.maxTxBytes()).toLocaleString("en-US");
    const stepRows = rows.map((r) => ({
      step: r.step,
      tx_count: r.txCount,
      total_tx_bytes: r.txBytes ?? null,
      compute_units: r.computeUnits,
      proof_bytes: r.proofBytes,
      prove_ms_wasm_node: Math.round(r.proveMs),
      ...(r.verify ? { verify_max_cu_per_tx: r.verify.maxComputeUnits, pqcb_instruction_cu: r.verify.programComputeUnits, state_change_folded_into_last_verify_tx: r.verify.folded, cranks: r.verify.cranks, chunk_bytes: r.verify.chunkBytes } : {}),
    }));
    // SPEC schema fields per instruction. verify_cu = the largest CU of one transaction of the
    // on-chain streaming verifier (D-035); the proof is verified across tx_count transactions.
    const perIns = (prev: Record<string, Record<string, unknown>>) => {
      const ins = { ...prev };
      const put = (k: string, r: Row, extraTx = 0, extraBytes = 0) => {
        ins[k] = { ...(ins[k] ?? {}), tx_count: r.txCount - extraTx, total_tx_bytes: (r.txBytes ?? 0) - extraBytes, verify_cu: r.verify?.maxComputeUnits ?? r.computeUnits, verify_cu_note: "max CU of one transaction of the on-chain streaming verifier (D-035)", folded: r.verify?.folded ?? null, cluster: cl, tx_format: `${v1 ? "v1" : "legacy"} (${maxTx} B)` };
      };
      put("apply", rows.find((r) => r.step === "apply (note)")!);
      put("withdraw", rows.find((r) => r.step === "withdraw")!);
      put("transfer", rows.find((r) => r.step === "transfer")!, tr.channelTxCount, tr.channelTxBytes);
      return ins;
    };
    if (cl === "localnet") {
      // v1 needs a newer local validator than the kit's 3.1.14 (Agave 4.4.2 in .localenv, D-035):
      // those runs go to their own keys so the default localnet numbers stay legacy.
      const agave = (await s.client.sender.rpc.getVersion().send())["solana-core"];
      const sfx = v1 ? "_v1" : "";
      res[`e2e_localnet${sfx}`] = {
        generated_at: new Date().toISOString(),
        source: `pqcb demo e2e (cli/src/demo.ts) on solana-test-validator (Agave ${agave}), ${v1 ? "v1" : "legacy"} ${maxTx}-byte txs, WASM prover in Node`,
        verification: VERIFICATION_LABEL,
        steps: stepRows,
        transfer_channel_open_tx_count: tr.channelTxCount,
        transfer_channel_payload_bytes: tr.channelPayloadBytes,
        reconcile_ok: rec.ok,
      };
      if (v1) res.instructions_localnet_v1 = perIns({});
      else res.instructions = perIns((res.instructions ?? {}) as Record<string, Record<string, unknown>>);
    } else {
      const key = v1 ? "e2e_devnet_v1" : "e2e_devnet";
      res[key] = {
        generated_at: new Date().toISOString(),
        cluster: "devnet",
        program_id: s.client.programId,
        source: `pqcb demo e2e (cli/src/demo.ts) on Solana devnet, ${v1 ? "v1" : "legacy"} ${maxTx}-byte txs, WASM prover in Node`,
        verification: VERIFICATION_LABEL,
        steps: stepRows,
        transfer_channel_open_tx_count: tr.channelTxCount,
        transfer_channel_payload_bytes: tr.channelPayloadBytes,
        transfer_channel_tx_bytes: tr.channelTxBytes,
        reconcile_ok: rec.ok,
        mint_config: s.mintConfig,
        final_signature: rows[rows.length - 1]!.signature,
        sol_cost_lamports: cost.toString(),
        sol_cost_note: "lamports the burner payer spent (funded − returned): fees plus rent left in the pool, accounts and token accounts; proof-buffer rent is refunded",
        elapsed_s: Math.round((Date.now() - t0) / 1000),
      };
      const k2 = v1 ? "instructions_devnet_v1" : "instructions_devnet";
      res[k2] = perIns({});
    }
    writeFileSync(resultsPath, JSON.stringify(res, null, 2) + "\n");
  }
  return ok;
}

/**
 * Stage 2a regression (D-042): Bob starts an Apply over his pending note; while its upload is in
 * flight (after every verification transaction but the last), a transfer from Carol and a deposit
 * by Bob land. The Apply must still succeed, and the late arrivals must stay pending and apply next.
 */
export async function race(): Promise<boolean> {
  log(`pqcb demo race — ${PQCB_BADGE}`);
  const t0 = Date.now();
  return withSetup({ label: "race" }, async (s) => {
    log(`${rpcLabel()} · ${txVersion() === 1 ? "v1" : "legacy"} transactions · program ${s.client.programId}`);
    const alice = await persona(s, "Alice", 2_000_000n);
    const bob = await persona(s, "Bob", 100_000n);
    const carol = await persona(s, "Carol", 1_000_000n);
    await s.client.deposit({ account: alice.handle, owner: alice.owner, amount: 1_000_000n, source: alice.token });
    await s.client.applyPending({ account: alice.handle });
    await s.client.deposit({ account: carol.handle, owner: carol.owner, amount: 500_000n, source: carol.token });
    await s.client.applyPending({ account: carol.handle });
    const t1 = await s.client.transfer({ from: alice.handle, owner: alice.owner, to: bob.handle.address, amount: 100_000n });
    log(`  Alice → Bob 100,000 (pending note 0)  ${explorerTx(t1.signature)}`);
    const before = await s.client.getBalance({ account: bob.handle });
    log(`  Bob before Apply: ${before.pendingNotes} pending note(s), pending deposits ${fmt(before.pendingDeposits)}`);

    const late: { transfer?: string; deposit?: string; pendingNotes?: number; pendingDeposits?: bigint } = {};
    log("  Bob's Apply (proved over 1 note): uploading…");
    const apply1 = await s.client.applyPending({
      account: bob.handle,
      beforeSubmit: async () => {
        const t2 = await s.client.transfer({ from: carol.handle, owner: carol.owner, to: bob.handle.address, amount: 50_000n });
        late.transfer = t2.signature;
        const d = await s.client.deposit({ account: bob.handle, owner: bob.owner, amount: 20_000n, source: bob.token });
        late.deposit = d.signature;
        const mid = await s.client.getBalance({ account: bob.handle });
        late.pendingNotes = mid.pendingNotes;
        late.pendingDeposits = mid.pendingDeposits;
        log(`    mid-upload: Carol → Bob 50,000 landed  ${explorerTx(t2.signature)}`);
        log(`    mid-upload: Bob deposit 20,000 landed  ${explorerTx(d.signature)}`);
        log(`    Bob now has ${mid.pendingNotes} pending notes and ${fmt(mid.pendingDeposits)} pending deposits`);
      },
    });
    const after1 = await s.client.getBalance({ account: bob.handle });
    log(`  ✓ Apply landed: ${apply1.txCount} txs, credited ${fmt(apply1.credited)}, ${fmt(apply1.computeUnits)} CU  ${explorerTx(apply1.signature)}`);
    log(`    left pending: ${after1.pendingNotes} note(s), deposits ${fmt(after1.pendingDeposits)}`);
    const apply2 = await s.client.applyPending({ account: bob.handle });
    const after2 = await s.client.getBalance({ account: bob.handle });
    log(`  ✓ next Apply: credited ${fmt(apply2.credited)}  ${explorerTx(apply2.signature)}`);
    log(`  Bob balance ${fmt(after2.balance)} ${after2.inSync ? "✓ matches on-chain commitment" : "✗ out of sync"}`);
    const auditor = createAuditor({ rpc: s.client.sender.rpc, programId: s.client.programId, core: s.core, seed: s.auditorSeed });
    const rec = await auditor.reconcileSupply({ mint: s.mintConfig });
    log(`  auditor supply check ${rec.ok ? "OK" : "FAILED"} (vault ${fmt(rec.vault)}, rebuilt ${fmt(rec.rebuiltTotal)})`);
    const ok =
      before.pendingNotes === 1 &&
      late.pendingNotes === 2 &&
      late.pendingDeposits === 20_000n &&
      apply1.applied === 1 &&
      apply1.credited === 100_000n &&
      after1.pendingNotes === 1 &&
      after1.pendingDeposits === 20_000n &&
      apply2.applied === 1 &&
      apply2.credited === 70_000n &&
      after2.pendingNotes === 0 &&
      after2.pendingDeposits === 0n &&
      after2.balance === 170_000n &&
      after2.inSync &&
      rec.ok;
    log();
    log(`race ${ok ? "PASSED" : "FAILED"} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    const cost = await runCost(s);
    if (ok) {
      const resultsPath = path.join(REPO, "bench/results.json");
      const res = JSON.parse(readFileSync(resultsPath, "utf8")) as Record<string, unknown>;
      const cl = currentCluster();
      res[`race_${cl}${txVersion() === 1 ? "_v1" : ""}`] = {
        generated_at: new Date().toISOString(),
        cluster: cl,
        program_id: s.client.programId,
        verifier_id: VERIFIER_ID(),
        source: "pqcb demo race (cli/src/demo.ts): a transfer and a deposit land after every Apply verification transaction but the last (D-042)",
        apply_tx_count: apply1.txCount,
        apply_signature: apply1.signature,
        late_transfer_signature: late.transfer ?? null,
        late_deposit_signature: late.deposit ?? null,
        pending_notes_before_final_tx: late.pendingNotes ?? null,
        pending_after_apply: { notes: after1.pendingNotes, deposits: after1.pendingDeposits.toString() },
        next_apply_signature: apply2.signature,
        bob_balance: after2.balance.toString(),
        reconcile_ok: rec.ok,
        sol_cost_lamports: cost.toString(),
      };
      writeFileSync(resultsPath, JSON.stringify(res, null, 2) + "\n");
    }
    return ok;
  });
}

/**
 * Stage 2b (D-045, D-046), Stage 4 (D-080): Alice pays Bob (opens the channel), then her wallet is
 * rebuilt in an EMPTY store from her seed alone (the balance opening comes from the account's
 * on-chain decryptable_state), and she pays Bob again: no new channel may be opened. Bob opens both notes. Alice discloses the
 * second transfer; the disclosure is verified here and written to .pqcb/disclosure-<cluster>.json
 * for `pqcb verify-disclosure` in a separate process.
 */
export async function restore(): Promise<boolean> {
  log(`pqcb demo restore — ${PQCB_BADGE}`);
  const t0 = Date.now();
  return withSetup({ label: "restore" }, async (s) => {
    log(`${rpcLabel()} · ${txVersion() === 1 ? "v1" : "legacy"} transactions · program ${s.client.programId}`);
    const alice = await persona(s, "Alice", 2_000_000n);
    const bob = await persona(s, "Bob", 0n);
    await s.client.deposit({ account: alice.handle, owner: alice.owner, amount: 1_000_000n, source: alice.token });
    await s.client.applyPending({ account: alice.handle });
    const t1 = await s.client.transfer({ from: alice.handle, owner: alice.owner, to: bob.handle.address, amount: 100_000n });
    log(`  Alice → Bob 100,000: ${t1.txCount} txs, of which ${t1.channelTxCount} open the channel (payload ${fmt(t1.channelPayloadBytes)} B)  ${explorerTx(t1.signature)}`);

    // Wallet lost: keep only the 24 words. The opening (b, r) is read back from the chain (D-080).
    const words = s.core.seedToWords(alice.handle.seed);
    const expected = { b: alice.handle.balance, r: alice.handle.r };
    const fresh = createPqcbClient({ ...rpcs(), programId: s.client.programId, core: s.core, payer: s.payer, verifierProgram: s.client.verifierProgram, txVersion: txVersion(), store: memoryStore(), auditorPublicKey: s.core.viewPublicKey(s.auditorSeed) });
    const rs = await fresh.restoreAccount({ owner: alice.owner.address, mint: s.mint, seed: s.core.wordsToSeed(words) });
    log(`  balance opening read from the on-chain decryptable_state: ${fmt(rs.account.balance)} (${rs.openingSource})`);
    // Read now: the transfer below advances the restored handle's opening.
    const restoredOpening = { b: rs.account.balance, r: Array.from(rs.account.r) };
    const restoredNext = rs.account.state.out[bob.handle.address]?.next; // read now: the transfer below advances it
    log(`  restored Alice from the seed into an empty wallet: ${rs.channels} channel(s), next index to Bob ${restoredNext}`);
    const t2 = await fresh.transfer({ from: rs.account, owner: alice.owner, to: bob.handle.address, amount: 30_000n });
    log(`  restored Alice → Bob 30,000: ${t2.txCount} txs, channel txs ${t2.channelTxCount}  ${explorerTx(t2.signature)}`);
    const bApply = await s.client.applyPending({ account: bob.handle });
    log(`  Bob applied ${bApply.applied} notes, credited ${fmt(bApply.credited)} (skipped ${bApply.skipped})`);

    const d = await fresh.exportDisclosure({ account: rs.account, signature: t2.signature, cluster: currentCluster() });
    const v = await fresh.verifyDisclosure(d);
    const file = path.join(REPO, `.pqcb/disclosure-${currentCluster()}.json`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(d, null, 2) + "\n");
    log(`  disclosure of the 30,000 transfer verified in-process: amount ${fmt(v.amount)}; written to ${path.relative(REPO, file)}`);
    // k_n of transfer 2 must not open transfer 1's note (n = 0).
    const evs = await s.client.eventsFor(bob.handle.address);
    const n1 = evs.flatMap((x) => x.events).find((e) => e.type === "Transferred" && e.cm.every((b, i) => b === t1.cm[i]));
    let otherOpens = true;
    try {
      if (n1?.type === "Transferred") s.core.openNoteWithKey(Uint8Array.from(Buffer.from(d.kn, "hex")), n1.payload, n1.cm);
    } catch {
      otherOpens = false;
    }
    log(`  the disclosed key opens the first transfer's note: ${otherOpens ? "YES (bad)" : "no"}`);
    const bb = await s.client.getBalance({ account: bob.handle });
    const ab = await fresh.getBalance({ account: rs.account });
    const checks: Record<string, boolean> = {
      first_transfer_opened_channel: t1.channelTxCount > 0,
      opening_restored_from_chain: rs.openingSource === "chain" && restoredOpening.b === expected.b && restoredOpening.r.every((x, i) => x === expected.r[i]),
      restored_one_channel: rs.channels === 1,
      restored_next_index_1: restoredNext === 1,
      second_transfer_no_channel: t2.channelTxCount === 0,
      bob_applied_two_notes: bApply.applied === 2 && bApply.credited === 130_000n && bApply.skipped === 0,
      disclosure_amount: v.amount === 30_000n,
      disclosed_key_opens_only_its_note: !otherOpens && n1 !== undefined,
      bob_in_sync: bb.inSync,
      restored_alice_in_sync: ab.inSync,
      restored_alice_balance_870000: ab.balance === 870_000n,
    };
    const failed = Object.entries(checks).filter(([, pass]) => !pass).map(([k]) => k);
    const ok = failed.length === 0;
    log();
    if (!ok) log(`  failed checks: ${failed.join(", ")} (Alice balance ${ab.balance}, in sync ${ab.inSync}; Bob in sync ${bb.inSync})`);
    log(`restore ${ok ? "PASSED" : "FAILED"} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    const cost = await runCost(s);
    if (ok) {
      const resultsPath = path.join(REPO, "bench/results.json");
      const res = JSON.parse(readFileSync(resultsPath, "utf8")) as Record<string, unknown>;
      const cl = currentCluster();
      res[`restore_${cl}${txVersion() === 1 ? "_v1" : ""}`] = {
        generated_at: new Date().toISOString(),
        cluster: cl,
        program_id: s.client.programId,
        mint_config: s.mintConfig,
        source: "pqcb demo restore (cli/src/demo.ts): wallet rebuilt from the seed in an empty store, second transfer opens no channel, single-transfer disclosure (D-045, D-046)",
        first_transfer: { signature: t1.signature, tx_count: t1.txCount, channel_open_tx_count: t1.channelTxCount, channel_payload_bytes: t1.channelPayloadBytes, channel_tx_bytes: t1.channelTxBytes },
        restored_channels: rs.channels,
        second_transfer: { signature: t2.signature, tx_count: t2.txCount, channel_open_tx_count: t2.channelTxCount },
        bob_apply: { signature: bApply.signature, applied: bApply.applied, credited: bApply.credited.toString() },
        disclosure: { signature: d.signature, amount_verified: v.amount.toString(), key_opens_other_note: otherOpens },
        sol_cost_lamports: cost.toString(),
      };
      writeFileSync(resultsPath, JSON.stringify(res, null, 2) + "\n");
    }
    return ok;
  });
}

/** Run the six attacks against a fresh pool. */
export async function attacks(): Promise<boolean> {
  log(`pqcb demo attacks — ${PQCB_BADGE}`);
  return withSetup({ label: "attacks" }, attacksBody);
}

async function attacksBody(s: Setup): Promise<boolean> {
  const alice = await persona(s, "Alice", 5_000_000n);
  const bob = await persona(s, "Bob", 0n);
  const carol = await persona(s, "Carol", 0n);
  await s.client.deposit({ account: alice.handle, owner: alice.owner, amount: 1_000_000n, source: alice.token });
  await s.client.applyPending({ account: alice.handle });
  // The attacks transfer to Bob over an existing channel: an honest first payment opens it inside
  // the transfer (D-082; there is no separate OpenChannel instruction).
  await s.client.transfer({ from: alice.handle, to: bob.handle.address, amount: 10_000n });
  await s.client.withdraw({ account: alice.handle, amount: 40_000n, destination: alice.token });
  log();
  let all = true;
  const results: { name: string; expected: string; got: string; rejected: boolean; signature?: string }[] = [];
  for (const a of ATTACKS) {
    const r = await runAttack({ client: s.client, alice: alice.handle, bob: bob.handle.address, carol: carol.handle.address, destination: alice.token }, a);
    results.push({ name: a, expected: r.expected, got: r.got, rejected: r.rejected, signature: r.rejectedSignature });
    all &&= r.rejected;
    log(`  ${r.rejected ? "✓ rejected" : "✗ NOT rejected"}  ${a.padEnd(14)} expected ${r.expected.padEnd(16)} got ${r.got}`);
  }
  log();
  log(`attacks ${all ? "ALL REJECTED" : "FAILED"}`);
  const cost = await runCost(s);
  if (currentCluster() === "devnet") {
    const resultsPath = path.join(REPO, "bench/results.json");
    const res = JSON.parse(readFileSync(resultsPath, "utf8")) as Record<string, unknown>;
    res[txVersion() === 1 ? "attacks_devnet_v1" : "attacks_devnet"] = {
      generated_at: new Date().toISOString(),
      cluster: "devnet",
      program_id: s.client.programId,
      all_rejected: all,
      results: results.map((r) => ({ attack: r.name, expected: r.expected, got: r.got, rejected: r.rejected, signature: r.signature ?? null })),
      sol_cost_lamports: cost.toString(),
    };
    writeFileSync(resultsPath, JSON.stringify(res, null, 2) + "\n");
  }
  return all;
}

/**
 * Forged balance: on the TEST-ONLY build (feature "test-forge", separate program id), Mallory
 * overwrites her commitment to claim 1,000,000 after depositing 1,000, then makes a valid
 * transfer of 500,000. The auditor's reconciliation must flag it.
 */
export async function forge(): Promise<boolean> {
  log(`pqcb demo forge — TEST-ONLY build — ${PQCB_BADGE}`);
  const s = await setup({ programId: FORGE_PROGRAM_ID(), label: "forge" });
  log(`test-only program ${s.client.programId}`);
  const mallory = await persona(s, "Mallory", 1_000n);
  const bob = await persona(s, "Bob", 0n);
  await s.client.deposit({ account: mallory.handle, owner: mallory.owner, amount: 1_000n, source: mallory.token });
  await s.client.applyPending({ account: mallory.handle });
  // Forge: C := H(1,000,000, r') with no proof (test-only instruction 200).
  const h: AccountHandle = mallory.handle;
  const r2 = s.core.randomElems();
  const forged = 1_000_000n;
  const { AccountRole } = await import("@solana/kit");
  await s.client.sender.send([
    {
      programAddress: s.client.programId,
      accounts: [
        { address: mallory.owner.address, role: AccountRole.READONLY_SIGNER, signer: mallory.owner } as never,
        { address: h.address, role: AccountRole.WRITABLE },
      ],
      data: Uint8Array.from([200, ...s.core.commitBalance(forged, r2)]),
    },
  ]);
  h.setOpening(forged, r2);
  log(`  Mallory deposited 1,000 and forged her commitment to ${fmt(forged)}`);
  const t = await s.client.transfer({ from: h, owner: mallory.owner, to: bob.handle.address, amount: 500_000n });
  log(`  Mallory → Bob 500,000 with a VALID proof: ${explorerTx(t.signature)}`);
  await s.client.applyPending({ account: bob.handle });
  const auditor = createAuditor({ rpc: s.client.sender.rpc, programId: s.client.programId, core: s.core, seed: s.auditorSeed });
  const rec = await auditor.reconcileSupply({ mint: s.mintConfig });
  printReconcile(rec);
  const flagged = !rec.ok && rec.flagged.some((f) => f.account === h.address);
  log();
  log(`forged balance ${flagged ? "FLAGGED by the auditor" : "NOT flagged"}`);

  // The production build has no such instruction.
  const prod = await setup({ label: "forge-prod" });
  const p = await persona(prod, "Mallory", 0n);
  let prodRejects = false;
  try {
    await prod.client.sender.send([
      {
        programAddress: prod.client.programId,
        accounts: [
          { address: p.owner.address, role: AccountRole.READONLY_SIGNER, signer: p.owner } as never,
          { address: p.handle.address, role: AccountRole.WRITABLE },
        ],
        data: Uint8Array.from([200, ...prod.core.commitBalance(forged, r2)]),
      },
    ]);
  } catch (e) {
    prodRejects = String(e).includes("InvalidInstruction");
    log(`  production build rejects instruction 200: ${String(e).split("\n")[0]}`);
  }
  return flagged && prodRejects;
}

/**
 * Stage 2c (D-048): one-click operations. Each owner is a keypair-backed wallet-standard wallet
 * (`keypairWalletStandard`, test use only) that counts signing requests. Every operation must take
 * exactly one wallet request, sweep its session key to 0 and stay within its budget. Then an
 * aborted operation (cleanup + sweep) and an abandoned one (page closed mid-upload: the session key
 * is lost); the wallet then takes the verify-session rent back with `recoverAbandoned` (D-050), so
 * the loss is the session key's leftover and the fees.
 */
export async function oneclick(): Promise<boolean> {
  log(`pqcb demo oneclick — ${PQCB_BADGE}`);
  const t0 = Date.now();
  return withSetup({ label: "oneclick" }, async (s) => {
    const cl = currentCluster();
    const rpc = s.client.sender.rpc;
    log(`${rpcLabel()} · ${txVersion() === 1 ? "v1" : "legacy"} (${(await s.client.maxTxBytes()).toLocaleString("en-US")}-byte) session-key transactions · legacy wallet transactions · program ${s.client.programId}`);
    const alice = await persona(s, "Alice", 2_000_000n);
    const bob = await persona(s, "Bob", 0n);
    // The owners' wallets pay the budgets: fund them from the burner payer, return the rest at the end.
    const walletSol = BigInt(process.env.PQCB_ONECLICK_WALLET_LAMPORTS ?? "1500000000");
    for (const p of [alice, bob]) await s.client.sender.send([transferSolIx(s.payer, p.owner.address, walletSol)]);
    const depOwner = countingSigner(alice.owner);
    const dep = await s.client.deposit({ account: alice.handle, owner: depOwner.signer, amount: 1_000_000n, source: alice.token });
    log(`  deposit: ${dep.txCount} tx, owner approvals ${depOwner.log.requests}`);
    const chain = cl === "devnet" ? "solana:devnet" : "solana:localnet";
    const aw = keypairWalletStandard(alice.owner, chain);
    const bw = keypairWalletStandard(bob.owner, chain);
    const bal = (a: Address) => balanceAt(rpc, a);
    type Op = { op: string; expectedRequests: number; mockRequests: number; mockTransactions: number; r: WriteResult; walletNetCost: bigint; channelTxCount?: number };
    const ops: Op[] = [];
    const run = async <T extends WriteResult & { channelTxCount?: number }>(op: string, w: ReturnType<typeof keypairWalletStandard>, owner: Address, f: () => Promise<T>): Promise<T> => {
      const [q0, t0w, b0] = [w.log.requests, w.log.transactions, await bal(owner)];
      const r = await f();
      const o = r.oneClick!;
      const b1 = await balanceAt(rpc, owner, o.sweepSignature ? await slotOf(rpc, o.sweepSignature) : undefined);
      ops.push({ op, expectedRequests: 1, mockRequests: w.log.requests - q0, mockTransactions: w.log.transactions - t0w, r, walletNetCost: b0 - b1, channelTxCount: r.channelTxCount });
      log(`  ✓ ${op}: ${w.log.requests - q0} wallet request (${w.log.transactions - t0w} tx signed), ${r.txCount} txs; budget ${fmt(o.budget.total)} = fees ${fmt(o.budget.fees)} + rent ${fmt(o.budget.peakRent)} + floor ${fmt(o.budget.rentFloor)}; spent ${fmt(o.spent)} (${o.sessionTransactions} session txs), rent back ${fmt(o.rentReturned)}, swept ${fmt(o.refunded)}, session key left ${fmt(o.finalSessionLamports)}`);
      log(`    ${explorerTx(r.signature)}`);
      return r;
    };
    log("1. One-click operations");
    await run("apply (deposit)", aw, alice.owner.address, () => s.client.applyPending({ account: alice.handle, oneClick: { wallet: aw.wallet } }));
    await run("transfer (new recipient)", aw, alice.owner.address, () => s.client.transfer({ from: alice.handle, to: bob.handle.address, amount: 250_000n, oneClick: { wallet: aw.wallet } }));
    await run("transfer (existing recipient)", aw, alice.owner.address, () => s.client.transfer({ from: alice.handle, to: bob.handle.address, amount: 50_000n, oneClick: { wallet: aw.wallet } }));
    const bApply = await run("apply (notes)", bw, bob.owner.address, () => s.client.applyPending({ account: bob.handle, oneClick: { wallet: bw.wallet } }));
    await run("withdraw", aw, alice.owner.address, () => s.client.withdraw({ account: alice.handle, amount: 40_000n, destination: alice.token, oneClick: { wallet: aw.wallet } }));

    log("2. Abort mid-operation: the session key closes its verify session and sweeps");
    const ac = new AbortController();
    let uploads = 0;
    let abortReport: Partial<OneClickReport> | null = null;
    let abortedWith = "";
    const a0 = await bal(alice.owner.address);
    try {
      await s.client.withdraw({
        account: alice.handle,
        amount: 10_000n,
        destination: alice.token,
        oneClick: { wallet: aw.wallet, signal: ac.signal },
        onProgress: (st) => {
          if (st === "upload" && ++uploads === 3) ac.abort(new Error("test abort after 3 upload transactions"));
        },
      });
    } catch (e) {
      if (e instanceof OneClickError) {
        abortReport = e.report;
        abortedWith = e.message;
      } else throw e;
    }
    const a1 = await balanceAt(rpc, alice.owner.address, abortReport?.sweepSignature ? await slotOf(rpc, abortReport.sweepSignature) : undefined);
    const aSync = await s.client.getBalance({ account: alice.handle });
    log(`  ${abortReport ? "✓" : "✗"} aborted: ${abortedWith.split(" (one-click")[0]}; funded ${fmt(abortReport?.funded ?? 0n)}, refunded ${fmt(abortReport?.refunded ?? 0n)}, session key left ${fmt(abortReport?.finalSessionLamports ?? -1n)}; wallet net cost ${fmt(a0 - a1)}; Alice in sync ${aSync.inSync}`);

    log("3. Page closed mid-upload, then the wallet recovers the rent (D-050)");
    type Abandoned = { budget: OneClickReport["budget"]; sessionKey: Address; sessionKeyLamports: bigint; walletLostBeforeRecovery: bigint; found: number; foundLamports: bigint; recovered: number; recoveredLamports: bigint; recoveryFees: bigint; recoveryRequests: number; recoverySignatures: string[]; walletNetCost: bigint; fundingFee: bigint };
    let abandoned: Abandoned | null = null;
    {
      let info: { sessionKey: Address; budget: OneClickReport["budget"] } | null = null;
      let reached!: () => void;
      const atAbandon = new Promise<void>((r) => (reached = r));
      const b0 = await bal(alice.owner.address);
      const r0 = aw.log.requests;
      void s.client
        .withdraw({
          account: alice.handle,
          amount: 5_000n,
          destination: alice.token,
          oneClick: { wallet: aw.wallet, onSession: (x) => (info = { sessionKey: x.sessionKey, budget: x.budget }) },
          // After the 3rd upload transaction (Init + 2 chunks) the page is gone: nothing more is sent.
          afterUpload: (n) => (n >= 3 ? new Promise<void>(() => reached()) : Promise.resolve()),
        })
        .catch(() => undefined);
      await atAbandon;
      // Let any chunk transaction still in flight land before measuring (parallel uploads).
      await new Promise((r) => setTimeout(r, cl === "devnet" ? 15_000 : 5_000));
      const i = info as { sessionKey: Address; budget: OneClickReport["budget"] } | null;
      const b1 = await bal(alice.owner.address);
      const sessionKeyLamports = await bal(i!.sessionKey);
      const found = await s.client.findRecoverable(alice.owner.address);
      const rec = await s.client.recoverAbandoned({ wallet: aw.wallet });
      const b2 = await balanceAt(rpc, alice.owner.address, rec.signatures.length ? await slotOf(rpc, rec.signatures[rec.signatures.length - 1]! as never) : undefined);
      // One wallet signature per funding request (normally 1 request; 2 if the first blockhash expired).
      const fundingFee = i!.budget.lamportsPerSignature * BigInt(aw.log.requests - r0 - rec.walletRequests);
      abandoned = {
        budget: i!.budget,
        sessionKey: i!.sessionKey,
        sessionKeyLamports,
        walletLostBeforeRecovery: b0 - b1,
        found: found.accounts.length,
        foundLamports: found.lamports,
        recovered: rec.recovered.length,
        recoveredLamports: rec.lamports,
        recoveryFees: rec.walletFees,
        recoveryRequests: rec.walletRequests,
        recoverySignatures: rec.signatures,
        walletNetCost: b0 - b2,
        fundingFee,
      };
      log(`  abandoned after 3 upload txs: wallet down ${fmt(abandoned.walletLostBeforeRecovery)} (budget ${fmt(i!.budget.total)}); session key holds ${fmt(sessionKeyLamports)} (lost with the key)`);
      log(`  recoverAbandoned: ${rec.recovered.length} of ${found.accounts.length} account(s), ${fmt(rec.lamports)} lamports back in ${rec.walletRequests} wallet request, fees ${fmt(rec.walletFees)}${rec.failed.length ? `, FAILED ${rec.failed.map((f) => f.error).join("; ")}` : ""}`);
      for (const sig of rec.signatures) log(`    ${explorerTx(sig)}`);
      log(`  wallet net loss ${fmt(abandoned.walletNetCost)} lamports (was the whole budget before D-050)`);
    }

    log("4. Auditor reconcile");
    const auditor = createAuditor({ rpc, programId: s.client.programId, core: s.core, seed: s.auditorSeed });
    const rec = await auditor.reconcileSupply({ mint: s.mintConfig });
    printReconcile(rec);
    const ab = await s.client.getBalance({ account: alice.handle });
    const bb = await s.client.getBalance({ account: bob.handle });

    // Return what the owners' wallets hold to the burner payer.
    for (const p of [alice, bob]) await sweep(rpc, p.owner, s.payer.address);

    const checks: Record<string, boolean> = {
      one_wallet_request_each: ops.every((o) => o.mockRequests === 1 && o.r.oneClick!.walletRequests === 1),
      // D-082: the transfer opens the channel itself, so the wallet signs only the funding.
      first_transfer_opened_channel_in_same_request: (ops[1]!.channelTxCount ?? 0) > 0 && ops[1]!.mockTransactions === 1,
      second_transfer_no_channel: ops[2]!.channelTxCount === 0 && ops[2]!.mockTransactions === 1,
      session_keys_swept_to_zero: ops.every((o) => o.r.oneClick!.finalSessionLamports === 0n),
      refund_plus_spend_equals_funding: ops.every((o) => o.r.oneClick!.refunded + o.r.oneClick!.rentReturned + o.r.oneClick!.spent === o.r.oneClick!.funded && o.r.oneClick!.funded === o.r.oneClick!.budget.total),
      rent_returned_to_wallet: ops.every((o) => o.r.oneClick!.rentReturned === o.r.oneClick!.budget.peakRent),
      fees_within_budget: ops.every((o) => o.r.oneClick!.spent <= o.r.oneClick!.budget.fees),
      wallet_cost_is_fees_only: ops.every((o) => o.walletNetCost === o.r.oneClick!.spent + o.r.oneClick!.walletFees),
      bob_credited_300000: bApply.credited === 300_000n,
      abort_swept: !!abortReport && abortReport.finalSessionLamports === 0n && (abortReport.refunded ?? 0n) > 0n && a0 - a1 <= (abortReport.budget?.fees ?? 0n) + 5_000n,
      alice_in_sync_after_abort: aSync.inSync,
      balances: ab.balance === 660_000n && bb.balance === 300_000n && ab.inSync && bb.inSync,
      reconcile_ok: rec.ok,
      abandoned_rent_recovered: !!abandoned && abandoned.recovered === abandoned.found && abandoned.found >= 1 && abandoned.recoveredLamports === abandoned.budget.peakRent && abandoned.recoveryRequests === 1,
      // Loss = the lost session key's leftover (at most its fee budget + the rent floor) + the wallet's own fees.
      abandoned_loss_is_fees_and_leftover:
        !!abandoned && abandoned.walletNetCost === abandoned.budget.total - abandoned.recoveredLamports + abandoned.fundingFee + abandoned.recoveryFees && abandoned.sessionKeyLamports <= abandoned.budget.fees + abandoned.budget.rentFloor,
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    const ok = failed.length === 0;
    log();
    if (!ok) log(`  failed checks: ${failed.join(", ")} (Alice ${ab.balance} in sync ${ab.inSync}; Bob ${bb.balance} in sync ${bb.inSync})`);
    log(`oneclick ${ok ? "PASSED" : "FAILED"} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    // For `pnpm auditor reconcile` on this pool.
    s.state.accounts = {
      alice: { address: alice.handle.address, owner: alice.owner.address, ownerKey: "", token: alice.token },
      bob: { address: bob.handle.address, owner: bob.owner.address, ownerKey: "", token: bob.token },
    };
    writeState(s.state);
    const cost = await runCost(s);
    if (ok) {
      const resultsPath = path.join(REPO, "bench/results.json");
      const res = JSON.parse(readFileSync(resultsPath, "utf8")) as Record<string, unknown>;
      const n = (x: bigint) => x.toString();
      res[`oneclick_${cl}${txVersion() === 1 ? "_v1" : ""}`] = {
        generated_at: new Date().toISOString(),
        cluster: cl,
        program_id: s.client.programId,
        mint_config: s.mintConfig,
        source: "pqcb demo oneclick (cli/src/demo.ts): keypair-backed wallet-standard test wallet that counts signTransaction requests (D-048)",
        tx_format: { session_key: txVersion() === 1 ? "v1" : "legacy", wallet: "legacy" },
        operations: ops.map((o) => {
          const r = o.r.oneClick!;
          return {
            op: o.op,
            wallet_requests: o.mockRequests,
            wallet_transactions_signed: o.mockTransactions,
            tx_count: o.r.txCount,
            channel_tx_count: o.channelTxCount ?? 0,
            session_transactions: r.sessionTransactions,
            budget_lamports: { total: n(r.budget.total), fees: n(r.budget.fees), peak_rent: n(r.budget.peakRent), rent_floor: n(r.budget.rentFloor), lamports_per_signature: n(r.budget.lamportsPerSignature), planned_signatures: r.budget.plannedSignatures, cleanup_signatures: r.budget.cleanupSignatures, margin_signatures: r.budget.marginSignatures },
            funded_lamports: n(r.funded),
            spent_lamports: n(r.spent),
            refunded_lamports: n(r.refunded),
            rent_returned_lamports: n(r.rentReturned),
            session_key_final_lamports: n(r.finalSessionLamports),
            wallet_fees_lamports: n(r.walletFees),
            wallet_net_cost_lamports: n(o.walletNetCost),
            funding_signature: r.fundingSignature,
            sweep_signature: r.sweepSignature,
            signature: o.r.signature,
          };
        }),
        abort: abortReport ? { funded_lamports: n(abortReport.funded ?? 0n), refunded_lamports: n(abortReport.refunded ?? 0n), rent_returned_lamports: n(abortReport.rentReturned ?? 0n), spent_lamports: n(abortReport.spent ?? 0n), session_key_final_lamports: n(abortReport.finalSessionLamports ?? -1n), wallet_net_cost_lamports: n(a0 - a1), sweep_signature: abortReport.sweepSignature ?? null } : null,
        abandoned: abandoned
          ? {
              note: "page closed after 3 upload transactions (session key lost); the wallet then ran recoverAbandoned (D-050)",
              budget_lamports: { total: n(abandoned.budget.total), fees: n(abandoned.budget.fees), rent: n(abandoned.budget.peakRent), rent_floor: n(abandoned.budget.rentFloor) },
              wallet_lost_before_recovery_lamports: n(abandoned.walletLostBeforeRecovery),
              recovered_accounts: abandoned.recovered,
              recovered_lamports: n(abandoned.recoveredLamports),
              recovery_wallet_requests: abandoned.recoveryRequests,
              recovery_fees_lamports: n(abandoned.recoveryFees),
              recovery_signatures: abandoned.recoverySignatures,
              session_key: abandoned.sessionKey,
              session_key_lamports_left: n(abandoned.sessionKeyLamports),
              funding_fee_lamports: n(abandoned.fundingFee),
              wallet_net_cost_lamports: n(abandoned.walletNetCost),
            }
          : null,
        // Stage 3a (D-061..D-063): configure and deposit, owner-signed (not one-click).
        configure: [alice, bob].map((p) => ({ tx_count: p.configure.txCount, owner_transactions: p.configure.ownerTransactions, owner_requests: p.configureApprovals.requests, owner_transactions_signed: p.configureApprovals.transactions, signatures: p.configure.signatures })),
        deposit: { tx_count: dep.txCount, owner_requests: depOwner.log.requests, owner_transactions_signed: depOwner.log.transactions, signature: dep.signature },
        reconcile_ok: rec.ok,
        sol_cost_lamports: cost.toString(),
        elapsed_s: Math.round((Date.now() - t0) / 1000),
      };
      writeFileSync(resultsPath, JSON.stringify(res, null, 2) + "\n");
    }
    return ok;
  });
}
