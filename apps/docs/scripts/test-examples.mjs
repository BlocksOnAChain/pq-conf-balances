// Every code sample in the docs compiles or runs (SPEC Phase 7).
//   node scripts/test-examples.mjs ts        TS examples typecheck (CI ts job)
//   node scripts/test-examples.mjs rust      Rust examples build + run (CI rust job)
//   node scripts/test-examples.mjs offline   both of the above
//                                            (prove + verify natively, no network)
//   node scripts/test-examples.mjs localnet  TS examples + CLI examples run against localnet
//                                            (needs `pnpm validator` and `pnpm pqcb demo e2e` once)
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const docs = path.resolve(here, "..");
const repo = path.resolve(docs, "../..");
const mode = process.argv[2] ?? "offline";

function run(cmd, args, cwd = repo) {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`FAILED: ${cmd} ${args.join(" ")}`);
    process.exit(1);
  }
}

// Every docs region referenced by a page must exist in the example sources.
const sources = {
  ts: readFileSync(path.join(docs, "examples/ts/guides.ts"), "utf8"),
  cli: readFileSync(path.join(docs, "examples/cli/guides.sh"), "utf8"),
};
for (const name of ["create-mint", "create-account", "deposit", "apply", "transfer", "withdraw", "close-account", "audit"]) {
  for (const [lang, src] of Object.entries(sources)) {
    if (!src.includes(`docs:${name}:start`) || !src.includes(`docs:${name}:end`)) {
      console.error(`missing ${lang} region docs:${name}`);
      process.exit(1);
    }
  }
}

if (mode === "ts") {
  run("npx", ["tsc", "-p", "examples/tsconfig.json", "--noEmit"], docs);
  console.log("DOCS EXAMPLES (TypeScript typecheck) PASSED");
} else if (mode === "rust") {
  for (const ex of ["create_mint", "create_account", "deposit", "apply_pending", "transfer", "withdraw", "close_account"]) {
    run("cargo", ["run", "-q", "--release", "-p", "pqcb-client", "--example", ex]);
  }
  console.log("DOCS EXAMPLES (Rust) PASSED");
} else if (mode === "offline") {
  run("npx", ["tsc", "-p", "examples/tsconfig.json", "--noEmit"], docs);
  for (const ex of ["create_mint", "create_account", "deposit", "apply_pending", "transfer", "withdraw", "close_account"]) {
    run("cargo", ["run", "-q", "--release", "-p", "pqcb-client", "--example", ex]);
  }
  console.log("DOCS EXAMPLES (offline) PASSED");
} else if (mode === "localnet") {
  run("npx", ["tsc", "-p", "examples/tsconfig.json"], docs);
  run("node", [path.join(docs, ".examples-dist/run-all.js")], docs);
  run("bash", [path.join(docs, "examples/cli/guides.sh")]);
  console.log("DOCS EXAMPLES (localnet) PASSED");
} else {
  console.error("usage: test-examples.mjs offline|localnet");
  process.exit(2);
}
