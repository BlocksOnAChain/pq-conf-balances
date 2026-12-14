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
  setTransactionMessageLifetimeUsingBlockhash,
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

function describe(err: unknown, programId: Address, logs: string[]): PqcbTxError {
  const code = customCode(err);
  // Custom codes only count as pqcb errors if the failing program is pqcb.
  const failedPqcb = logs.some((l) => l.startsWith(`Program ${programId} failed`));
  const name = code !== null && failedPqcb && code < ERRORS.length ? ERRORS[code]! : JSON.stringify(err, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
  return new PqcbTxError(name, failedPqcb ? code : null, logs, err);
}

export class Sender {
  private sendAndConfirm: ReturnType<typeof sendAndConfirmTransactionFactory>;
  constructor(
    public rpc: SolanaRpc,
    rpcSubscriptions: SolanaRpcSubscriptions,
    public payer: TransactionSigner,
    public programId: Address,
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
  async send(ixs: Instruction[], opts: { readCu?: boolean; landFailures?: boolean } = {}): Promise<SentTx> {
    const bh = await this.latestBlockhash();
    const msg = pipe(
      createTransactionMessage({ version: "legacy" }),
      (m) => setTransactionMessageFeePayerSigner(this.payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(bh as never, m),
      (m) => appendTransactionMessageInstructions(ixs as never, m),
    );
    const tx = await signTransactionMessageWithSigners(msg as never);
    const wire = getBase64EncodedWireTransaction(tx as never);
    const bytes = Math.floor((wire.length * 3) / 4) - (wire.endsWith("==") ? 2 : wire.endsWith("=") ? 1 : 0);
    const sim = await this.rpc
      .simulateTransaction(wire, { encoding: "base64", commitment: "confirmed", replaceRecentBlockhash: false, sigVerify: false })
      .send();
    const logs = (sim.value.logs ?? []) as string[];
    if (sim.value.err) {
      const err = describe(sim.value.err, this.programId, logs);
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
      if (t?.meta?.err) throw describe(t.meta.err, this.programId, (t.meta.logMessages ?? []) as string[]);
      computeUnits = Number(t?.meta?.computeUnitsConsumed ?? computeUnits);
      finalLogs = (t?.meta?.logMessages ?? logs) as string[];
    }
    return { signature, computeUnits, logs: finalLogs, bytes };
  }

  async getTx(signature: Signature) {
    for (let i = 0; i < 20; i++) {
      const t = await this.rpc.getTransaction(signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }).send();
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
