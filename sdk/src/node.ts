/** Node-only helpers: load the WASM core (CommonJS build) and a JSON file store. */
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { PqcbCore } from "./core.js";
import type { Store } from "./wallet.js";

export function loadNodeCore(): PqcbCore {
  const require = createRequire(import.meta.url);
  return require("../wasm/node/pqcb_prover.js") as PqcbCore;
}

/** A JSON file store. Secrets are stored in clear: localnet demo only. */
export function fileStore(path: string): Store {
  const read = (): Record<string, unknown> => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {});
  return {
    async get(key) {
      return (read()[key] as string | undefined) ?? null;
    },
    async set(key, value) {
      const all = read();
      all[key] = value;
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(all, null, 2));
    },
  };
}
