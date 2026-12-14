// Phase 8 check: clone HEAD into .localenv/tmp/fresh-clone and run the README quick-start build
// steps, timing each one. (Starting the validator and the demo is done by hand afterwards,
// because a validator may already be running on the default ports.)
//
// Usage: node scripts/fresh-clone-check.mjs
import { spawnSync } from "node:child_process";
import { rmSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(repo, ".localenv/tmp/fresh-clone");
rmSync(dir, { recursive: true, force: true });
mkdirSync(path.dirname(dir), { recursive: true });

const steps = [
  ["git", ["clone", "--quiet", repo, dir], repo],
  ["pnpm", ["install", "--frozen-lockfile"], dir],
  ["pnpm", ["build:program"], dir],
  ["pnpm", ["-r", "build"], dir],
  ["pnpm", ["build:site"], dir],
];
const t0 = Date.now();
for (const [cmd, args, cwd] of steps) {
  const s = Date.now();
  const r = spawnSync(cmd, args, { cwd, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
  const secs = ((Date.now() - s) / 1000).toFixed(1);
  console.log(`${r.status === 0 ? "ok  " : "FAIL"} ${secs.padStart(6)} s  ${cmd} ${args.join(" ")}`);
  if (r.status !== 0) {
    console.log(r.stderr.slice(-3000));
    process.exit(1);
  }
}
console.log(`total ${((Date.now() - t0) / 1000).toFixed(1)} s`);
