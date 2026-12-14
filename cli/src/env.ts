/** Localnet environment for the CLI: RPC, program ids, demo state file, funded payer. */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  airdropFactory,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  getAddressDecoder,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { fromHex, toHex, type PqcbCore } from "@pqcb/sdk";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const RPC_URL = process.env.PQCB_RPC ?? "http://127.0.0.1:8899";
export const WS_URL = process.env.PQCB_WS ?? "ws://127.0.0.1:8900";
export const STATE_PATH = path.join(REPO, ".pqcb/localnet.json");

/** Localnet only tonight (D-003): refuse anything that is not a loopback RPC. */
export function assertLocal() {
  const host = new URL(RPC_URL).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error(`refusing non-local RPC ${RPC_URL} (localnet only)`);
}

export function explorerTx(sig: string): string {
  return `https://explorer.solana.com/tx/${sig}?cluster=custom&customUrl=${encodeURIComponent(RPC_URL)}`;
}
export function explorerAddr(a: string): string {
  return `https://explorer.solana.com/address/${a}?cluster=custom&customUrl=${encodeURIComponent(RPC_URL)}`;
}

export function programIdFromKeypair(file: string): Address {
  const bytes = Uint8Array.from(JSON.parse(readFileSync(file, "utf8")) as number[]);
  return getAddressDecoder().decode(bytes.slice(32, 64));
}

export const PROGRAM_ID = (): Address => (process.env.PQCB_PROGRAM_ID as Address) ?? programIdFromKeypair(path.join(REPO, "target/deploy/pqcb_program-keypair.json"));
export const FORGE_PROGRAM_ID = (): Address => programIdFromKeypair(path.join(REPO, "target/deploy-forge/pqcb_program-keypair.json"));

export function rpcs() {
  assertLocal();
  return { rpc: createSolanaRpc(RPC_URL), rpcSubscriptions: createSolanaRpcSubscriptions(WS_URL) };
}

export interface DemoState {
  programId: string;
  payer: string; // hex private key bytes
  attestor: string;
  auditorShares: string[]; // 3 × 33-byte shares, hex
  underlyingMint?: string;
  mintConfig?: string;
  accounts?: Record<string, { address: string; owner: string; ownerKey: string; token: string }>;
  [k: string]: unknown;
}

export function readState(): DemoState | null {
  return existsSync(STATE_PATH) ? (JSON.parse(readFileSync(STATE_PATH, "utf8")) as DemoState) : null;
}
export function writeState(s: DemoState) {
  mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(s, null, 2));
}

export async function signerFromHex(h: string): Promise<KeyPairSigner> {
  return createKeyPairSignerFromPrivateKeyBytes(fromHex(h));
}
export const newSecretHex = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

export async function airdrop(rpc: ReturnType<typeof rpcs>["rpc"], rpcSubscriptions: ReturnType<typeof rpcs>["rpcSubscriptions"], to: Address, sol: number) {
  const drop = airdropFactory({ rpc, rpcSubscriptions } as never) as unknown as (c: { recipientAddress: Address; lamports: bigint; commitment: "confirmed" }) => Promise<string>;
  await drop({ recipientAddress: to, lamports: BigInt(sol) * 1_000_000_000n, commitment: "confirmed" });
}

/** Auditor seed from two of its three demo shares (SPEC §10 "Demo key shares"). */
export function auditorSeed(core: PqcbCore, shares: string[]): Uint8Array {
  return core.combineShares(fromHex(shares[0]!), fromHex(shares[2]!));
}
