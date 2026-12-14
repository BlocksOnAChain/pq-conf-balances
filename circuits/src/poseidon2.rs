//! Poseidon2 (BabyBear, width 16) round functions, written once over any `Algebra<BabyBear>`
//! so the native hash and the AIR constraints use the same code.
//!
//! Round structure (matches `p3_poseidon2::Poseidon2::permute_mut`):
//!   state = M_E(state)
//!   4 x { state += rc_init[i]; state = state^7; state = M_E(state) }
//!   13 x { state[0] += rc_int[i]; state[0] = state[0]^7; state = M_I(state) }
//!   4 x { state += rc_final[i]; state = state^7; state = M_E(state) }

use p3_baby_bear::{
    BabyBear, GenericPoseidon2LinearLayersBabyBear, BABYBEAR_POSEIDON2_RC_16_EXTERNAL_FINAL,
    BABYBEAR_POSEIDON2_RC_16_EXTERNAL_INITIAL, BABYBEAR_POSEIDON2_RC_16_INTERNAL,
};
use p3_field::{Algebra, PrimeCharacteristicRing};
use p3_poseidon2::GenericPoseidon2LinearLayers;

use crate::params::{BLOCK_ROWS, HALF_FULL_ROUNDS, OUT, PARTIAL_ROUNDS, RATE, WIDTH};

pub type F = BabyBear;
/// The BabyBear modulus.
pub const P: u32 = 0x7800_0001;
type LL = GenericPoseidon2LinearLayersBabyBear;

#[inline]
pub fn sbox<A: PrimeCharacteristicRing + Clone>(x: A) -> A {
    let x2 = x.clone() * x.clone();
    let x3 = x2.clone() * x.clone();
    let x6 = x3.clone() * x3;
    x6 * x
}

pub fn external_linear<A: PrimeCharacteristicRing>(s: &mut [A; WIDTH]) {
    <LL as GenericPoseidon2LinearLayers<WIDTH>>::external_linear_layer(s);
}

pub fn internal_linear<A: PrimeCharacteristicRing>(s: &mut [A; WIDTH]) {
    <LL as GenericPoseidon2LinearLayers<WIDTH>>::internal_linear_layer(s);
}

/// Kind of transition from row `r` to row `r+1` inside a 32-row block.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum RowKind {
    Full,
    Partial,
    Copy,
    Boundary,
}

pub fn row_kind(r: usize) -> RowKind {
    let r = r % BLOCK_ROWS;
    if r < HALF_FULL_ROUNDS {
        RowKind::Full
    } else if r < HALF_FULL_ROUNDS + PARTIAL_ROUNDS {
        RowKind::Partial
    } else if r < 2 * HALF_FULL_ROUNDS + PARTIAL_ROUNDS {
        RowKind::Full
    } else if r < BLOCK_ROWS - 1 {
        RowKind::Copy
    } else {
        RowKind::Boundary
    }
}

/// Round constants used on the transition out of row `r` (16 values; partial rounds use [0]).
pub fn round_constants(r: usize) -> [F; WIDTH] {
    let r = r % BLOCK_ROWS;
    let mut out = [F::ZERO; WIDTH];
    if r < HALF_FULL_ROUNDS {
        out = BABYBEAR_POSEIDON2_RC_16_EXTERNAL_INITIAL[r];
    } else if r < HALF_FULL_ROUNDS + PARTIAL_ROUNDS {
        out[0] = BABYBEAR_POSEIDON2_RC_16_INTERNAL[r - HALF_FULL_ROUNDS];
    } else if r < 2 * HALF_FULL_ROUNDS + PARTIAL_ROUNDS {
        out = BABYBEAR_POSEIDON2_RC_16_EXTERNAL_FINAL[r - HALF_FULL_ROUNDS - PARTIAL_ROUNDS];
    }
    out
}

/// Full round over any algebra, with round constants given in that algebra.
pub fn full_round<A: PrimeCharacteristicRing + Clone>(s: &[A; WIDTH], rc: &[A; WIDTH]) -> [A; WIDTH] {
    let mut t: [A; WIDTH] = core::array::from_fn(|i| sbox(s[i].clone() + rc[i].clone()));
    external_linear(&mut t);
    t
}

/// Partial round over any algebra.
pub fn partial_round<A: PrimeCharacteristicRing + Clone>(s: &[A; WIDTH], rc0: A) -> [A; WIDTH] {
    let mut t = s.clone();
    t[0] = sbox(t[0].clone() + rc0);
    internal_linear(&mut t);
    t
}

/// Native permutation computed row by row; returns the 22 intermediate states (row 0 = M_E(input)).
pub fn permute_rows(input: [F; WIDTH]) -> Vec<[F; WIDTH]> {
    let mut s = input;
    external_linear(&mut s);
    let mut rows = vec![s];
    for r in 0..(2 * HALF_FULL_ROUNDS + PARTIAL_ROUNDS) {
        let rc = round_constants(r);
        s = match row_kind(r) {
            RowKind::Full => full_round(&s, &rc),
            RowKind::Partial => partial_round(&s, rc[0]),
            _ => unreachable!(),
        };
        rows.push(s);
    }
    rows
}

pub fn permute(input: [F; WIDTH]) -> [F; WIDTH] {
    *permute_rows(input).last().unwrap()
}

/// Initial sponge state: inputs in the rate, domain tag in the first capacity element.
pub fn fresh_state(rate: &[F], tag: u32) -> [F; WIDTH] {
    assert!(rate.len() <= RATE);
    let mut s = [F::ZERO; WIDTH];
    s[..rate.len()].copy_from_slice(rate);
    s[RATE] = F::from_u32(tag);
    s
}

/// Fixed-length sponge hash: absorb `inputs` (length a multiple of nothing; zero padded to the
/// rate), output 8 elements. The input length is fixed per tag, so zero padding is unambiguous.
pub fn hash(tag: u32, inputs: &[F]) -> [F; OUT] {
    let mut chunks = inputs.chunks(RATE);
    let first = chunks.next().unwrap_or(&[]);
    let mut s = permute(fresh_state(first, tag));
    for c in chunks {
        for (i, x) in c.iter().enumerate() {
            s[i] += *x;
        }
        s = permute(s);
    }
    core::array::from_fn(|i| s[i])
}

/// Generic helper so AIR code can build `[A; 16]` from field constants.
pub fn lift<A: Algebra<F>>(x: &[F; WIDTH]) -> [A; WIDTH] {
    core::array::from_fn(|i| A::from(x[i]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use p3_baby_bear::default_babybear_poseidon2_16;
    use p3_symmetric::Permutation;

    #[test]
    fn matches_plonky3_permutation() {
        let perm = default_babybear_poseidon2_16();
        for seed in 0..8u32 {
            let input: [F; WIDTH] = core::array::from_fn(|i| F::from_u32(seed * 1000 + i as u32 * 7 + 1));
            let mut expected = input;
            perm.permute_mut(&mut expected);
            assert_eq!(permute(input), expected);
        }
    }
}
