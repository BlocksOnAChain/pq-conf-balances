//! VerifySession account: a ProofBuffer (programs/pqcb/src/state.rs, BUF_HDR + proof bytes)
//! extended with the verification state. Little-endian, fixed offsets.
//!
//! ```text
//!   0    magic [8] "PQCBVS02"  (02: refund field, D-050)
//!   8    status u8          1 Open, 2 Verified, 3 Rejected
//!   9    kind u8            0 transfer, 1 apply, 2 withdraw (pqcb buffer_kind values)
//!   10   nb u8              input batches in the section table
//!   11   nr u8              commit-phase rounds in the section table
//!   12   qpf u8             queries per fold unit
//!   13   reject_unit u8
//!   14   n_pubs u16
//!   16   authority [32]     the only key that may write, step or consume (and close)
//!   48   proof_hash [32]    keccak256(proof bytes), checked by unit H before Verified
//!   80   proof_len u32
//!   84   chunk_size u32
//!   88   n_chunks u16
//!   90   short_idx u16      index of the one short chunk (0xFFFF = the last chunk)
//!   92   units_done u32     bit per unit (ids below)
//!   96   reject_code u32
//!   100  first_len u32      length of chunk 0 when it rides in Init (0 = uniform grid)
//!   104  chunk bitmap [32]  bit per chunk (max 256); a chunk is written at most once
//!   136  section table [u32; 17] (max 16 sections + end)
//!   204  tail_len u32       length of the tail chunk, the last chunk, set by InitTail (0 = none; D-071)
//!   208  pubs [u32; 128]    public values (canonical BabyBear), as the pqcb program builds them
//!   720  tout_len u32, 724 tout [6144]   T's outputs (postcard)
//!   6868 reserved, 6880 ro [24 queries][4 heights] Challenge (5 x u32)
//!   8800 refund [32]        receives the lamports on Close and Consume; may also Close (only), D-050
//!   8832 reserved
//!   8928 folded [8 rounds][24 queries] Challenge
//!   13024 proof bytes [proof_len]
//! ```

use p3_field::{BasedVectorSpace, PrimeCharacteristicRing, PrimeField32};

use crate::config::{Challenge, Val};

pub const MAGIC: [u8; 8] = *b"PQCBVS02";
pub const ST_OPEN: u8 = 1;
pub const ST_VERIFIED: u8 = 2;
pub const ST_REJECTED: u8 = 3;
pub const KIND_TRANSFER: u8 = 0;
pub const KIND_APPLY: u8 = 1;
pub const KIND_WITHDRAW: u8 = 2;

pub const O_STATUS: usize = 8;
pub const O_KIND: usize = 9;
pub const O_NB: usize = 10;
pub const O_NR: usize = 11;
pub const O_QPF: usize = 12;
pub const O_REJECT_UNIT: usize = 13;
pub const O_NPUBS: usize = 14;
pub const O_AUTHORITY: usize = 16;
pub const O_HASH: usize = 48;
pub const O_LEN: usize = 80;
pub const O_CHUNK: usize = 84;
pub const O_NCHUNKS: usize = 88;
pub const O_DONE: usize = 92;
pub const O_REJECT_CODE: usize = 96;
pub const O_FIRST: usize = 100;
pub const O_SHORT: usize = 90;
/// D-071: length of the tail chunk (InitTail); 0 for a session made by Init.
pub const O_TAIL: usize = 204;
/// Grid.short value meaning "the short chunk is the last one" (uniform grid).
pub const SHORT_LAST: usize = 0xFFFF;
pub const O_BITMAP: usize = 104;
pub const O_TABLE: usize = 136;
pub const O_PUBS: usize = 208;
pub const O_TOUT_LEN: usize = 720;
pub const O_TOUT: usize = 724;
pub const TOUT_CAP: usize = 6144;
pub const O_RO: usize = 6880;
/// D-050: the funding wallet. In the bytes the ro array leaves free before O_FOLDED (MAX_NQ 24,
/// D-038), so DATA_OFF and the account size are unchanged.
pub const O_REFUND: usize = 8800;
pub const O_FOLDED: usize = 8928;
pub const DATA_OFF: usize = 13024;

pub const MAX_CHUNKS: usize = 256;
pub const MAX_SECTIONS: usize = 16;
pub const MAX_PUBS: usize = 128;
/// D-038: 24 (was 32) so the degree-5 ro/folded arrays keep DATA_OFF (16 queries used).
pub const MAX_NQ: usize = 24;
pub const MAX_H: usize = 4;
pub const MAX_NB: usize = 4;
pub const MAX_NR: usize = 8;
pub const MAX_NF: usize = 8;

// Unit ids (bit positions in units_done).
pub const U_T: u32 = 0;
pub const U_C: u32 = 1;
pub const U_M0: u32 = 2; // .. 2 + MAX_NB   Merkle check of input batch b
pub const U_F0: u32 = 6; // .. 6 + MAX_NF
pub const U_P0: u32 = 14; // .. 14 + MAX_NR
pub const U_H: u32 = 22;
pub const U_R0: u32 = 23; // .. 23 + MAX_NB  reduced-opening terms of input batch b
/// D-038: periodic columns at zeta (split out of T).
pub const U_Z: u32 = 27;

const _: () = assert!(O_TOUT + TOUT_CAP <= O_RO);
/// Bytes of one Challenge in the session state (4 bytes per base coefficient).
pub const CH_BYTES: usize = 4 * <Challenge as BasedVectorSpace<Val>>::DIMENSION;
const _: () = assert!(O_RO + MAX_NQ * MAX_H * CH_BYTES <= O_REFUND);
const _: () = assert!(O_REFUND + 32 <= O_FOLDED);
const _: () = assert!(O_FOLDED + MAX_NR * MAX_NQ * CH_BYTES <= DATA_OFF);
const _: () = assert!(O_TABLE + 4 * (MAX_SECTIONS + 1) <= O_TAIL);
const _: () = assert!(O_TAIL + 4 <= O_PUBS);
const _: () = assert!(O_PUBS + 4 * MAX_PUBS <= O_TOUT_LEN);

pub fn rd_u16(d: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([d[o], d[o + 1]])
}
pub fn rd_u32(d: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(d[o..o + 4].try_into().unwrap())
}
pub fn wr_u16(d: &mut [u8], o: usize, v: u16) {
    d[o..o + 2].copy_from_slice(&v.to_le_bytes());
}
pub fn wr_u32(d: &mut [u8], o: usize, v: u32) {
    d[o..o + 4].copy_from_slice(&v.to_le_bytes());
}

pub fn rd_ch(d: &[u8], o: usize) -> Challenge {
    Challenge::from_basis_coefficients_fn(|i| Val::from_u32(rd_u32(d, o + 4 * i)))
}
pub fn wr_ch(d: &mut [u8], o: usize, v: Challenge) {
    let cs: &[Val] = v.as_basis_coefficients_slice();
    for (i, c) in cs.iter().enumerate() {
        wr_u32(d, o + 4 * i, c.as_canonical_u32());
    }
}

pub fn read_chs(d: &[u8], o: usize, n: usize) -> Vec<Challenge> {
    (0..n).map(|i| rd_ch(d, o + CH_BYTES * i)).collect()
}
pub fn write_chs(d: &mut [u8], o: usize, v: &[Challenge]) {
    for (i, c) in v.iter().enumerate() {
        wr_ch(d, o + CH_BYTES * i, *c);
    }
}

/// Chunk grid: chunk 0 = [0, first) when first > 0 (it rides in Init); then the body, cut into
/// chunks of `cs` bytes except one shorter chunk (the remainder), at index `short` (SHORT_LAST =
/// the last body chunk); then, when tail > 0 (InitTail, D-071), the tail chunk [len - tail, len),
/// always the last index. A client puts the short chunk where it wants the final transaction's
/// chunk, so that chunk leaves room for another instruction; the tail chunk lets the first
/// transaction land the proof's tail section next to Init, independently of the short chunk.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Grid {
    pub first: usize,
    pub cs: usize,
    pub len: usize,
    pub short: usize,
    pub tail: usize,
}

impl Grid {
    pub fn of(h: &[u8]) -> Self {
        Grid {
            first: rd_u32(h, O_FIRST) as usize,
            cs: rd_u32(h, O_CHUNK) as usize,
            len: rd_u32(h, O_LEN) as usize,
            short: rd_u16(h, O_SHORT) as usize,
            tail: rd_u32(h, O_TAIL) as usize,
        }
    }
    fn k0(&self) -> usize {
        (self.first > 0) as usize
    }
    /// End of the body (start of the tail chunk, or len).
    fn body_end(&self) -> usize {
        self.len - self.tail
    }
    /// Chunks between chunk 0's Init part and the tail chunk.
    fn body_chunks(&self) -> usize {
        (self.body_end() - self.first).div_ceil(self.cs)
    }
    fn rem(&self) -> usize {
        (self.body_end() - self.first) - (self.body_chunks() - 1) * self.cs
    }
    pub fn n_chunks(&self) -> usize {
        self.k0() + self.body_chunks() + (self.tail > 0) as usize
    }
    /// Index of the tail chunk, if any.
    pub fn tail_index(&self) -> Option<usize> {
        (self.tail > 0).then(|| self.n_chunks() - 1)
    }
    /// Index of the short chunk (resolves SHORT_LAST to the last body chunk).
    pub fn short_index(&self) -> usize {
        if self.short == SHORT_LAST { self.k0() + self.body_chunks() - 1 } else { self.short }
    }
    /// Whether the grid has at least one body chunk and `short` names a body chunk.
    pub fn valid(&self) -> bool {
        self.cs > 0
            && self.tail < self.len
            && self.first < self.len - self.tail
            && (self.short == SHORT_LAST || (self.short >= self.k0() && self.short < self.k0() + self.body_chunks()))
    }
    /// Index of the chunk holding byte `off` (< len).
    pub fn chunk_of(&self, off: usize) -> usize {
        if off < self.first {
            return 0;
        }
        if off >= self.body_end() {
            return self.n_chunks() - 1;
        }
        let o = off - self.first;
        let sj = self.short_index() - self.k0();
        let ss = sj * self.cs;
        let k = if o < ss {
            o / self.cs
        } else if o < ss + self.rem() {
            sj
        } else {
            sj + 1 + (o - ss - self.rem()) / self.cs
        };
        self.k0() + k
    }
    pub fn bounds(&self, i: usize) -> (usize, usize) {
        if i < self.k0() {
            return (0, self.first);
        }
        if Some(i) == self.tail_index() {
            return (self.body_end(), self.len);
        }
        let j = i - self.k0();
        let sj = self.short_index() - self.k0();
        let a = self.first + if j <= sj { j * self.cs } else { (j - 1) * self.cs + self.rem() };
        let l = if j == sj { self.rem() } else { self.cs };
        (a, (a + l).min(self.body_end()))
    }
    pub fn ranges(&self) -> Vec<(usize, usize)> {
        (0..self.n_chunks()).map(|i| self.bounds(i)).collect()
    }
}

pub fn chunk_set(h: &[u8], i: usize) -> bool {
    h[O_BITMAP + i / 8] & (1 << (i % 8)) != 0
}
pub fn set_chunk(h: &mut [u8], i: usize) {
    h[O_BITMAP + i / 8] |= 1 << (i % 8);
}
pub fn unit_done(h: &[u8], u: u32) -> bool {
    rd_u32(h, O_DONE) & (1 << u) != 0
}
pub fn set_unit(h: &mut [u8], u: u32) {
    let v = rd_u32(h, O_DONE) | (1 << u);
    wr_u32(h, O_DONE, v);
}
pub fn table(h: &[u8], i: usize) -> usize {
    rd_u32(h, O_TABLE + 4 * i) as usize
}
pub fn pubs(h: &[u8]) -> Vec<Val> {
    (0..rd_u16(h, O_NPUBS) as usize).map(|i| Val::from_u32(rd_u32(h, O_PUBS + 4 * i))).collect()
}
