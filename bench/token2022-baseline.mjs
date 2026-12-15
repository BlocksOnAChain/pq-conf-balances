// Token-2022 Confidential Transfers baseline, measured on the same cluster as pqcb (localnet or devnet).
// Drives the spl-token CLI's confidential-transfer commands, then reads every transaction the
// fee payer signed for each step: count, serialized bytes, and meta.computeUnitsConsumed.
// Also saves one real ElGamal ciphertext + range-proof context for demo scene 1.
//
// Usage: node bench/token2022-baseline.mjs [spl-token binary]
//   localnet (default): validator on 127.0.0.1:8899, accounts funded by airdrop.
//   devnet: PQCB_RPC=<devnet rpc> PQCB_FUNDER=<keypair.json>; accounts are funded by transfer from
//   PQCB_FUNDER; the RPC must report devnet's genesis hash (mainnet refused). Writes
//   baseline_token2022_ct_devnet and bench/token2022-sample-devnet.json.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const URL_ = process.env.PQCB_RPC ?? "http://127.0.0.1:8899";
const LOCAL = ["127.0.0.1", "localhost", "::1"].includes(new URL(URL_).hostname);
const CLUSTER = LOCAL ? "localnet" : "devnet";
const dir = path.join(repo, LOCAL ? ".pqcb/t22" : ".pqcb/t22-devnet");
mkdirSync(dir, { recursive: true });

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const rpc = async (method, params) => {
  const r = await fetch(URL_, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  return j.result;
};

const kp = (name) => {
  const f = path.join(dir, `${name}.json`);
  if (!existsSync(f)) sh("solana-keygen", ["new", "--no-bip39-passphrase", "--silent", "--force", "-o", f]);
  return { file: f, pubkey: sh("solana-keygen", ["pubkey", f]).trim() };
};

if (!LOCAL && (await rpc("getGenesisHash", [])) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("refusing: PQCB_RPC is neither loopback nor devnet");
const redact = (x) => String(x).replaceAll(URL_, LOCAL ? URL_ : "<devnet rpc>").replace(/api-key=[A-Za-z0-9_-]+/g, "api-key=REDACTED");

/** devnet: fund an address from PQCB_FUNDER with a system transfer (no airdrop). */
async function fund(to, lamports) {
  const { createRequire } = await import("node:module");
  const req = createRequire(path.join(repo, "sdk/package.json"));
  const kit = await import(req.resolve("@solana/kit"));
  const from = await kit.createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(process.env.PQCB_FUNDER, "utf8"))));
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true);
  new DataView(data.buffer).setBigUint64(4, BigInt(lamports), true);
  const ix = { programAddress: kit.address("11111111111111111111111111111111"), accounts: [{ address: from.address, role: kit.AccountRole.WRITABLE_SIGNER, signer: from }, { address: kit.address(to), role: kit.AccountRole.WRITABLE }], data };
  const bh = (await rpc("getLatestBlockhash", [{ commitment: "confirmed" }])).value;
  const msg = kit.pipe(kit.createTransactionMessage({ version: "legacy" }), (m) => kit.setTransactionMessageFeePayerSigner(from, m), (m) => kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash: bh.blockhash, lastValidBlockHeight: BigInt(bh.lastValidBlockHeight) }, m), (m) => kit.appendTransactionMessageInstructions([ix], m));
  const tx = await kit.signTransactionMessageWithSigners(msg);
  const sig = kit.getSignatureFromTransaction(tx);
  await rpc("sendTransaction", [kit.getBase64EncodedWireTransaction(tx), { encoding: "base64" }]);
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const st = (await rpc("getSignatureStatuses", [[sig]])).value[0];
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
  }
  throw new Error("funding transfer not confirmed");
}

const payer = kp("payer");
const alice = payer; // Alice pays her own fees, so every tx of hers is signed by this key.
const bob = kp("bob");
if (LOCAL) {
  sh("solana", ["-u", URL_, "airdrop", "100", payer.pubkey]);
  sh("solana", ["-u", URL_, "airdrop", "10", bob.pubkey]);
} else {
  // Top up only what is missing (the keypairs in .pqcb/t22-devnet are reused across runs).
  const bal = async (k) => (await rpc("getBalance", [k, { commitment: "confirmed" }])).value;
  if ((await bal(payer.pubkey)) < 200_000_000) await fund(payer.pubkey, 300_000_000);
  if ((await bal(bob.pubkey)) < 30_000_000) await fund(bob.pubkey, 50_000_000);
}

const T = ["--url", URL_, "--fee-payer", payer.file, "--program-2022"];
async function sigsOf(addr) {
  const out = await rpc("getSignaturesForAddress", [addr, { limit: 1000, commitment: "confirmed" }]);
  return new Set(out.map((s) => s.signature));
}

const SPL = process.argv[2] ?? process.env.SPL_TOKEN ?? "spl-token";
async function measure(step, fn, who = payer.pubkey) {
  const before = await sigsOf(who);
  let stdout;
  try {
    stdout = fn();
  } catch (e) {
    const msg = redact(String(e.stderr ?? e.message).split("\n").find((l) => l.includes("Error")) ?? String(e));
    console.log(`${step.padEnd(10)} FAILED: ${msg.slice(0, 300)}`);
    // Keep the program log lines that say why (e.g. a ZK proof program rejection).
    const why = [...String(e.stderr ?? "").matchAll(/"([^"]*(?:failed|Error:)[^"]*)"/g)].map((m) => m[1]).filter((l) => !l.startsWith("Transaction simulation"));
    return { step, error: msg.slice(0, 300), detail: why.slice(0, 4), txs: [] };
  }
  await new Promise((r) => setTimeout(r, 1500));
  const after = await sigsOf(who);
  const fresh = [...after].filter((s) => !before.has(s));
  let bytes = 0;
  let cu = 0;
  const txs = [];
  for (const s of fresh) {
    const t = await rpc("getTransaction", [s, { encoding: "base64", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    const b = Buffer.from(t.transaction[0], "base64").length;
    bytes += b;
    cu += t.meta.computeUnitsConsumed ?? 0;
    txs.push({ signature: s, bytes: b, cu: t.meta.computeUnitsConsumed, err: t.meta.err });
  }
  console.log(`${step.padEnd(10)} ${fresh.length} txs, ${bytes} bytes, ${cu} CU`);
  return { step, tx_count: fresh.length, total_tx_bytes: bytes, cu, txs, stdout };
}

const res = {};
const mintOut = sh(SPL, [...T, "create-token", "--enable-confidential-transfers", "auto", "--decimals", "6", "--mint-authority", payer.pubkey]);
const mint = /Address:\s+(\w+)/.exec(mintOut)?.[1] ?? /Creating token (\w+)/.exec(mintOut)?.[1];
if (!mint) throw new Error(`could not parse mint from:\n${mintOut}`);
console.log("mint", mint);
const acctOut = sh(SPL, [...T, "create-account", mint, "--owner", alice.file]);
const aliceAta = /Creating account (\w+)/.exec(acctOut)?.[1];
sh(SPL, [...T, "mint", mint, "5", aliceAta, "--mint-authority", payer.file]);
const bobOut = sh(SPL, [...T, "create-account", mint, "--owner", bob.file]);
const bobAta = /Creating account (\w+)/.exec(bobOut)?.[1];

res.configure = await measure("configure", () => sh(SPL, [...T, "configure-confidential-transfer-account", "--address", aliceAta, "--owner", alice.file]));
try {
  sh(SPL, [...T, "configure-confidential-transfer-account", "--address", bobAta, "--owner", bob.file]);
} catch (e) {
  console.log(`bob configure FAILED: ${redact(String(e.stderr ?? e.message).split("\n").find((l) => l.includes("Error")) ?? e).slice(0, 200)}`);
}
res.deposit = await measure("deposit", () => sh(SPL, [...T, "deposit-confidential-tokens", mint, "1", "--address", aliceAta, "--owner", alice.file]));
res.apply = await measure("apply", () => sh(SPL, [...T, "apply-pending-balance", "--address", aliceAta, "--owner", alice.file]));
res.transfer = await measure("transfer", () => sh(SPL, [...T, "transfer", mint, "0.25", bobAta, "--confidential", "--from", aliceAta, "--owner", alice.file]));
res.withdraw = await measure("withdraw", () => sh(SPL, [...T, "withdraw-confidential-tokens", mint, "0.04", "--address", aliceAta, "--owner", alice.file]));

// Scene 1 sample: Bob's token account data after the transfer (pending balance ciphertexts).
const bobInfo = await rpc("getAccountInfo", [res.transfer.error ? aliceAta : bobAta, { encoding: "jsonParsed", commitment: "confirmed" }]);
const sample = {
  note: `Real Token-2022 account on ${CLUSTER} after a confidential transfer (decoded by the RPC's jsonParsed encoder)`,
  cluster: CLUSTER,
  mint,
  account: bobAta,
  transfer_signatures: (res.transfer.txs ?? []).map((t) => t.signature),
  parsed: bobInfo.value?.data?.parsed ?? null,
};

const resultsPath = path.join(repo, "bench/results.json");
const results = JSON.parse(readFileSync(resultsPath, "utf8"));
const pick = (r) => (r.error ? { error: r.error, ...(r.detail?.length ? { program_logs: r.detail } : {}) } : { tx_count: r.tx_count, total_tx_bytes: r.total_tx_bytes, cu: r.cu });
results[LOCAL ? "baseline_token2022_ct" : "baseline_token2022_ct_devnet"] = {
  measured_at: new Date().toISOString(),
  cluster: CLUSTER,
  source: `bench/token2022-baseline.mjs — ${sh(SPL, ["--version"]).trim()} confidential-transfer commands; counts every tx the fee payer signed per step`,
  configure: pick(res.configure),
  deposit: pick(res.deposit),
  apply: pick(res.apply),
  transfer: pick(res.transfer),
  withdraw: pick(res.withdraw),
};
writeFileSync(resultsPath, JSON.stringify(results, null, 2) + "\n");
// The scene-1 sample needs a configured confidential account; keep the previous one otherwise.
if (!res.configure.error) writeFileSync(path.join(repo, LOCAL ? "bench/token2022-sample.json" : "bench/token2022-sample-devnet.json"), JSON.stringify({ ...sample, steps: Object.fromEntries(Object.entries(res).map(([k, v]) => [k, v.txs])) }, null, 2) + "\n");
console.log(`wrote the ${CLUSTER} Token-2022 baseline to bench/results.json and the scene-1 sample`);
