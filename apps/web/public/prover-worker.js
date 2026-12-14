// pqcb prover Web Worker. Loads the Rust/WASM core (copied from sdk/wasm/web by
// scripts/copy-wasm.mjs) and runs proofs and key operations off the main thread.
// Proving happens on the client only: nothing leaves this worker except proofs and public data.
import init, * as core from "/wasm/pqcb_prover.js";

const ready = init({ module_or_path: "/wasm/pqcb_prover_bg.wasm" });

self.onmessage = async (e) => {
  const { id, method, args } = e.data;
  try {
    await ready;
    const fn = core[method];
    if (typeof fn !== "function") throw new Error(`unknown method ${method}`);
    self.postMessage({ id, stage: "start", method });
    const t0 = performance.now();
    let result = fn(...args);
    const ms = performance.now() - t0;
    if (result && typeof result === "object" && "proof" in result && "pubs" in result) {
      const out = { proof: result.proof, pubs: result.pubs };
      result.free?.();
      result = out;
    }
    self.postMessage({ id, result, ms });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message ? err.message : err) });
  }
};
