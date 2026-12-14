// Token-2022 Confidential Transfers baseline, measured on the same localnet as pqcb.
// Drives the spl-token CLI's confidential-transfer commands, then reads every transaction the
// fee payer signed for each step: count, serialized bytes, and meta.computeUnitsConsumed.
// Also saves one real ElGamal ciphertext + range-proof context for demo scene 1.
//
// Usage: node bench/token2022-baseline.mjs   (validator on 127.0.0.1:8899; localnet only)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const URL_ = "http://127.0.0.1:8899";
const dir = path.join(repo, ".pqcb/t22");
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

const payer = kp("payer");
const alice = payer; // Alice pays her own fees, so every tx of hers is signed by this key.
const bob = kp("bob");
sh("solana", ["-u", URL_, "airdrop", "100", payer.pubkey]);
sh("solana", ["-u", URL_, "airdrop", "10", bob.pubkey]);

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
    const msg = String(e.stderr ?? e.message).split("\n").find((l) => l.includes("Error")) ?? String(e);
    console.log(`${step.padEnd(10)} FAILED: ${msg.slice(0, 300)}`);
    return { step, error: msg.slice(0, 500), txs: [] };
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
sh(SPL, [...T, "configure-confidential-transfer-account", "--address", bobAta, "--owner", bob.file]);
res.deposit = await measure("deposit", () => sh(SPL, [...T, "deposit-confidential-tokens", mint, "1", "--address", aliceAta, "--owner", alice.file]));
res.apply = await measure("apply", () => sh(SPL, [...T, "apply-pending-balance", "--address", aliceAta, "--owner", alice.file]));
res.transfer = await measure("transfer", () => sh(SPL, [...T, "transfer", mint, "0.25", bobAta, "--confidential", "--from", aliceAta, "--owner", alice.file]));
res.withdraw = await measure("withdraw", () => sh(SPL, [...T, "withdraw-confidential-tokens", mint, "0.04", "--address", aliceAta, "--owner", alice.file]));

// Scene 1 sample: Bob's token account data after the transfer (pending balance ciphertexts).
const bobInfo = await rpc("getAccountInfo", [res.transfer.error ? aliceAta : bobAta, { encoding: "jsonParsed", commitment: "confirmed" }]);
const sample = {
  note: "Real Token-2022 account on localnet after a confidential transfer (decoded by the RPC's jsonParsed encoder)",
  mint,
  account: bobAta,
  transfer_signatures: (res.transfer.txs ?? []).map((t) => t.signature),
  parsed: bobInfo.value?.data?.parsed ?? null,
};

const resultsPath = path.join(repo, "bench/results.json");
const results = JSON.parse(readFileSync(resultsPath, "utf8"));
const pick = (r) => (r.error ? { error: r.error } : { tx_count: r.tx_count, total_tx_bytes: r.total_tx_bytes, cu: r.cu });
results.baseline_token2022_ct = {
  measured_at: new Date().toISOString(),
  cluster: "localnet",
  source: `bench/token2022-baseline.mjs — ${sh(SPL, ["--version"]).trim()} confidential-transfer commands; counts every tx the fee payer signed per step`,
  configure: pick(res.configure),
  deposit: pick(res.deposit),
  apply: pick(res.apply),
  transfer: pick(res.transfer),
  withdraw: pick(res.withdraw),
};
writeFileSync(resultsPath, JSON.stringify(results, null, 2) + "\n");
writeFileSync(path.join(repo, "bench/token2022-sample.json"), JSON.stringify({ ...sample, steps: Object.fromEntries(Object.entries(res).map(([k, v]) => [k, v.txs])) }, null, 2) + "\n");
console.log("wrote baseline_token2022_ct to bench/results.json and bench/token2022-sample.json");
