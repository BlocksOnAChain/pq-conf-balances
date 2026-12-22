//! Proof sections: the serialized proof split at field boundaries, so a verification unit can
//! decode only the bytes it needs.
//!
//! The kit serializes `p3_uni_stark::Proof<Config>` with postcard (`circuits/src/lib.rs`,
//! `postcard::to_allocvec`) and decodes it with `postcard::from_bytes`. Postcard writes a struct
//! or tuple as the plain concatenation of its fields and a `Vec` as a varint length followed by
//! its elements, with no other framing. The proof bytes are therefore the concatenation of:
//!
//! ```text
//!   head    commitments | opened_values | pcs_proof.0 (random-codeword openings)
//!           | fri.batch_pow_witness | fri.commit_phase_commits | fri.commit_pow_witnesses
//!           | varint(len(fri.input_openings))
//!   rows[b]  fri.input_openings[b].opened_values         (b = 0..nb)
//!   iprf[b]  fri.input_openings[b].opening_proof         (salts, pruned Merkle paths)
//!   sib[r]   r = 0: varint(len(fri.commit_phase_openings)), then
//!            commit_phase_openings[0].sibling_values; r > 0: commit_phase_openings[r].sibling_values
//!   cprf[r]  fri.commit_phase_openings[r].opening_proof

//!   tail    fri.final_poly | fri.query_pow_witness | degree_bits | ood_pow_witness
//! ```
//!
//! Each section is decoded to the same serde types as the whole proof. The head, rows, input
//! proofs, siblings and commit-phase proofs use the hand-written decoders of `wire` (C2,
//! D-069), which accept exactly the inputs the postcard deserializer accepts and return the
//! same values (`tests/c2_parse.rs`); the tail uses the postcard deserializer. The client supplies the section offsets as a hint. A unit decodes a section
//! from its declared start and requires the decoder to stop exactly at the declared end.
//! Postcard reads strictly forward with no look-ahead, so by induction from offset 0 a table
//! whose every section decodes exactly is the true table, and the values are the ones
//! `postcard::from_bytes::<Proof<_>>` returns. A wrong table can only cause a rejection.
//!
//! Like `postcard::from_bytes` (used by `pqcb_circuits::verify_kind`), bytes after the tail are
//! ignored.

use p3_fri::{BatchMultiOpening, CommitPhaseMultiStep};
use p3_uni_stark::Commitments;
use serde::Deserialize;

use crate::config::{Challenge, ChallengeMmcs, Com, Val, ValMmcs};
use crate::wire;

/// The head section (see module docs). `Serialize` only for the C2 differential's value
/// comparison (it writes the same fields in the same order).
#[derive(Deserialize, serde::Serialize)]
pub struct Head {
    pub commitments: Commitments<Com>,
    pub opened_values: p3_uni_stark::OpenedValues<Challenge>,
    pub rand_opened: p3_commit::OpenedValues<Challenge>,
    pub batch_pow_witness: Val,
    pub commit_phase_commits: Vec<Com>,
    pub commit_pow_witnesses: Vec<Val>,
}

/// The tail section.
#[derive(Deserialize)]
pub struct Tail {
    pub final_poly: Vec<Challenge>,
    pub query_pow_witness: Val,
    pub degree_bits: usize,
    pub ood_pow_witness: Val,
}

pub type InputOpening = BatchMultiOpening<Val, ValMmcs>;
pub type CommitStep = CommitPhaseMultiStep<Challenge, ChallengeMmcs>;
pub type Rows = Vec<Vec<Vec<Val>>>;
pub type InputProof = <ValMmcs as p3_commit::Mmcs<Val>>::MultiProof;
pub type Siblings = Vec<Vec<Challenge>>;
pub type CommitProof = <ChallengeMmcs as p3_commit::Mmcs<Challenge>>::MultiProof;

/// Section ids in table order: head, then (rows[b], iprf[b]) for each batch, then
/// (sib[r], cprf[r]) for each round, then tail.
#[derive(Clone, Copy, Debug)]
pub struct Layout {
    pub nb: usize,
    pub nr: usize,
}

impl Layout {
    pub fn n_sections(&self) -> usize {
        2 + 2 * self.nb + 2 * self.nr
    }
    pub fn head(&self) -> usize {
        0
    }
    pub fn rows(&self, b: usize) -> usize {
        1 + 2 * b
    }
    pub fn iprf(&self, b: usize) -> usize {
        2 + 2 * b
    }
    pub fn sib(&self, r: usize) -> usize {
        1 + 2 * self.nb + 2 * r
    }
    pub fn cprf(&self, r: usize) -> usize {
        2 + 2 * self.nb + 2 * r
    }
    pub fn tail(&self) -> usize {
        1 + 2 * self.nb + 2 * self.nr
    }
}

/// Reads one varint usize exactly as postcard's `deserialize_seq` reads a `Vec` length
/// (`try_take_varint_usize`, i.e. `try_take_varint_u64` on 64-bit targets, which SBF is).
/// Implemented by deserializing a `usize`, which postcard decodes with the same
/// `try_take_varint_u64` (postcard 1.2.0 src/de/deserializer.rs lines 59-63 and 307-313).
fn take_len(bytes: &[u8]) -> Option<(usize, &[u8])> {
    postcard::take_from_bytes::<usize>(bytes).ok()
}

/// Decode `T` from exactly `bytes` (the decoder must consume every byte).
fn exact<'a, T: Deserialize<'a>>(bytes: &'a [u8]) -> Option<T> {
    match postcard::take_from_bytes::<T>(bytes) {
        Ok((v, rest)) if rest.is_empty() => Some(v),
        _ => None,
    }
}

/// Head: its fields, then the input-openings length, which must equal `nb`.
/// C2 (D-069): hand-written decoder (`wire::head`), same results as `reference::head`.
pub fn parse_head(bytes: &[u8], nb: usize) -> Option<Head> {
    wire::head(bytes, nb)
}

pub fn parse_rows(bytes: &[u8]) -> Option<Rows> {
    wire::rows(bytes)
}

pub fn parse_iprf(bytes: &[u8]) -> Option<InputProof> {
    wire::iprf(bytes)
}

/// sib[r]; for r = 0 the commit-phase-openings length comes first and must equal `nr`.
pub fn parse_sib(bytes: &[u8], r: usize, nr: usize) -> Option<Siblings> {
    if r == 0 {
        let (len, rest) = wire::take_len(bytes)?;
        if len != nr {
            return None;
        }
        wire::sib_body(rest)
    } else {
        wire::sib_body(bytes)
    }
}

pub fn parse_cprf(bytes: &[u8]) -> Option<CommitProof> {
    wire::cprf(bytes)
}

pub fn parse_tail(bytes: &[u8]) -> Option<Tail> {
    exact(bytes)
}

/// The generic decoders (postcard + serde, the same types and deserializer as
/// `postcard::from_bytes::<Proof<_>>`). Before C2 (D-069) the units used these; they stay as
/// the reference for the C2 parse differential (`tests/c2_parse.rs`) and for the client-side
/// `compute_offsets`.
pub mod reference {
    use super::*;

    pub fn head(bytes: &[u8], nb: usize) -> Option<Head> {
        let (head, rest) = postcard::take_from_bytes::<Head>(bytes).ok()?;
        let (len, rest) = take_len(rest)?;
        (len == nb && rest.is_empty()).then_some(head)
    }
    pub fn rows(bytes: &[u8]) -> Option<Rows> {
        exact(bytes)
    }
    pub fn iprf(bytes: &[u8]) -> Option<InputProof> {
        exact(bytes)
    }
    /// sib[r] without the r = 0 round count.
    pub fn sib_body(bytes: &[u8]) -> Option<Siblings> {
        exact(bytes)
    }
    pub fn sib(bytes: &[u8], r: usize, nr: usize) -> Option<Siblings> {
        if r == 0 {
            let (len, rest) = take_len(bytes)?;
            if len != nr {
                return None;
            }
            exact(rest)
        } else {
            exact(bytes)
        }
    }
    pub fn cprf(bytes: &[u8]) -> Option<CommitProof> {
        exact(bytes)
    }
    /// `TOut` as the units loaded it before C2: `postcard::from_bytes` (trailing bytes ignored).
    pub fn tout(bytes: &[u8]) -> Option<crate::units::TOut> {
        postcard::from_bytes(bytes).ok()
    }
}

/// Client side: the canonical section table of `proof` (offsets, len = n_sections + 1), or
/// `None` if the bytes do not decode. Uses the same decoders, field by field.
pub fn compute_offsets(proof: &[u8]) -> Option<(Layout, Vec<u32>)> {
    let mut offs = vec![0u32];
    let at = |rest: &[u8]| (proof.len() - rest.len()) as u32;
    let (_head, rest) = postcard::take_from_bytes::<Head>(proof).ok()?; // generic (reference) decoders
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
    Some((Layout { nb, nr }, offs))
}
