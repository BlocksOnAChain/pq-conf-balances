#!/usr/bin/env node
/**
 * pqcb CLI — localnet or devnet (mainnet refused). Proposal · devnet demo · not audited.
 *
 *   pqcb demo e2e        configure → deposit → apply → transfer → apply → withdraw → reconcile
 *   pqcb demo attacks    the five attack-lab cases, each must be rejected
 *   pqcb demo forge      TEST-ONLY build: a forged balance must be flagged by the auditor
 *   pqcb demo race       an Apply survives a transfer and a deposit that land during its upload
 *   pqcb demo restore    restore a wallet from its seed, pay again without a new channel, disclose one transfer
 *   pqcb demo oneclick   one-click apply / transfer / withdraw with a test wallet (one wallet request each, D-048)
 *   pqcb verify-disclosure <file>   check a single-transfer disclosure (no wallet needed)
 *   pqcb recover [<name>] [--keypair <file>] [--dry-run]   take back abandoned one-click rent (D-050)
 *   pqcb reconcile       reconcile the mint from .pqcb/localnet.json
 */
import { PQCB_BADGE, createAuditor } from "@pqcb/sdk";
import { loadNodeCore } from "@pqcb/sdk/node";
import { attacks, e2e, forge, oneclick, race, restore } from "./demo.js";
import { auditorSeed, initCluster, readState, rpcs } from "./env.js";
import { ops } from "./ops.js";

const [cmd, sub] = process.argv.slice(2);

async function main(): Promise<number> {
  if (cmd) await initCluster();
  const op = await ops(process.argv.slice(2));
  if (op !== null) return op;
  if (cmd === "demo" && sub === "e2e") return (await e2e()) ? 0 : 1;
  if (cmd === "demo" && sub === "attacks") return (await attacks()) ? 0 : 1;
  if (cmd === "demo" && sub === "forge") return (await forge()) ? 0 : 1;
  if (cmd === "demo" && sub === "race") return (await race()) ? 0 : 1;
  if (cmd === "demo" && sub === "restore") return (await restore()) ? 0 : 1;
  if (cmd === "demo" && sub === "oneclick") return (await oneclick()) ? 0 : 1;
  if (cmd === "reconcile") {
    const st = readState();
    if (!st?.mintConfig) throw new Error("no .pqcb/<cluster>.json; run `pqcb demo e2e` first");
    const core = loadNodeCore();
    const { rpc } = rpcs();
    const aud = createAuditor({ rpc, programId: st.programId as never, core, seed: auditorSeed(core, st.auditorShares) });
    const r = await aud.reconcileSupply({ mint: st.mintConfig as never });
    console.log(JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? undefined : v), 2));
    return r.ok ? 0 : 1;
  }
  console.log(`pqcb CLI — ${PQCB_BADGE}\n\nusage:\n  pqcb mint create [--rate-limit-bps 500]\n  pqcb account create <name> [--tokens N]\n  pqcb deposit <name> <amount>\n  pqcb apply <name>\n  pqcb transfer <from> <to> <amount>\n  pqcb withdraw <name> <amount>\n  pqcb balance <name>\n  pqcb audit\n  pqcb account close <name>\n  pqcb restore <name> <24 words>\n  pqcb disclose <name> <transfer signature> [--out file]\n  pqcb verify-disclosure <file>\n  pqcb recover [<name>] [--keypair <file>] [--dry-run]\n  pqcb demo e2e | demo attacks | demo forge | demo race | demo restore | demo oneclick\n  pqcb reconcile`);
  return cmd ? 2 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? (e.stack ?? e.message) : e);
    if (e && typeof e === "object" && "logs" in e) console.error((e as { logs: string[] }).logs.join("\n"));
    process.exit(1);
  },
);
