//! Section table of a serialized proof, for the on-chain streaming verifier (D-035).
//!
//! Client side only: proving and the proof format are unchanged. The proof bytes produced by
//! `prove_kind` (postcard of `p3_uni_stark::Proof<KeccakConfig>`) are the concatenation of
//!
//! ```text
//!   head     commitments | opened_values | random-codeword openings | FRI batch PoW witness
//!            | commit-phase commitments | commit PoW witnesses | varint(nb)
//!   rows[b], iprf[b]   input opening b: opened rows, then its Merkle multi-proof (b < nb)
//!   sib[r], cprf[r]    commit-phase opening r: sibling values (r = 0 preceded by varint(nr)),
//!                      then its Merkle multi-proof (r < nr)
//!   tail     final_poly | query PoW witness | degree_bits | OOD PoW witness
//! ```
//!
//! `compute_offsets` returns (nb, nr, offsets) with offsets[0] = 0 and one end offset per
//! section. The verifier program re-decodes every section exactly at these offsets and rejects
//! otherwise, so a wrong table can only make verification fail. The verifier's own copy is
//! bench/verifier-cu/streaming/src/sections.rs; a bench test checks both agree.

use p3_uni_stark::Commitments;
use serde::Deserialize;

use crate::config::keccak::{ChallengeMmcs, ValMmcs};
use crate::config::{Challenge, Val};

type Com = <ValMmcs as p3_commit::Mmcs<Val>>::Commitment;

#[derive(Deserialize)]
#[allow(dead_code)]
struct Head {
    commitments: Commitments<Com>,
    opened_values: p3_uni_stark::OpenedValues<Challenge>,
    rand_opened: p3_commit::OpenedValues<Challenge>,
    batch_pow_witness: Val,
    commit_phase_commits: Vec<Com>,
    commit_pow_witnesses: Vec<Val>,
}

#[derive(Deserialize)]
#[allow(dead_code)]
struct Tail {
    final_poly: Vec<Challenge>,
    query_pow_witness: Val,
    degree_bits: usize,
    ood_pow_witness: Val,
}

type Rows = Vec<Vec<Vec<Val>>>;
type InputProof = <ValMmcs as p3_commit::Mmcs<Val>>::MultiProof;
type Siblings = Vec<Vec<Challenge>>;
type CommitProof = <ChallengeMmcs as p3_commit::Mmcs<Challenge>>::MultiProof;

fn take_len(bytes: &[u8]) -> Option<(usize, &[u8])> {
    postcard::take_from_bytes::<usize>(bytes).ok()
}

/// (nb, nr, section offsets) of `proof`, or `None` if it does not decode.
pub fn compute_offsets(proof: &[u8]) -> Option<(usize, usize, Vec<u32>)> {
    let mut offs = vec![0u32];
    let at = |rest: &[u8]| (proof.len() - rest.len()) as u32;
    let (_head, rest) = postcard::take_from_bytes::<Head>(proof).ok()?;
    let (nb, mut rest) = take_len(rest)?;
    offs.push(at(rest));
    for _ in 0..nb {
        let (_r, r) = postcard::take_from_bytes::<Rows>(rest).ok()?;
        offs.push(at(r));
        let (_p, r) = postcard::take_from_bytes::<InputProof>(r).ok()?;
        rest = r;
        offs.push(at(rest));
    }
    let (nr, r) = take_len(rest)?;
    if nr == 0 {
        return None;
    }
    rest = r;
    for _ in 0..nr {
        let (_s, r) = postcard::take_from_bytes::<Siblings>(rest).ok()?;
        offs.push(at(r));
        let (_p, r) = postcard::take_from_bytes::<CommitProof>(r).ok()?;
        rest = r;
        offs.push(at(rest));
    }
    let (_t, r) = postcard::take_from_bytes::<Tail>(rest).ok()?;
    offs.push(at(r));
    Some((nb, nr, offs))
}
