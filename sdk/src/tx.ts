/** Transaction sending with simulation-first error decoding, CU readout and chunked uploads. */
import {
  appendTransactionMessageInstructions,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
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
import { bufferSpace, createAccountIx, initProofBufferIx, writeProofChunkIx } from "./instructions.js";
import { VERIFIER_ERRORS } from "./stream.js";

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
 * Transaction format. "legacy": 1,232-byte transactions (every cluster). 1: v1 transactions,
 * 4,096 bytes (SPEC section 6), accepted by devnet but not by the local Agave 3.1.14 validator
 * (D-012, D-021).
 */
export type TxVersion = "legacy" | 1;

/** v1 transactions budget zero CUs and zero loaded-account bytes unless set (@solana/kit 8.6 docs). */
export const V1_MAX_CU = 1_400_000;
export const V1_LOADED_ACCOUNTS_DATA_LIMIT = 64 * 1024 * 1024;
/** Heap frame requested by verifier transactions ("heavy"): the 256 KiB maximum. */
export const HEAVY_HEAP = 256 * 1024;

export interface SendOpts {
  readCu?: boolean;
  landFailures?: boolean;
  /** Streaming-verifier transactions: 1.4M CU limit and a 256 KiB heap frame (any version). */
  heavy?: boolean;
}

export class Sender {
  private sendAndConfirm: ReturnType<typeof sendAndConfirmTransactionFactory>;
  constructor(
    public rpc: SolanaRpc,
    rpcSubscriptions: SolanaRpcSubscriptions,
    public payer: TransactionSigner,
    public programId: Address,
    public version: TxVersion = "legacy",
    /** The streaming verifier program, for error decoding (D-032). */
    public verifierId?: Address,
  ) {
    this.sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions } as never);
  }

  private blockhash?: { value: { blockhash: string; lastValidBlockHeight: bigint }; at: number };

  async latestBlockhash() {
    if (!this.blockhash || Date.now() - this.blockhash.at > 20_000) {
      const { value } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      this.blockhash = { value: value as never, at: Date.now() };
    }
    return this.blockhash.value;
  }

  /** Simulate (to decode errors), then send and confirm. Returns signature + CU consumed. */
  /**
   * `landFailures`: if simulation fails, still send the transaction (skipPreflight) so the
   * rejection is recorded on-chain with a signature (used by the attack lab), then throw.
   */
  private async build(ixs: Instruction[], cuLimit: number, heavy: boolean) {
    const bh = await this.latestBlockhash();
    {
      let base = pipe(
        createTransactionMessage({ version: this.version } as { version: "legacy" }),
        (m) => setTransactionMessageFeePayerSigner(this.payer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(bh as never, m),
        (m) => appendTransactionMessageInstructions(ixs as never, m),
      );
      if (heavy) base = setTransactionMessageHeapSize(HEAVY_HEAP, setTransactionMessageComputeUnitLimit(cuLimit, base as never) as never) as never;
      const msg =
        this.version === 1
          ? setTransactionMessageLoadedAccountsDataSizeLimit(V1_LOADED_ACCOUNTS_DATA_LIMIT, setTransactionMessageComputeUnitLimit(cuLimit, base as never) as never)
          : base;
      const signed = await signTransactionMessageWithSigners(msg as never);
      const w = getBase64EncodedWireTransaction(signed as never);
      return { tx: signed, wire: w, bytes: Math.floor((w.length * 3) / 4) - (w.endsWith("==") ? 2 : w.endsWith("=") ? 1 : 0) };
    }
  }

  /** Serialized size of a transaction with these instructions (signed, not sent). */
  async measure(ixs: Instruction[], opts: { heavy?: boolean } = {}): Promise<number> {
    return (await this.build(ixs, V1_MAX_CU, !!opts.heavy)).bytes;
  }

  /** Largest transaction this sender may send: 1,232 bytes (legacy) or 4,096 bytes (v1). */
  get maxTxBytes(): number {
    return this.version === 1 ? 4096 : 1232;
  }

  async send(ixs: Instruction[], opts: SendOpts = {}): Promise<SentTx> {
    const heavy = !!opts.heavy;
    const build = (cu: number) => this.build(ixs, cu, heavy);
    let { tx, wire, bytes } = await build(V1_MAX_CU);
    const sim = await this.rpc
      .simulateTransaction(wire, { encoding: "base64", commitment: "confirmed", replaceRecentBlockhash: false, sigVerify: false })
      .send();
    const logs = (sim.value.logs ?? []) as string[];
    // v1: re-sign with a CU limit sized from the simulation (same byte length).
    if (this.version === 1 && !sim.value.err) ({ tx, wire, bytes } = await build(Math.min(V1_MAX_CU, Math.ceil(Number(sim.value.unitsConsumed ?? 0) * 1.2) + 5_000)));
    if (sim.value.err) {
      const err = describe(sim.value.err, this.programId, logs, this.verifierId);
      if (opts.landFailures) {
        try {
          await this.sendAndConfirm(tx as never, { commitment: "confirmed", skipPreflight: true });
        } catch {
          /* a failed transaction is expected here */
        }
        err.signature = getSignatureFromTransaction(tx as never);
      }
      throw err;
    }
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
   * Upload bytes into a new buffer account: 1 tx (create + init) + ceil(len / chunk) write txs,
   * sent `concurrency` at a time. Returns the buffer address and all signatures.
   */
  async upload(kind: number, bytes: Uint8Array, chunk: number, concurrency = 8, onChunk?: (done: number, total: number, sig: Signature) => void): Promise<{ buffer: Address; signatures: Signature[]; txBytes: number }> {
    const buf = await generateKeyPairSigner();
    const space = bufferSpace(bytes.length);
    const lamports = await this.rpc.getMinimumBalanceForRentExemption(BigInt(space)).send();
    const first = await this.send([createAccountIx(this.payer, buf, lamports, space, this.programId), initProofBufferIx(this.programId, this.payer, buf.address, kind, bytes.length)]);
    const sigs: Signature[] = [first.signature];
    let txBytes = first.bytes;
    const offsets: number[] = [];
    for (let o = 0; o < bytes.length; o += chunk) offsets.push(o);
    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < offsets.length) {
        const o = offsets[next++]!;
        const r = await this.send([writeProofChunkIx(this.programId, this.payer, buf.address, o, bytes.subarray(o, Math.min(o + chunk, bytes.length)))]);
        sigs.push(r.signature);
        txBytes += r.bytes;
        onChunk?.(++done, offsets.length, r.signature);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, offsets.length) }, worker));
    return { buffer: buf.address, signatures: sigs, txBytes };
  }
}
