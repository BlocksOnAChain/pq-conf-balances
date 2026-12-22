//! Fixture for the TypeScript port of the scheduler/planner (sdk/src/stream.ts,
//! sdk/test/stream.test.mjs): for one proof per kind, the section table and the plans the Rust
//! planner (testkit::plan / simulate) picks for several grids and budgets. Writes JSON to the
//! path in argv[1]. Run: cargo run --release -p pqcb-stream-verifier --example plan_fixture -- <out>
//!
//! Stage 3a (D-064) adds, per proof: `exhaustive`, the result of an independent Rust search over
//! every landing order (Heap's algorithm, as exp/stage3-measure `plan_exhaustive`) for grids with
//! at most 8 body chunks, starting from the heuristic plan (ties keep it); and `qpf`, the
//! scheduler's steps for the heuristic order at other queries-per-fold values.
//!
//! Stage 3b.4 (D-071) adds `tail`: plans (heuristic and exhaustive) on grids with a tail chunk,
//! which lands in Init's transaction with INIT_TAIL_BUDGET (its step is the first in `steps`).
use pqcb_stream_verifier::sections;
use pqcb_stream_verifier::sections::Layout;
use pqcb_stream_verifier::state::{Grid, SHORT_LAST};
use pqcb_stream_verifier::testkit::*;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}


/// Every landing order (Heap's algorithm over the body chunks in ascending order) starting from
/// the heuristic plan; a strictly better crank count replaces it; stops at 0 cranks. With a cap,
/// the short chunk (each body position, highest first) is sent last.
#[allow(clippy::too_many_arguments)]
fn exhaustive(kind: u8, n_pubs: usize, layout: Layout, table: &[u32], base: Grid, b: u32, bl: u32, cap: Option<usize>, qpf: u8) -> Option<(Grid, Vec<usize>, usize)> {
    let h = plan(kind, n_pubs, layout, table, base, b, bl, cap);
    let mut best = h.map(|p| (p.grid, p.order, p.cranks));
    if best.as_ref().is_some_and(|x| x.2 == 0) {
        return best;
    }
    let k0 = (base.first > 0) as usize;
    let kt = (base.tail > 0) as usize;
    let grids: Vec<Grid> = match cap {
        None => vec![base],
        Some(_) => (k0..base.n_chunks() - kt).rev().map(|s| Grid { short: s, ..base }).collect(),
    };
    for grid in grids {
        let last = match cap {
            Some(c) => {
                let (a, e) = grid.bounds(grid.short_index());
                if e - a > c {
                    continue;
                }
                Some(grid.short_index())
            }
            None => None,
        };
        let mut v: Vec<usize> = (k0..grid.n_chunks() - kt).filter(|&c| Some(c) != last).collect();
        let eval = |v: &[usize], best: &mut Option<(Grid, Vec<usize>, usize)>| -> bool {
            let mut o = v.to_vec();
            if let Some(l) = last {
                o.push(l);
            }
            let mut budgets = vec![b; o.len()];
            *budgets.last_mut().unwrap() = bl;
            let (_, c) = simulate_q(kind, n_pubs, layout, table, grid, &o, &budgets, qpf);
            if c != usize::MAX && best.as_ref().is_none_or(|x| c < x.2) {
                *best = Some((grid, o, c));
            }
            best.as_ref().is_some_and(|x| x.2 == 0)
        };
        if eval(&v, &mut best) {
            return best;
        }
        let mut c = vec![0usize; v.len()];
        let mut i = 0;
        while i < v.len() {
            if c[i] < i {
                if i % 2 == 0 { v.swap(0, i) } else { v.swap(c[i], i) }
                if eval(&v, &mut best) {
                    return best;
                }
                c[i] += 1;
                i = 0;
            } else {
                c[i] = 0;
                i += 1;
            }
        }
    }
    best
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
            let base = Grid { first, cs, len: proof.len(), short: SHORT_LAST, tail: 0 };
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
        // 12 KB-like grids (at most 8 body chunks): (first, chunk size, budget, budget_last, cap_last).
        let mut ex = Vec::new();
        for (first, cs, b, bl, cap) in [
            (0usize, 8_000usize, BUDGET, BUDGET, None),
            (11_000, 11_800, BUDGET, BUDGET, None),
            (11_000, 9_000, BUDGET, BUDGET, None),
            (11_000, 11_000, BUDGET, 1_250_000, Some(6_000usize)),
            (11_000, 9_500, BUDGET, 1_250_000, Some(3_000usize)),
        ] {
            let base = Grid { first, cs, len: proof.len(), short: SHORT_LAST, tail: 0 };
            let heur = plan(kind, pubs.len(), l, &table, base, b, bl, cap).map(|p| p.cranks);
            let j = match exhaustive(kind, pubs.len(), l, &table, base, b, bl, cap, QPF) {
                Some((g, o, c)) => serde_json::json!({ "first": first, "cs": cs, "budget": b, "budgetLast": bl, "capLast": cap, "heuristicCranks": heur, "short": g.short, "order": o, "cranks": c }),
                None => serde_json::json!({ "first": first, "cs": cs, "budget": b, "budgetLast": bl, "capLast": cap, "heuristicCranks": heur, "none": true }),
            };
            ex.push(j);
        }
        // The heuristic order on a 4 KB-like grid, scheduled at other qpf values.
        let mut qs = Vec::new();
        let base = Grid { first: 3_000, cs: 3_800, len: proof.len(), short: SHORT_LAST, tail: 0 };
        let p0 = plan(kind, pubs.len(), l, &table, base, BUDGET, BUDGET, None).expect("a plan");
        for q in [2u8, 4, 8, 16] {
            let budgets = vec![BUDGET; p0.order.len()];
            let (steps, cranks) = simulate_q(kind, pubs.len(), l, &table, p0.grid, &p0.order, &budgets, q);
            qs.push(serde_json::json!({ "qpf": q, "first": 3_000, "cs": 3_800, "budget": BUDGET, "order": p0.order, "steps": steps, "cranks": if cranks == usize::MAX { serde_json::Value::Null } else { cranks.into() } }));
        }
        // D-071: grids with a tail chunk = the tail section (plus `extra` bytes before it):
        // (first, chunk size, extra, budget_last, cap_last, exhaustive).
        let tail_sec = proof.len() - table[l.tail()] as usize;
        let mut tl = Vec::new();
        for (first, cs, extra, bl, cap, exh) in [
            (2_800usize, 3_800usize, 0usize, BUDGET, None, false),
            (2_800, 3_700, 0, 1_250_000, Some(3_100usize), false),
            (2_500, 3_800, 400, BUDGET, None, false),
            (10_500, 11_800, 0, BUDGET, None, true),
            (10_500, 11_000, 0, 1_250_000, Some(6_000usize), true),
            (10_000, 9_500, 300, 1_250_000, Some(3_000usize), true),
        ] {
            let base = Grid { first, cs, len: proof.len(), short: SHORT_LAST, tail: tail_sec + extra };
            assert!(base.valid());
            let r = if exh {
                exhaustive(kind, pubs.len(), l, &table, base, BUDGET, bl, cap, QPF)
            } else {
                plan(kind, pubs.len(), l, &table, base, BUDGET, bl, cap).map(|p| (p.grid, p.order, p.cranks))
            };
            let j = match r {
                Some((g, o, c)) => {
                    let mut budgets = vec![BUDGET; o.len()];
                    *budgets.last_mut().unwrap() = bl;
                    let (steps, cranks) = simulate(kind, pubs.len(), l, &table, g, &o, &budgets);
                    assert_eq!(cranks, c);
                    serde_json::json!({ "first": first, "cs": cs, "tail": base.tail, "budget": BUDGET, "budgetLast": bl, "capLast": cap, "exhaustive": exh, "short": g.short, "order": o, "cranks": c, "steps": steps })
                }
                None => serde_json::json!({ "first": first, "cs": cs, "tail": base.tail, "budget": BUDGET, "budgetLast": bl, "capLast": cap, "exhaustive": exh, "none": true }),
            };
            tl.push(j);
        }
        cases.push(serde_json::json!({ "kind": kind, "proofHex": hex(&proof), "nb": l.nb, "nr": l.nr, "table": table, "plans": plans, "exhaustive": ex, "qpf": qs, "tail": tl }));
    }
    std::fs::write(out, serde_json::to_string(&serde_json::json!({ "source": "bench/verifier-cu/streaming/examples/plan_fixture.rs", "initTailBudget": INIT_TAIL_BUDGET, "cases": cases })).unwrap()).unwrap();
}
