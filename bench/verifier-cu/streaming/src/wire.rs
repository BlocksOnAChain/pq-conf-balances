//! C2 (Stage 3b.3, D-069): hand-written decoders for the proof sections and the `TOut`
//! carry-over.
//!
//! They read the postcard 1.2.0 wire layout directly and build the same values as
//! `postcard` + `serde` (the generic decoders in `sections::reference` and
//! `units::reference_tout`), with the same accept/reject result on every input. The
//! differential test `tests/c2_parse.rs` checks this on real proofs and on mutated, truncated
//! and extended bytes. The proof format does not change.
//!
//! Wire rules reproduced here (postcard 1.2.0 `src/de/deserializer.rs`, serde derive):
//! - struct / tuple / fixed array: the fields in order, no framing (`deserialize_tuple`,
//!   `deserialize_struct`); `PhantomData` is a unit struct and takes 0 bytes.
//! - `Vec<T>` / `usize`: varint length, `try_take_varint_u64` (64-bit targets, which host and
//!   SBF are): at most 10 bytes, the 10th byte must be <= 1, a continuation bit on the 10th
//!   byte or a missing byte is an error. Non-minimal ("overlong") encodings within 10 bytes are
//!   accepted, as postcard accepts them.
//! - `Option<T>`: one tag byte, 0 = None, 1 = Some, anything else is an error.
//! - `u8`: one raw byte. `[u8; N]`: N raw bytes.
//! - `MontyField31` (`Val`): 4 raw little-endian bytes of the Montgomery value, rejected unless
//!   `< P` (p3-monty-31 0.8.0 monty_31.rs:167-195, binary formats).
//! - `BinomialExtensionField<Val, 5>` (`Challenge`): 5 `Val`s (`array_serialization`).
//! - `MerkleCap` (`Com`): a `Vec<[u8; 32]>` whose length must be a power of two
//!   (p3-symmetric 0.8.0 hash.rs:57-82).
//! - `OpenedValues`: six flat fields, then the preprocessed-shape checks
//!   (p3-uni-stark 0.8.0 proof.rs `Deserialize for OpenedValues`).
//!
//! Hardening: every read is bounds-checked through `Rd`, nothing indexes attacker bytes
//! directly, nothing panics on any input (the only assertion reachable, `MerkleCap::new`'s
//! power-of-two check, is tested first), and a `Vec` length that the remaining bytes cannot
//! hold is rejected before anything is allocated (each element takes at least `min` bytes, so
//! such an input would fail later anyway; serde instead preallocates up to 1 MiB and then
//! fails, with the same result).

use alloc::vec::Vec;

use p3_field::PrimeField32;
use p3_merkle_tree::PrunedMerklePaths;
use p3_symmetric::MerkleCap;
use p3_uni_stark::{Commitments, OpenedValues, PreprocessedOpenedValues};

use crate::config::{Challenge, Com, Val};
use crate::sections::{Head, InputProof, Rows, Siblings};
use crate::units::{BatchInfo, MatInfo, PointInfo, TOut};

/// BabyBear modulus.
const P: u32 = <Val as PrimeField32>::ORDER_U32;

// Varint lengths decode to u64 and are used as usize, as postcard does on 64-bit targets.
const _: () = assert!(core::mem::size_of::<usize>() == 8);
// `from_monty` relies on `Val` being exactly its u32 Montgomery value.
const _: () = assert!(core::mem::size_of::<Val>() == 4);
const _: () = assert!(core::mem::size_of::<Challenge>() == 20);

/// The field element whose Montgomery representation is `m` (`m < P`, checked by callers).
///
/// `MontyField31` is `#[repr(transparent)]` over its `u32` Montgomery value plus a zero-sized
/// marker (p3-monty-31 0.8.0 monty_31.rs:34-44), and its `Deserialize` stores exactly this
/// value with `new_monty` after the same `< P` check (monty_31.rs:180-195). `new_monty` is
/// `pub(crate)`; the safe public route (`Val::new(m)` times `2^-32`) costs a 64-bit modulo per
/// element on SBF.
#[inline(always)]
fn from_monty(m: u32) -> Val {
    debug_assert!(m < P);
    // SAFETY: `Val` is repr(transparent) over u32 (plus a ZST), so it has the layout of u32,
    // and every caller has checked m < P, the type's only invariant.
    unsafe { core::mem::transmute::<u32, Val>(m) }
}

#[inline(always)]
fn le32(b: &[u8; 4]) -> u32 {
    u32::from_le_bytes(*b)
}

/// A bounds-checked forward reader over untrusted bytes.
pub struct Rd<'a> {
    b: &'a [u8],
}

impl<'a> Rd<'a> {
    pub fn new(b: &'a [u8]) -> Self {
        Self { b }
    }

    pub fn is_empty(&self) -> bool {
        self.b.is_empty()
    }

    #[inline]
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        if n > self.b.len() {
            return None;
        }
        let (a, rest) = self.b.split_at(n);
        self.b = rest;
        Some(a)
    }

    #[inline]
    fn byte(&mut self) -> Option<u8> {
        let (&x, rest) = self.b.split_first()?;
        self.b = rest;
        Some(x)
    }

    /// postcard 1.2.0 `try_take_varint_u64` (deserializer.rs:104-120), as usize.
    #[inline]
    pub fn varint(&mut self) -> Option<usize> {
        let mut out: u64 = 0;
        for i in 0..10 {
            let v = self.byte()?;
            out |= ((v & 0x7f) as u64) << (7 * i);
            if v & 0x80 == 0 {
                // max_of_last_byte::<u64>() = 1 (64 - 63 bits left for the 10th byte).
                if i == 9 && v > 1 {
                    return None;
                }
                return Some(out as usize);
            }
        }
        None
    }

    /// postcard `deserialize_option` tag.
    #[inline]
    fn tag(&mut self) -> Option<bool> {
        match self.byte()? {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    }

    #[inline]
    fn opt<T>(&mut self, f: impl FnOnce(&mut Self) -> Option<T>) -> Option<Option<T>> {
        if self.tag()? {
            Some(Some(f(self)?))
        } else {
            Some(None)
        }
    }

    /// A `Vec<T>` whose elements each take at least `min` (>= 1) bytes.
    #[inline]
    fn seq<T>(&mut self, min: usize, mut f: impl FnMut(&mut Self) -> Option<T>) -> Option<Vec<T>> {
        let n = self.varint()?;
        if n > self.b.len() / min.max(1) {
            return None;
        }
        let mut v = Vec::with_capacity(n);
        for _ in 0..n {
            v.push(f(self)?);
        }
        Some(v)
    }

    #[inline]
    pub fn val(&mut self) -> Option<Val> {
        let b: &[u8; 4] = self.take(4)?.try_into().ok()?;
        let m = le32(b);
        (m < P).then(|| from_monty(m))
    }

    /// `n` field elements from `4 * n` bytes (bulk: one bounds check, then a tight loop).
    #[inline]
    fn vals_n(&mut self, n: usize) -> Option<Vec<Val>> {
        let bytes = self.take(n.checked_mul(4)?)?;
        let mut v = Vec::with_capacity(n);
        let mut bad = false;
        for c in bytes.chunks_exact(4) {
            let m = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
            bad |= m >= P;
            v.push(from_monty(if m < P { m } else { 0 }));
        }
        (!bad).then_some(v)
    }

    /// `Vec<Val>`.
    #[inline]
    pub fn vals(&mut self) -> Option<Vec<Val>> {
        let n = self.varint()?;
        self.vals_n(n)
    }

    #[inline]
    pub fn ch(&mut self) -> Option<Challenge> {
        let b: &[u8; 20] = self.take(20)?.try_into().ok()?;
        let mut a = [0u32; 5];
        for (j, x) in a.iter_mut().enumerate() {
            *x = u32::from_le_bytes([b[4 * j], b[4 * j + 1], b[4 * j + 2], b[4 * j + 3]]);
        }
        if a.iter().any(|&m| m >= P) {
            return None;
        }
        Some(Challenge::new(a.map(from_monty)))
    }

    /// `Vec<Challenge>` (bulk: one bounds check for all `20 * n` bytes).
    #[inline]
    pub fn chs(&mut self) -> Option<Vec<Challenge>> {
        let n = self.varint()?;
        let bytes = self.take(n.checked_mul(20)?)?;
        let mut v = Vec::with_capacity(n);
        let mut bad = false;
        for c in bytes.chunks_exact(20) {
            let mut a = [from_monty(0); 5];
            for (j, x) in a.iter_mut().enumerate() {
                let m = u32::from_le_bytes([c[4 * j], c[4 * j + 1], c[4 * j + 2], c[4 * j + 3]]);
                bad |= m >= P;
                *x = from_monty(if m < P { m } else { 0 });
            }
            v.push(Challenge::new(a));
        }
        (!bad).then_some(v)
    }

    #[inline]
    fn digest(&mut self) -> Option<[u8; 32]> {
        self.take(32)?.try_into().ok()
    }

    /// `MerkleCap<Val, [u8; 32]>`: a power-of-two number of digests.
    pub fn com(&mut self) -> Option<Com> {
        let cap = self.seq(32, Self::digest)?;
        // MerkleCap::new asserts this; test first so no input can panic.
        cap.len().is_power_of_two().then(|| MerkleCap::new(cap))
    }

    /// `Vec<Vec<Vec<Val>>>`.
    fn vals3(&mut self) -> Option<Vec<Vec<Vec<Val>>>> {
        self.seq(1, |r| r.seq(1, Self::vals))
    }

    /// Hiding-MMCS multi-proof `(salts[q][g], PrunedMerklePaths)`: one salt per query `q` and
    /// height group `g` under P1 (D-075, patches/p3-merkle-tree hiding_mmcs.rs; pruning.rs:80-89).
    fn mproof(&mut self) -> Option<InputProof> {
        let salts = self.vals3()?;
        let sibling_hashes = self.seq(32, Self::digest)?;
        Some((salts, PrunedMerklePaths { sibling_hashes }))
    }

    fn usizes(&mut self) -> Option<Vec<usize>> {
        self.seq(1, Self::varint)
    }
}

/// Decode with `f` from exactly `bytes`.
fn exact<'a, T>(bytes: &'a [u8], f: impl FnOnce(&mut Rd<'a>) -> Option<T>) -> Option<T> {
    let mut r = Rd::new(bytes);
    let v = f(&mut r)?;
    r.is_empty().then_some(v)
}

/// rows[b]: `Vec<Vec<Vec<Val>>>`, whole section.
pub fn rows(bytes: &[u8]) -> Option<Rows> {
    exact(bytes, Rd::vals3)
}

/// iprf[b]: the input batch's multi-proof, whole section.
pub fn iprf(bytes: &[u8]) -> Option<InputProof> {
    exact(bytes, Rd::mproof)
}

/// cprf[r]: the commit-phase round's multi-proof (`ExtensionMmcs` uses the inner MMCS proof
/// type), whole section.
pub fn cprf(bytes: &[u8]) -> Option<InputProof> {
    exact(bytes, Rd::mproof)
}

/// sib[r] without the r = 0 round count: `Vec<Vec<Challenge>>`, whole slice.
pub fn sib_body(bytes: &[u8]) -> Option<Siblings> {
    exact(bytes, |r| r.seq(1, Rd::chs))
}

/// The round count at the start of sib[0], and the bytes after it.
pub fn take_len(bytes: &[u8]) -> Option<(usize, &[u8])> {
    let mut r = Rd::new(bytes);
    let n = r.varint()?;
    Some((n, r.b))
}

/// The head section: the `Head` fields, then varint(len(input_openings)) == `nb`, nothing after.
pub fn head(bytes: &[u8], nb: usize) -> Option<Head> {
    let mut r = Rd::new(bytes);
    let commitments = Commitments { trace: r.com()?, quotient_chunks: r.com()?, random: r.opt(Rd::com)? };
    let trace_local = r.chs()?;
    let trace_next = r.opt(Rd::chs)?;
    let pre_local = r.opt(Rd::chs)?;
    let pre_next = r.opt(Rd::chs)?;
    let quotient_chunks = r.seq(1, Rd::chs)?;
    let random = r.opt(Rd::chs)?;
    // The preprocessed-shape checks of `Deserialize for OpenedValues`.
    let preprocessed = match (pre_local, pre_next) {
        (None, None) => None,
        (None, Some(_)) => return None,
        (Some(local), next) => {
            if local.is_empty() {
                return None;
            }
            if let Some(n) = &next {
                if n.len() != local.len() {
                    return None;
                }
            }
            Some(PreprocessedOpenedValues { local, next })
        }
    };
    let opened_values = OpenedValues { trace_local, trace_next, preprocessed, quotient_chunks, random };
    let rand_opened = r.seq(1, |r| r.seq(1, |r| r.seq(1, Rd::chs)))?;
    let batch_pow_witness = r.val()?;
    let commit_phase_commits = r.seq(1, Rd::com)?;
    let commit_pow_witnesses = r.vals()?;
    let len = r.varint()?;
    (len == nb && r.is_empty()).then_some(Head {
        commitments,
        opened_values,
        rand_opened,
        batch_pow_witness,
        commit_phase_commits,
        commit_pow_witnesses,
    })
}

fn point(r: &mut Rd) -> Option<PointInfo> {
    Some(PointInfo { z: r.ch()?, n_values: r.varint()?, offset: r.varint()?, sum_at_z: r.ch()? })
}

fn mat(r: &mut Rd) -> Option<MatInfo> {
    Some(MatInfo { log_domain: r.varint()?, points: r.seq(1, point)? })
}

fn batch(r: &mut Rd) -> Option<BatchInfo> {
    Some(BatchInfo { commit: r.com()?, mats: r.seq(1, mat)? })
}

/// `TOut` as `postcard::from_bytes` decodes it: bytes after the value are ignored.
pub fn tout(bytes: &[u8]) -> Option<TOut> {
    let mut r = Rd::new(bytes);
    Some(TOut {
        alpha: r.ch()?,
        zeta: r.ch()?,
        periodic_values: r.chs()?,
        degree_bits: r.varint()?,
        fri_alpha: r.ch()?,
        betas: r.chs()?,
        indices: r.usizes()?,
        log_arities: r.usizes()?,
        log_global_max_height: r.varint()?,
        final_poly: r.chs()?,
        batches: r.seq(1, batch)?,
        cp_commits: r.seq(1, Rd::com)?,
        heights_desc: r.usizes()?,
        alpha_pow_len: r.varint()?,
    })
}

/// For tests: `from_monty` on a value already checked `< P`.
#[cfg(not(target_os = "solana"))]
pub fn from_monty_checked(m: u32) -> Option<Val> {
    (m < P).then(|| from_monty(m))
}
