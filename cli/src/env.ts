/**
 * CLI environment: RPC, cluster guard, program ids, demo state file, funded payer.
 *
 * Clusters: localnet (loopback RPC, default) and devnet (RPC must report devnet's genesis hash).
 * Mainnet and anything else are refused (sdk/src/cluster.ts).
 *   PQCB_RPC     RPC URL (default http://127.0.0.1:8899); PQCB_WS defaults to the matching ws URL
 *   PQCB_FUNDER  devnet only: keypair file that funds each run's burner payer (there is no airdrop)
 *   PQCB_FUND_LAMPORTS  devnet only: lamports sent to the burner payer (default 1 SOL)
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  airdropFactory,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  AccountRole,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  getAddressDecoder,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { DEVNET_PROGRAM_ID, detectCluster, explorerUrl, fromHex, redactUrl, toHex, wsUrlFor, type Cluster, type PqcbCore } from "@pqcb/sdk";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const RPC_URL = process.env.PQCB_RPC ?? "http://127.0.0.1:8899";
export const WS_URL = process.env.PQCB_WS ?? wsUrlFor(RPC_URL);

/** PQCB_TX_VERSION=1 sends v1 (4,096-byte) transactions; devnet accepts them, localnet 3.1.14 does not. */
export const txVersion = (): "legacy" | 1 => (process.env.PQCB_TX_VERSION === "1" ? 1 : "legacy");

let cluster: Cluster | null = null;
/** Must run before any RPC use: localnet (loopback) or devnet (genesis hash); refuses the rest. */
export async function initCluster(): Promise<Cluster> {
  cluster = await detectCluster(RPC_URL);
  return cluster;
}
export function currentCluster(): Cluster {
  if (!cluster) throw new Error("pqcb: cluster not checked yet (initCluster)");
  return cluster;
}
export const rpcLabel = () => `${currentCluster()} (${redactUrl(RPC_URL)})`;
export const statePath = () => path.join(REPO, `.pqcb/${currentCluster()}.json`);

export function explorerTx(sig: string): string {
  return explorerUrl("tx", sig, currentCluster(), RPC_URL);
}
export function explorerAddr(a: string): string {
  return explorerUrl("address", a, currentCluster(), RPC_URL);
}

export function programIdFromKeypair(file: string): Address {
  const bytes = Uint8Array.from(JSON.parse(readFileSync(file, "utf8")) as number[]);
  return getAddressDecoder().decode(bytes.slice(32, 64));
}

export const PROGRAM_ID = (): Address =>
  (process.env.PQCB_PROGRAM_ID as Address) ?? (currentCluster() === "devnet" ? DEVNET_PROGRAM_ID : programIdFromKeypair(path.join(REPO, "target/deploy/pqcb_program-keypair.json")));
/**
 * The streaming verifier program (D-035). Localnet: target/deploy-verifier (pnpm build:program).
 * Devnet: not deployed yet (step 3); set PQCB_VERIFIER_ID once it is.
 */
export const VERIFIER_ID = (): Address => {
  if (process.env.PQCB_VERIFIER_ID) return process.env.PQCB_VERIFIER_ID as Address;
  if (currentCluster() === "devnet") throw new Error("set PQCB_VERIFIER_ID: the streaming verifier is not deployed to devnet yet (D-035)");
  return programIdFromKeypair(path.join(REPO, "target/deploy-verifier/pqcb_stream_verifier-keypair.json"));
};
/** The test-only build (feature "test-forge") is never deployed to devnet. */
export const FORGE_PROGRAM_ID = (): Address => {
  if (currentCluster() !== "localnet") throw new Error("pqcb demo forge is localnet-only: the test-forge build is not deployed to devnet");
  return programIdFromKeypair(path.join(REPO, "target/deploy-forge/pqcb_program-keypair.json"));
};

export function rpcs() {
  currentCluster();
  return { rpc: createSolanaRpc(RPC_URL), rpcSubscriptions: createSolanaRpcSubscriptions(WS_URL) };
}

export interface DemoState {
  programId: string;
  payer: string; // hex private key bytes
  auditorShares: string[]; // 3 × 33-byte shares, hex
  underlyingMint?: string;
  mintConfig?: string;
  accounts?: Record<string, { address: string; owner: string; ownerKey: string; token: string }>;
  [k: string]: unknown;
}

export function readState(): DemoState | null {
  return existsSync(statePath()) ? (JSON.parse(readFileSync(statePath(), "utf8")) as DemoState) : null;
}
export function writeState(s: DemoState) {
  mkdirSync(path.dirname(statePath()), { recursive: true });
  writeFileSync(statePath(), JSON.stringify(s, null, 2));
}

export async function signerFromHex(h: string): Promise<KeyPairSigner> {
  return createKeyPairSignerFromPrivateKeyBytes(fromHex(h));
}
export const newSecretHex = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

type Rpc = ReturnType<typeof rpcs>["rpc"];

async function funder(): Promise<KeyPairSigner> {
  const f = process.env.PQCB_FUNDER;
  if (!f) throw new Error("devnet: set PQCB_FUNDER to a funded keypair file (there is no airdrop on devnet in this kit)");
  return createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(f, "utf8")) as number[]));
}

/** System transfer, polled to confirmation (no websocket needed). */
async function transferLamports(rpc: Rpc, from: KeyPairSigner, to: Address, lamports: bigint): Promise<string> {
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true);
  new DataView(data.buffer).setBigUint64(4, lamports, true);
  const ix = { programAddress: "11111111111111111111111111111111" as Address, accounts: [{ address: from.address, role: AccountRole.WRITABLE_SIGNER, signer: from }, { address: to, role: AccountRole.WRITABLE }], data };
  const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const msg = pipe(createTransactionMessage({ version: "legacy" }), (m) => setTransactionMessageFeePayerSigner(from, m), (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m), (m) => appendTransactionMessageInstructions([ix as never], m));
  const tx = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(tx);
  const wire = getBase64EncodedWireTransaction(tx);
  for (let i = 0; i < 60; i++) {
    if (i % 10 === 0) await rpc.sendTransaction(wire, { encoding: "base64" }).send();
    await new Promise((r) => setTimeout(r, 1000));
    const st = (await rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st?.err) throw new Error(`transfer ${sig} failed`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
  }
  throw new Error(`transfer ${sig} not confirmed`);
}

/** localnet: airdrop `sol` SOL. devnet: transfer PQCB_FUND_LAMPORTS (default 1 SOL) from PQCB_FUNDER. */
export async function airdrop(rpc: Rpc, rpcSubscriptions: ReturnType<typeof rpcs>["rpcSubscriptions"], to: Address, sol: number): Promise<bigint> {
  if (currentCluster() === "devnet") {
    const lamports = BigInt(process.env.PQCB_FUND_LAMPORTS ?? "1000000000");
    await transferLamports(rpc, await funder(), to, lamports);
    return lamports;
  }
  const drop = airdropFactory({ rpc, rpcSubscriptions } as never) as unknown as (c: { recipientAddress: Address; lamports: bigint; commitment: "confirmed" }) => Promise<string>;
  await drop({ recipientAddress: to, lamports: BigInt(sol) * 1_000_000_000n, commitment: "confirmed" });
  return BigInt(sol) * 1_000_000_000n;
}

/** devnet: send what is left on a burner payer back to PQCB_FUNDER. Returns lamports returned. */
export async function sweepBack(rpc: Rpc, payer: KeyPairSigner): Promise<bigint> {
  if (currentCluster() !== "devnet") return 0n;
  const bal = (await rpc.getBalance(payer.address, { commitment: "confirmed" }).send()).value;
  const back = BigInt(bal) - 5000n;
  if (back <= 0n) return 0n;
  await transferLamports(rpc, payer, (await funder()).address, back);
  return back;
}

/** Auditor seed from two of its three demo shares (SPEC §10 "Demo key shares"). */
export function auditorSeed(core: PqcbCore, shares: string[]): Uint8Array {
  return core.combineShares(fromHex(shares[0]!), fromHex(shares[2]!));
}
