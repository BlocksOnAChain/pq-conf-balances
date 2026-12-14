/** Shared localnet setup for the TypeScript docs examples. Localnet only. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { airdropFactory, createSolanaRpc, createSolanaRpcSubscriptions, generateKeyPairSigner, getAddressDecoder, type Address } from "@solana/kit";
import { createLocalAttestor, createPqcbClient, fromHex, type PqcbClient, type PqcbCore } from "@pqcb/sdk";
import { loadNodeCore, fileStore } from "@pqcb/sdk/node";

// Compiled to apps/docs/.examples-dist/, three levels below the repo root.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export interface Ctx {
  core: PqcbCore;
  client: PqcbClient;
  payer: Awaited<ReturnType<typeof generateKeyPairSigner>>;
  auditorSeed: Uint8Array;
  [k: string]: unknown;
}

export async function localnet(): Promise<Ctx> {
  const rpc = createSolanaRpc("http://127.0.0.1:8899");
  const rpcSubscriptions = createSolanaRpcSubscriptions("ws://127.0.0.1:8900");
  const core = loadNodeCore();
  const kp = Uint8Array.from(JSON.parse(readFileSync(path.join(repo, "target/deploy/pqcb_program-keypair.json"), "utf8")) as number[]);
  const programId = getAddressDecoder().decode(kp.slice(32, 64)) as Address;
  // Attestor key and auditor shares written by `pnpm pqcb demo e2e` (localnet throwaway keys).
  const st = JSON.parse(readFileSync(path.join(repo, ".pqcb/localnet.json"), "utf8")) as { attestor: string; auditorShares: string[] };
  const auditorSeed = core.combineShares(fromHex(st.auditorShares[0]!), fromHex(st.auditorShares[2]!));
  const payer = await generateKeyPairSigner();
  const drop = airdropFactory({ rpc, rpcSubscriptions } as never) as unknown as (c: { recipientAddress: Address; lamports: bigint; commitment: "confirmed" }) => Promise<string>;
  await drop({ recipientAddress: payer.address, lamports: 100_000_000_000n, commitment: "confirmed" });
  const attestor = await createLocalAttestor(core, programId, fromHex(st.attestor));
  const client = createPqcbClient({
    rpc,
    rpcSubscriptions,
    programId,
    core,
    payer,
    attestor,
    store: fileStore(path.join(repo, ".pqcb/wallets-docs.json")),
    auditorPublicKey: core.viewPublicKey(auditorSeed),
  });
  return { core, client, payer, auditorSeed };
}
