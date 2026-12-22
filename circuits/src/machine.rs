//! A small "hash machine" AIR shared by the transfer, apply and withdraw circuits.
//!
//! Trace layout (one row per Poseidon2 round, 32 rows per permutation block):
//!
//! ```text
//! | state[16] | registers[R] | range accumulators[A] | S-box aux[16] |
//! ```
//!
//! * `state` runs one Poseidon2 permutation per 32-row block (rows 0..21 rounds, 21..31 copy).
//!   At the last row of each block the next block's input is formed from the previous output
//!   (sponge continuation), the registers and the public values.
//! * `registers` hold the private witness (amount limbs, randomness, keys). Global registers are
//!   constant over the whole trace; segment registers are constant inside a segment.
//! * `range accumulators` decompose a register into bits over each 16-row window (MSB first),
//!   proving it is below 2^16 (or 2^5 for carries).
//! * `S-box aux` (Stage 3b P3, D-067): `aux[i] = (state[i] + rc[i])^3` on the rows whose
//!   transition applies the S-box to lane `i` (all lanes on full-round rows, lane 0 on
//!   partial-round rows) and 0 on every other cell. The S-box `x^7` is evaluated as
//!   `aux^2 * x`, so every constraint has degree <= 4 (8 quotient chunks under ZK instead of 16).
//!
//! Round constants and all selectors are periodic columns: computed by prover and verifier
//! from the circuit description, never committed.

use alloc_vec::*;
use p3_air::{AirBuilder, WindowAccess};
use p3_field::PrimeCharacteristicRing;
use p3_matrix::dense::RowMajorMatrix;

use crate::params::{BLOCK_ROWS, CARRY_BITS, LIMB_BITS, OUT_ROW, WIDTH};
use crate::poseidon2::{
    external_linear, fresh_state, full_round, internal_linear, partial_round, permute_rows,
    round_constants, row_kind, RowKind, F,
};

mod alloc_vec {
    pub use std::boxed::Box;
    pub use std::vec;
    pub use std::vec::Vec;
}

/// A WIDTH-element state on the heap, built from a Vec without a stack copy (D-070).
fn boxed_state<T>(v: Vec<T>) -> Box<[T; WIDTH]> {
    match v.into_boxed_slice().try_into() {
        Ok(b) => b,
        Err(_) => unreachable!("state must have WIDTH elements"),
    }
}

/// Source of one input element.
#[derive(Clone, Copy, Debug)]
pub enum Src {
    Zero,
    Reg(usize),
    Pub(usize),
    Const(u32),
}

/// How a block's input state is formed.
#[derive(Clone, Debug)]
pub enum Input {
    /// New sponge: rate = sources, capacity = [tag, 0, ...].
    Fresh { tag: u32, rate: Vec<Src> },
    /// Continue the sponge: previous output + sources in the rate.
    Cont { rate: Vec<Src> },
    /// Fully specified 16-element state.
    Full(Vec<Src>),
}

/// A check at the end of a block: `gate * (state[i] + plus - minus) == 0`,
/// where `gate = 1 - reg[g]` if `gate_not_reg = Some(g)`, else 1.
#[derive(Clone, Copy, Debug)]
pub struct Check {
    pub state: usize,
    pub plus: Src,
    pub minus: Src,
    pub gate_not_reg: Option<usize>,
}

impl Check {
    pub fn eq_pub(state: usize, p: usize) -> Self {
        Check { state, plus: Src::Zero, minus: Src::Pub(p), gate_not_reg: None }
    }
}

#[derive(Clone, Debug)]
pub struct Block {
    pub input: Input,
    pub checks: Vec<Check>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegKind {
    /// Constant over the whole trace.
    Global,
    /// Constant except across the last row of a segment-end block.
    Segment,
    /// Constrained only by the circuit's own extra constraints.
    Custom,
}

#[derive(Clone, Copy, Debug)]
pub struct RangeCheck {
    pub reg: usize,
    pub bits: usize,
}

#[derive(Clone, Debug)]
pub struct Machine {
    pub reg_kinds: Vec<RegKind>,
    pub blocks: Vec<Block>,
    pub ranges: Vec<RangeCheck>,
    /// Blocks at whose last row segment registers may change.
    pub seg_ends: Vec<usize>,
    pub num_public: usize,
    periodic: Vec<Vec<F>>,
}

/// Committed S-box auxiliary columns (P3, D-067): one per state lane, shared by full and partial
/// rounds. See the module docs and `Machine::eval` section 1.
pub const N_AUX: usize = WIDTH;

// Periodic column indices.
const P_RC: usize = 0;
const P_FULL: usize = WIDTH;
const P_PART: usize = WIDTH + 1;
const P_COPY: usize = WIDTH + 2;
const P_WIN_FIRST: usize = WIDTH + 3;
const P_WIN_INNER: usize = WIDTH + 4;
const P_WIN_LAST16: usize = WIDTH + 5;
const P_WIN_LAST5: usize = WIDTH + 6;
const P_SEG_FREE: usize = WIDTH + 7;
const P_END0: usize = WIDTH + 8;

impl Machine {
    pub fn new(
        reg_kinds: Vec<RegKind>,
        blocks: Vec<Block>,
        ranges: Vec<RangeCheck>,
        seg_ends: Vec<usize>,
        num_public: usize,
    ) -> Self {
        assert!(blocks.len().is_power_of_two());
        assert!(!matches!(blocks[0].input, Input::Cont { .. }));
        for r in &ranges {
            assert!(r.bits == LIMB_BITS || r.bits == CARRY_BITS);
        }
        let mut m = Machine { reg_kinds, blocks, ranges, seg_ends, num_public, periodic: vec![] };
        m.periodic = m.build_periodic();
        m
    }

    pub fn n_regs(&self) -> usize {
        self.reg_kinds.len()
    }
    pub fn rows(&self) -> usize {
        self.blocks.len() * BLOCK_ROWS
    }
    pub fn reg_col(&self, i: usize) -> usize {
        WIDTH + i
    }
    pub fn acc_col(&self, i: usize) -> usize {
        WIDTH + self.n_regs() + i
    }
    pub fn width(&self) -> usize {
        WIDTH + self.n_regs() + self.ranges.len() + N_AUX
    }
    /// Column of S-box auxiliary `i` (after the range accumulators).
    pub fn aux_col(&self, i: usize) -> usize {
        assert!(i < N_AUX);
        WIDTH + self.n_regs() + self.ranges.len() + i
    }
    pub fn periodic(&self) -> &[Vec<F>] {
        &self.periodic
    }
    /// Index of the "end of block b" selector in the periodic values.
    pub fn end_sel(b: usize) -> usize {
        P_END0 + b
    }
    pub fn seg_free_sel() -> usize {
        P_SEG_FREE
    }

    fn build_periodic(&self) -> Vec<Vec<F>> {
        let n = self.rows();
        let mut cols: Vec<Vec<F>> = Vec::new();
        for j in 0..WIDTH {
            cols.push((0..BLOCK_ROWS).map(|r| round_constants(r)[j]).collect());
        }
        let kind = |k: RowKind| -> Vec<F> {
            (0..BLOCK_ROWS).map(|r| F::from_bool(row_kind(r) == k)).collect()
        };
        cols.push(kind(RowKind::Full));
        cols.push(kind(RowKind::Partial));
        cols.push(kind(RowKind::Copy));
        let w = LIMB_BITS;
        cols.push((0..w).map(|r| F::from_bool(r == 0)).collect());
        cols.push((0..w).map(|r| F::from_bool(r < w - 1)).collect());
        cols.push((0..w).map(|r| F::from_bool(r == LIMB_BITS - 1)).collect());
        cols.push((0..w).map(|r| F::from_bool(r == CARRY_BITS - 1)).collect());
        let mut seg = vec![F::ZERO; n];
        for &b in &self.seg_ends {
            seg[b * BLOCK_ROWS + BLOCK_ROWS - 1] = F::ONE;
        }
        cols.push(seg);
        for b in 0..self.blocks.len() {
            let mut c = vec![F::ZERO; n];
            c[b * BLOCK_ROWS + BLOCK_ROWS - 1] = F::ONE;
            cols.push(c);
        }
        cols
    }

    fn src_expr<AB: AirBuilder<F = F>>(s: Src, regs: &[AB::Var], pubs: &[AB::PublicVar]) -> AB::Expr {
        match s {
            Src::Zero => AB::Expr::ZERO,
            Src::Reg(i) => regs[i].into(),
            Src::Pub(i) => pubs[i].into(),
            Src::Const(c) => AB::Expr::from(F::from_u32(c)),
        }
    }

    /// Pre-linear-layer input state of block `b`, as expressions. Boxed: the state lives on the
    /// heap, not in the caller's SBF stack frame (D-070).
    fn input_expr<AB: AirBuilder<F = F>>(
        &self,
        b: usize,
        prev_state: &[AB::Var],
        regs: &[AB::Var],
        pubs: &[AB::PublicVar],
    ) -> Box<[AB::Expr; WIDTH]> {
        let mut s = boxed_state((0..WIDTH).map(|_| AB::Expr::ZERO).collect());
        match &self.blocks[b].input {
            Input::Fresh { tag, rate } => {
                for (i, src) in rate.iter().enumerate() {
                    s[i] = Self::src_expr::<AB>(*src, regs, pubs);
                }
                s[crate::params::RATE] = AB::Expr::from(F::from_u32(*tag));
            }
            Input::Cont { rate } => {
                for i in 0..WIDTH {
                    s[i] = prev_state[i].into();
                }
                for (i, src) in rate.iter().enumerate() {
                    s[i] = s[i].clone() + Self::src_expr::<AB>(*src, regs, pubs);
                }
            }
            Input::Full(v) => {
                for (i, src) in v.iter().enumerate() {
                    s[i] = Self::src_expr::<AB>(*src, regs, pubs);
                }
            }
        }
        s
    }

    /// All constraints of the machine. Circuits add their own on top.
    ///
    /// D-070: the five sections are separate `#[inline(never)]` functions, called in the same
    /// order and emitting the same constraints in the same order as the single function they
    /// replace, and every WIDTH-sized state lives on the heap. This keeps each SBF stack frame
    /// under the 4,096-byte limit for every `AirBuilder` (the symbolic builder's expressions are
    /// the largest).
    pub fn eval<AB: AirBuilder<F = F>>(&self, builder: &mut AB) {
        let main = builder.main();
        let local = main.current_slice().to_vec();
        let next = main.next_slice().to_vec();
        let pubs = builder.public_values().to_vec();
        let per: Vec<AB::Expr> = builder.periodic_values().iter().map(|p| (*p).into()).collect();
        let s: Vec<AB::Expr> = local[..WIDTH].iter().map(|v| (*v).into()).collect();
        self.eval_rounds::<AB>(builder, &local, &next, &per, &s);
        self.eval_first_row::<AB>(builder, &local, &pubs, &s);
        self.eval_boundaries::<AB>(builder, &local, &next, &pubs, &per, &s);
        self.eval_registers::<AB>(builder, &local, &next, &per);
        self.eval_ranges::<AB>(builder, &local, &next, &per);
    }

    /// 1. Poseidon2 rounds.
    #[inline(never)]
    fn eval_rounds<AB: AirBuilder<F = F>>(
        &self,
        builder: &mut AB,
        local: &[AB::Var],
        next: &[AB::Var],
        per: &[AB::Expr],
        s: &[AB::Expr],
    ) {
        let ns = &next[..WIDTH];
        // P3 (D-067): the S-box input of lane i is x_i = s_i + rc_i. The committed auxiliary
        // y_i is pinned on EVERY row by one constraint per lane:
        //   lane 0:  y_0 - (full + part) * x_0^3 = 0
        //   lane i:  y_i - full * x_i^3          = 0   (i >= 1)
        // The selectors are 0/1 and mutually exclusive on the trace domain, so y_i = x_i^3 on
        // the rows whose transition uses it, and y_i = 0 everywhere else: no aux cell is free.
        // Degree: selector (1) x cube (3) = 4. The S-box output is then x^7 = y^2 * x (degree
        // 3), and the round constraints below are selector (1) x 3 = 4 (was 1 x 7 = 8).
        let x: Vec<AB::Expr> = (0..WIDTH).map(|i| s[i].clone() + per[P_RC + i].clone()).collect();
        let y: Vec<AB::Expr> = (0..WIDTH).map(|i| local[self.aux_col(i)].into()).collect();
        for i in 0..WIDTH {
            let sel = if i == 0 { per[P_FULL].clone() + per[P_PART].clone() } else { per[P_FULL].clone() };
            let cube = x[i].clone() * x[i].clone() * x[i].clone();
            builder.assert_zero(y[i].clone() - sel * cube);
        }
        let mut full = boxed_state((0..WIDTH).map(|i| y[i].clone() * y[i].clone() * x[i].clone()).collect());
        external_linear(&mut *full);
        let mut part = boxed_state(s.to_vec());
        part[0] = y[0].clone() * y[0].clone() * x[0].clone();
        internal_linear(&mut *part);
        for i in 0..WIDTH {
            let n: AB::Expr = ns[i].into();
            let c = per[P_FULL].clone() * (n.clone() - full[i].clone())
                + per[P_PART].clone() * (n.clone() - part[i].clone())
                + per[P_COPY].clone() * (n - s[i].clone());
            builder.assert_zero(c);
        }
    }

    /// 2. First block input on the first row.
    #[inline(never)]
    fn eval_first_row<AB: AirBuilder<F = F>>(
        &self,
        builder: &mut AB,
        local: &[AB::Var],
        pubs: &[AB::PublicVar],
        s: &[AB::Expr],
    ) {
        let nr = self.n_regs();
        let ls = &local[..WIDTH];
        let lr = &local[WIDTH..WIDTH + nr];
        let mut inp = self.input_expr::<AB>(0, ls, lr, pubs);
        external_linear(&mut *inp);
        for i in 0..WIDTH {
            builder.when_first_row().assert_zero(s[i].clone() - inp[i].clone());
        }
    }

    /// 3. Block boundaries: next block input, end-of-block checks.
    #[inline(never)]
    fn eval_boundaries<AB: AirBuilder<F = F>>(
        &self,
        builder: &mut AB,
        local: &[AB::Var],
        next: &[AB::Var],
        pubs: &[AB::PublicVar],
        per: &[AB::Expr],
        s: &[AB::Expr],
    ) {
        let nr = self.n_regs();
        let ls = &local[..WIDTH];
        let ns = &next[..WIDTH];
        let lr = &local[WIDTH..WIDTH + nr];
        let nreg = &next[WIDTH..WIDTH + nr];
        let nb = self.blocks.len();
        let mut boundary: Vec<AB::Expr> = (0..WIDTH).map(|_| AB::Expr::ZERO).collect();
        let max_checks = self.blocks.iter().map(|b| b.checks.len()).max().unwrap_or(0);
        let mut checks: Vec<AB::Expr> = (0..max_checks).map(|_| AB::Expr::ZERO).collect();
        for b in 0..nb {
            let sel = per[P_END0 + b].clone();
            if b + 1 < nb {
                let mut inp = self.input_expr::<AB>(b + 1, ls, nreg, pubs);
                external_linear(&mut *inp);
                for i in 0..WIDTH {
                    let n: AB::Expr = ns[i].into();
                    boundary[i] = boundary[i].clone() + sel.clone() * (n - inp[i].clone());
                }
            }
            for (k, c) in self.blocks[b].checks.iter().enumerate() {
                let mut e: AB::Expr = s[c.state].clone() + Self::src_expr::<AB>(c.plus, lr, pubs)
                    - Self::src_expr::<AB>(c.minus, lr, pubs);
                if let Some(g) = c.gate_not_reg {
                    let gv: AB::Expr = lr[g].into();
                    e = (AB::Expr::ONE - gv) * e;
                }
                checks[k] = checks[k].clone() + sel.clone() * e;
            }
        }
        for e in boundary {
            builder.assert_zero(e);
        }
        for e in checks {
            builder.assert_zero(e);
        }
    }

    /// 4. Registers.
    #[inline(never)]
    fn eval_registers<AB: AirBuilder<F = F>>(
        &self,
        builder: &mut AB,
        local: &[AB::Var],
        next: &[AB::Var],
        per: &[AB::Expr],
    ) {
        let nr = self.n_regs();
        let lr = &local[WIDTH..WIDTH + nr];
        let nreg = &next[WIDTH..WIDTH + nr];
        for (i, k) in self.reg_kinds.iter().enumerate() {
            let d: AB::Expr = nreg[i].into() - lr[i].into();
            match k {
                RegKind::Global => builder.assert_zero(d),
                RegKind::Segment => builder
                    .when_transition()
                    .assert_zero((AB::Expr::ONE - per[P_SEG_FREE].clone()) * d),
                RegKind::Custom => {}
            }
        }
    }

    /// 5. Range checks via per-window bit accumulation.
    #[inline(never)]
    fn eval_ranges<AB: AirBuilder<F = F>>(
        &self,
        builder: &mut AB,
        local: &[AB::Var],
        next: &[AB::Var],
        per: &[AB::Expr],
    ) {
        let nr = self.n_regs();
        let lr = &local[WIDTH..WIDTH + nr];
        for (a, r) in self.ranges.iter().enumerate() {
            let acc: AB::Expr = local[self.acc_col(a)].into();
            let acc_n: AB::Expr = next[self.acc_col(a)].into();
            builder.assert_zero(per[P_WIN_FIRST].clone() * acc.clone() * (acc.clone() - AB::Expr::ONE));
            let d = acc_n - acc.clone().double();
            builder.assert_zero(per[P_WIN_INNER].clone() * d.clone() * (d - AB::Expr::ONE));
            let sel = if r.bits == LIMB_BITS { per[P_WIN_LAST16].clone() } else { per[P_WIN_LAST5].clone() };
            let target: AB::Expr = lr[r.reg].into();
            builder.assert_zero(sel * (acc - target));
        }
    }

    fn src_val(s: Src, regs: &[F], pubs: &[F]) -> F {
        match s {
            Src::Zero => F::ZERO,
            Src::Reg(i) => regs[i],
            Src::Pub(i) => pubs[i],
            Src::Const(c) => F::from_u32(c),
        }
    }

    fn input_val(&self, b: usize, prev: &[F; WIDTH], regs: &[F], pubs: &[F]) -> [F; WIDTH] {
        match &self.blocks[b].input {
            Input::Fresh { tag, rate } => {
                let r: Vec<F> = rate.iter().map(|s| Self::src_val(*s, regs, pubs)).collect();
                fresh_state(&r, *tag)
            }
            Input::Cont { rate } => {
                let mut s = *prev;
                for (i, src) in rate.iter().enumerate() {
                    s[i] += Self::src_val(*src, regs, pubs);
                }
                s
            }
            Input::Full(v) => core::array::from_fn(|i| Self::src_val(v[i], regs, pubs)),
        }
    }

    /// Build the full trace from per-row register values (`rows x R`) and public values.
    /// Returns the trace and the permutation output of every block (for public-value derivation).
    pub fn generate(&self, regs: &[Vec<F>], pubs: &[F]) -> (RowMajorMatrix<F>, Vec<[F; WIDTH]>) {
        let n = self.rows();
        let w = self.width();
        let nr = self.n_regs();
        assert_eq!(regs.len(), n);
        let mut values = F::zero_vec(n * w);
        let mut outputs = Vec::with_capacity(self.blocks.len());
        let mut prev = [F::ZERO; WIDTH];
        for b in 0..self.blocks.len() {
            let r0 = b * BLOCK_ROWS;
            let input = self.input_val(b, &prev, &regs[r0], pubs);
            let states = permute_rows(input);
            for r in 0..BLOCK_ROWS {
                let st = if r <= OUT_ROW { states[r] } else { states[OUT_ROW] };
                values[(r0 + r) * w..(r0 + r) * w + WIDTH].copy_from_slice(&st);
            }
            prev = states[OUT_ROW];
            outputs.push(prev);
        }
        for (row, rv) in regs.iter().enumerate() {
            assert_eq!(rv.len(), nr);
            values[row * w + WIDTH..row * w + WIDTH + nr].copy_from_slice(rv);
        }
        // Range accumulators: MSB-first bits of the register's canonical value.
        for (a, rc) in self.ranges.iter().enumerate() {
            let col = self.acc_col(a);
            for win in 0..n / LIMB_BITS {
                let row0 = win * LIMB_BITS;
                let target = regs[row0 + LIMB_BITS - 1][rc.reg];
                let v = p3_field::PrimeField64::as_canonical_u64(&target);
                let mut acc: u64 = 0;
                for i in 0..LIMB_BITS {
                    let bit = if i < rc.bits { (v >> (rc.bits - 1 - i)) & 1 } else { 0 };
                    acc = if i == 0 { bit } else { (2 * acc + bit) % (crate::poseidon2::P as u64) };
                    values[(row0 + i) * w + col] = F::from_u64(acc);
                }
            }
        }
        // S-box auxiliaries (P3, D-067): y_i = (s_i + rc_i)^3 on the rows whose transition
        // applies the S-box to lane i; every other aux cell stays 0 (the constraint pins it).
        for row in 0..n {
            let lanes = match row_kind(row) {
                RowKind::Full => WIDTH,
                RowKind::Partial => 1,
                RowKind::Copy | RowKind::Boundary => 0,
            };
            let rc = round_constants(row);
            for i in 0..lanes {
                let x = values[row * w + i] + rc[i];
                values[row * w + self.aux_col(i)] = x * x * x;
            }
        }
        // Sanity: round transitions hold (cheap native check of our own generator).
        debug_assert!({
            let row = |i: usize| -> [F; WIDTH] { core::array::from_fn(|j| values[i * w + j]) };
            (0..n - 1).all(|i| match row_kind(i) {
                RowKind::Full => full_round(&row(i), &round_constants(i)) == row(i + 1),
                RowKind::Partial => partial_round(&row(i), round_constants(i)[0]) == row(i + 1),
                RowKind::Copy => row(i) == row(i + 1),
                RowKind::Boundary => true,
            })
        });
        (RowMajorMatrix::new(values, w), outputs)
    }
}
