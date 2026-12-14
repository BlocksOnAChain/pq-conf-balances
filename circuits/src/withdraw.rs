//! Withdraw circuit.
//!
//! Private: sk, b, r, r'.  Public: C_old, C_new, K, v (4 limbs), ctx (destination, mint, program).
//! Constraints: C_old = H(b, r); K = H(sk); C_new = H(b - v, r'); 0 <= v <= b.

use p3_air::{Air, AirBuilder, BaseAir, WindowAccess};
use p3_field::PrimeCharacteristicRing;
use p3_matrix::dense::RowMajorMatrix;
use std::borrow::Cow;

use crate::common::*;
use crate::machine::{Block, Check, Input, Machine, RangeCheck, RegKind, Src};
use crate::params::{tags, LIMB_BITS};
use crate::poseidon2::F;
use crate::transfer::{eval_sub, sub_limbs};

pub const R_B: usize = 0;
pub const R_R: usize = 4;
pub const R_SK: usize = 12;
pub const R_BP: usize = 20;
pub const R_RP: usize = 24;
pub const R_BRW: usize = 32;
pub const N_REGS: usize = 35;

pub const P_C_OLD: usize = 0;
pub const P_C_NEW: usize = 8;
pub const P_K: usize = 16;
pub const P_V: usize = 24;
pub const P_CTX: usize = 28;
pub const N_PUB: usize = 36;

fn regs(start: usize, n: usize) -> Vec<Src> {
    (start..start + n).map(Src::Reg).collect()
}

pub fn machine() -> Machine {
    let eq = |off: usize| (0..8).map(|j| Check::eq_pub(j, off + j)).collect::<Vec<_>>();
    let mut blocks = vec![
        Block { input: Input::Fresh { tag: tags::BALANCE, rate: [regs(R_B, 4), regs(R_R, 4)].concat() }, checks: vec![] },
        Block { input: Input::Cont { rate: regs(R_R + 4, 4) }, checks: eq(P_C_OLD) },
        Block { input: Input::Fresh { tag: tags::SPEND_KEY, rate: regs(R_SK, 8) }, checks: eq(P_K) },
        Block { input: Input::Fresh { tag: tags::BALANCE, rate: [regs(R_BP, 4), regs(R_RP, 4)].concat() }, checks: vec![] },
        Block { input: Input::Cont { rate: regs(R_RP + 4, 4) }, checks: eq(P_C_NEW) },
    ];
    while blocks.len() < 8 {
        blocks.push(Block { input: Input::Fresh { tag: tags::PAD, rate: vec![] }, checks: vec![] });
    }
    let ranges = (0..4).map(|j| RangeCheck { reg: R_BP + j, bits: LIMB_BITS }).collect();
    Machine::new(vec![RegKind::Global; N_REGS], blocks, ranges, vec![], N_PUB)
}

pub struct WithdrawAir {
    pub m: Machine,
}

impl Default for WithdrawAir {
    fn default() -> Self {
        Self { m: machine() }
    }
}

impl BaseAir<F> for WithdrawAir {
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

impl<AB: AirBuilder<F = F>> Air<AB> for WithdrawAir {
    fn eval(&self, builder: &mut AB) {
        self.m.eval(builder);
        let main = builder.main();
        let l = main.current_slice().to_vec();
        let pubs = builder.public_values().to_vec();
        let reg = |i: usize| -> AB::Expr { l[self.m.reg_col(i)].into() };
        eval_sub(
            builder,
            core::array::from_fn(|j| reg(R_B + j)),
            core::array::from_fn(|j| pubs[P_V + j].into()),
            core::array::from_fn(|j| reg(R_BP + j)),
            core::array::from_fn(|j| reg(R_BRW + j)),
        );
    }
}

#[derive(Clone, Debug)]
pub struct WithdrawWitness {
    pub sk: Rand,
    pub b: u64,
    pub r: Rand,
    pub v: u64,
    pub r_new: Rand,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WithdrawPublic {
    pub c_old: Digest,
    pub c_new: Digest,
    pub k: Digest,
    pub v: u64,
    pub ctx: Digest,
}

impl WithdrawPublic {
    pub fn to_vec(&self) -> Vec<F> {
        let mut out = Vec::with_capacity(N_PUB);
        out.extend_from_slice(&self.c_old);
        out.extend_from_slice(&self.c_new);
        out.extend_from_slice(&self.k);
        out.extend_from_slice(&limbs(self.v));
        out.extend_from_slice(&self.ctx);
        out
    }
}

impl WithdrawWitness {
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
        for j in 0..3 {
            r[R_BRW + j] = F::from_u64(brw[j]);
        }
        r
    }

    pub fn public(&self, ctx: Digest) -> WithdrawPublic {
        WithdrawPublic {
            c_old: commit_balance(self.b, &self.r),
            c_new: commit_balance(self.b.wrapping_sub(self.v), &self.r_new),
            k: spend_key_commitment(&self.sk),
            v: self.v,
            ctx,
        }
    }
}

pub fn build_trace(m: &Machine, regs: &[F], v_limbs: [F; 4], ctx: Digest) -> (RowMajorMatrix<F>, Vec<F>) {
    let rows = vec![regs.to_vec(); m.rows()];
    let mut pubs = vec![F::ZERO; N_PUB];
    pubs[P_V..P_V + 4].copy_from_slice(&v_limbs);
    pubs[P_CTX..P_CTX + 8].copy_from_slice(&ctx);
    let (_, outs) = m.generate(&rows, &pubs);
    pubs[P_C_OLD..P_C_OLD + 8].copy_from_slice(&outs[1][..8]);
    pubs[P_K..P_K + 8].copy_from_slice(&outs[2][..8]);
    pubs[P_C_NEW..P_C_NEW + 8].copy_from_slice(&outs[4][..8]);
    let (trace, _) = m.generate(&rows, &pubs);
    (trace, pubs)
}

pub fn honest_trace(m: &Machine, w: &WithdrawWitness, ctx: Digest) -> (RowMajorMatrix<F>, Vec<F>) {
    let (t, p) = build_trace(m, &w.registers(), limbs(w.v), ctx);
    debug_assert_eq!(p, w.public(ctx).to_vec());
    (t, p)
}
