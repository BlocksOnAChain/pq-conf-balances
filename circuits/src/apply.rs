//! Apply-pending-balance circuit (fixed 8 slots).
//!
//! Private: sk, b, r, r', and per slot: v_i, r_i, skip_i.
//! Public: C_old, C_new, K, cm_1..cm_8, deposit (4 limbs), ctx.
//! Constraints: C_old = H(b, r); K = H(sk); for each slot with skip_i = 0, cm_i = H(v_i, r_i);
//! C_new = H(b + dep + sum (1 - skip_i) v_i, r') with the sum < 2^64 (16-bit limbs, 5-bit carries).
//!
//! The pending-note list itself (cm_1..cm_n) is checked by the program against the account's
//! Keccak hash chain; unused slots must carry cm = 0 (see docs/DECISIONS.md D-008).

use p3_air::{Air, AirBuilder, BaseAir, WindowAccess};
use p3_field::{PrimeCharacteristicRing, PrimeField64};
use p3_matrix::dense::RowMajorMatrix;
use std::borrow::Cow;

use crate::common::*;
use crate::machine::{Block, Check, Input, Machine, RangeCheck, RegKind, Src};
use crate::params::{tags, APPLY_SLOTS, BLOCK_ROWS, CARRY_BITS, LIMB_BITS};
use crate::poseidon2::F;

pub const R_SK: usize = 0;
pub const R_B: usize = 8;
pub const R_R: usize = 12;
pub const R_RP: usize = 20;
pub const R_BN: usize = 28;
pub const R_C: usize = 32;
pub const R_V: usize = 35; // segment
pub const R_RS: usize = 39; // segment
pub const R_SKIP: usize = 47; // segment
pub const R_S: usize = 48; // custom running sum
pub const N_REGS: usize = 52;

pub const P_C_OLD: usize = 0;
pub const P_C_NEW: usize = 8;
pub const P_K: usize = 16;
pub const P_CM: usize = 24; // 8 x 8
pub const P_DEP: usize = 88;
pub const P_CTX: usize = 92;
pub const N_PUB: usize = 100;

fn regs(start: usize, n: usize) -> Vec<Src> {
    (start..start + n).map(Src::Reg).collect()
}

pub fn machine() -> Machine {
    let mut blocks = Vec::new();
    for i in 0..APPLY_SLOTS {
        blocks.push(Block {
            input: Input::Fresh { tag: tags::NOTE, rate: [regs(R_V, 4), regs(R_RS, 4)].concat() },
            checks: vec![],
        });
        blocks.push(Block {
            input: Input::Cont { rate: regs(R_RS + 4, 4) },
            checks: (0..8)
                .map(|j| Check {
                    state: j,
                    plus: Src::Zero,
                    minus: Src::Pub(P_CM + 8 * i + j),
                    gate_not_reg: Some(R_SKIP),
                })
                .collect(),
        });
    }
    let eq = |off: usize| (0..8).map(|j| Check::eq_pub(j, off + j)).collect::<Vec<_>>();
    blocks.push(Block { input: Input::Fresh { tag: tags::BALANCE, rate: [regs(R_B, 4), regs(R_R, 4)].concat() }, checks: vec![] });
    blocks.push(Block { input: Input::Cont { rate: regs(R_R + 4, 4) }, checks: eq(P_C_OLD) });
    blocks.push(Block { input: Input::Fresh { tag: tags::SPEND_KEY, rate: regs(R_SK, 8) }, checks: eq(P_K) });
    blocks.push(Block { input: Input::Fresh { tag: tags::BALANCE, rate: [regs(R_BN, 4), regs(R_RP, 4)].concat() }, checks: vec![] });
    blocks.push(Block { input: Input::Cont { rate: regs(R_RP + 4, 4) }, checks: eq(P_C_NEW) });
    while !blocks.len().is_power_of_two() {
        blocks.push(Block { input: Input::Fresh { tag: tags::PAD, rate: vec![] }, checks: vec![] });
    }
    let mut kinds = vec![RegKind::Global; N_REGS];
    for k in kinds.iter_mut().take(R_SKIP + 1).skip(R_V) {
        *k = RegKind::Segment;
    }
    for k in kinds.iter_mut().take(R_S + 4).skip(R_S) {
        *k = RegKind::Custom;
    }
    let mut ranges = Vec::new();
    for j in 0..4 {
        ranges.push(RangeCheck { reg: R_BN + j, bits: LIMB_BITS });
        ranges.push(RangeCheck { reg: R_V + j, bits: LIMB_BITS });
    }
    for j in 0..3 {
        ranges.push(RangeCheck { reg: R_C + j, bits: CARRY_BITS });
    }
    let seg_ends = (0..APPLY_SLOTS).map(|i| 2 * i + 1).collect();
    Machine::new(kinds, blocks, ranges, seg_ends, N_PUB)
}

pub struct ApplyAir {
    pub m: Machine,
}

impl Default for ApplyAir {
    fn default() -> Self {
        Self { m: machine() }
    }
}

impl BaseAir<F> for ApplyAir {
    fn width(&self) -> usize {
        self.m.width()
    }
    fn num_public_values(&self) -> usize {
        N_PUB
    }
    fn num_periodic_columns(&self) -> usize {
        self.m.periodic().len()
    }
    fn periodic_columns(&self) -> Cow<'_, [Vec<F>]> {
        Cow::Borrowed(self.m.periodic())
    }
}

impl<AB: AirBuilder<F = F>> Air<AB> for ApplyAir {
    fn eval(&self, builder: &mut AB) {
        self.m.eval(builder);
        let main = builder.main();
        let l = main.current_slice().to_vec();
        let n = main.next_slice().to_vec();
        let pubs = builder.public_values().to_vec();
        let seg_free: AB::Expr = builder.periodic_values()[Machine::seg_free_sel()].into();
        let reg = |i: usize| -> AB::Expr { l[self.m.reg_col(i)].into() };
        let nreg = |i: usize| -> AB::Expr { n[self.m.reg_col(i)].into() };
        let skip = reg(R_SKIP);
        builder.assert_bool(skip.clone());
        let take = AB::Expr::ONE - skip;
        for j in 0..4 {
            // Running sum: S' = S + seg_free * (1 - skip) * v.
            builder.when_transition().assert_zero(
                nreg(R_S + j) - reg(R_S + j) - seg_free.clone() * take.clone() * reg(R_V + j),
            );
            // Start: S = b + deposit.
            let dep: AB::Expr = pubs[P_DEP + j].into();
            builder.when_first_row().assert_zero(reg(R_S + j) - reg(R_B + j) - dep);
        }
        // End: normalise S into 16-bit limbs of b_new with 5-bit carries; top carry 0.
        let base = AB::Expr::from(F::from_u32(1 << 16));
        for j in 0..4 {
            let cin = if j == 0 { AB::Expr::ZERO } else { reg(R_C + j - 1) };
            let cout = if j == 3 { AB::Expr::ZERO } else { reg(R_C + j) };
            builder
                .when_last_row()
                .assert_zero(reg(R_BN + j) + base.clone() * cout - reg(R_S + j) - cin);
        }
    }
}

#[derive(Clone, Debug)]
pub struct Note {
    pub v: u64,
    pub r: Rand,
}

#[derive(Clone, Debug)]
pub struct ApplyWitness {
    pub sk: Rand,
    pub b: u64,
    pub r: Rand,
    pub r_new: Rand,
    /// Up to 8 pending notes: (commitment, opening if known). `None` opening = skip.
    pub notes: Vec<(Digest, Option<Note>)>,
    /// Public deposits folded in by this apply.
    pub deposit: u64,
}

impl ApplyWitness {
    pub fn credited(&self) -> u64 {
        self.notes.iter().filter_map(|(_, o)| o.as_ref().map(|n| n.v)).sum::<u64>() + self.deposit
    }
    pub fn new_balance(&self) -> u64 {
        self.b + self.credited()
    }
}

/// Build the per-row registers. `skip_override` lets tests count a skipped note anyway.
pub fn build_registers(m: &Machine, w: &ApplyWitness, count_skipped_value: Option<(usize, u64)>) -> Vec<Vec<F>> {
    assert!(w.notes.len() <= APPLY_SLOTS);
    let mut g = vec![F::ZERO; N_REGS];
    g[R_SK..R_SK + 8].copy_from_slice(&w.sk);
    g[R_B..R_B + 4].copy_from_slice(&limbs(w.b));
    g[R_R..R_R + 8].copy_from_slice(&w.r);
    g[R_RP..R_RP + 8].copy_from_slice(&w.r_new);
    // Per-slot values (v, r, skip, counted value).
    let mut slots: Vec<([u64; 4], Rand, bool)> = Vec::new();
    for i in 0..APPLY_SLOTS {
        match w.notes.get(i) {
            Some((_, Some(n))) => slots.push((limbs_u64(n.v), n.r, false)),
            _ => slots.push(([0; 4], [F::ZERO; 8], true)),
        }
    }
    if let Some((i, v)) = count_skipped_value {
        // Cheat: claim a skipped note's value while keeping skip = 1.
        slots[i].0 = limbs_u64(v);
    }
    // Running sum per limb (unnormalised).
    let mut s: [u64; 4] = core::array::from_fn(|j| limbs_u64(w.b)[j] + limbs_u64(w.deposit)[j]);
    let rows = m.rows();
    let slot_rows = 2 * BLOCK_ROWS;
    let mut out = Vec::with_capacity(rows);
    let mut sums_per_slot = Vec::new();
    for (i, (vl, _, skip)) in slots.iter().enumerate() {
        sums_per_slot.push(s);
        let cheat = count_skipped_value.map(|(ci, _)| ci == i).unwrap_or(false);
        if !*skip || cheat {
            for j in 0..4 {
                s[j] += vl[j];
            }
        }
    }
    let final_s = s;
    // Normalise.
    let mut bn = [0u64; 4];
    let mut c = [0u64; 3];
    let mut carry = 0u64;
    for j in 0..4 {
        let t = final_s[j] + carry;
        bn[j] = t & 0xffff;
        carry = t >> 16;
        if j < 3 {
            c[j] = carry;
        }
    }
    for j in 0..4 {
        g[R_BN + j] = F::from_u64(bn[j]);
    }
    for j in 0..3 {
        g[R_C + j] = F::from_u64(c[j]);
    }
    for row in 0..rows {
        let mut rv = g.clone();
        let slot = (row / slot_rows).min(APPLY_SLOTS - 1);
        let (vl, rs, skip) = &slots[slot];
        for j in 0..4 {
            rv[R_V + j] = F::from_u64(vl[j]);
        }
        rv[R_RS..R_RS + 8].copy_from_slice(rs);
        rv[R_SKIP] = F::from_bool(*skip);
        let ssum = if row / slot_rows < APPLY_SLOTS { sums_per_slot[row / slot_rows] } else { final_s };
        for j in 0..4 {
            rv[R_S + j] = F::from_u64(ssum[j]);
        }
        out.push(rv);
    }
    out
}

pub fn build_trace(m: &Machine, regs: &[Vec<F>], cms: &[Digest], deposit: u64, ctx: Digest) -> (RowMajorMatrix<F>, Vec<F>) {
    let mut pubs = vec![F::ZERO; N_PUB];
    for (i, cm) in cms.iter().enumerate() {
        pubs[P_CM + 8 * i..P_CM + 8 * i + 8].copy_from_slice(cm);
    }
    pubs[P_DEP..P_DEP + 4].copy_from_slice(&limbs(deposit));
    pubs[P_CTX..P_CTX + 8].copy_from_slice(&ctx);
    let (_, outs) = m.generate(regs, &pubs);
    let base = 2 * APPLY_SLOTS;
    pubs[P_C_OLD..P_C_OLD + 8].copy_from_slice(&outs[base + 1][..8]);
    pubs[P_K..P_K + 8].copy_from_slice(&outs[base + 2][..8]);
    pubs[P_C_NEW..P_C_NEW + 8].copy_from_slice(&outs[base + 4][..8]);
    let (trace, _) = m.generate(regs, &pubs);
    (trace, pubs)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApplyPublic {
    pub c_old: Digest,
    pub c_new: Digest,
    pub k: Digest,
    pub cms: [Digest; APPLY_SLOTS],
    pub deposit: u64,
    pub ctx: Digest,
}

impl ApplyPublic {
    pub fn to_vec(&self) -> Vec<F> {
        let mut v = Vec::with_capacity(N_PUB);
        v.extend_from_slice(&self.c_old);
        v.extend_from_slice(&self.c_new);
        v.extend_from_slice(&self.k);
        for cm in &self.cms {
            v.extend_from_slice(cm);
        }
        v.extend_from_slice(&limbs(self.deposit));
        v.extend_from_slice(&self.ctx);
        v
    }
}

impl ApplyWitness {
    pub fn cms(&self) -> [Digest; APPLY_SLOTS] {
        core::array::from_fn(|i| self.notes.get(i).map(|n| n.0).unwrap_or([F::ZERO; 8]))
    }
    pub fn public(&self, ctx: Digest) -> ApplyPublic {
        ApplyPublic {
            c_old: commit_balance(self.b, &self.r),
            c_new: commit_balance(self.new_balance(), &self.r_new),
            k: spend_key_commitment(&self.sk),
            cms: self.cms(),
            deposit: self.deposit,
            ctx,
        }
    }
}

pub fn honest_trace(m: &Machine, w: &ApplyWitness, ctx: Digest) -> (RowMajorMatrix<F>, Vec<F>) {
    let regs = build_registers(m, w, None);
    let (t, p) = build_trace(m, &regs, &w.cms(), w.deposit, ctx);
    debug_assert_eq!(p, w.public(ctx).to_vec());
    let _ = PrimeField64::as_canonical_u64(&p[0]);
    (t, p)
}
