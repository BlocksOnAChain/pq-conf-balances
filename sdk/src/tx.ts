/** Transaction sending with simulation-first error decoding, CU readout and chunked uploads. */
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  isSolanaError,
  pipe,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageHeapSize,
  setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageLoadedAccountsDataSizeLimit,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type Rpc,
  type RpcSubscriptions,
  type Signature,
  type SolanaRpcApi,
  type SolanaRpcSubscriptionsApi,
  type TransactionSigner,
} from "@solana/kit";
import { ERRORS, type PqcbErrorName } from "./constants.js";
import { bufferSpace, closeProofBufferIx, createAccountIx, initProofBufferIx, writeProofChunkIx } from "./instructions.js";
import { VERIFIER_ERRORS } from "./stream.js";
import { baseTxBytes, LEGACY_TX_BYTES, V1_TX_BYTES } from "./txsize.js";

export type SolanaRpc = Rpc<SolanaRpcApi>;
export type SolanaRpcSubscriptions = RpcSubscriptions<SolanaRpcSubscriptionsApi>;

export class PqcbTxError extends Error {
  constructor(
    public errorName: PqcbErrorName | string,
    public code: number | null,
    public logs: string[],
    public raw: unknown,
    /** Set when the failing transaction was sent anyway (landFailures) and is on-chain. */
    public signature?: Signature,
  ) {
    super(`${errorName}${code !== null ? ` (custom program error ${code})` : ""}`);
    this.name = "PqcbTxError";
  }
}

/**
 * An upload failed. Remaining chunk writes were stopped and a CloseProofBuffer was attempted to
 * refund the buffer rent (`closed` says whether it landed). `cause` is the first failure.
 */
export class UploadError extends Error {
  constructor(
    public buffer: Address,
    public closed: boolean,
    public cause: unknown,
  ) {
    super(`Proof upload to buffer ${buffer} failed (${closed ? "buffer closed, rent refunded" : "buffer NOT closed"}): ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "UploadError";
  }
}

/** Chunk-write retry policy (upload): tries per chunk and backoff before retry n (ms). */
export const CHUNK_TRIES = 3;
const chunkBackoff = (n: number) => 300 + 200 * (n - 1);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A chunk simulation failed only because the RPC backend has not yet seen the buffer created by
 * the confirmed create transaction: the program's `owned` check returns InvalidAccount (code 13)
 * for an account it does not own yet, or the RPC answers "minimum context slot has not been
 * reached" (JSON-RPC -32016) when called with `minContextSlot`.
 */
function isStaleView(e: unknown): boolean {
  if (e instanceof PqcbTxError) return e.errorName === "InvalidAccount";
  return isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED);
}

export interface SentTx {
  signature: Signature;
  computeUnits: number;
  logs: string[];
  /** Serialized (wire) transaction length in bytes. */
  bytes: number;
}

/** Extract `{ InstructionError: [i, { Custom: n }] }` from an RPC error value. */
function customCode(err: unknown): number | null {
  const s = JSON.stringify(err, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
  const m = /"Custom":(\d+)/.exec(s ?? "");
  return m ? Number(m[1]) : null;
}

function describe(err: unknown, programId: Address, logs: string[], verifierId?: Address): PqcbTxError {
  const code = customCode(err);
  // Custom codes only count as pqcb errors if the failing program is pqcb.
  const failedPqcb = logs.some((l) => l.startsWith(`Program ${programId} failed`));
  // The pqcb program CPIs the verifier (Consume); a verifier failure under it is listed first.
  const failedVerifier = !!verifierId && logs.some((l) => l.startsWith(`Program ${verifierId} failed`));
  if (failedVerifier && code !== null && code > 0 && code < VERIFIER_ERRORS.length) return new PqcbTxError(`Verifier${VERIFIER_ERRORS[code]}`, code, logs, err);
  const name = code !== null && failedPqcb && code < ERRORS.length ? ERRORS[code]! : JSON.stringify(err, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
  return new PqcbTxError(name, failedPqcb ? code : null, logs, err);
}

/**
 * Transaction format. "legacy": 1,232-byte transactions (every cluster). 1: v1 transactions
 * (SPEC section 6), 4,096 bytes today and larger once a size gate activates (txsize.ts, D-040);
 * accepted by devnet but not by the local Agave 3.1.14 validator (D-012, D-021).
 */
export type TxVersion = "legacy" | 1;

/** v1 transactions budget zero CUs and zero loaded-account bytes unless set (@solana/kit 8.6 docs). */
export const V1_MAX_CU = 1_400_000;
export const V1_LOADED_ACCOUNTS_DATA_LIMIT = 64 * 1024 * 1024;
/** Heap frame requested by verifier transactions ("heavy"): the 256 KiB maximum. */
export const HEAVY_HEAP = 256 * 1024;
/** Simulations retried with a fresh blockhash when the RPC node reports BlockhashNotFound (D-037). */
export const BLOCKHASH_TRIES = 5;

/** Polled confirmation (D-088): time between polls, and polls between resends of an unseen transaction. */
const POLL_MS = 600;
const RESEND_POLLS = 5;

export interface SendOpts {
  readCu?: boolean;
  landFailures?: boolean;
  /** Streaming-verifier transactions: 1.4M CU limit and a 256 KiB heap frame (any version). */
  heavy?: boolean;
  /**
   * The simulating RPC node must have processed at least this slot (Solana RPC
   * `simulateTransaction` config; @solana/rpc-api 8.6 `minContextSlot?: Slot`).
   */
  minContextSlot?: bigint;
}

/** Decode a transaction error into a PqcbTxError (pqcb or verifier error names). */
export const describeTxError = describe;

export class Sender {
  private sendAndConfirm: (tx: never, cfg: { commitment: "confirmed"; skipPreflight: boolean }) => Promise<void>;
  constructor(
    public rpc: SolanaRpc,
    /** Undefined: confirm by polling over HTTP (D-088). */
    rpcSubscriptions: SolanaRpcSubscriptions | undefined,
    public payer: TransactionSigner,
    public programId: Address,
    public version: TxVersion = "legacy",
    /** The streaming verifier program, for error decoding (D-035). */
    public verifierId?: Address,
    /**
     * Refund address recorded in every buffer and verify session this sender creates: it receives
     * their rent and may close them (D-050). Default: the payer. One-click: the funding wallet.
     */
    public refund: Address = payer.address,
  ) {
    this.sendAndConfirm = rpcSubscriptions ? (sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions } as never) as never) : (tx) => this.sendAndPoll(tx);
  }

  // Signatures being confirmed by polling: one getSignatureStatuses call asks for all of them.
  private waiting = new Map<Signature, { done: () => void; fail: (e: unknown) => void; wire: string; lastValid: bigint; polls: number }>();
  private polling = false;

  /** Send a signed transaction and resolve once it is confirmed, without a WebSocket. */
  private async sendAndPoll(tx: never): Promise<void> {
    const signature = getSignatureFromTransaction(tx);
    const wire = getBase64EncodedWireTransaction(tx);
    const lastValid = (tx as { lifetimeConstraint: { lastValidBlockHeight: bigint } }).lifetimeConstraint.lastValidBlockHeight;
    await this.rpc.sendTransaction(wire, { encoding: "base64", skipPreflight: true }).send();
    await new Promise<void>((done, fail) => {
      this.waiting.set(signature, { done, fail, wire, lastValid, polls: 0 });
      if (!this.polling) void this.poll();
    });
  }

  private async poll(): Promise<void> {
    this.polling = true;
    while (this.waiting.size > 0) {
      await sleep(POLL_MS);
      const batch = [...this.waiting].slice(0, 256);
      try {
        // Read the height first: a transaction still unknown after its last valid block is lost.
        const height = batch.some(([, w]) => w.polls % RESEND_POLLS === RESEND_POLLS - 1) ? BigInt(await this.rpc.getBlockHeight({ commitment: "confirmed" }).send()) : null;
        const { value } = await this.rpc.getSignatureStatuses(batch.map(([s]) => s)).send();
        batch.forEach(([signature, w], i) => {
          const st = value[i];
          w.polls++;
          if (st && (st.err || st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
            this.waiting.delete(signature);
            if (st.err) w.fail(describe(st.err, this.programId, [], this.verifierId));
            else w.done();
          } else if (!st && height !== null && height > w.lastValid) {
            this.waiting.delete(signature);
            w.fail(new Error(`pqcb: transaction ${signature} expired before it was confirmed`));
          } else if (!st && w.polls % RESEND_POLLS === 0) {
            this.rpc.sendTransaction(w.wire as never, { encoding: "base64", skipPreflight: true }).send().catch(() => undefined);
          }
        });
      } catch (e) {
        for (const [signature, w] of batch) {
          this.waiting.delete(signature);
          w.fail(e);
        }
      }
    }
    this.polling = false;
  }

  private blockhash?: { value: { blockhash: string; lastValidBlockHeight: bigint }; at: number };

  async latestBlockhash() {
    if (!this.blockhash || Date.now() - this.blockhash.at > 20_000) {
      const { value } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      this.blockhash = { value: value as never, at: Date.now() };
    }
    return this.blockhash.value;
  }

  /**
   * The transaction message for `ixs` (v1: with `cuLimit` and the loaded-accounts limit; heavy:
   * with `cuLimit` and the 256 KiB heap frame) on blockhash `bh`. Nothing is signed here.
   */
  private message(ixs: Instruction[], cuLimit: number, heavy: boolean, bh: { blockhash: string; lastValidBlockHeight: bigint }) {
    let base = pipe(
      createTransactionMessage({ version: this.version } as { version: "legacy" }),
      (m) => setTransactionMessageFeePayerSigner(this.payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(bh as never, m),
      (m) => appendTransactionMessageInstructions(ixs as never, m),
    );
    if (heavy) base = setTransactionMessageHeapSize(HEAVY_HEAP, setTransactionMessageComputeUnitLimit(cuLimit, base as never) as never) as never;
    return this.version === 1
      ? setTransactionMessageLoadedAccountsDataSizeLimit(V1_LOADED_ACCOUNTS_DATA_LIMIT, setTransactionMessageComputeUnitLimit(cuLimit, base as never) as never)
      : base;
  }

  /**
   * The wire form of a message without signatures (@solana/kit 8.6 `compileTransaction`: every
   * required signature slot is encoded as 64 zero bytes), so its length equals the signed
   * transaction's. Used to simulate (`sigVerify: false`) and to measure: no signer is asked (D-061).
   */
  private unsigned(msg: unknown) {
    const w = getBase64EncodedWireTransaction(compileTransaction(msg as never) as never);
    return { wire: w, bytes: wireLength(w) };
  }

  /** Sign a message with every signer it carries: one request per signer (D-061: once per transaction). */
  private async signed(msg: unknown) {
    const tx = await signTransactionMessageWithSigners(msg as never);
    const w = getBase64EncodedWireTransaction(tx as never);
    return { tx, wire: w, bytes: wireLength(w) };
  }

  /** Serialized size of a transaction with these instructions (compiled, not signed, not sent). */
  async measure(ixs: Instruction[], opts: { heavy?: boolean } = {}): Promise<number> {
    return this.unsigned(this.message(ixs, V1_MAX_CU, !!opts.heavy, await this.latestBlockhash())).bytes;
  }

  private maxBytes?: number;

  /**
   * Largest transaction this sender may send: 1,232 bytes (legacy), and for v1 4,096 bytes or
   * what `setMaxTxBytes` set from the cluster's feature gates (txsize.ts `detectMaxTxBytes`).
   */
  get maxTxBytes(): number {
    return this.maxBytes ?? baseTxBytes(this.version);
  }

  /** Set the cluster's transaction size limit (D-040). Legacy is fixed at 1,232 bytes; v1 is at least 4,096. */
  setMaxTxBytes(bytes: number): void {
    if (!Number.isInteger(bytes)) throw new Error(`pqcb: invalid transaction size ${bytes}`);
    if (this.version !== 1 && bytes !== LEGACY_TX_BYTES) throw new Error(`pqcb: legacy transactions are ${LEGACY_TX_BYTES} bytes, not ${bytes}`);
    if (this.version === 1 && bytes < V1_TX_BYTES) throw new Error(`pqcb: v1 transactions are at least ${V1_TX_BYTES} bytes, not ${bytes}`);
    this.maxBytes = bytes;
  }

  /**
   * Bytes of instruction data that can be appended to `ixs[grow]` (default: the last
   * instruction) so the transaction is as large as possible within `maxTxBytes`. Measured from
   * real serializations (compiled, not signed or sent), so it holds for any transaction format and any
   * encoding of the data length (D-040).
   */
  async room(ixs: Instruction[], opts: { heavy?: boolean; grow?: number } = {}): Promise<number> {
    const g = opts.grow ?? ixs.length - 1;
    const withExtra = (n: number) => ixs.map((ix, i) => (i === g ? { ...ix, data: concatBytes(ix.data ?? new Uint8Array(0), new Uint8Array(n)) } : ix));
    const max = this.maxTxBytes;
    const base = await this.measure(ixs, opts);
    let n = max - base;
    if (n <= 0) return n;
    for (let i = 0; i < 8; i++) {
      const size = await this.measure(withExtra(n), opts);
      if (size <= max) return n;
      n -= size - max;
      if (n <= 0) return n;
    }
    throw new Error("pqcb: could not size the transaction");
  }

  /**
   * Simulate (to decode errors), then sign once and send and confirm. Returns signature + CU
   * consumed. The simulation runs on the unsigned transaction (`sigVerify: false`), so each signer
   * is asked once per transaction, after the simulation passed (D-061); a transaction whose
   * simulation fails is never signed, except with `landFailures`.
   *
   * `landFailures`: if simulation fails, still sign and send the transaction (skipPreflight) so the
   * rejection is recorded on-chain with a signature (used by the attack lab), then throw.
   */
  async send(ixs: Instruction[], opts: SendOpts = {}): Promise<SentTx> {
    const heavy = !!opts.heavy;
    let bh = await this.latestBlockhash();
    let sim;
    // A load-balanced RPC can simulate on a node that has not seen the blockhash another node
    // returned ("BlockhashNotFound"; seen on devnet, D-037). Simulation sends nothing and signs
    // nothing, so drop the cached blockhash and retry a few times before treating it as a failure.
    for (let attempt = 0; ; attempt++) {
      const { wire } = this.unsigned(this.message(ixs, V1_MAX_CU, heavy, bh));
      sim = await this.rpc
        .simulateTransaction(wire, {
          encoding: "base64",
          commitment: "confirmed",
          replaceRecentBlockhash: false,
          sigVerify: false,
          ...(opts.minContextSlot !== undefined ? { minContextSlot: opts.minContextSlot as never } : {}),
        })
        .send();
      if (sim.value.err !== "BlockhashNotFound" || attempt >= BLOCKHASH_TRIES - 1) break;
      this.blockhash = undefined;
      await new Promise((r) => setTimeout(r, 1_000));
      bh = await this.latestBlockhash();
    }
    const logs = (sim.value.logs ?? []) as string[];
    if (sim.value.err) {
      const err = describe(sim.value.err, this.programId, logs, this.verifierId);
      if (!opts.landFailures) console.warn(`[pqcb] simulation failed at slot ${String(sim.context?.slot)}: ${err.message}`);
      if (opts.landFailures) {
        const { tx } = await this.signed(this.message(ixs, V1_MAX_CU, heavy, bh));
        try {
          await this.sendAndConfirm(tx as never, { commitment: "confirmed", skipPreflight: true });
        } catch {
          /* a failed transaction is expected here */
        }
        err.signature = getSignatureFromTransaction(tx as never);
      }
      throw err;
    }
    // v1: sign with a CU limit sized from the simulation (same byte length). Not for verifier
    // transactions: their work depends on the session state, and a simulation on an RPC node that
    // lags behind can see less work than the transaction does when it lands (devnet: a step sized
    // at 14,154 CU failed with "exceeded CUs meter", D-037). They keep the full limit; with no CU
    // price set the limit does not change the fee.
    const cu = this.version === 1 && !heavy ? Math.min(V1_MAX_CU, Math.ceil(Number(sim.value.unitsConsumed ?? 0) * 1.2) + 5_000) : V1_MAX_CU;
    const { tx, bytes } = await this.signed(this.message(ixs, cu, heavy, bh));
    await this.sendAndConfirm(tx as never, { commitment: "confirmed", skipPreflight: true });
    const signature = getSignatureFromTransaction(tx as never);
    let computeUnits = Number(sim.value.unitsConsumed ?? 0);
    let finalLogs = logs;
    if (opts.readCu) {
      const t = await this.getTx(signature);
      if (t?.meta?.err) throw describe(t.meta.err, this.programId, (t.meta.logMessages ?? []) as string[], this.verifierId);
      computeUnits = Number(t?.meta?.computeUnitsConsumed ?? computeUnits);
      finalLogs = (t?.meta?.logMessages ?? logs) as string[];
    }
    return { signature, computeUnits, logs: finalLogs, bytes };
  }

  async getTx(signature: Signature) {
    for (let i = 0; i < 20; i++) {
      const t = await this.rpc.getTransaction(signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" } as never).send();
      if (t) return t;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  }

  /**
   * Bytes of an upload that ride in its first transaction, next to create + InitProofBuffer
   * (D-062): `Sender.room` of `[create, init, WriteProofChunk(0, empty)]`, capped at `len`. 0 when
   * no chunk fits next to them (then the first transaction is create + init only, as before).
   * `buffer`: the address the upload will use (a fresh one measures the same).
   */
  async uploadHead(kind: number, len: number, buffer?: TransactionSigner): Promise<number> {
    const buf = buffer ?? (await generateKeyPairSigner());
    const room = await this.room([createAccountIx(this.payer, buf, 0n, bufferSpace(len), this.programId), initProofBufferIx(this.programId, this.payer, buf.address, kind, len, this.refund), writeProofChunkIx(this.programId, this.payer, buf.address, 0, new Uint8Array(0))]);
    return Math.max(0, Math.min(len, room));
  }

  /** Transactions `upload` sends for `len` bytes: the first (with `head` bytes), then one write per `chunk` bytes of the rest. */
  static uploadTxCount(len: number, head: number, chunk: number): number {
    return 1 + Math.ceil(Math.max(0, len - head) / chunk);
  }

  /**
   * Upload bytes into a new buffer account. The first transaction carries create + init and, when
   * it fits, the first chunk (`uploadHead`; all of the bytes for a small upload such as a 1,169-byte
   * channel payload on v1, D-062). The rest goes in ceil(rest / chunk) write transactions, sent
   * `concurrency` at a time. Returns the buffer address and all signatures.
   *
   * Chunk simulations require the RPC node to have seen the first transaction's slot
   * (`minContextSlot`) and are retried (CHUNK_TRIES) when the node's view is still stale. On any
   * other failure the remaining writes stop, the buffer is closed (best effort) to refund its rent,
   * and an UploadError carrying the buffer address is thrown.
   */
  async upload(kind: number, bytes: Uint8Array, chunk: number, concurrency = 8, onChunk?: (done: number, total: number, sig: Signature) => void, buffer?: TransactionSigner): Promise<{ buffer: Address; signatures: Signature[]; txBytes: number; lastSlot?: bigint }> {
    // `buffer`: a fresh keypair chosen by the caller (one-click: its address is in a transaction the wallet signed first, D-048).
    const buf = buffer ?? (await generateKeyPairSigner());
    const space = bufferSpace(bytes.length);
    const lamports = await this.rpc.getMinimumBalanceForRentExemption(BigInt(space)).send();
    const head = await this.uploadHead(kind, bytes.length, buf);
    const firstIxs = [createAccountIx(this.payer, buf, lamports, space, this.programId), initProofBufferIx(this.programId, this.payer, buf.address, kind, bytes.length, this.refund)];
    if (head > 0) firstIxs.push(writeProofChunkIx(this.programId, this.payer, buf.address, 0, bytes.subarray(0, head)));
    let first: SentTx;
    try {
      first = await this.send(firstIxs);
    } catch (e) {
      // A simulation failure sent nothing; a confirmation failure may still have created it.
      if (e instanceof PqcbTxError) throw e;
      throw new UploadError(buf.address, await this.tryClose(buf.address), e);
    }
    const sigs: Signature[] = [first.signature];
    let txBytes = first.bytes;
    const offsets: number[] = [];
    for (let o = head; o < bytes.length; o += chunk) offsets.push(o);
    if (offsets.length === 0) return { buffer: buf.address, signatures: sigs, txBytes, lastSlot: await this.slotOf(first.signature) };
    const minContextSlot = await this.slotOf(first.signature);
    let done = 0;
    let next = 0;
    let failure: { e: unknown } | null = null;
    const writeChunk = async (o: number) => {
      const ix = writeProofChunkIx(this.programId, this.payer, buf.address, o, bytes.subarray(o, Math.min(o + chunk, bytes.length)));
      for (let t = 1; ; t++) {
        try {
          return await this.send([ix], { minContextSlot });
        } catch (e) {
          if (t >= CHUNK_TRIES || !isStaleView(e) || failure) throw e;
          await sleep(chunkBackoff(t));
        }
      }
    };
    const worker = async () => {
      while (!failure && next < offsets.length) {
        const o = offsets[next++]!;
        try {
          const r = await writeChunk(o);
          sigs.push(r.signature);
          txBytes += r.bytes;
          onChunk?.(++done, offsets.length, r.signature);
        } catch (e) {
          failure ??= { e };
        }
      }
    };
    await Promise.allSettled(Array.from({ length: Math.min(concurrency, offsets.length) }, worker));
    if (failure) throw new UploadError(buf.address, await this.tryClose(buf.address, minContextSlot), (failure as { e: unknown }).e);
    return { buffer: buf.address, signatures: sigs, txBytes, lastSlot: await this.lastSlotOf(sigs) };
  }

  /**
   * Highest slot among confirmed transactions. The instruction that consumes an uploaded buffer
   * passes it as `minContextSlot`, so its simulation runs on a node that has seen every chunk
   * (devnet: a configure simulated as BufferIncomplete on a lagging node, D-037).
   */
  async lastSlotOf(signatures: Signature[]): Promise<bigint | undefined> {
    try {
      let max: bigint | undefined;
      for (let i = 0; i < signatures.length; i += 256) {
        const { value } = await this.rpc.getSignatureStatuses(signatures.slice(i, i + 256)).send();
        for (const v of value) if (v?.slot !== undefined && v?.slot !== null && (max === undefined || BigInt(v.slot) > max)) max = BigInt(v.slot);
      }
      return max;
    } catch {
      return undefined;
    }
  }

  /**
   * Send an instruction that reads state written by earlier transactions up to `minContextSlot`.
   * The simulating node must have reached that slot; if it has not (JSON-RPC -32016), wait and
   * retry (CHUNK_TRIES), as for chunk writes (D-031, D-037).
   */
  async sendAfter(ixs: Instruction[], minContextSlot: bigint | undefined, opts: SendOpts = {}): Promise<SentTx> {
    for (let t = 1; ; t++) {
      try {
        return await this.send(ixs, { ...opts, minContextSlot });
      } catch (e) {
        if (t >= CHUNK_TRIES || !isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED)) throw e;
        await sleep(chunkBackoff(t));
      }
    }
  }

  /** Slot at which a confirmed transaction was processed (undefined if the RPC does not report it). */
  private async slotOf(signature: Signature): Promise<bigint | undefined> {
    try {
      const { value } = await this.rpc.getSignatureStatuses([signature]).send();
      const slot = value[0]?.slot;
      return slot === undefined || slot === null ? undefined : BigInt(slot);
    } catch {
      return undefined;
    }
  }

  /** Best-effort CloseProofBuffer (the rent goes to the buffer's refund address). Returns whether it landed. */
  async tryClose(buffer: Address, minContextSlot?: bigint): Promise<boolean> {
    for (let t = 1; ; t++) {
      try {
        await this.send([closeProofBufferIx(this.programId, this.payer, buffer, this.refund)], { minContextSlot });
        return true;
      } catch (e) {
        if (t < CHUNK_TRIES && isStaleView(e)) {
          await sleep(chunkBackoff(t));
          continue;
        }
        console.warn(`[pqcb] could not close proof buffer ${buffer}: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    }
  }
}

/** Decoded length of a base64 string. */
function wireLength(w: string): number {
  return Math.floor((w.length * 3) / 4) - (w.endsWith("==") ? 2 : w.endsWith("=") ? 1 : 0);
}

function concatBytes(a: ArrayLike<number>, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
