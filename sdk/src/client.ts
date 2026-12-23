/**
 * `createPqcbClient` - the five-step Confidential Balances flow (configure, deposit, apply,
 * transfer, withdraw) on the pqcb program. Every write returns real measurements: signatures,
 * proof bytes, transaction count, compute units and prove time.
 *
 * Proposal · devnet demo · not audited.
 */
import { AccountRole, generateKeyPairSigner, type Address, type Instruction, type Signature, type TransactionSigner } from "@solana/kit";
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
import { addrBytes, concat, eq, fromB64, fromHex, toB64, toHex, u32, words } from "./bytes.js";
import { ATA_PROGRAM, BUF_DISC, BUF_REFUND_OFFSET, BUFFER_KIND, MAX_PENDING, SYSTEM_PROGRAM, TOKEN_PROGRAM, type InboxPolicy, type ProofKind } from "./constants.js";
import { decodeAmountAndRand, type PqcbCore, type ProofOut } from "./core.js";
import { txEvents, type PqcbEvent } from "./events.js";
import {
  applyPendingBalanceIx,
  closeAccountIx,
  closeProofBufferIx,
  configureAccountIx,
  depositIx,
  freezeIx,
  initializeMintIx,
  openAuditorChannelIx,
  openChannelIx,
  setInboxPolicyIx,
  transferIx,
  withdrawIx,
  createAccountIx,
  writeProofChunkIx,
  type SessionArgs,
} from "./instructions.js";
import { balanceAt, BlockhashExpiredError, feeForMessage, slotOf, hasSignatureOf, OneClickError, oneClickBudget, sendWireAndConfirm, sweep, transferSolIx, walletSignerOf, walletTransaction, type OneClickOptions, type OneClickReport, type OneClickWallet } from "./oneclick.js";
import { closeSessionIx, Grid, INIT_TAIL_BUDGET, parseSections, plan, planExhaustive, QPF, QPF_CHOICES, SESSION, sessionSpace, SHORT_LAST, STEP_BUDGET, tailSectionLen, triggers, verifierInitData, verifierInitIx, writeStepIx, type Plan, type Sections } from "./stream.js";
import { bufferSpace } from "./instructions.js";
import { describeTxError, PqcbTxError, Sender, UploadError, type SolanaRpc, type SolanaRpcSubscriptions, type TxVersion } from "./tx.js";
import { detectMaxTxBytes, LEGACY_TX_BYTES } from "./txsize.js";
import { AccountHandle, loadAccount, memoryStore, saveAccount, type Store } from "./wallet.js";

export type Stage = "prepare" | "prove" | "upload" | "verify" | "submit" | "done";

/** An account whose rent a wallet can take back (D-050): its refund address is the wallet. */
export interface Recoverable {
  /** A verify session of the client's verifier program, or a proof buffer of the pqcb program. */
  kind: "verify-session" | "proof-buffer";
  address: Address;
  /** The program that owns it. */
  program: Address;
  /** Lamports it holds (all of them go to the wallet when it is closed). */
  lamports: bigint;
  /** Verify session status (1 open, 2 verified, 3 rejected) or proof-buffer kind (BUFFER_KIND). */
  state: number;
}

/** What `recoverAbandoned` did. */
export interface RecoverResult {
  /** Accounts closed; their lamports went to the wallet. */
  recovered: Recoverable[];
  /** Sum of the recovered accounts' lamports. */
  lamports: bigint;
  signatures: Signature[];
  /** Signing requests sent to the wallet (1 when there was anything to recover, 2 if the first expired). */
  walletRequests: number;
  /** Fees of the close transactions (paid by the wallet). */
  walletFees: bigint;
  /** Accounts whose close transaction failed (for example closed meanwhile by a running operation). */
  failed: { accounts: Recoverable[]; error: string }[];
}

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
  /** Fee payer for every transaction (and buffer / verify-session rent). */
  payer: TransactionSigner;
  /** The streaming verifier program (MintConfig.verifier; D-035). */
  verifierProgram: Address;
  prover?: Prover;
  store?: Store;
  /** Transaction format: "legacy" (1,232 bytes, default) or 1 (v1; devnet, D-021). */
  txVersion?: TxVersion;
  /**
   * Largest transaction the cluster accepts. Default: detected once from the cluster's feature
   * gates (txsize.ts `detectMaxTxBytes`; v1 4,096 bytes today). Set it to skip the RPC read.
   */
  maxTxBytes?: number;
  /** Buffer bytes per chunk-write transaction. Default: the most that fits `maxTxBytes`, measured from a real serialization (D-040). */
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
  /** On-chain verification: transactions that carried proof bytes or verification steps, the
   *  largest CU of any of them, and whether the pqcb instruction rode in the last one. */
  verify?: { txCount: number; maxComputeUnits: number; folded: boolean; cranks: number; chunkBytes: number; programComputeUnits: number | null; qpf?: number };
  /** One-click operations only (D-048): wallet requests, budget, spend and refund. */
  oneClick?: OneClickReport;
  /** Transactions the owner signed (actions that are not one-click: Deposit). With one signing request per transaction (D-061), also the owner's approvals. */
  ownerTransactions?: number;
}

/**
 * WriteStep budget of the transaction that also carries the pqcb instruction. The rest of the
 * 1.4M CU limit (70,000 CU) is left for that instruction: since on-chain verification it measured
 * 10.7k-13.6k CU on SBPF v3 and 20-23k CU on the legacy v0 localnet including the withdraw token
 * transfer (D-035, bench/results.json `instructions*`). It was 1,250,000 when the instruction
 * still verified an Ed25519 attestation (40-46k CU, D-015). D-040.
 */
export const FINAL_STEP_BUDGET = 1_330_000;

export type Progress = (stage: Stage, pct: number, info?: { signature?: Signature; done?: number; total?: number }) => void;

const zeros8 = () => new Uint32Array(8);

/** Options of one proof upload (`verifyAndSubmit`). */
export interface VerifyOpts {
  onProgress?: Progress;
  landFailures?: boolean;
  /** Test hook: runs right before the transaction that carries the pqcb instruction. */
  beforeSubmit?: () => Promise<void>;
  /** Test hook: awaited after each verify-session upload transaction lands (`done` = landed so far; a page that closes mid-upload, D-050). */
  afterUpload?: (done: number) => Promise<void>;
  /** Checked between transactions; on abort the session is closed and the error rethrown. */
  signal?: AbortSignal;
}

export function createPqcbClient(cfg: PqcbClientConfig) {
  const { rpc, programId, core } = cfg;
  const prover = cfg.prover ?? inThreadProver(core);
  const store = cfg.store ?? memoryStore();
  const txVersion: TxVersion = cfg.txVersion ?? "legacy";
  const verifier = cfg.verifierProgram;
  const tx = new Sender(rpc, cfg.rpcSubscriptions, cfg.payer, programId, txVersion, verifier);

  // The cluster's transaction size, once: given, or detected from its feature gates (D-040).
  let sized: Promise<number> | null = null;
  function txSize(): Promise<number> {
    sized ??= (async () => {
      if (cfg.maxTxBytes !== undefined) {
        tx.setMaxTxBytes(cfg.maxTxBytes);
      } else {
        const d = await detectMaxTxBytes(rpc, txVersion);
        if (d.error) console.warn(`[pqcb] could not read transaction-size feature gates (${d.error}); using ${d.bytes} bytes`);
        tx.setMaxTxBytes(d.bytes);
      }
      return tx.maxTxBytes;
    })();
    return sized;
  }
  // Buffer bytes per chunk-write transaction: given, or the most that fits, measured.
  let chunkP: Promise<number> | null = null;
  function uploadChunk(): Promise<number> {
    chunkP ??= (async () => {
      if (cfg.chunkBytes !== undefined) return cfg.chunkBytes;
      await txSize();
      const probe = (await generateKeyPairSigner()).address;
      return tx.room([writeProofChunkIx(programId, cfg.payer, probe, 0, new Uint8Array(0))]);
    })();
    return chunkP;
  }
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

  /** All pqcb events (written by `programId`, successful transactions) touching `a`, oldest first. */
  async function eventsFor(a: Address): Promise<{ slot: bigint; signature: string; events: PqcbEvent[] }[]> {
    const sigs = await rpc.getSignaturesForAddress(a, { limit: 1000, commitment: "confirmed" }).send();
    const out: { slot: bigint; signature: string; events: PqcbEvent[] }[] = [];
    for (const s of [...sigs].reverse()) {
      if (s.err) continue;
      let c = txCache.get(s.signature);
      if (!c) {
        const t = await tx.getTx(s.signature);
        c = { slot: BigInt(t?.slot ?? 0), events: txEvents(t as never, programId) };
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

  type Ev<T extends PqcbEvent["type"]> = Extract<PqcbEvent, { type: T }>;
  const lastIndex = (evs: PqcbEvent[], f: (e: PqcbEvent) => boolean) => evs.reduce((k, e, i) => (f(e) ? i : k), -1);
  const isOpen = (from: Address, to: Address) => (e: PqcbEvent) => e.type === "ChannelOpened" && e.from === from && e.to === to;
  const isKey = (acct: Address) => (e: PqcbEvent) => e.type === "ViewingKeyRegistered" && e.account === acct;

  /**
   * Whether a channel (from → to) that the recipient can use is already on-chain: a ChannelOpened
   * written after the latest ConfigureAccount of both accounts. Only the owner of `from` can open
   * it (open_channel.rs), and every channel the current seed opens for the current recipient key
   * carries the same chain_0 (D-045), so the newest such payload is the one to read.
   */
  async function channelOnChain(from: Address, to: Address): Promise<{ next: number } | null> {
    const mine = (await eventsFor(from)).flatMap((x) => x.events);
    const open = lastIndex(mine, isOpen(from, to));
    if (open < 0 || open < lastIndex(mine, isKey(from))) return null;
    const theirs = (await eventsFor(to)).flatMap((x) => x.events);
    if (lastIndex(theirs, isOpen(from, to)) < lastIndex(theirs, isKey(to))) return null;
    // Next ratchet index: one past the highest index this sender used on that channel.
    let next = 0;
    for (const e of mine.slice(open)) {
      if (e.type !== "Transferred" || e.sender !== from || e.recipient !== to) continue;
      try {
        next = Math.max(next, core.sealedIndex(e.payload) + 1);
      } catch {
        /* other format: not on this channel */
      }
    }
    return { next };
  }

  /** chain_0 of the sender's own channel to `to`, re-derived from the seed (D-045). */
  async function outgoingRoot(h: AccountHandle, to: Address): Promise<Uint8Array> {
    const vkHash = (await getAccount(to)).viewingKeyHash;
    return core.pairSecret(h.seed, addrBytes(h.state.mintConfig), addrBytes(h.address), addrBytes(to), vkHash);
  }

  /**
   * Candidate chain_0 values of the channel (from → h), newest first: the cached root, then every
   * logged ChannelOpened(from → h) that opens with h's viewing key. A payload that is not for this
   * key or this pair fails AES-GCM and is skipped.
   */
  function incomingRoots(h: AccountHandle, from: Address, evs: PqcbEvent[]): () => string[] {
    let list: string[] | null = null;
    return () => {
      if (list) return list;
      list = h.state.in[from] ? [h.state.in[from]!] : [];
      const opens = evs.filter((e): e is Ev<"ChannelOpened"> => e.type === "ChannelOpened" && e.from === from && e.to === h.address).reverse();
      for (const e of opens) {
        try {
          const c = toHex(core.openChannel(h.seed, e.payload, addrBytes(h.state.mintConfig), addrBytes(from), addrBytes(h.address)));
          if (!list.includes(c)) list.push(c);
        } catch {
          /* not for this key / pair, or another format version */
        }
      }
      return list;
    };
  }

  /** Open a note with the first candidate root that decrypts it and opens cm. */
  function openWith(roots: string[], n: Ev<"Transferred">): { root: string; opening: { v: bigint; r: Uint32Array } } | null {
    for (const root of roots) {
      try {
        const o = decodeAmountAndRand(core.openNote(fromHex(root), n.payload, n.cm));
        if (eq(core.commitNote(o.v, o.r), n.cm)) return { root, opening: o };
      } catch {
        /* wrong root, tampered payload or another format version */
      }
    }
    return null;
  }

  /**
   * Verify a proof on-chain and run the pqcb instruction that consumes it (D-035).
   * 1 transaction creates the verify session (Init carries the first bytes), then one
   * WriteStep transaction per chunk; the planned order makes verification finish in the last
   * one, which also carries `mainIx` when it fits ("folded"). If the verifier rejects the proof
   * (session Rejected), `mainIx` is still sent so the pqcb program's rejection (ProofInvalid)
   * is visible; with `landFailures` a failing `mainIx` lands on-chain as a failed transaction.
   * `sectionsOf` lets a caller supply the section table (used for a tampered proof that no
   * longer decodes).
   */
  /**
   * Upload `proof` to a verify session, then send `mainIx`. `beforeSubmit` (tests) runs once every
   * other upload transaction has landed, right before the transaction that carries `mainIx`.
   */
  async function verifyAndSubmit(kind: ProofKind, proof: Uint8Array, pubs: Uint8Array, mainIx: (v: SessionArgs) => Instruction, opts: VerifyOpts & { sectionsOf?: Uint8Array } = {}) {
    return runVerify(await planVerify(kind, proof, pubs, mainIx, { sectionsOf: opts.sectionsOf }), opts);
  }

  /**
   * The upload plan of a proof: transactions, signatures and verify-session rent, computed before
   * anything is sent (one-click budgets use it, D-048). `sender` pays and is the session authority
   * (default: the client's payer).
   */
  async function planVerify(kind: ProofKind, proof: Uint8Array, pubs: Uint8Array, mainIx: (v: SessionArgs) => Instruction, opts: { sectionsOf?: Uint8Array; sender?: Sender; baseline?: boolean } = {}) {
    const s = opts.sender ?? tx;
    const k = BUFFER_KIND[kind];
    const sections: Sections = parseSections(core.proofSections(opts.sectionsOf ?? proof));
    const session = await generateKeyPairSigner();
    const auth = s.payer;
    // D-050: the session's rent goes to the sender's refund address (the payer, or the one-click wallet).
    const refund = s.refund;
    const v: SessionArgs = { session: session.address, authority: auth, verifier, refund };
    await txSize();
    const len = proof.length;
    const none = new Uint8Array(0);
    const space = sessionSpace(len);
    const lamports = await rpc.getMinimumBalanceForRentExemption(BigInt(space)).send();
    const hash = core.keccak(proof);
    // Init's transaction: [create, Init(chunk 0)], or with a tail chunk (D-071)
    // [create, InitTail(chunk 0), WriteStep(tail)], which runs units and so is "heavy".
    const initIxs = (grid: Grid, chunk0: Uint8Array, qpf: number) => {
      const ixs = [createAccountIx(auth, session, lamports, space, verifier), verifierInitIx(verifier, auth, session.address, verifierInitData({ refund, kind: k, grid, proofHash: hash, sections, qpf, pubs, chunk0 }))];
      if (grid.tail > 0) {
        const [a, b] = grid.bounds(grid.tailIndex());
        ixs.push(writeStepIx(verifier, auth, session.address, a, proof.subarray(a, b), INIT_TAIL_BUDGET));
      }
      return ixs;
    };
    // Sizes from real serializations with no chunk bytes: body chunk, Init chunk 0, and the last
    // chunk next to mainIx (Sender.room; any transaction size, D-040). The qpf byte does not change them.
    const room = (ixs: Instruction[], heavy: boolean, grow?: number) => s.room(ixs, { heavy, grow });
    const cs = await room([writeStepIx(verifier, auth, session.address, 0, none, STEP_BUDGET)], true);
    const first = Math.max(0, Math.min(len - 1, await room(initIxs(new Grid(0, cs, len, SHORT_LAST), none, QPF), false)));
    // D-071: the tail chunk holds exactly the proof's tail section; chunk 0 shrinks to make room
    // for it (and its WriteStep) in Init's transaction. Not offered when not even an empty chunk 0
    // fits, or when no body chunk would be left.
    const tailLen = tailSectionLen(sections, len);
    const firstTail = tailLen > 0 && tailLen < len ? Math.min(len - tailLen - 1, await room(initIxs(new Grid(0, cs, len, SHORT_LAST, tailLen), none, QPF), true, 1)) : -1;
    const capLast = await room([writeStepIx(verifier, auth, session.address, 0, none, FINAL_STEP_BUDGET), mainIx(v)], true, 0);
    // Plans, fewest transactions first (D-040). Unfolded: chunks + cranks, then mainIx alone.
    // Folded: the short chunk (shrunk to fit next to mainIx) goes last and verification must
    // finish in it, with no crank. A folded plan is tried with the fewest body chunks that leave
    // room for mainIx and with one more (shorter chunks give the planner more freedom over what
    // lands last). Ties go to the folded plan: verification and the state change land together.
    // `tail` > 0: the InitTail grid (D-071), whose tail chunk rides in Init's transaction.
    type Planner = (kind: number, s: Sections, base: Grid, budget: number, budgetLast: number, capLast: number | null, qpf: number) => Plan | null;
    const planWith = (planner: Planner, qpf: number, first: number, tail = 0) => {
      const unfolded = planner(k, sections, new Grid(first, cs, len, SHORT_LAST, tail), STEP_BUDGET, STEP_BUDGET, null, qpf);
      let p: Plan | null = unfolded;
      let folded = false;
      const bodyOf = (pl: Plan) => pl.grid.nChunks() - pl.grid.k0() - (pl.grid.tail > 0 ? 1 : 0);
      let best = unfolded ? bodyOf(unfolded) + unfolded.cranks + 1 : Infinity;
      if (capLast > 0) {
        const body = len - first - tail;
        const n0 = Math.max(1, Math.ceil((body - capLast) / cs) + 1);
        for (const n of [n0, n0 + 1]) {
          if (n > best) break;
          const csF = n > 1 ? Math.ceil((body - capLast) / (n - 1)) : cs;
          const g = new Grid(first, csF, len, SHORT_LAST, tail);
          if (csF > cs || !g.valid() || g.bodyChunks() !== n) continue;
          const pf = planner(k, sections, g, STEP_BUDGET, FINAL_STEP_BUDGET, capLast, qpf);
          if (pf && pf.cranks === 0 && n <= best) {
            p = pf;
            folded = true;
            best = n;
            break;
          }
        }
      }
      if (!p) return null;
      // Transactions: Init (with the tail chunk, if any), one per planned chunk (the last carries
      // mainIx when folded), then the planned cranks and mainIx alone when not folded.
      return { p, folded, qpf, txCount: 1 + p.order.length + (folded ? 0 : p.cranks + 1) };
    };
    // Today's plan (heuristic order, QPF) is the baseline. The exhaustive order search, the
    // other queries-per-fold values (D-064) and the InitTail grid (D-071) replace it only with
    // strictly fewer transactions.
    let chosen = planWith(plan, QPF, first);
    for (const q of opts.baseline ? [] : QPF_CHOICES) {
      const c = planWith(planExhaustive, q, first);
      if (c && (!chosen || c.txCount < chosen.txCount)) chosen = c;
    }
    if (!opts.baseline && firstTail >= 0) {
      for (const q of QPF_CHOICES) {
        const c = planWith(planExhaustive, q, firstTail, tailLen);
        if (c && (!chosen || c.txCount < chosen.txCount)) chosen = c;
      }
    }
    if (!chosen) throw new Error("pqcb: no upload plan for this proof");
    const { p, folded, qpf, txCount } = chosen;
    const grid = p.grid;
    const trig = triggers(k, sections, p, STEP_BUDGET, folded ? FINAL_STEP_BUDGET : STEP_BUDGET, qpf);
    const initIxsFor = (g: Grid, chunk0: Uint8Array) => initIxs(g, chunk0, qpf);
    // Init also carries the new session's signature.
    // `closed`: set once a Close or Consume of this session landed (its rent then went to `refund`).
    return { s, k, session, auth, refund, v, len, none, lamports, hash, initIxs: initIxsFor, p, folded, qpf, grid, trig, mainIx, proof, txCount, signatures: txCount + 1, closed: false };
  }

  type VerifyPlan = Awaited<ReturnType<typeof planVerify>>;

  async function runVerify(pl: VerifyPlan, opts: VerifyOpts = {}) {
    const { s, session, auth, v, len, none, p, folded, grid, trig, mainIx, proof, initIxs } = pl;
    const onProgress = opts.onProgress;

    onProgress?.("upload", 0);
    const t0 = performance.now();
    const sigs: Signature[] = [];
    let txBytes = 0;
    let maxCu = 0;
    let rejected = false;
    const total = p.order.length + 1;
    const record = (r: { signature: Signature; bytes: number; computeUnits: number; logs: string[] }) => {
      sigs.push(r.signature);
      txBytes += r.bytes;
      maxCu = Math.max(maxCu, r.computeUnits);
      if (r.logs.some((l) => / status=3 /.test(l))) rejected = true;
      onProgress?.("upload", sigs.length / total, { signature: r.signature, done: sigs.length, total });
    };
    const [a0, b0] = grid.bounds(0);
    // Every later transaction reads session state written by earlier ones. Its simulation must
    // run on an RPC node that has seen them: `floor` is the highest slot landed so far, passed as
    // minContextSlot (load-balanced devnet RPCs lag by a few slots between nodes, D-037).
    let floor: bigint | undefined;
    const advance = async (signatures: Signature[]) => {
      const slot = await s.lastSlotOf(signatures);
      if (slot !== undefined && (floor === undefined || slot > floor)) floor = slot;
    };
    // With a tail chunk, Init's transaction also runs units (D-071), so it gets the heap frame.
    const init = await s.send(initIxs(grid, grid.first > 0 ? proof.subarray(a0, b0) : none), { heavy: grid.tail > 0 });
    record(init);
    await opts.afterUpload?.(sigs.length);
    await advance([init.signature]);
    const step = (i: number, budget: number, extra: Instruction[] = [], o: { readCu?: boolean; landFailures?: boolean } = {}) => {
      const [a, b] = grid.bounds(i);
      return s.sendAfter([writeStepIx(verifier, auth, session.address, a, proof.subarray(a, b), budget), ...extra], floor, { heavy: true, ...o });
    };
    const last = p.order.length - 1;
    const concurrency = cfg.concurrency ?? 8;
    let main: Awaited<ReturnType<typeof tx.send>> | null = null;
    const cleanup = async () => {
      try {
        record(await s.send([closeSessionIx(verifier, auth, session.address, pl.refund)]));
        pl.closed = true;
      } catch {
        /* already consumed or closed */
      }
    };
    try {
      // Runs of chunks that start no unit go out in parallel; chunks that do go one at a time.
      let i = 0;
      while (i <= last && !rejected) {
        opts.signal?.throwIfAborted();
        if (trig[i] || i === last) {
          if (i === last && folded) {
            await opts.beforeSubmit?.();
            onProgress?.("submit", 0);
            main = await step(p.order[i]!, FINAL_STEP_BUDGET, [mainIx(v)], { readCu: true, landFailures: opts.landFailures });
            record(main);
          } else {
            const r = await step(p.order[i]!, STEP_BUDGET);
            record(r);
            await opts.afterUpload?.(sigs.length);
            await advance([r.signature]);
          }
          i++;
          continue;
        }
        let j = i;
        while (j < last && !trig[j]) j++;
        const run = p.order.slice(i, j);
        let next = 0;
        const runSigs: Signature[] = [];
        const worker = async () => {
          while (next < run.length) {
            opts.signal?.throwIfAborted();
            const c = run[next++]!;
            const r = await step(c, STEP_BUDGET);
            record(r);
            runSigs.push(r.signature);
            await opts.afterUpload?.(sigs.length);
          }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, run.length) }, worker));
        await advance(runSigs);
        i = j;
      }
      // Not folded: crank until Verified (or Rejected), then the pqcb instruction alone.
      for (let c = 0; !main && !rejected && c < 8; c++) {
        const st = (await fetchData(session.address))?.[SESSION.O_STATUS];
        if (st !== SESSION.OPEN) break;
        const r = await s.sendAfter([writeStepIx(verifier, auth, session.address, 0, none, STEP_BUDGET)], floor, { heavy: true });
        record(r);
        await advance([r.signature]);
      }
      if (!main) {
        opts.signal?.throwIfAborted();
        await opts.beforeSubmit?.();
        onProgress?.("submit", 0);
        main = await s.sendAfter([mainIx(v)], floor, { readCu: true, landFailures: opts.landFailures });
        record(main);
      }
    } catch (e) {
      if (e instanceof PqcbTxError && e.signature) sigs.push(e.signature);
      await cleanup();
      throw e;
    }
    // A pqcb instruction that landed consumed the session (verifier/mod.rs consume_session).
    pl.closed = true;
    const uploadMs = performance.now() - t0;
    // CU of the pqcb instruction alone (incl. its Consume CPI), from the runtime's log line.
    const programCu = (logs: string[]) => {
      const m = logs.map((l) => new RegExp(`^Program ${programId} consumed (\\d+) of`).exec(l)).find(Boolean);
      return m ? Number(m[1]) : null;
    };
    onProgress?.("done", 1, { signature: main.signature });
    return {
      signatures: sigs,
      signature: main.signature,
      proofBytes: len,
      txCount: sigs.length,
      computeUnits: main.computeUnits,
      uploadMs,
      txBytes,
      verify: { txCount: sigs.length - (folded ? 0 : 1), maxComputeUnits: maxCu, folded, cranks: p.cranks, chunkBytes: grid.cs, programComputeUnits: programCu(main.logs), qpf: pl.qpf },
    };
  }

  async function findRecoverable(wallet: Address): Promise<{ accounts: Recoverable[]; lamports: bigint }> {
    type Gpa = readonly { pubkey: Address; account: { lamports: bigint | number; data: unknown } }[];
    const query = async (program: Address, magic: Uint8Array, refundOffset: number, sliceLen: number) =>
      (await rpc
        .getProgramAccounts(program, {
          encoding: "base64",
          commitment: "confirmed",
          dataSlice: { offset: 0, length: sliceLen },
          filters: [{ memcmp: { offset: 0n, bytes: toB64(magic), encoding: "base64" } }, { memcmp: { offset: BigInt(refundOffset), bytes: wallet, encoding: "base58" } }],
        } as never)
        .send()) as unknown as Gpa;
    const head = (d: unknown) => fromB64((d as [string, string])[0]);
    const enc = new TextEncoder();
    const sessions = (await query(verifier, enc.encode(SESSION.MAGIC), SESSION.O_REFUND, SESSION.O_STATUS + 1)).map(
      (x): Recoverable => ({ kind: "verify-session", address: x.pubkey, program: verifier, lamports: BigInt(x.account.lamports), state: head(x.account.data)[SESSION.O_STATUS] ?? 0 }),
    );
    // Buffer kind is at offset 40 (disc 8 | payer 32 | kind 1).
    const buffers = (await query(programId, enc.encode(BUF_DISC), BUF_REFUND_OFFSET, 41)).map(
      (x): Recoverable => ({ kind: "proof-buffer", address: x.pubkey, program: programId, lamports: BigInt(x.account.lamports), state: head(x.account.data)[40] ?? 0 }),
    );
    const accounts = [...sessions, ...buffers];
    return { accounts, lamports: accounts.reduce((t, x) => t + x.lamports, 0n) };
  }

  async function recoverAbandoned(a: { wallet: OneClickWallet; exclude?: readonly Address[] }): Promise<RecoverResult> {
    const wallet = a.wallet;
    const found = (await findRecoverable(wallet.address)).accounts.filter((x) => !a.exclude?.includes(x.address));
    const out: RecoverResult = { recovered: [], lamports: 0n, signatures: [], walletRequests: 0, walletFees: 0n, failed: [] };
    if (found.length === 0) return out;
    const w = walletSignerOf(wallet.address);
    const ixOf = (x: Recoverable) => (x.kind === "verify-session" ? closeSessionIx(verifier, w, x.address, wallet.address) : closeProofBufferIx(programId, w, x.address, wallet.address));
    const latest = async () => (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value as { blockhash: string; lastValidBlockHeight: bigint };
    // Wallet transactions are legacy (D-048): pack closes greedily into 1,232-byte transactions.
    const pack = (list: Recoverable[], bh: { blockhash: string; lastValidBlockHeight: bigint }) => {
      const groups: Recoverable[][] = [];
      let cur: Recoverable[] = [];
      for (const x of list) {
        const trial = [...cur, x];
        if (cur.length > 0 && walletTransaction(wallet.address, trial.map(ixOf), bh).wire.length > LEGACY_TX_BYTES) {
          groups.push(cur);
          cur = [x];
        } else cur = trial;
      }
      groups.push(cur);
      return groups;
    };
    const ask = async (wires: Uint8Array[]) => {
      out.walletRequests++;
      const signed = await wallet.signTransactions(wires);
      for (const x of signed) if (!hasSignatureOf(x, wallet.address)) throw new Error("pqcb: the wallet returned a transaction without its signature");
      return signed;
    };
    const describeErr = (e: unknown, logs: string[]) => describeTxError(e, programId, logs, verifier);
    const wires = (gs: Recoverable[][], bh: { blockhash: string; lastValidBlockHeight: bigint }) => gs.map((g) => walletTransaction(wallet.address, g.map(ixOf), bh).wire);
    let bh = await latest();
    let groups = pack(found, bh);
    let signed = await ask(wires(groups, bh));
    for (let i = 0; i < groups.length; i++) {
      try {
        let sig: Signature;
        try {
          sig = await sendWireAndConfirm(rpc, signed[i]!, { describeError: describeErr });
        } catch (e) {
          if (!(e instanceof BlockhashExpiredError) || out.walletRequests > 1) throw e;
          // The approval outlived the blockhash, so transactions i.. never landed (they share it):
          // ask once more for the rest with a fresh blockhash.
          bh = await latest();
          const rest = pack(groups.slice(i).flat(), bh);
          groups = [...groups.slice(0, i), ...rest];
          signed = [...signed.slice(0, i), ...(await ask(wires(rest, bh)))];
          sig = await sendWireAndConfirm(rpc, signed[i]!, { describeError: describeErr });
        }
        out.signatures.push(sig);
        out.recovered.push(...groups[i]!);
        out.walletFees += BigInt((await tx.getTx(sig))?.meta?.fee ?? 0);
      } catch (e) {
        out.failed.push({ accounts: groups[i]!, error: e instanceof Error ? e.message : String(e) });
      }
    }
    out.lamports = out.recovered.reduce((t, x) => t + x.lamports, 0n);
    return out;
  }

  /** Where a transfer to `to` gets its channel root: cached, already on-chain, or a new OpenChannel (payload). */
  async function channelPlan(h: AccountHandle, to: Address): Promise<{ chain0: string; next: number; payload: Uint8Array | null }> {
    const cached = h.state.out[to];
    if (cached) return { chain0: cached.chain0, next: cached.next, payload: null };
    const chain0 = await outgoingRoot(h, to);
    const existing = await channelOnChain(h.address, to);
    if (existing) return { chain0: toHex(chain0), next: existing.next, payload: null };
    const pk = await client.recipientViewKey(to);
    return { chain0: toHex(chain0), next: 0, payload: core.sealChannel(pk, chain0, addrBytes(h.state.mintConfig), addrBytes(h.address), addrBytes(to)) };
  }

  /** channelPlan, caching a channel that is already usable on-chain (no payload) in the wallet. */
  async function planChannel(h: AccountHandle, to: Address) {
    const ch = await channelPlan(h, to);
    if (!ch.payload && !h.state.out[to]) {
      h.state.out[to] = { chain0: ch.chain0, next: ch.next };
      await saveAccount(store, h);
    }
    return ch;
  }

  /**
   * One-click (D-048): a fresh session key pays for every upload and verification transaction of
   * one proof; the wallet signs once: the funding transfer of the exact budget. When `channel` is
   * set (first transfer to a recipient, D-081) the session key also uploads the sealed chain_0 to
   * `channel.buffer`, which `mainIx` consumes: the transfer logs ChannelOpened and closes the
   * buffer to the wallet. No owner signature, so any wallet can fund it. Every account the session key creates records the wallet as its refund address (D-050):
   * its rent goes straight back to the wallet when it is consumed or closed, and the wallet can
   * close it itself if the session key is lost (`recoverAbandoned`). At the end, success or
   * failure, the session key closes what it opened and sweeps its leftover to the wallet.
   */
  async function oneClickRun(
    o: OneClickOptions,
    kind: ProofKind,
    proof: Uint8Array,
    pubs: Uint8Array,
    mainIx: (v: SessionArgs) => Instruction,
    channel: { payload: Uint8Array; buffer: Awaited<ReturnType<typeof generateKeyPairSigner>> } | null,
    vopts: VerifyOpts,
  ) {
    const wallet = o.wallet;
    o.signal?.throwIfAborted();
    await txSize();
    // Fresh Ed25519 key, WebCrypto CSPRNG, non-extractable, memory only (@solana/kit generateKeyPairSigner).
    const session = await generateKeyPairSigner();
    const s = new Sender(rpc, cfg.rpcSubscriptions, session, programId, txVersion, verifier, wallet.address);
    s.setMaxTxBytes(tx.maxTxBytes);
    const vp = await planVerify(kind, proof, pubs, mainIx, { sender: s });
    let ch: { chunk: number; buffer: Awaited<ReturnType<typeof generateKeyPairSigner>>; rent: bigint; signatures: number } | null = null;
    if (channel) {
      const chunk = await uploadChunk();
      const buffer = channel.buffer;
      const rent = BigInt(await rpc.getMinimumBalanceForRentExemption(BigInt(bufferSpace(channel.payload.length))).send());
      // create + init + the first chunk (session key + new buffer sign; on v1 the whole 1,169-byte
      // payload fits, D-062), then one write per remaining chunk (Sender.upload).
      const txs = Sender.uploadTxCount(channel.payload.length, await s.uploadHead(BUFFER_KIND.channel, channel.payload.length, buffer), chunk);
      ch = { chunk, buffer, rent, signatures: txs };
    }
    const rentFloor = BigInt(await rpc.getMinimumBalanceForRentExemption(0n).send());
    const sessionRent = BigInt(vp.lamports);
    const w = walletSignerOf(wallet.address);
    const latest = async () => (await rpc.getLatestBlockhash({ commitment: "confirmed" }).send()).value as { blockhash: string; lastValidBlockHeight: bigint };
    let bh = await latest();
    const fundTx = (lamports: bigint) => walletTransaction(wallet.address, [transferSolIx(w, session.address, lamports)], bh);
    const lamportsPerSignature = await feeForMessage(rpc, fundTx(0n).messageBytes); // one signature: the wallet's
    // D-050: the transfer closes the channel buffer to the wallet (its refund address), not back to
    // the session key, so the session key pays both rents: the sum. Both come back to the wallet
    // when the accounts are consumed or closed.
    const peakRent = (ch ? ch.rent : 0n) + sessionRent;
    const budget = oneClickBudget({ lamportsPerSignature, plannedSignatures: vp.signatures + (ch?.signatures ?? 0), cleanupSignatures: 1 + (ch ? 1 : 0), peakRent, rentFloor });
    o.onSession?.({ sessionKey: session.address, budget });
    let walletRequests = 0;
    let walletTransactions = 0;
    const ask = async (wires: Uint8Array[]) => {
      walletRequests++;
      walletTransactions += wires.length;
      const out = await wallet.signTransactions(wires);
      for (const x of out) if (!hasSignatureOf(x, wallet.address)) throw new Error("pqcb: the wallet returned a transaction without its signature");
      return [...out];
    };
    const describeErr = (e: unknown, logs: string[]) => describeTxError(e, programId, logs, verifier);
    const walletFee = async (sig: Signature) => BigInt((await tx.getTx(sig))?.meta?.fee ?? 0);
    const sessionBalance = (slot?: bigint) => balanceAt(rpc, session.address, slot);

    // 1. One wallet request: the funding.
    const first = () => [fundTx(budget.total).wire];
    let [fundSigned] = await ask(first());
    let fundingSignature: Signature;
    try {
      fundingSignature = await sendWireAndConfirm(rpc, fundSigned!, { describeError: describeErr });
    } catch (e) {
      if (!(e instanceof BlockhashExpiredError)) throw e;
      // Nothing was spent (the funding never landed): ask again with a fresh blockhash. Counted.
      bh = await latest();
      [fundSigned] = await ask(first());
      fundingSignature = await sendWireAndConfirm(rpc, fundSigned!, { describeError: describeErr });
    }
    let walletFees = await walletFee(fundingSignature);
    const funded = await sessionBalance(await slotOf(rpc, fundingSignature));

    let res: Awaited<ReturnType<typeof runVerify>> | null = null;
    let chOut = { signatures: [] as Signature[], txBytes: 0, payloadBytes: 0 };
    let sessionTxs = 0;
    let failure: unknown = null;
    // Rent sent straight to the wallet by a landed Consume / Close / Transfer (D-050).
    let channelRentReturned = false;
    try {
      if (funded < budget.total) throw new Error(`pqcb: the session key received ${funded} lamports, less than the budget ${budget.total}`);
      if (ch && channel) {
        o.signal?.throwIfAborted();
        const up = await s.upload(BUFFER_KIND.channel, channel.payload, ch.chunk, cfg.concurrency, undefined, ch.buffer);
        sessionTxs += up.signatures.length;
        chOut = { signatures: up.signatures, txBytes: up.txBytes, payloadBytes: channel.payload.length };
      }
      res = await runVerify(vp, { ...vopts, signal: o.signal });
      sessionTxs += res.signatures.length;
      // The landed transfer closed the channel buffer to the wallet (D-081).
      if (ch) channelRentReturned = true;
    } catch (e) {
      failure = e;
      if (e instanceof UploadError && e.closed) channelRentReturned = true;
    }
    // 2. Clean up (failure path only: on success the program closed both accounts) and sweep.
    // Both closes send the rent to the wallet, the recorded refund address (D-050).
    if (failure && ch) {
      const left = await fetchData(ch.buffer.address).catch(() => null);
      if (left && (await s.tryClose(ch.buffer.address))) {
        sessionTxs++;
        channelRentReturned = true;
      }
    }
    if (failure && (await fetchData(vp.session.address).catch(() => null))) {
      try {
        await s.send([closeSessionIx(verifier, session, vp.session.address, wallet.address)]);
        sessionTxs++;
        vp.closed = true;
      } catch {
        /* not closable (already consumed) */
      }
    }
    const rentReturned = (vp.closed ? sessionRent : 0n) + (ch && channelRentReturned ? ch.rent : 0n);
    let swept: { refunded: bigint; signature: Signature | null } = { refunded: 0n, signature: null };
    try {
      swept = await sweep(rpc, session, wallet.address, res ? await s.lastSlotOf([res.signature]) : undefined);
      if (swept.signature) sessionTxs++;
    } catch (e) {
      failure ??= e;
    }
    const report: OneClickReport = {
      sessionKey: session.address,
      walletRequests,
      walletTransactions,
      budget,
      funded,
      refunded: swept.refunded,
      rentReturned,
      spent: funded - swept.refunded - rentReturned,
      sessionTransactions: sessionTxs,
      walletFees,
      fundingSignature,
      sweepSignature: swept.signature,
      finalSessionLamports: await sessionBalance(swept.signature ? await slotOf(rpc, swept.signature) : undefined).catch(() => -1n),
    };
    if (failure || !res) throw new OneClickError(failure ?? new Error("pqcb: one-click operation did not finish"), report);
    return { res, report, channel: chOut };
  }

  /**
   * The account's new decryptable_state for the opening (b, r) (D-079) and the ctx that binds it,
   * the payload and the bound account (D-078). sealBalance refuses an opening that does not
   * commit, so a wrong state is caught before anything is sent.
   */
  function sealedCtx(h: AccountHandle, b: bigint, r: Uint32Array, kind: number, bound: Address, epoch: number, underlyingMint: Address, payload: Uint8Array, channel: Uint8Array = new Uint8Array()) {
    const state = core.sealBalance(h.seed, addrBytes(h.address), core.commitBalance(b, r), b, r);
    const ctx = core.ctxDigest(addrBytes(programId), addrBytes(underlyingMint), kind, addrBytes(bound), epoch, core.ctxAux(state, payload, channel));
    return { state, ctx };
  }

  /** Opening of the on-chain C from the account's decryptable_state (throws if tampered, foreign or stale; D-079). */
  function openOnChain(seed: Uint8Array, account: Address, acct: ConfidentialAccount): { b: bigint; r: Uint32Array } {
    const { v, r } = decodeAmountAndRand(core.openBalance(seed, addrBytes(account), acct.c, acct.decryptableState));
    return { b: v, r };
  }

  /** One-click transfer (D-048). A first transfer to `to` opens the channel itself (D-081). */
  async function transferOneClick(a: { from: Address | AccountHandle; to: Address; amount: bigint; onProgress?: Progress; oneClick: OneClickOptions; beforeSubmit?: () => Promise<void> }) {
    const h = await handle(a.from);
    a.onProgress?.("prepare", 0);
    const acct = await getAccount(h.address);
    if (!eq(core.commitBalance(h.balance, h.r), acct.c)) throw new Error("pqcb: local balance opening does not match on-chain C (stale wallet state)");
    const ch = await planChannel(h, a.to);
    a.onProgress?.("prove", 0);
    const prep = await client.prepareTransfer({ from: h, to: a.to, amount: a.amount, channel: { chain0: ch.chain0, next: ch.next }, ...(ch.payload ? { channelPayload: ch.payload } : {}) });
    const buffer = ch.payload ? await generateKeyPairSigner() : null;
    const chan = buffer ? { channelBuffer: buffer.address, channelRefund: a.oneClick.wallet.address } : {};
    const r = await oneClickRun(
      a.oneClick,
      "transfer",
      prep.out.proof,
      prep.out.pubs,
      (v) => transferIx(programId, { ...prep.args, ...v, ...chan }),
      ch.payload && buffer ? { payload: ch.payload, buffer } : null,
      { onProgress: a.onProgress, beforeSubmit: a.beforeSubmit },
    );
    if (ch.payload) h.state.out[a.to] = { chain0: ch.chain0, next: 0 };
    await client.commitTransfer(h, a.to, prep);
    const c = r.channel;
    return { ...r.res, signatures: [...c.signatures, ...r.res.signatures], txCount: r.res.txCount + c.signatures.length, txBytes: r.res.txBytes + c.txBytes, channelTxCount: c.signatures.length, channelTxBytes: c.txBytes, channelPayloadBytes: c.payloadBytes, proveMs: prep.proveMs, cm: prep.args.cm, oneClick: r.report };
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
      // vk hash per kind = keccak("pqcb/vk/v2/{kind}/{label}"); the label covers the kind's own proof
      // parameters, salt size, random codewords, challenge degree and AIR revision (D-068).
      const vk = concat(...(["transfer", "apply", "withdraw"] as const).map((k) => core.vkHash(k)));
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
            verifier,
            vkHash: vk,
            requiresApproval: a.requiresApproval ?? false,
          }),
        ],
        { readCu: true },
      );
      return { mintConfig, vault, vaultAuthority, signature: r.signature, computeUnits: r.computeUnits };
    },

    /**
     * Configure a confidential account: new seed → spend key (K = H(sk) on-chain), X-Wing
     * viewing key (logged), and the auditor channel for the current epoch (A = H(k_a)).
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
      // Both buffers first (each upload's first transaction also carries its first chunk, D-062),
      // then ConfigureAccount and OpenAuditorChannel in one owner-signed transaction (D-063): the
      // auditor payload depends only on the account address and the epoch, and OpenAuditorChannel
      // reads the account that ConfigureAccount creates earlier in the same transaction.
      const keys = await tx.upload(BUFFER_KIND.keys, core.viewPublicKey(seed), await uploadChunk(), cfg.concurrency);
      sigs.push(...keys.signatures);
      const ka = core.auditorKey(seed, addrBytes(mintConfig), m.auditorEpoch);
      const payload = core.sealAuditorChannel(auditorPk, ka, concat(addrBytes(account), u32(m.auditorEpoch)));
      const ch = await tx.upload(BUFFER_KIND.channel, payload, await uploadChunk(), cfg.concurrency);
      sigs.push(...ch.signatures);
      const cfgIx = configureAccountIx(programId, cfg.payer, a.owner, mintConfig, account, keys.buffer, core.spendKeyCommitment(sk));
      const audIx = openAuditorChannelIx(programId, a.owner, mintConfig, account, ch.buffer, cfg.payer.address, core.auditorKeyCommitment(ka), m.auditorEpoch);
      const floor = [keys.lastSlot, ch.lastSlot].reduce<bigint | undefined>((x, y) => (y === undefined ? x : x === undefined || y > x ? y : x), undefined);
      // One transaction when both fit (v1: about 0.6 KB); legacy keeps two if they do not.
      const together = (await tx.measure([cfgIx, audIx])) <= tx.maxTxBytes;
      let computeUnits: number;
      let last: Signature;
      if (together) {
        const r = await tx.sendAfter([cfgIx, audIx], floor, { readCu: true });
        sigs.push(r.signature);
        computeUnits = r.computeUnits;
        last = r.signature;
      } else {
        const cfgTx = await tx.sendAfter([cfgIx], keys.lastSlot, { readCu: true });
        sigs.push(cfgTx.signature);
        const audTx = await tx.sendAfter([audIx], ch.lastSlot, { readCu: true });
        sigs.push(audTx.signature);
        computeUnits = cfgTx.computeUnits + audTx.computeUnits;
        last = audTx.signature;
      }
      const ownerTransactions = together ? 1 : 2;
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
      a.onProgress?.("done", 1, { signature: last });
      return { account: h, signatures: sigs, signature: last, txCount: sigs.length, computeUnits, ownerTransactions };
    },

    /** Public deposit: tokens move into the vault and wait in `pendingDeposits` until Apply. */
    async deposit(a: { account: Address | AccountHandle; owner: TransactionSigner; amount: bigint; source?: Address }) {
      const h = await handle(a.account);
      const m = await getMint(h.state.mintConfig);
      const source = a.source ?? (await associatedTokenAddress(a.owner.address, h.state.underlyingMint));
      const r = await tx.send([depositIx(programId, a.owner, h.state.mintConfig, h.address, source, h.state.underlyingMint, m.vault, a.amount)], { readCu: true });
      return { signatures: [r.signature], signature: r.signature, txCount: 1, computeUnits: r.computeUnits, proofBytes: 0, proveMs: 0, uploadMs: 0, txBytes: r.bytes, ownerTransactions: 1 } satisfies WriteResult;
    },

    /**
     * Pending notes stored in the account (oldest first), with openings. Each stored commitment is
     * matched to its Transferred event by pending index and cm (D-042); a note whose payload
     * cannot be decrypted comes back with `opening: null` and is applied as skipped. Channel
     * roots come from the logged ChannelOpened payloads (cached in the wallet).
     */
    async pendingNotes(account: Address | AccountHandle) {
      const h = await handle(account);
      const acct = await getAccount(h.address);
      const evs = (await eventsFor(h.address)).flatMap((x) => x.events);
      const notes = acct.pending.map((cm, i) => {
        const index = acct.appliedCount + BigInt(i);
        const e = evs.find((x): x is Extract<PqcbEvent, { type: "Transferred" }> => x.type === "Transferred" && x.recipient === h.address && x.pendingIndex === index && eq(x.cm, cm));
        // A missing event would make the note look unopenable and burn it when skipped: stop instead.
        if (!e) throw new Error(`pqcb: no Transferred event found for pending note ${index}`);
        return e;
      });
      const opened = [];
      const roots = new Map<Address, () => string[]>();
      for (const n of notes) {
        if (!roots.has(n.sender)) roots.set(n.sender, incomingRoots(h, n.sender, evs));
        const got = openWith(roots.get(n.sender)!(), n);
        if (got) h.state.in[n.sender] = got.root;
        opened.push({ ...n, opening: got?.opening ?? null });
      }
      await saveAccount(store, h);
      return { notes: opened, pendingDeposits: acct.pendingDeposits, account: acct };
    },

    /**
     * Fold the oldest pending notes (all of them, or at most `max`) and the pending deposits into
     * the balance commitment. The proof covers the snapshot read here: notes and deposits that
     * arrive during the upload stay pending for the next Apply (D-042). `beforeSubmit` is a test
     * hook (see verifyAndSubmit).
     */
    async applyPending(a: { account: Address | AccountHandle; max?: number; onProgress?: Progress; beforeSubmit?: () => Promise<void>; oneClick?: OneClickOptions }): Promise<WriteResult & { credited: bigint; skipped: number; applied: number }> {
      const h = await handle(a.account);
      a.onProgress?.("prepare", 0);
      const pending = await client.pendingNotes(h);
      const { pendingDeposits, account } = pending;
      const max = Math.min(MAX_PENDING, a.max ?? MAX_PENDING);
      if (!Number.isInteger(max) || max < 0) throw new Error("pqcb: max must be an integer from 0 to 8");
      const notes = pending.notes.slice(0, max);
      if (!eq(core.commitBalance(h.balance, h.r), account.c)) throw new Error("pqcb: local balance opening does not match on-chain C (stale wallet state)");
      const m = await getMint(h.state.mintConfig);
      const rNew = core.randomElems();
      const cms = concat(...notes.map((n) => n.cm));
      const vs = BigUint64Array.from(notes.map((n) => n.opening?.v ?? 0n));
      const rs = new Uint32Array(8 * notes.length);
      notes.forEach((n, i) => n.opening && rs.set(n.opening.r, 8 * i));
      const known = Uint8Array.from(notes.map((n) => (n.opening ? 1 : 0)));
      const credited = notes.reduce((s, n) => s + (n.opening?.v ?? 0n), 0n) + pendingDeposits;
      // The new decryptable_state is sealed first and bound through ctx (D-078, D-079).
      const { state: decryptableState, ctx } = sealedCtx(h, h.balance + credited, rNew, BUFFER_KIND.apply, h.address, 0, m.underlyingMint, new Uint8Array());
      a.onProgress?.("prove", 0);
      const t0 = performance.now();
      const out = await prover.apply({ sk: core.spendKey(h.seed), b: h.balance, r: h.r, rNew, cms, vs, rs, known, deposit: pendingDeposits, ctx });
      const proveMs = performance.now() - t0;
      const cNew = out.pubs.slice(32, 64);
      if (!eq(cNew, core.commitBalance(h.balance + credited, rNew))) throw new Error("pqcb: apply proof does not commit to the sealed opening");
      const mainIx = (v: SessionArgs) => applyPendingBalanceIx(programId, h.state.mintConfig, h.address, v, account.c, cNew, notes.length, pendingDeposits, decryptableState);
      const vopts = { onProgress: a.onProgress, beforeSubmit: a.beforeSubmit };
      const res = a.oneClick ? await oneClickRun(a.oneClick, "apply", out.proof, out.pubs, mainIx, null, vopts).then((r) => ({ ...r.res, oneClick: r.report })) : await verifyAndSubmit("apply", out.proof, out.pubs, mainIx, vopts);
      h.setOpening(h.balance + credited, rNew);
      await saveAccount(store, h);
      return { ...res, proveMs, credited, skipped: notes.filter((n) => !n.opening).length, applied: notes.length };
    },

    /** Look up and check a recipient's viewing key (logged at ConfigureAccount). */
    async recipientViewKey(to: Address): Promise<Uint8Array> {
      const acct = await getAccount(to);
      const ev = (await eventsFor(to)).flatMap((x) => x.events).find((e) => e.type === "ViewingKeyRegistered" && e.account === to) as Extract<PqcbEvent, { type: "ViewingKeyRegistered" }> | undefined;
      if (!ev) throw new Error(`pqcb: no viewing key registered for ${to}`);
      if (!eq(core.keccak(ev.viewKey), acct.viewingKeyHash)) throw new Error("pqcb: logged viewing key does not match the stored hash");
      return ev.viewKey;
    },

    /**
     * Make sure a channel to `to` exists. chain_0 is re-derived from the seed (D-045); if a usable
     * ChannelOpened is already on-chain (e.g. after `restoreAccount`), nothing is sent. Otherwise
     * one OpenChannel delivers chain_0 wrapped to the recipient's X-Wing key (1,169 bytes).
     */
    async ensureChannel(h: AccountHandle, owner: TransactionSigner, to: Address) {
      if (h.state.out[to]) return { signatures: [] as Signature[], txBytes: 0, payloadBytes: 0 };
      const chain0 = await outgoingRoot(h, to);
      const existing = await channelOnChain(h.address, to);
      if (existing) {
        h.state.out[to] = { chain0: toHex(chain0), next: existing.next };
        await saveAccount(store, h);
        return { signatures: [] as Signature[], txBytes: 0, payloadBytes: 0 };
      }
      const pk = await client.recipientViewKey(to);
      const payload = core.sealChannel(pk, chain0, addrBytes(h.state.mintConfig), addrBytes(h.address), addrBytes(to));
      const up = await tx.upload(BUFFER_KIND.channel, payload, await uploadChunk(), cfg.concurrency);
      const r = await tx.sendAfter([openChannelIx(programId, owner, h.address, to, up.buffer, cfg.payer.address)], up.lastSlot);
      h.state.out[to] = { chain0: toHex(chain0), next: 0 };
      await saveAccount(store, h);
      return { signatures: [...up.signatures, r.signature], txBytes: up.txBytes + r.bytes, payloadBytes: payload.length };
    },

    /**
     * Rebuild an account's wallet state from its seed alone: checks the seed against the on-chain K
     * and viewing-key hash, reads the balance opening (b, r) from the account's decryptable_state
     * (D-079: decrypted with the seed-derived key and checked to open the on-chain C, so a
     * tampered or stale state is refused), then re-derives every outgoing channel root and its next
     * index from the logs (incoming roots reopen lazily from the logged payloads). An `opening`
     * passed explicitly (an older backup) is used instead, after the same check against C.
     */
    async restoreAccount(a: { owner: Address; mint: Address; seed: Uint8Array; opening?: { b: bigint; r: Uint32Array } }) {
      const mintConfig = await mintConfigAddress(programId, a.mint);
      const account = await confidentialAccountAddress(programId, mintConfig, a.owner);
      const acct = await getAccount(account);
      if (!eq(core.spendKeyCommitment(core.spendKey(a.seed)), acct.k)) throw new Error("pqcb: this seed does not match the account's spend key commitment K");
      if (!eq(core.keccak(core.viewPublicKey(a.seed)), acct.viewingKeyHash)) throw new Error("pqcb: this seed does not match the account's viewing key");
      if (a.opening && !eq(core.commitBalance(a.opening.b, a.opening.r), acct.c)) throw new Error("pqcb: the balance opening does not match the on-chain C");
      const opening = a.opening ?? openOnChain(a.seed, account, acct);
      const h = new AccountHandle({
        address: account,
        owner: a.owner,
        mintConfig,
        underlyingMint: a.mint,
        seed: toHex(a.seed),
        b: opening.b.toString(),
        r: Array.from(opening.r),
        epoch: acct.auditorEpoch,
        out: {},
        in: {},
      });
      const evs = (await eventsFor(account)).flatMap((x) => x.events);
      const tos = new Set(evs.filter((e): e is Ev<"ChannelOpened"> => e.type === "ChannelOpened" && e.from === account).map((e) => e.to));
      for (const to of tos) {
        try {
          const existing = await channelOnChain(account, to);
          if (existing) h.state.out[to] = { chain0: toHex(await outgoingRoot(h, to)), next: existing.next };
        } catch {
          /* recipient account closed: a later transfer opens a new channel */
        }
      }
      await saveAccount(store, h);
      return { account: h, channels: Object.keys(h.state.out).length, openingRestored: true, openingSource: a.opening ? ("backup" as const) : ("chain" as const) };
    },

    /**
     * Single-transfer disclosure (D-046): export the key k_n of one note so anyone can check that
     * transfer's amount without any other key. Works for the sender (re-derives chain_0) and the
     * recipient (reopens the logged channel). Reveals nothing about other notes: k_n is a one-way
     * function of chain_n and cm, and chain_n is never exported.
     */
    async exportDisclosure(a: { account: Address | AccountHandle; signature: string; cluster?: string }): Promise<Disclosure> {
      const h = await handle(a.account);
      const ev = txEvents((await tx.getTx(a.signature as Signature)) as never, programId).find((e): e is Ev<"Transferred"> => e.type === "Transferred" && (e.sender === h.address || e.recipient === h.address));
      if (!ev) throw new Error("pqcb: no Transferred event of this account in that transaction");
      const n = core.sealedIndex(ev.payload);
      const roots = ev.sender === h.address ? [toHex(await outgoingRoot(h, ev.recipient)), ...(h.state.out[ev.recipient] ? [h.state.out[ev.recipient]!.chain0] : [])] : incomingRoots(h, ev.sender, (await eventsFor(h.address)).flatMap((x) => x.events))();
      const got = openWith(roots, ev);
      if (!got) throw new Error("pqcb: this wallet cannot open that note");
      return {
        pqcbDisclosure: 1,
        ...(a.cluster ? { cluster: a.cluster } : {}),
        program: programId,
        mintConfig: h.state.mintConfig,
        signature: a.signature,
        sender: ev.sender,
        recipient: ev.recipient,
        pendingIndex: ev.pendingIndex.toString(),
        cm: toHex(ev.cm),
        n,
        kn: toHex(core.noteKey(fromHex(got.root), n, ev.cm)),
        amount: got.opening.v.toString(),
      };
    },

    /** Check a disclosure against the chain (see `verifyDisclosure`), for this client's program. */
    verifyDisclosure: (d: Disclosure) => verifyDisclosure({ rpc, core, programId, disclosure: d }),

    /** Build a transfer proof and instruction inputs without sending (used by the attack lab). */
    /**
     * `channelPayload` (D-081): the sealed chain_0 of a channel this transfer opens itself (first
     * transfer to `to`); the proof binds it through ctx, so the instruction must carry a CHANNEL
     * buffer holding exactly these bytes.
     */
    async prepareTransfer(a: { from: Address | AccountHandle; to: Address; amount: bigint; channel?: { chain0: string; next: number }; channelPayload?: Uint8Array }) {
      const h = await handle(a.from);
      const m = await getMint(h.state.mintConfig);
      const ch = a.channel ?? h.state.out[a.to];
      if (!ch) throw new Error("pqcb: open a channel first (ensureChannel)");
      if (a.amount > h.balance) throw new Error("pqcb: amount above balance");
      const rNew = core.randomElems();
      const rO = core.randomElems();
      const ka = core.auditorKey(h.seed, addrBytes(h.state.mintConfig), m.auditorEpoch);
      // Seal the recipient's note and the sender's new decryptable_state BEFORE proving: the proof
      // binds both through ctx, so neither can be swapped afterwards (D-078, D-079).
      const n = ch.next;
      const cm = core.commitNote(a.amount, rO);
      const payload = core.sealNote(fromHex(ch.chain0), n, a.amount, rO, cm);
      const { state: decryptableState, ctx } = sealedCtx(h, h.balance - a.amount, rNew, BUFFER_KIND.transfer, a.to, m.auditorEpoch, m.underlyingMint, payload, a.channelPayload);
      const t0 = performance.now();
      const out = await prover.transfer({ sk: core.spendKey(h.seed), b: h.balance, r: h.r, v: a.amount, rNew, rO, ka, ctx });
      const proveMs = performance.now() - t0;
      const p = out.pubs;
      if (!eq(p.slice(96, 128), cm) || !eq(p.slice(32, 64), core.commitBalance(h.balance - a.amount, rNew))) throw new Error("pqcb: transfer proof does not match the sealed note or opening");
      return {
        handle: h,
        out,
        proveMs,
        n,
        rNew,
        amount: a.amount,
        args: { mintConfig: h.state.mintConfig, sender: h.address, recipient: a.to, cOld: p.slice(0, 32), cNew: p.slice(32, 64), cm, ctAud: p.slice(160, 208), decryptableState, payload },
        channelPayload: a.channelPayload ?? null,
      };
    },

    /**
     * Confidential transfer: proves v ≤ b in-circuit, stores the note commitment in the recipient's
     * next pending slot (D-042). A first transfer to `to` also opens the channel (D-081): the sealed
     * chain_0 is uploaded to a CHANNEL buffer and the transfer itself logs ChannelOpened (no owner
     * signature, no separate OpenChannel). `owner` is no longer needed and is ignored.
     */
    async transfer(a: { from: Address | AccountHandle; owner?: TransactionSigner; to: Address; amount: bigint; onProgress?: Progress; oneClick?: OneClickOptions; beforeSubmit?: () => Promise<void> }): Promise<WriteResult & { cm: Uint8Array; channelTxCount: number; channelTxBytes: number; channelPayloadBytes: number }> {
      if (a.oneClick) return transferOneClick({ ...a, oneClick: a.oneClick });
      const h = await handle(a.from);
      a.onProgress?.("prepare", 0);
      const acct = await getAccount(h.address);
      if (!eq(core.commitBalance(h.balance, h.r), acct.c)) throw new Error("pqcb: local balance opening does not match on-chain C (stale wallet state)");
      const ch = await planChannel(h, a.to);
      a.onProgress?.("prove", 0);
      const prep = await client.prepareTransfer({ from: h, to: a.to, amount: a.amount, channel: { chain0: ch.chain0, next: ch.next }, ...(ch.payload ? { channelPayload: ch.payload } : {}) });
      let up: { buffer: Address; signatures: Signature[]; txBytes: number } | null = null;
      let res: Awaited<ReturnType<typeof verifyAndSubmit>>;
      try {
        if (ch.payload) up = await tx.upload(BUFFER_KIND.channel, ch.payload, await uploadChunk(), cfg.concurrency);
        const chan = up ? { channelBuffer: up.buffer, channelRefund: tx.refund } : {};
        res = await verifyAndSubmit("transfer", prep.out.proof, prep.out.pubs, (v) => transferIx(programId, { ...prep.args, ...v, ...chan }), { onProgress: a.onProgress });
      } catch (e) {
        // The transfer did not land: close the channel buffer (rent back to its refund address).
        if (up && (await fetchData(up.buffer).catch(() => null))) await tx.tryClose(up.buffer).catch(() => false);
        throw e;
      }
      if (ch.payload) h.state.out[a.to] = { chain0: ch.chain0, next: 0 };
      await client.commitTransfer(h, a.to, prep);
      const chSigs = up?.signatures ?? [];
      const chBytes = up?.txBytes ?? 0;
      return { ...res, signatures: [...chSigs, ...res.signatures], txCount: res.txCount + chSigs.length, txBytes: res.txBytes + chBytes, channelTxCount: chSigs.length, channelTxBytes: chBytes, channelPayloadBytes: ch.payload?.length ?? 0, proveMs: prep.proveMs, cm: prep.args.cm };
    },

    async prepareWithdraw(a: { account: Address | AccountHandle; amount: bigint; destination: Address; zeroRandomness?: boolean }) {
      const h = await handle(a.account);
      const m = await getMint(h.state.mintConfig);
      if (a.amount > h.balance) throw new Error("pqcb: amount above balance");
      // r' = 0 only when emptying the account for CloseAccount (C becomes the public H(0, 0)).
      const rNew = a.zeroRandomness ? new Uint32Array(8) : core.randomElems();
      const { state: decryptableState, ctx } = sealedCtx(h, h.balance - a.amount, rNew, BUFFER_KIND.withdraw, a.destination, 0, m.underlyingMint, new Uint8Array());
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
        decryptableState,
      };
      if (!eq(args.cNew, core.commitBalance(h.balance - a.amount, rNew))) throw new Error("pqcb: withdraw proof does not commit to the sealed opening");
      return { handle: h, out, proveMs, rNew, args };
    },

    /** Withdraw to a token account. Cap (W + v ≤ D) and rate limit are checked on-chain first. */
    async withdraw(a: { account: Address | AccountHandle; amount: bigint; destination: Address; onProgress?: Progress; zeroRandomness?: boolean; oneClick?: OneClickOptions; beforeSubmit?: () => Promise<void>; afterUpload?: (done: number) => Promise<void> }): Promise<WriteResult> {
      const h = await handle(a.account);
      a.onProgress?.("prove", 0);
      const prep = await client.prepareWithdraw({ account: h, amount: a.amount, destination: a.destination, zeroRandomness: a.zeroRandomness });
      const mainIx = (v: SessionArgs) => withdrawIx(programId, { ...prep.args, ...v });
      const vopts = { onProgress: a.onProgress, beforeSubmit: a.beforeSubmit, afterUpload: a.afterUpload };
      const res = a.oneClick ? await oneClickRun(a.oneClick, "withdraw", prep.out.proof, prep.out.pubs, mainIx, null, vopts).then((r) => ({ ...r.res, oneClick: r.report })) : await verifyAndSubmit("withdraw", prep.out.proof, prep.out.pubs, mainIx, vopts);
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
        /** The on-chain decryptable_state opens C under this wallet's seed (D-079). */
        decryptableStateOk: (() => {
          try {
            openOnChain(h.seed, h.address, acct);
            return true;
          } catch {
            return false;
          }
        })(),
        inboxPolicy: acct.inboxPolicy,
        frozen: acct.frozen,
      };
    },

    /**
     * Set who may send notes to `account` (D-080): "open", "allowList" (at most ALLOWLIST_LEN owner
     * wallets) or "closed". One owner-signed transaction (Ed25519, like ConfigureAccount).
     */
    async setInboxPolicy(a: { account: Address | AccountHandle; owner: TransactionSigner; policy: InboxPolicy; allow?: readonly Address[] }) {
      const h = await handle(a.account);
      const r = await tx.send([setInboxPolicyIx(programId, a.owner, h.address, a.policy, a.allow ?? [])], { readCu: true });
      return { signature: r.signature, computeUnits: r.computeUnits, txBytes: r.bytes };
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

    /**
     * Verify sessions and proof buffers whose refund address is `wallet` (D-050), with the lamports
     * they hold: what an abandoned one-click operation left behind (page closed, session key lost).
     * Reads `getProgramAccounts` of the verifier and the pqcb program, filtered by the layout magic
     * and the refund offset (`SESSION.O_REFUND`, `BUF_REFUND_OFFSET`).
     */
    findRecoverable,
    /**
     * Close every account `findRecoverable(wallet)` returns, in one wallet request (several
     * transactions; fee payer = the wallet). The programs send each account's lamports to the wallet,
     * its refund address. The refund key may only close (D-050): this cancels any operation that
     * still uses one of these accounts, so run it when no operation is in progress, or list the
     * running operation's accounts in `exclude`.
     */
    recoverAbandoned,
    /** Verify a proof on-chain and send the instruction that consumes the session (attack lab, tools). */
    verifyAndSubmit,
    /**
     * The upload plan of a proof, computed without sending anything (reads rent and a blockhash):
     * transactions, whether the pqcb instruction rides in the last chunk, queries per fold, grid,
     * landing order and cranks (D-064). `baseline: true` gives the pre-Stage-3a plan (heuristic order,
     * QPF) for comparison.
     */
    async planUpload(kind: ProofKind, proof: Uint8Array, pubs: Uint8Array, mainIx: (v: SessionArgs) => Instruction, opts: { baseline?: boolean } = {}) {
      const pl = await planVerify(kind, proof, pubs, mainIx, { baseline: opts.baseline });
      const g = pl.grid;
      return { txCount: pl.txCount, folded: pl.folded, qpf: pl.qpf, cranks: pl.p.cranks, order: pl.p.order, grid: { first: g.first, cs: g.cs, len: g.len, short: g.short, tail: g.tail }, budget: STEP_BUDGET, budgetLast: pl.folded ? FINAL_STEP_BUDGET : STEP_BUDGET };
    },
    verifierProgram: verifier,
    /** The cluster's transaction size limit (detected once, D-040). */
    maxTxBytes: txSize,
    /** Buffer bytes per chunk-write transaction (measured once, D-040). */
    uploadChunkBytes: uploadChunk,
    words,
  };
  return client;
}

export type PqcbClient = ReturnType<typeof createPqcbClient>;

/** A single-transfer disclosure (D-046). JSON; nothing about it is on-chain. */
export interface Disclosure {
  pqcbDisclosure: 1;
  /** Informational only; the verifier uses its own RPC. */
  cluster?: string;
  program: string;
  mintConfig: string;
  /** Signature of the Transfer transaction. */
  signature: string;
  sender: string;
  recipient: string;
  pendingIndex: string;
  /** Note commitment, hex. */
  cm: string;
  /** Ratchet index of the note (clear in the sealed note). */
  n: number;
  /** Note key k_n, hex. Opens this note only. */
  kn: string;
  /** Amount claimed by the discloser (base units); the verifier recomputes it. */
  amount: string;
}

export interface VerifiedDisclosure {
  signature: string;
  slot: bigint;
  mintConfig: Address;
  sender: Address;
  recipient: Address;
  amount: bigint;
}

/**
 * Verify a disclosure with only an RPC and the WASM core (no wallet, no seed):
 * 1. the disclosure is for `programId` (the program the verifier trusts);
 * 2. the transaction exists and succeeded, and carries exactly one matching Transferred event
 *    written by that program (sender, recipient, cm, pending index);
 * 3. the note's clear index equals `n`, and k_n opens the note (AES-256-GCM, AAD binds cm);
 * 4. the opened (v, r_o) satisfies H(v, r_o) = cm, which the Transfer proof bound on-chain, so a
 *    key that decrypts to some other amount is rejected (AES-GCM alone is not key-committing);
 * 5. the mint: the sender or recipient account still exists, holds that mint, and is the PDA of
 *    (mint, its owner). If both accounts are closed the mint cannot be checked and this throws.
 * Like any RPC read, it trusts the RPC node's answers.
 */
export async function verifyDisclosure(a: { rpc: SolanaRpc; core: PqcbCore; programId: Address; disclosure: Disclosure }): Promise<VerifiedDisclosure> {
  const { rpc, core, programId } = a;
  const d = a.disclosure;
  if (d?.pqcbDisclosure !== 1) throw new Error("pqcb: not a pqcb disclosure (version 1)");
  if (d.program !== programId) throw new Error(`pqcb: disclosure is for program ${d.program}, not ${programId}`);
  const t = (await rpc.getTransaction(d.signature as Signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" } as never).send()) as { slot?: bigint | number; meta?: { err?: unknown; logMessages?: readonly string[] | null } | null } | null;
  if (!t) throw new Error("pqcb: transaction not found");
  if (t.meta?.err != null) throw new Error("pqcb: transaction failed");
  const cm = fromHex(d.cm);
  const evs = txEvents(t, programId).filter((e): e is Extract<PqcbEvent, { type: "Transferred" }> => e.type === "Transferred" && e.sender === d.sender && e.recipient === d.recipient && eq(e.cm, cm) && e.pendingIndex.toString() === d.pendingIndex);
  if (evs.length !== 1) throw new Error("pqcb: no matching Transferred event from the program in that transaction");
  const ev = evs[0]!;
  if (core.sealedIndex(ev.payload) !== d.n) throw new Error("pqcb: note index differs from the disclosure");
  let o: { v: bigint; r: Uint32Array };
  try {
    o = decodeAmountAndRand(core.openNoteWithKey(fromHex(d.kn), ev.payload, cm));
  } catch {
    throw new Error("pqcb: the disclosed key does not open the note");
  }
  if (!eq(core.commitNote(o.v, o.r), cm)) throw new Error("pqcb: the opened note does not match its commitment cm");
  if (o.v.toString() !== d.amount) throw new Error(`pqcb: disclosed amount ${d.amount} differs from the note (${o.v})`);
  let mintChecked = false;
  for (const acctAddr of [d.sender, d.recipient] as Address[]) {
    const { value } = await rpc.getAccountInfo(acctAddr, { encoding: "base64", commitment: "confirmed" }).send();
    if (!value) continue;
    const acct = decodeConfidentialAccount(fromB64((value.data as unknown as [string, string])[0]));
    if (acct.mint !== d.mintConfig || (await confidentialAccountAddress(programId, acct.mint, acct.owner)) !== acctAddr) throw new Error("pqcb: the account does not belong to the disclosed mint");
    mintChecked = true;
  }
  if (!mintChecked) throw new Error("pqcb: cannot check the mint (sender and recipient accounts are closed)");
  return { signature: d.signature, slot: BigInt(t.slot ?? 0), mintConfig: d.mintConfig as Address, sender: ev.sender, recipient: ev.recipient, amount: o.v };
}
