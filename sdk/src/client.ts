/**
 * `createPqcbClient` - the five-step Confidential Balances flow (configure, deposit, apply,
 * transfer, withdraw) on the pqcb program. Every write returns real measurements: signatures,
 * proof bytes, transaction count, compute units and prove time.
 *
 * Proposal · devnet demo · not audited.
 */
import { AccountRole, type Address, type Instruction, type Signature, type TransactionSigner } from "@solana/kit";
import {
  associatedTokenAddress,
  confidentialAccountAddress,
  decodeConfidentialAccount,
  decodeMintConfig,
  mintConfigAddress,
  tokenAmount,
  vaultAuthorityAddress,
  type ConfidentialAccount,
  type MintConfig,
} from "./accounts.js";
import type { Attestor } from "./attestor.js";
import { addrBytes, concat, eq, fromB64, fromHex, toHex, u32, words } from "./bytes.js";
import { ATA_PROGRAM, BUFFER_KIND, LEGACY_CHUNK_BYTES, MAX_PENDING, V1_CHUNK_BYTES, SYSTEM_PROGRAM, TOKEN_PROGRAM, type ProofKind } from "./constants.js";
import { decodeAmountAndRand, type PqcbCore, type ProofOut } from "./core.js";
import { parseEvents, type PqcbEvent } from "./events.js";
import {
  applyPendingBalanceIx,
  closeAccountIx,
  configureAccountIx,
  depositIx,
  freezeIx,
  initializeMintIx,
  openAuditorChannelIx,
  openChannelIx,
  transferIx,
  withdrawIx,
} from "./instructions.js";
import { Sender, type SolanaRpc, type SolanaRpcSubscriptions, type TxVersion } from "./tx.js";
import { AccountHandle, loadAccount, memoryStore, saveAccount, type Store } from "./wallet.js";

export type Stage = "prepare" | "prove" | "attest" | "upload" | "submit" | "done";

/** Runs a proof. Default: the WASM core in-thread; the web app passes a Web Worker prover. */
export interface Prover {
  transfer(a: { sk: Uint32Array; b: bigint; r: Uint32Array; v: bigint; rNew: Uint32Array; rO: Uint32Array; ka: Uint32Array; ctx: Uint8Array }): Promise<ProofOut>;
  apply(a: { sk: Uint32Array; b: bigint; r: Uint32Array; rNew: Uint32Array; cms: Uint8Array; vs: BigUint64Array; rs: Uint32Array; known: Uint8Array; deposit: bigint; ctx: Uint8Array }): Promise<ProofOut>;
  withdraw(a: { sk: Uint32Array; b: bigint; r: Uint32Array; v: bigint; rNew: Uint32Array; ctx: Uint8Array }): Promise<ProofOut>;
}

export function inThreadProver(core: PqcbCore): Prover {
  return {
    async transfer(a) {
      return core.proveTransfer(a.sk, a.b, a.r, a.v, a.rNew, a.rO, a.ka, a.ctx);
    },
    async apply(a) {
      return core.proveApply(a.sk, a.b, a.r, a.rNew, a.cms, a.vs, a.rs, a.known, a.deposit, a.ctx);
    },
    async withdraw(a) {
      return core.proveWithdraw(a.sk, a.b, a.r, a.v, a.rNew, a.ctx);
    },
  };
}

export interface PqcbClientConfig {
  rpc: SolanaRpc;
  rpcSubscriptions: SolanaRpcSubscriptions;
  programId: Address;
  core: PqcbCore;
  /** Fee payer for every transaction (and buffer rent). */
  payer: TransactionSigner;
  attestor: Attestor;
  prover?: Prover;
  store?: Store;
  /** Transaction format: "legacy" (1,232 bytes, default) or 1 (v1, 4,096 bytes; devnet, D-021). */
  txVersion?: TxVersion;
  /** Buffer bytes per chunk transaction. Default 1,000 for legacy (D-012), V1_CHUNK_BYTES for v1. */
  chunkBytes?: number;
  concurrency?: number;
  /** The mint auditor's viewing public key (1,216 bytes); checked against MintConfig.auditorKeyHash. */
  auditorPublicKey?: Uint8Array;
}

export interface WriteResult {
  signatures: Signature[];
  /** Signature of the instruction that changed balances (last in `signatures`). */
  signature: Signature;
  proofBytes: number;
  txCount: number;
  /** Compute units of the main instruction's transaction (from transaction metadata). */
  computeUnits: number;
  proveMs: number;
  uploadMs: number;
  /** Sum of serialized transaction lengths (legacy transactions, D-015). */
  txBytes: number;
}

export type Progress = (stage: Stage, pct: number, info?: { signature?: Signature; done?: number; total?: number }) => void;

const zeros8 = () => new Uint32Array(8);

export function createPqcbClient(cfg: PqcbClientConfig) {
  const { rpc, programId, core } = cfg;
  const prover = cfg.prover ?? inThreadProver(core);
  const store = cfg.store ?? memoryStore();
  const txVersion: TxVersion = cfg.txVersion ?? "legacy";
  const chunk = cfg.chunkBytes ?? (txVersion === 1 ? V1_CHUNK_BYTES : LEGACY_CHUNK_BYTES);
  const tx = new Sender(rpc, cfg.rpcSubscriptions, cfg.payer, programId, txVersion);
  const txCache = new Map<string, { slot: bigint; events: PqcbEvent[] }>();

  async function fetchData(a: Address): Promise<Uint8Array | null> {
    const { value } = await rpc.getAccountInfo(a, { encoding: "base64", commitment: "confirmed" }).send();
    return value ? fromB64((value.data as unknown as [string, string])[0]) : null;
  }
  async function getMint(mintConfig: Address): Promise<MintConfig> {
    const d = await fetchData(mintConfig);
    if (!d) throw new Error(`pqcb: mint config ${mintConfig} not found`);
    return decodeMintConfig(d);
  }
  async function getAccount(a: Address): Promise<ConfidentialAccount> {
    const d = await fetchData(a);
    if (!d) throw new Error(`pqcb: confidential account ${a} not found`);
    return decodeConfidentialAccount(d);
  }

  /** All pqcb events in transactions touching `a`, oldest first. */
  async function eventsFor(a: Address): Promise<{ slot: bigint; signature: string; events: PqcbEvent[] }[]> {
    const sigs = await rpc.getSignaturesForAddress(a, { limit: 1000, commitment: "confirmed" }).send();
    const out: { slot: bigint; signature: string; events: PqcbEvent[] }[] = [];
    for (const s of [...sigs].reverse()) {
      if (s.err) continue;
      let c = txCache.get(s.signature);
      if (!c) {
        const t = await tx.getTx(s.signature);
        c = { slot: BigInt(t?.slot ?? 0), events: parseEvents((t?.meta?.logMessages ?? []) as string[]) };
        txCache.set(s.signature, c);
      }
      out.push({ slot: c.slot, signature: s.signature, events: c.events });
    }
    return out;
  }

  async function handle(account: Address | AccountHandle): Promise<AccountHandle> {
    if (account instanceof AccountHandle) return account;
    const h = await loadAccount(store, account);
    if (!h) throw new Error(`pqcb: no local keys for ${account}`);
    return h;
  }

  async function attestAndSubmit(kind: ProofKind, out: ProofOut, mainIx: (buffer: Address) => Instruction, onProgress?: Progress) {
    const proof = out.proof;
    onProgress?.("attest", 0);
    const att = await cfg.attestor.attest(kind, proof, out.pubs);
    onProgress?.("upload", 0);
    const t0 = performance.now();
    const up = await tx.upload(BUFFER_KIND[kind], proof, chunk, cfg.concurrency ?? 8, (done, total, signature) => onProgress?.("upload", done / total, { signature, done, total }));
    const uploadMs = performance.now() - t0;
    onProgress?.("submit", 0);
    const main = await tx.send([att, mainIx(up.buffer)], { readCu: true });
    onProgress?.("done", 1, { signature: main.signature });
    return { signatures: [...up.signatures, main.signature], signature: main.signature, proofBytes: proof.length, txCount: up.signatures.length + 1, computeUnits: main.computeUnits, uploadMs, txBytes: up.txBytes + main.bytes };
  }

  const client = {
    core,
    rpc,
    programId,
    store,
    sender: tx,
    getMint,
    getAccount,
    eventsFor,
    mintConfigAddress: (underlyingMint: Address) => mintConfigAddress(programId, underlyingMint),

    /** Create the MintConfig + vault for an existing SPL mint. Vault = ATA of the vault-authority PDA. */
    async initializeMint(a: {
      underlyingMint: Address;
      authority: TransactionSigner;
      freezeAuthority?: Address;
      auditorPublicKey: Uint8Array;
      auditorEpoch?: number;
      rateLimitBps: number;
      requiresApproval?: boolean;
      tokenProgram?: Address;
    }) {
      const mintConfig = await mintConfigAddress(programId, a.underlyingMint);
      const vaultAuthority = await vaultAuthorityAddress(programId, mintConfig);
      const vault = await associatedTokenAddress(vaultAuthority, a.underlyingMint, a.tokenProgram ?? TOKEN_PROGRAM);
      const createVault: Instruction = {
        programAddress: ATA_PROGRAM,
        accounts: [
          { address: cfg.payer.address, role: AccountRole.WRITABLE_SIGNER, signer: cfg.payer } as never,
          { address: vault, role: AccountRole.WRITABLE },
          { address: vaultAuthority, role: AccountRole.READONLY },
          { address: a.underlyingMint, role: AccountRole.READONLY },
          { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
          { address: a.tokenProgram ?? TOKEN_PROGRAM, role: AccountRole.READONLY },
        ],
        data: Uint8Array.of(1), // CreateIdempotent
      };
      const te = new TextEncoder();
      const vk = concat(...(["transfer", "apply", "withdraw"] as const).map((k) => core.keccak(te.encode(`pqcb/vk/v1/${k}/${core.proofConfig()}`))));
      const r = await tx.send(
        [
          createVault,
          initializeMintIx(programId, {
            payer: cfg.payer,
            authority: a.authority,
            mintConfig,
            underlyingMint: a.underlyingMint,
            vault,
            rateLimitBps: a.rateLimitBps,
            auditorEpoch: a.auditorEpoch ?? 1,
            auditorKeyHash: core.keccak(a.auditorPublicKey),
            freezeAuthority: a.freezeAuthority ?? a.authority.address,
            attestor: cfg.attestor.address,
            vkHash: vk,
            requiresApproval: a.requiresApproval ?? false,
          }),
        ],
        { readCu: true },
      );
      return { mintConfig, vault, vaultAuthority, signature: r.signature, computeUnits: r.computeUnits };
    },

    /**
     * Configure a confidential account: new seed → spend key (K = H(sk) on-chain), ML-KEM-768 +
     * X25519 viewing keys (logged), and the auditor channel for the current epoch (A = H(k_a)).
     */
    async configureAccount(a: { owner: TransactionSigner; mint: Address; seed?: Uint8Array; onProgress?: Progress }) {
      const mintConfig = await mintConfigAddress(programId, a.mint);
      const m = await getMint(mintConfig);
      const auditorPk = cfg.auditorPublicKey;
      if (!auditorPk) throw new Error("pqcb: auditorPublicKey is required to open the auditor channel");
      if (!eq(core.keccak(auditorPk), m.auditorKeyHash)) throw new Error("pqcb: auditor public key does not match MintConfig.auditorKeyHash");
      const seed = a.seed ?? core.newSeed();
      const sk = core.spendKey(seed);
      const account = await confidentialAccountAddress(programId, mintConfig, a.owner.address);
      const sigs: Signature[] = [];
      a.onProgress?.("upload", 0);
      const keys = await tx.upload(BUFFER_KIND.keys, core.viewPublicKey(seed), chunk, cfg.concurrency);
      sigs.push(...keys.signatures);
      const cfgTx = await tx.send([configureAccountIx(programId, cfg.payer, a.owner, mintConfig, account, keys.buffer, core.spendKeyCommitment(sk))], { readCu: true });
      sigs.push(cfgTx.signature);
      const ka = core.auditorKey(seed, addrBytes(mintConfig), m.auditorEpoch);
      const payload = core.sealAuditorChannel(auditorPk, ka, concat(addrBytes(account), u32(m.auditorEpoch)));
      const ch = await tx.upload(BUFFER_KIND.channel, payload, chunk, cfg.concurrency);
      sigs.push(...ch.signatures);
      const audTx = await tx.send([openAuditorChannelIx(programId, a.owner, mintConfig, account, ch.buffer, cfg.payer.address, core.auditorKeyCommitment(ka), m.auditorEpoch)], { readCu: true });
      sigs.push(audTx.signature);
      const h = new AccountHandle({
        address: account,
        owner: a.owner.address,
        mintConfig,
        underlyingMint: a.mint,
        seed: toHex(seed),
        b: "0",
        r: Array.from(zeros8()),
        epoch: m.auditorEpoch,
        out: {},
        in: {},
      });
      await saveAccount(store, h);
      a.onProgress?.("done", 1, { signature: audTx.signature });
      return { account: h, signatures: sigs, signature: audTx.signature, txCount: sigs.length, computeUnits: cfgTx.computeUnits + audTx.computeUnits };
    },

    /** Public deposit: tokens move into the vault and wait in `pendingDeposits` until Apply. */
    async deposit(a: { account: Address | AccountHandle; owner: TransactionSigner; amount: bigint; source?: Address }) {
      const h = await handle(a.account);
      const m = await getMint(h.state.mintConfig);
      const source = a.source ?? (await associatedTokenAddress(a.owner.address, h.state.underlyingMint));
      const r = await tx.send([depositIx(programId, a.owner, h.state.mintConfig, h.address, source, h.state.underlyingMint, m.vault, a.amount)], { readCu: true });
      return { signatures: [r.signature], signature: r.signature, txCount: 1, computeUnits: r.computeUnits, proofBytes: 0, proveMs: 0, uploadMs: 0, txBytes: r.bytes } satisfies WriteResult;
    },

    /** Pending notes addressed to this account that the next Apply must consume, with openings. */
    async pendingNotes(account: Address | AccountHandle) {
      const h = await handle(account);
      const acct = await getAccount(h.address);
      const evs = (await eventsFor(h.address)).flatMap((x) => x.events);
      const start = acct.appliedCount;
      const end = acct.appliedCount + acct.pendingCount;
      const notes = evs
        .filter((e): e is Extract<PqcbEvent, { type: "Transferred" }> => e.type === "Transferred" && e.recipient === h.address && e.pendingIndex >= start && e.pendingIndex < end)
        .sort((x, y) => (x.pendingIndex < y.pendingIndex ? -1 : 1));
      // Check the pending chain matches the on-chain P before proving.
      let p: Uint8Array = new Uint8Array(32);
      for (const n of notes) p = core.keccak(concat(p, n.cm));
      if (notes.length !== Number(acct.pendingCount) || !eq(p, acct.p)) throw new Error("pqcb: could not rebuild the pending chain from events");
      const opened = [];
      for (const n of notes) {
        let chain0 = h.state.in[n.sender];
        if (!chain0) {
          const ch = evs.find((e): e is Extract<PqcbEvent, { type: "ChannelOpened" }> => e.type === "ChannelOpened" && e.from === n.sender && e.to === h.address);
          if (ch) {
            chain0 = toHex(core.decapsulate(h.seed, ch.ct));
            h.state.in[n.sender] = chain0;
          }
        }
        let opening: { v: bigint; r: Uint32Array } | null = null;
        if (chain0) {
          try {
            const o = decodeAmountAndRand(core.openNote(fromHex(chain0), n.payload, n.cm));
            if (eq(core.commitNote(o.v, o.r), n.cm)) opening = o;
          } catch {
            opening = null;
          }
        }
        opened.push({ ...n, opening });
      }
      await saveAccount(store, h);
      return { notes: opened, pendingDeposits: acct.pendingDeposits, account: acct };
    },

    /** Fold all pending notes (≤ 8) and pending deposits into the balance commitment. */
    async applyPending(a: { account: Address | AccountHandle; onProgress?: Progress }): Promise<WriteResult & { credited: bigint; skipped: number }> {
      const h = await handle(a.account);
      a.onProgress?.("prepare", 0);
      const { notes, pendingDeposits, account } = await client.pendingNotes(h);
      if (notes.length > MAX_PENDING) throw new Error("pqcb: too many pending notes");
      if (!eq(core.commitBalance(h.balance, h.r), account.c)) throw new Error("pqcb: local balance opening does not match on-chain C (stale wallet state)");
      const m = await getMint(h.state.mintConfig);
      const rNew = core.randomElems();
      const cms = concat(...notes.map((n) => n.cm));
      const vs = BigUint64Array.from(notes.map((n) => n.opening?.v ?? 0n));
      const rs = new Uint32Array(8 * notes.length);
      notes.forEach((n, i) => n.opening && rs.set(n.opening.r, 8 * i));
      const known = Uint8Array.from(notes.map((n) => (n.opening ? 1 : 0)));
      const ctx = core.ctxDigest(addrBytes(programId), addrBytes(m.underlyingMint), BUFFER_KIND.apply, addrBytes(h.address), 0);
      a.onProgress?.("prove", 0);
      const t0 = performance.now();
      const out = await prover.apply({ sk: core.spendKey(h.seed), b: h.balance, r: h.r, rNew, cms, vs, rs, known, deposit: pendingDeposits, ctx });
      const proveMs = performance.now() - t0;
      const cNew = out.pubs.slice(32, 64);
      const res = await attestAndSubmit("apply", out, (buffer) => applyPendingBalanceIx(programId, h.state.mintConfig, h.address, buffer, cfg.payer.address, account.c, cNew, notes.map((n) => n.cm)), a.onProgress);
      const credited = notes.reduce((s, n) => s + (n.opening?.v ?? 0n), 0n) + pendingDeposits;
      h.setOpening(h.balance + credited, rNew);
      await saveAccount(store, h);
      return { ...res, proveMs, credited, skipped: notes.filter((n) => !n.opening).length };
    },

    /** Look up and check a recipient's viewing key (logged at ConfigureAccount). */
    async recipientViewKey(to: Address): Promise<Uint8Array> {
      const acct = await getAccount(to);
      const ev = (await eventsFor(to)).flatMap((x) => x.events).find((e) => e.type === "ViewingKeyRegistered" && e.account === to) as Extract<PqcbEvent, { type: "ViewingKeyRegistered" }> | undefined;
      if (!ev) throw new Error(`pqcb: no viewing key registered for ${to}`);
      if (!eq(core.keccak(ev.viewKey), acct.viewingKeyHash)) throw new Error("pqcb: logged viewing key does not match the stored hash");
      return ev.viewKey;
    },

    /** Open a channel to `to` if none exists (one hybrid-KEM ciphertext per counterparty). */
    async ensureChannel(h: AccountHandle, owner: TransactionSigner, to: Address) {
      if (h.state.out[to]) return { signatures: [] as Signature[], txBytes: 0 };
      const pk = await client.recipientViewKey(to);
      const enc = core.encapsulate(pk);
      const ct = enc.slice(0, enc.length - 32);
      const chain0 = enc.slice(enc.length - 32);
      const up = await tx.upload(BUFFER_KIND.channel, ct, chunk, cfg.concurrency);
      const r = await tx.send([openChannelIx(programId, owner, h.address, to, up.buffer, cfg.payer.address)]);
      h.state.out[to] = { chain0: toHex(chain0), next: 0 };
      await saveAccount(store, h);
      return { signatures: [...up.signatures, r.signature], txBytes: up.txBytes + r.bytes };
    },

    /** Build a transfer proof and instruction inputs without sending (used by the attack lab). */
    async prepareTransfer(a: { from: Address | AccountHandle; to: Address; amount: bigint }) {
      const h = await handle(a.from);
      const m = await getMint(h.state.mintConfig);
      const ch = h.state.out[a.to];
      if (!ch) throw new Error("pqcb: open a channel first (ensureChannel)");
      if (a.amount > h.balance) throw new Error("pqcb: amount above balance");
      const rNew = core.randomElems();
      const rO = core.randomElems();
      const ka = core.auditorKey(h.seed, addrBytes(h.state.mintConfig), m.auditorEpoch);
      const ctx = core.ctxDigest(addrBytes(programId), addrBytes(m.underlyingMint), BUFFER_KIND.transfer, addrBytes(a.to), m.auditorEpoch);
      const t0 = performance.now();
      const out = await prover.transfer({ sk: core.spendKey(h.seed), b: h.balance, r: h.r, v: a.amount, rNew, rO, ka, ctx });
      const proveMs = performance.now() - t0;
      const p = out.pubs;
      const n = ch.next;
      const cm = p.slice(96, 128);
      const payload = core.sealNote(fromHex(ch.chain0), n, a.amount, rO, cm);
      return {
        handle: h,
        out,
        proveMs,
        n,
        rNew,
        amount: a.amount,
        args: { mintConfig: h.state.mintConfig, sender: h.address, recipient: a.to, cOld: p.slice(0, 32), cNew: p.slice(32, 64), cm, ctAud: p.slice(160, 208), payload },
      };
    },

    /** Confidential transfer: proves v ≤ b in-circuit, appends a note to the recipient's pending chain. */
    async transfer(a: { from: Address | AccountHandle; owner: TransactionSigner; to: Address; amount: bigint; onProgress?: Progress }): Promise<WriteResult & { cm: Uint8Array; channelTxCount: number; channelTxBytes: number }> {
      const h = await handle(a.from);
      a.onProgress?.("prepare", 0);
      const acct = await getAccount(h.address);
      if (!eq(core.commitBalance(h.balance, h.r), acct.c)) throw new Error("pqcb: local balance opening does not match on-chain C (stale wallet state)");
      const ch = await client.ensureChannel(h, a.owner, a.to);
      const chSigs = ch.signatures;
      a.onProgress?.("prove", 0);
      const prep = await client.prepareTransfer({ from: h, to: a.to, amount: a.amount });
      const res = await attestAndSubmit("transfer", prep.out, (buffer) => transferIx(programId, { ...prep.args, buffer, payer: cfg.payer.address }), a.onProgress);
      await client.commitTransfer(h, a.to, prep);
      return { ...res, signatures: [...chSigs, ...res.signatures], txCount: res.txCount + chSigs.length, txBytes: res.txBytes + ch.txBytes, channelTxCount: chSigs.length, channelTxBytes: ch.txBytes, proveMs: prep.proveMs, cm: prep.args.cm };
    },

    async prepareWithdraw(a: { account: Address | AccountHandle; amount: bigint; destination: Address; zeroRandomness?: boolean }) {
      const h = await handle(a.account);
      const m = await getMint(h.state.mintConfig);
      if (a.amount > h.balance) throw new Error("pqcb: amount above balance");
      // r' = 0 only when emptying the account for CloseAccount (C becomes the public H(0, 0)).
      const rNew = a.zeroRandomness ? new Uint32Array(8) : core.randomElems();
      const ctx = core.ctxDigest(addrBytes(programId), addrBytes(m.underlyingMint), BUFFER_KIND.withdraw, addrBytes(a.destination), 0);
      const t0 = performance.now();
      const out = await prover.withdraw({ sk: core.spendKey(h.seed), b: h.balance, r: h.r, v: a.amount, rNew, ctx });
      const proveMs = performance.now() - t0;
      const vaultAuthority = await vaultAuthorityAddress(programId, h.state.mintConfig);
      const args = {
        mintConfig: h.state.mintConfig,
        account: h.address,
        vault: m.vault,
        vaultAuthority,
        destination: a.destination,
        underlyingMint: m.underlyingMint,
        cOld: out.pubs.slice(0, 32),
        cNew: out.pubs.slice(32, 64),
        amount: a.amount,
      };
      return { handle: h, out, proveMs, rNew, args };
    },

    /** Withdraw to a token account. Cap (W + v ≤ D) and rate limit are checked on-chain first. */
    async withdraw(a: { account: Address | AccountHandle; amount: bigint; destination: Address; onProgress?: Progress; zeroRandomness?: boolean }): Promise<WriteResult> {
      const h = await handle(a.account);
      a.onProgress?.("prove", 0);
      const prep = await client.prepareWithdraw({ account: h, amount: a.amount, destination: a.destination, zeroRandomness: a.zeroRandomness });
      const res = await attestAndSubmit("withdraw", prep.out, (buffer) => withdrawIx(programId, { ...prep.args, buffer, payer: cfg.payer.address }), a.onProgress);
      h.setOpening(h.balance - a.amount, prep.rNew);
      await saveAccount(store, h);
      return { ...res, proveMs: prep.proveMs };
    },

    /**
     * Close an account: withdraws any remaining balance to `destination` with r' = 0 (so C is
     * the public commitment H(0, 0)), then closes it and returns the rent to `rentDestination`.
     * Apply pending notes and deposits first; the program rejects the close otherwise (NotEmpty).
     */
    async closeAccount(a: { account: Address | AccountHandle; owner: TransactionSigner; destination: Address; rentDestination?: Address }) {
      const h = await handle(a.account);
      let withdrawResult: WriteResult | null = null;
      const zero = core.zeroCommitment();
      if (h.balance > 0n || !eq(core.commitBalance(h.balance, h.r), zero)) {
        withdrawResult = await client.withdraw({ account: h, amount: h.balance, destination: a.destination, zeroRandomness: true });
      }
      const r = await tx.send([closeAccountIx(programId, a.owner, h.address, a.rentDestination ?? a.owner.address)], { readCu: true });
      return { signature: r.signature, computeUnits: r.computeUnits, bytes: r.bytes, withdraw: withdrawResult };
    },

    /** Balance decrypted locally, checked against the on-chain commitment. */
    async getBalance(a: { account: Address | AccountHandle }) {
      const h = await handle(a.account);
      const acct = await getAccount(h.address);
      return {
        balance: h.balance,
        pendingDeposits: acct.pendingDeposits,
        pendingNotes: Number(acct.pendingCount),
        inSync: eq(core.commitBalance(h.balance, h.r), acct.c),
        frozen: acct.frozen,
      };
    },

    async freeze(a: { freezeAuthority: TransactionSigner; account: Address; mintConfig: Address; freeze: boolean }) {
      const r = await tx.send([freezeIx(programId, a.freezeAuthority, a.mintConfig, a.account, a.freeze)], { readCu: true });
      return { signature: r.signature, computeUnits: r.computeUnits };
    },

    async vaultBalance(mintConfig: Address) {
      const m = await getMint(mintConfig);
      const d = await fetchData(m.vault);
      return d ? tokenAmount(d) : 0n;
    },

    /** Record a transfer that landed (advances the ratchet index and the balance opening). */
    async commitTransfer(h: AccountHandle, to: Address, prep: { n: number; rNew: Uint32Array; amount: bigint }) {
      h.state.out[to]!.next = prep.n + 1;
      h.setOpening(h.balance - prep.amount, prep.rNew);
      await saveAccount(store, h);
    },

    /** Ask the attestor to verify + sign (returns the Ed25519 precompile instruction). */
    attest: (kind: ProofKind, proof: Uint8Array, pubs: Uint8Array) => cfg.attestor.attest(kind, proof, pubs),
    chunkBytes: chunk,
    words,
  };
  return client;
}

export type PqcbClient = ReturnType<typeof createPqcbClient>;
