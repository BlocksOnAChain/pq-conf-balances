//! Fixture for the TypeScript port of the scheduler/planner (sdk/src/stream.ts,
//! sdk/test/stream.test.mjs): for one proof per kind, the section table and the plans the Rust
//! planner (testkit::plan / simulate) picks for several grids and budgets. Writes JSON to the
//! path in argv[1]. Run: cargo run --release -p pqcb-stream-verifier --example plan_fixture -- <out>
use pqcb_stream_verifier::sections;
use pqcb_stream_verifier::state::{Grid, SHORT_LAST};
use pqcb_stream_verifier::testkit::*;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn main() {
    let out = std::env::args().nth(1).expect("output path");
    let mut rng = Rng(0xf1c7_0e5);
    let mut cases = Vec::new();
    for kind in [0u8, 1, 2] {
        let (proof, pubs) = proof_of(kind, &mut rng);
        let (l, table) = sections::compute_offsets(&proof).unwrap();
        let mut plans = Vec::new();
        // (first, chunk size, budget, budget_last, cap_last)
        for (first, cs, b, bl, cap) in [
            (0usize, 3_800usize, BUDGET, BUDGET, None),
            (3_000, 3_800, BUDGET, BUDGET, None),
            (3_000, 3_700, BUDGET, 1_250_000, Some(3_100usize)),
            (300, 960, BUDGET, BUDGET, None),
            (300, 950, BUDGET, 1_250_000, Some(600)),
        ] {
            let base = Grid { first, cs, len: proof.len(), short: SHORT_LAST };
            let p = plan(kind, pubs.len(), l, &table, base, b, bl, cap);
            let j = match p {
                Some(p) => {
                    let mut budgets = vec![b; p.order.len()];
                    *budgets.last_mut().unwrap() = bl;
                    let (steps, cranks) = simulate(kind, pubs.len(), l, &table, p.grid, &p.order, &budgets);
                    serde_json::json!({ "first": first, "cs": cs, "budget": b, "budgetLast": bl, "capLast": cap, "short": p.grid.short, "order": p.order, "cranks": cranks, "steps": steps })
                }
                None => serde_json::json!({ "first": first, "cs": cs, "budget": b, "budgetLast": bl, "capLast": cap, "none": true }),
            };
            plans.push(j);
        }
        cases.push(serde_json::json!({ "kind": kind, "proofHex": hex(&proof), "nb": l.nb, "nr": l.nr, "table": table, "plans": plans }));
    }
    std::fs::write(out, serde_json::to_string(&serde_json::json!({ "source": "bench/verifier-cu/streaming/examples/plan_fixture.rs", "cases": cases })).unwrap()).unwrap();
}
