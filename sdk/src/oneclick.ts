/**
 * One-click operations (Stage 2c, DECISIONS D-048): the wallet approves once and a per-operation
 * session key pays for every upload and verification transaction.
 *
 * - The session key is a fresh Ed25519 key from `generateKeyPairSigner()` (@solana/kit 8.6: WebCrypto
 *   `crypto.subtle.generateKey`, non-extractable). It is never derived from a wallet signature or
 *   the seed, lives in memory for one operation and is never stored.
 * - The wallet funds it with an exact budget (`oneClickBudget`) in one signing request, together with
 *   any owner-signed transaction the operation needs (OpenChannel for a first transfer to a new
 *   recipient). When the operation ends, the session key closes what it opened and sends every
 *   remaining lamport back to the wallet (`sweep`), signing that itself.
 * - Every account the session key creates (verify session, channel buffer) records the wallet as
 *   its refund address (D-050): its rent goes to the wallet when it is consumed or closed, and the
 *   wallet can close it itself after the page closed (`client.recoverAbandoned`). What is lost with
 *   an abandoned session key is its own leftover: at most the fee budget.
 * - The session key can only pay fees and rent: spend authority is the STARK proof, and every
 *   owner-only instruction checks the account owner (D-048 lists the code).
 *
 * Proposal · devnet demo · not audited.
 */
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getTransactionEncoder,
  isSolanaError,
  pipe,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type Signature,
  type Transaction,
  type TransactionSigner,
} from "@solana/kit";
import { concat, toB64, u32, u64 } from "./bytes.js";
import { SYSTEM_PROGRAM } from "./constants.js";
import type { SolanaRpc } from "./tx.js";

// ------------------------------------------------------------------ wallet interface

/**
 * What the SDK needs from a wallet for one-click operations: its address and one signing request
 * that covers several transactions. `signTransactions` receives serialized (wire) transactions and
 * returns them signed, in the same order. A wallet may return a modified transaction (wallet-standard
 * `SolanaSignTransactionOutput`); the SDK sends what the wallet returns.
 */
export interface OneClickWallet {
  readonly address: Address;
  signTransactions(transactions: readonly Uint8Array[]): Promise<readonly Uint8Array[]>;
}

/** Structural copy of a wallet-standard `WalletAccount` (@wallet-standard/base): the fields used here. */
export interface WalletStandardAccountLike {
  readonly address: string;
  readonly publicKey: Uint8Array;
  readonly chains: readonly string[];
  readonly features: readonly string[];
}

/**
 * Structural copy of the wallet-standard `solana:signTransaction` feature
 * (@solana/wallet-standard-features 1.5.0, signTransaction.d.ts): `signTransaction(...inputs)` takes
 * any number of inputs in one call and returns one output per input.
 */
export interface WalletStandardSignTransactionFeatureLike {
  readonly version: string;
  readonly supportedTransactionVersions: readonly ("legacy" | 0 | 1)[];
  signTransaction(...inputs: readonly { account: WalletStandardAccountLike; transaction: Uint8Array; chain?: string }[]): Promise<readonly { signedTransaction: Uint8Array }[]>;
}

/**
 * A `OneClickWallet` over a wallet-standard account and its `solana:signTransaction` feature. Every
 * `signTransactions` call is exactly one `signTransaction(...inputs)` request to the wallet. The
 * transactions the SDK asks a wallet to sign are legacy transactions, which the feature must list.
 *
 * Note: @solana/react 8.7's `useWalletAccountTransactionSigner` signs one transaction per call and
 * throws `SOLANA_ERROR__SIGNER__WALLET_MULTISIGN_UNIMPLEMENTED` for more, so pass the feature itself.
 */
export function walletStandardSigner(a: { account: WalletStandardAccountLike; feature: WalletStandardSignTransactionFeatureLike; chain: `solana:${string}` }): OneClickWallet {
  if (!a.feature.supportedTransactionVersions.includes("legacy")) throw new Error("pqcb: the wallet's solana:signTransaction feature does not support legacy transactions");
  return {
    address: address(a.account.address),
    async signTransactions(transactions) {
      const out = await a.feature.signTransaction(...transactions.map((transaction) => ({ account: a.account, transaction, chain: a.chain })));
      if (out.length !== transactions.length) throw new Error(`pqcb: the wallet returned ${out.length} transactions for ${transactions.length}`);
      return out.map((o) => o.signedTransaction);
    },
  };
}

/** Requests (pop-ups) and transactions a keypair-backed test wallet has signed. */
export interface WalletRequestLog {
  requests: number;
  transactions: number;
}

/**
 * TEST AND SCRIPT USE ONLY (CLI `demo oneclick`, SDK tests): a wallet-standard account and
 * `solana:signTransaction` feature backed by a local keypair, which signs without asking and counts
 * every request. Not a wallet: a real app passes the user's wallet-standard wallet.
 */
export function keypairWalletStandard(signer: KeyPairSigner, chain: `solana:${string}` = "solana:devnet") {
  const log: WalletRequestLog = { requests: 0, transactions: 0 };
  const account: WalletStandardAccountLike = { address: signer.address, publicKey: new Uint8Array(32), chains: [chain], features: ["solana:signTransaction"] };
  const feature: WalletStandardSignTransactionFeatureLike = {
    version: "1.0.0",
    supportedTransactionVersions: ["legacy", 0],
    async signTransaction(...inputs) {
      log.requests++;
      log.transactions += inputs.length;
      const out = [];
      for (const input of inputs) {
        const tx = getTransactionDecoder().decode(input.transaction);
        const [sigs] = await signer.signTransactions([tx as never]);
        out.push({ signedTransaction: new Uint8Array(getTransactionEncoder().encode({ ...tx, signatures: { ...tx.signatures, ...sigs } } as Transaction)) });
      }
      return out;
    },
  };
  return { account, feature, log, wallet: walletStandardSigner({ account, feature, chain }) };
}

// ------------------------------------------------------------------ budget

/** Signatures of fee headroom on top of the plan; see `oneClickBudget`. */
export const ONE_CLICK_MARGIN_SIGNATURES = 10;

export interface OneClickBudget {
  /** Fee per signature, read from the cluster (`getFeeForMessage` of a one-signature message). */
  lamportsPerSignature: bigint;
  /** Signatures of every transaction the plan sends from the session key. */
  plannedSignatures: number;
  /** One close per account the session key creates, used only if the operation fails. */
  cleanupSignatures: number;
  /** The sweep that returns the remainder to the wallet. */
  sweepSignatures: number;
  marginSignatures: number;
  fees: bigint;
  /**
   * Rent the session key pays out: the verify session plus the channel buffer, if any. Each rent
   * goes back to the wallet (the accounts' refund address, D-050) when the account is closed.
   */
  peakRent: bigint;
  /** Rent-exempt minimum of a 0-byte account: the session key must stay at 0 or above it. */
  rentFloor: bigint;
  total: bigint;
}

/**
 * The exact budget of one operation:
 *   total = lamportsPerSignature × (planned + cleanup + 1 sweep + margin) + peakRent + rentFloor.
 * There is no prioritization fee: the SDK sets no compute-unit price, and a transaction's fee is
 * signatures × lamports_per_signature + prioritization fee (agave solana-fee 4.3.2 `calculate_fee_details`).
 * The margin (10 signatures, 50,000 lamports at 5,000 per signature) covers verification cranks beyond
 * the plan (the client cranks at most 8 times) and a transaction that lands but fails. Everything
 * unspent is swept back to the wallet at the end.
 */
export function oneClickBudget(i: { lamportsPerSignature: bigint; plannedSignatures: number; cleanupSignatures: number; peakRent: bigint; rentFloor: bigint; marginSignatures?: number }): OneClickBudget {
  for (const n of [i.plannedSignatures, i.cleanupSignatures, i.marginSignatures ?? 0]) if (!Number.isInteger(n) || n < 0) throw new Error("pqcb: signature counts must be non-negative integers");
  if (i.lamportsPerSignature <= 0n || i.peakRent < 0n || i.rentFloor < 0n) throw new Error("pqcb: invalid budget inputs");
  const marginSignatures = i.marginSignatures ?? ONE_CLICK_MARGIN_SIGNATURES;
  const sweepSignatures = 1;
  const fees = i.lamportsPerSignature * BigInt(i.plannedSignatures + i.cleanupSignatures + sweepSignatures + marginSignatures);
  return {
    lamportsPerSignature: i.lamportsPerSignature,
    plannedSignatures: i.plannedSignatures,
    cleanupSignatures: i.cleanupSignatures,
    sweepSignatures,
    marginSignatures,
    fees,
    peakRent: i.peakRent,
    rentFloor: i.rentFloor,
    total: fees + i.peakRent + i.rentFloor,
  };
}

// ------------------------------------------------------------------ transactions

/** SystemProgram::Transfer (instruction index 2). */
export function transferSolIx(from: TransactionSigner, to: Address, lamports: bigint): Instruction {
  return {
    programAddress: SYSTEM_PROGRAM,
    accounts: [{ address: from.address, role: AccountRole.WRITABLE_SIGNER, signer: from } as never, { address: to, role: AccountRole.WRITABLE }],
    data: concat(u32(2), u64(lamports)),
  };
}

export interface Blockhash {
  blockhash: string;
  lastValidBlockHeight: bigint;
}

/**
 * A legacy transaction for the wallet to sign (fee payer = the wallet), serialized with empty
 * signature slots. Legacy, because wallet-standard wallets list "legacy" in
 * `supportedTransactionVersions`; the session key's own transactions use the client's format.
 */
export function walletTransaction(wallet: Address, ixs: Instruction[], bh: Blockhash): { wire: Uint8Array; messageBytes: Uint8Array } {
  const msg = pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayer(wallet, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh as never, m),
    (m) => appendTransactionMessageInstructions(ixs as never, m),
  );
  const tx = compileTransaction(msg as never) as Transaction;
  return { wire: new Uint8Array(getTransactionEncoder().encode(tx)), messageBytes: new Uint8Array(tx.messageBytes) };
}

/** A wallet-side signer object for building instructions whose signer is the wallet. */
export const walletSignerOf = (wallet: Address): TransactionSigner => createNoopSigner(wallet);

/** Fee the cluster charges for a message (Solana RPC `getFeeForMessage`). */
export async function feeForMessage(rpc: SolanaRpc, messageBytes: Uint8Array): Promise<bigint> {
  const { value } = await rpc.getFeeForMessage(toB64(messageBytes) as never, { commitment: "confirmed" }).send();
  if (value === null || value === undefined) throw new Error("pqcb: getFeeForMessage returned no fee (blockhash expired?)");
  return BigInt(value);
}

/** Recent-blockhash lifetime token of a wire transaction (what the wallet actually signed). */
export function lifetimeTokenOf(wire: Uint8Array): string {
  const tx = getTransactionDecoder().decode(wire);
  return getCompiledTransactionMessageDecoder().decode(tx.messageBytes).lifetimeToken;
}

/** True if the transaction carries a signature for `signer`. */
export function hasSignatureOf(wire: Uint8Array, signer: Address): boolean {
  const tx = getTransactionDecoder().decode(wire);
  const s = (tx.signatures as Record<string, Uint8Array | null>)[signer];
  return !!s && s.some((b) => b !== 0);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The wire transaction's blockhash is no longer valid (Solana RPC `isBlockhashValid`). */
export class BlockhashExpiredError extends Error {
  constructor(public signature: Signature) {
    super(`pqcb: transaction ${signature} expired before it landed (blockhash no longer valid)`);
    this.name = "BlockhashExpiredError";
  }
}

/**
 * Simulate (sigVerify off, to surface errors without sending), send, and wait for `confirmed`.
 * Re-sends every 2 s while the blockhash is valid; throws BlockhashExpiredError once it is not and
 * the transaction has not landed. `minContextSlot`: the simulating node must have seen that slot
 * (as `Sender.sendAfter`, D-031/D-037); a lagging node is retried.
 */
export async function sendWireAndConfirm(
  rpc: SolanaRpc,
  wire: Uint8Array,
  opts: { describeError?: (err: unknown, logs: string[]) => Error; minContextSlot?: bigint } = {},
): Promise<Signature> {
  const describeError = opts.describeError ?? ((e: unknown) => new Error(`pqcb: transaction failed: ${JSON.stringify(e, (_k, v) => (typeof v === "bigint" ? Number(v) : v))}`));
  const b64 = toB64(wire);
  const signature = getSignatureFromTransaction(getTransactionDecoder().decode(wire) as never);
  const token = lifetimeTokenOf(wire);
  const valid = async () => (await rpc.isBlockhashValid(token as never, { commitment: "confirmed" }).send()).value;
  for (let t = 1; ; t++) {
    let sim;
    try {
      sim = await rpc
        .simulateTransaction(b64 as never, { encoding: "base64", commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: false, ...(opts.minContextSlot !== undefined ? { minContextSlot: opts.minContextSlot as never } : {}) })
        .send();
    } catch (e) {
      if (t < 5 && isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED)) {
        await sleep(300 + 200 * t);
        continue;
      }
      throw e;
    }
    if (!sim.value.err) break;
    if (sim.value.err === "BlockhashNotFound") {
      if (!(await valid())) throw new BlockhashExpiredError(signature);
      if (t < 5) {
        await sleep(1_000);
        continue;
      }
    }
    throw describeError(sim.value.err, (sim.value.logs ?? []) as string[]);
  }
  const send = () => rpc.sendTransaction(b64 as never, { encoding: "base64", skipPreflight: true }).send().catch(() => undefined);
  await send();
  for (let i = 1; ; i++) {
    await sleep(500);
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    const st = value[0];
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
      if (st.err) throw describeError(st.err, []);
      return signature;
    }
    if (i % 4 === 0) {
      if (!(await valid())) {
        const again = (await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }).send()).value[0];
        if (again && (again.confirmationStatus === "confirmed" || again.confirmationStatus === "finalized")) {
          if (again.err) throw describeError(again.err, []);
          return signature;
        }
        throw new BlockhashExpiredError(signature);
      }
      await send();
    }
  }
}

/** Balance read from a node that has processed at least `minContextSlot` (retried while it lags). */
export async function balanceAt(rpc: SolanaRpc, account: Address, minContextSlot?: bigint): Promise<bigint> {
  for (let t = 1; ; t++) {
    try {
      return BigInt((await rpc.getBalance(account, { commitment: "confirmed", ...(minContextSlot !== undefined ? { minContextSlot: minContextSlot as never } : {}) }).send()).value);
    } catch (e) {
      if (t >= 6 || !isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED)) throw e;
      await sleep(400 * t);
    }
  }
}

/** Slot at which a confirmed transaction landed (undefined if the RPC does not say). */
export async function slotOf(rpc: SolanaRpc, signature: Signature): Promise<bigint | undefined> {
  const st = (await rpc.getSignatureStatuses([signature]).send()).value[0];
  return st?.slot !== undefined && st?.slot !== null ? BigInt(st.slot) : undefined;
}

/**
 * Send everything the session key holds back to `to`, signed by the session key. Builds the
 * one-transfer message, asks the cluster its fee (`getFeeForMessage`), and transfers
 * balance − fee, so the session key ends at 0 lamports (an account with 0 lamports no longer
 * exists; Agave allows any account to move to that state, svm rent-state `transition_allowed`).
 * Returns the refunded lamports (0 if the balance does not cover the fee).
 */
export async function sweep(rpc: SolanaRpc, session: KeyPairSigner, to: Address, minContextSlot?: bigint): Promise<{ refunded: bigint; signature: Signature | null; fee: bigint }> {
  // The balance is read from a node that has seen `minContextSlot` (the session key's last
  // transaction), so a lagging RPC node cannot hide a refund that already landed (D-037).
  const balance = (slot?: bigint) => balanceAt(rpc, session.address, slot);
  let refunded = 0n;
  let signature: Signature | null = null;
  let fee = 0n;
  let slot = minContextSlot;
  for (let round = 0; round < 3; round++) {
    const bal = await balance(slot);
    if (bal === 0n) break;
    const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const build = (lamports: bigint) =>
      pipe(
        createTransactionMessage({ version: "legacy" }),
        (m) => setTransactionMessageFeePayerSigner(session, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(bh as never, m),
        (m) => appendTransactionMessageInstructions([transferSolIx(session, to, lamports)] as never, m),
      );
    fee = await feeForMessage(rpc, new Uint8Array((compileTransaction(build(0n) as never) as Transaction).messageBytes));
    if (bal <= fee) break;
    const signed = await signTransactionMessageWithSigners(build(bal - fee) as never);
    signature = await sendWireAndConfirm(rpc, new Uint8Array(getTransactionEncoder().encode(signed as never)));
    refunded += bal - fee;
    slot = (await slotOf(rpc, signature)) ?? slot;
  }
  return { refunded, signature, fee };
}

/** What a one-click operation did, from measurements (pop-ups, budget, spend, refund). */
export interface OneClickReport {
  sessionKey: Address;
  /** Signing requests sent to the wallet (each is one pop-up in a wallet that signs several transactions per request). */
  walletRequests: number;
  /** Transactions the wallet signed over all requests. */
  walletTransactions: number;
  budget: OneClickBudget;
  /** Lamports the session key received (the budget). */
  funded: bigint;
  /** Lamports returned to the wallet by the sweep. */
  refunded: bigint;
  /** Rent the programs sent straight to the wallet when the verify session and channel buffer were consumed or closed (D-050). */
  rentReturned: bigint;
  /** funded − refunded − rentReturned: fees the session key paid, including the sweep's own fee. */
  spent: bigint;
  /** Transactions the session key signed and paid for, including the sweep. */
  sessionTransactions: number;
  /** Fees of the transactions the wallet paid for (funding, OpenChannel). */
  walletFees: bigint;
  fundingSignature: Signature;
  openChannelSignature?: Signature;
  sweepSignature: Signature | null;
  /** The session key's balance after the sweep (0 when everything was returned). */
  finalSessionLamports: bigint;
}

/** Options of a one-click operation (`client.transfer / applyPending / withdraw`). */
export interface OneClickOptions {
  wallet: OneClickWallet;
  /** Called once the session key and its budget are known, before the wallet is asked to sign. */
  onSession?: (s: { sessionKey: Address; budget: OneClickBudget }) => void;
  /** Abort between transactions: the session key then closes what it opened and sweeps. */
  signal?: AbortSignal;
}

/** A one-click operation failed. The session key closed what it could and swept; `report` says what came back. */
export class OneClickError extends Error {
  constructor(
    public cause: unknown,
    public report: Partial<OneClickReport>,
  ) {
    super(`${cause instanceof Error ? cause.message : String(cause)} (one-click: ${report.refunded ?? 0n} lamports returned to the wallet, session key left with ${report.finalSessionLamports ?? "?"})`);
    this.name = "OneClickError";
  }
}
