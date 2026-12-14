//! Transfer circuit.
//!
//! Private: sk, b, r, v, r', r_o, k_a.  Public: C_old, C_new, K, cm, A, ct_aud, ctx.
//! Constraints: C_old = H(b, r); K = H(sk); C_new = H(b - v, r'); cm = H(v, r_o);
//! 0 <= v <= b < 2^64 (16-bit limbs, borrow chain, final borrow 0); A = H(k_a);
//! ct_aud = (v, r_o) + keystream(k_a, C_old).
//! `ctx` (program id, mint, recipient, epoch digest) is bound through the Fiat-Shamir transcript.

use p3_air::{Air, AirBuilder, BaseAir, WindowAccess};
use p3_field::{PrimeCharacteristicRing, PrimeField64};
use p3_matrix::dense::RowMajorMatrix;
use std::borrow::Cow;

use crate::common::*;
use crate::machine::{Block, Check, Input, Machine, RangeCheck, RegKind, Src};
use crate::params::{tags, LIMB_BITS};
use crate::poseidon2::F;

// Register indices.
pub const R_B: usize = 0;
pub const R_R: usize = 4;
pub const R_SK: usize = 12;
pub const R_BP: usize = 20;
pub const R_RP: usize = 24;
pub const R_V: usize = 32;
pub const R_RO: usize = 36;
pub const R_KA: usize = 44;
pub const R_BRW: usize = 52;
pub const N_REGS: usize = 55;

// Public value offsets.
pub const P_C_OLD: usize = 0;
pub const P_C_NEW: usize = 8;
pub const P_K: usize = 16;
pub const P_CM: usize = 24;
pub const P_A: usize = 32;
pub const P_CT: usize = 40;
pub const P_CTX: usize = 52;
pub const N_PUB: usize = 60;

fn regs(start: usize, n: usize) -> Vec<Src> {
    (start..start + n).map(Src::Reg).collect()
}

pub fn machine() -> Machine {
    let mut blocks = Vec::new();
    let eq = |off: usize| (0..8).map(|j| Check::eq_pub(j, off + j)).collect::<Vec<_>>();
    // 0,1: C_old
    blocks.push(Block {
        input: Input::Fresh { tag: tags::BALANCE, rate: [regs(R_B, 4), regs(R_R, 4)].concat() },
        checks: vec![],
    });
    blocks.push(Block { input: Input::Cont { rate: regs(R_R + 4, 4) }, checks: eq(P_C_OLD) });
    // 2: K
    blocks.push(Block { input: Input::Fresh { tag: tags::SPEND_KEY, rate: regs(R_SK, 8) }, checks: eq(P_K) });
    // 3,4: C_new
    blocks.push(Block {
        input: Input::Fresh { tag: tags::BALANCE, rate: [regs(R_BP, 4), regs(R_RP, 4)].concat() },
        checks: vec![],
    });
    blocks.push(Block { input: Input::Cont { rate: regs(R_RP + 4, 4) }, checks: eq(P_C_NEW) });
    // 5,6: cm
    blocks.push(Block {
        input: Input::Fresh { tag: tags::NOTE, rate: [regs(R_V, 4), regs(R_RO, 4)].concat() },
        checks: vec![],
    });
    blocks.push(Block { input: Input::Cont { rate: regs(R_RO + 4, 4) }, checks: eq(P_CM) });
    // 7: A
    blocks.push(Block { input: Input::Fresh { tag: tags::AUDITOR_KEY, rate: regs(R_KA, 8) }, checks: eq(P_A) });
    // 8,9: keystream, ct_aud
    let mut full = regs(R_KA, 8);
    full.extend((0..7).map(|j| Src::Pub(P_C_OLD + j)));
    full.push(Src::Const(tags::KEYSTREAM));
    let ct = |j: usize, plus: usize, ct_idx: usize| Check {
        state: j,
        plus: Src::Reg(plus),
        minus: Src::Pub(P_CT + ct_idx),
        gate_not_reg: None,
    };
    let mut c8 = Vec::new();
    for j in 0..4 {
        c8.push(ct(j, R_V + j, j));
    }
    for j in 0..4 {
        c8.push(ct(4 + j, R_RO + j, 4 + j));
    }
    blocks.push(Block { input: Input::Full(full), checks: c8 });
    blocks.push(Block { input: Input::Cont { rate: vec![] }, checks: (0..4).map(|j| ct(j, R_RO + 4 + j, 8 + j)).collect() });
    while blocks.len() < 16 {
        blocks.push(Block { input: Input::Fresh { tag: tags::PAD, rate: vec![] }, checks: vec![] });
    }
    let mut kinds = vec![RegKind::Global; N_REGS];
    kinds[R_BRW..R_BRW + 3].iter_mut().for_each(|k| *k = RegKind::Global);
    let mut ranges = Vec::new();
    for j in 0..4 {
        ranges.push(RangeCheck { reg: R_V + j, bits: LIMB_BITS });
        ranges.push(RangeCheck { reg: R_BP + j, bits: LIMB_BITS });
    }
    Machine::new(kinds, blocks, ranges, vec![], N_PUB)
}

pub struct TransferAir {
    pub m: Machine,
}

impl Default for TransferAir {
    fn default() -> Self {
        Self { m: machine() }
    }
}

impl BaseAir<F> for TransferAir {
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

/// b' = b - v - borrow_in + 2^16 * borrow_out, per limb; final borrow 0. Borrows are booleans.
pub(crate) fn eval_sub<AB: AirBuilder<F = F>>(
    builder: &mut AB,
    b: [AB::Expr; 4],
    v: [AB::Expr; 4],
    bp: [AB::Expr; 4],
    brw: [AB::Expr; 3],
) {
    let base = AB::Expr::from(F::from_u32(1 << 16));
    for x in brw.iter() {
        builder.when_first_row().assert_bool(x.clone());
    }
    for j in 0..4 {
        let bin = if j == 0 { AB::Expr::ZERO } else { brw[j - 1].clone() };
        let bout = if j == 3 { AB::Expr::ZERO } else { brw[j].clone() };
        let rhs = b[j].clone() - v[j].clone() - bin + base.clone() * bout;
        builder.when_first_row().assert_zero(bp[j].clone() - rhs);
    }
}

impl<AB: AirBuilder<F = F>> Air<AB> for TransferAir {
    fn eval(&self, builder: &mut AB) {
        self.m.eval(builder);
        let main = builder.main();
        let l = main.current_slice().to_vec();
        let reg = |i: usize| -> AB::Expr { l[self.m.reg_col(i)].into() };
        eval_sub(
            builder,
            core::array::from_fn(|j| reg(R_B + j)),
            core::array::from_fn(|j| reg(R_V + j)),
            core::array::from_fn(|j| reg(R_BP + j)),
            core::array::from_fn(|j| reg(R_BRW + j)),
        );
    }
}

/// Private witness of a transfer.
#[derive(Clone, Debug)]
pub struct TransferWitness {
    pub sk: Rand,
    pub b: u64,
    pub r: Rand,
    pub v: u64,
    pub r_new: Rand,
    pub r_o: Rand,
    pub k_a: Rand,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransferPublic {
    pub c_old: Digest,
    pub c_new: Digest,
    pub k: Digest,
    pub cm: Digest,
    pub a: Digest,
    pub ct_aud: [F; 12],
    pub ctx: Digest,
}

impl TransferPublic {
    pub fn to_vec(&self) -> Vec<F> {
        let mut v = Vec::with_capacity(N_PUB);
        v.extend_from_slice(&self.c_old);
        v.extend_from_slice(&self.c_new);
        v.extend_from_slice(&self.k);
        v.extend_from_slice(&self.cm);
        v.extend_from_slice(&self.a);
        v.extend_from_slice(&self.ct_aud);
        v.extend_from_slice(&self.ctx);
        v
    }
    pub fn from_slice(x: &[F]) -> Self {
        assert_eq!(x.len(), N_PUB);
        let d = |o: usize| -> Digest { core::array::from_fn(|i| x[o + i]) };
        TransferPublic {
            c_old: d(P_C_OLD),
            c_new: d(P_C_NEW),
            k: d(P_K),
            cm: d(P_CM),
            a: d(P_A),
            ct_aud: core::array::from_fn(|i| x[P_CT + i]),
            ctx: d(P_CTX),
        }
    }
}

/// Subtract limb-wise with borrows (wrapping mod 2^64 if v > b, which the circuit rejects).
pub(crate) fn sub_limbs(b: u64, v: u64) -> ([u64; 4], [u64; 3]) {
    let bl = limbs_u64(b);
    let vl = limbs_u64(v);
    let mut out = [0u64; 4];
    let mut brw = [0u64; 3];
    let mut borrow = 0i64;
    for j in 0..4 {
        let mut d = bl[j] as i64 - vl[j] as i64 - borrow;
        borrow = if d < 0 { 1 } else { 0 };
        if d < 0 {
            d += 1 << 16;
        }
        out[j] = d as u64;
        if j < 3 {
            brw[j] = borrow as u64;
        }
    }
    (out, brw)
}

impl TransferWitness {
    pub fn new_balance(&self) -> u64 {
        self.b.wrapping_sub(self.v)
    }

    /// The honest register vector.
    pub fn registers(&self) -> Vec<F> {
        let mut r = vec![F::ZERO; N_REGS];
        r[R_B..R_B + 4].copy_from_slice(&limbs(self.b));
        r[R_R..R_R + 8].copy_from_slice(&self.r);
        r[R_SK..R_SK + 8].copy_from_slice(&self.sk);
        let (bp, brw) = sub_limbs(self.b, self.v);
        for j in 0..4 {
            r[R_BP + j] = F::from_u64(bp[j]);
        }
        r[R_RP..R_RP + 8].copy_from_slice(&self.r_new);
        r[R_V..R_V + 4].copy_from_slice(&limbs(self.v));
        r[R_RO..R_RO + 8].copy_from_slice(&self.r_o);
        r[R_KA..R_KA + 8].copy_from_slice(&self.k_a);
        for j in 0..3 {
            r[R_BRW + j] = F::from_u64(brw[j]);
        }
        r
    }

    /// Public values an honest prover would publish.
    pub fn public(&self, ctx: Digest) -> TransferPublic {
        let c_old = commit_balance(self.b, &self.r);
        TransferPublic {
            c_old,
            c_new: commit_balance(self.new_balance(), &self.r_new),
            k: spend_key_commitment(&self.sk),
            cm: commit_note(self.v, &self.r_o),
            a: auditor_key_commitment(&self.k_a),
            ct_aud: auditor_encrypt(&self.k_a, &c_old, self.v, &self.r_o),
            ctx,
        }
    }
}

/// Build a trace from raw registers. Public values are derived from what the trace actually
/// computes (so tests can tamper with registers and see which constraint catches it).
pub fn build_trace(m: &Machine, regs: &[F], ctx: Digest) -> (RowMajorMatrix<F>, Vec<F>) {
    // Pass 1: derive hash outputs with placeholder publics (ct and keystream depend on C_old).
    let rows = vec![regs.to_vec(); m.rows()];
    let mut pubs = vec![F::ZERO; N_PUB];
    let (_, outs) = m.generate(&rows, &pubs);
    pubs[P_C_OLD..P_C_OLD + 8].copy_from_slice(&outs[1][..8]);
    // Pass 2 with the real C_old (block 8 input depends on it).
    let (_, outs) = m.generate(&rows, &pubs);
    pubs[P_K..P_K + 8].copy_from_slice(&outs[2][..8]);
    pubs[P_C_NEW..P_C_NEW + 8].copy_from_slice(&outs[4][..8]);
    pubs[P_CM..P_CM + 8].copy_from_slice(&outs[6][..8]);
    pubs[P_A..P_A + 8].copy_from_slice(&outs[7][..8]);
    for j in 0..4 {
        pubs[P_CT + j] = outs[8][j] + regs[R_V + j];
        pubs[P_CT + 4 + j] = outs[8][4 + j] + regs[R_RO + j];
        pubs[P_CT + 8 + j] = outs[9][j] + regs[R_RO + 4 + j];
    }
    pubs[P_CTX..P_CTX + 8].copy_from_slice(&ctx);
    let (trace, _) = m.generate(&rows, &pubs);
    (trace, pubs)
}

pub fn honest_trace(m: &Machine, w: &TransferWitness, ctx: Digest) -> (RowMajorMatrix<F>, Vec<F>) {
    let (t, p) = build_trace(m, &w.registers(), ctx);
    debug_assert_eq!(TransferPublic::from_slice(&p), w.public(ctx));
    let _ = PrimeField64::as_canonical_u64(&p[0]);
    (t, p)
}
