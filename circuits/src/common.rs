//! Shared helpers: amount limbs, commitments, keystream, random field elements.

use p3_field::{PrimeCharacteristicRing, PrimeField64};

use crate::params::{tags, LIMBS, OUT, RAND_ELEMS, WIDTH};
use crate::poseidon2::{hash, permute, F, P};

pub type Digest = [F; OUT];
pub type Rand = [F; RAND_ELEMS];

/// u64 -> 4 little-endian 16-bit limbs.
pub fn limbs(x: u64) -> [F; LIMBS] {
    core::array::from_fn(|i| F::from_u64((x >> (16 * i)) & 0xffff))
}

pub fn limbs_u64(x: u64) -> [u64; LIMBS] {
    core::array::from_fn(|i| (x >> (16 * i)) & 0xffff)
}

/// Balance commitment C = H_balance(b limbs || r).
pub fn commit_balance(b: u64, r: &Rand) -> Digest {
    let mut inp = limbs(b).to_vec();
    inp.extend_from_slice(r);
    hash(tags::BALANCE, &inp)
}

/// Note commitment cm = H_note(v limbs || r_o).
pub fn commit_note(v: u64, r: &Rand) -> Digest {
    let mut inp = limbs(v).to_vec();
    inp.extend_from_slice(r);
    hash(tags::NOTE, &inp)
}

/// Spend-key commitment K = H_spend(sk).
pub fn spend_key_commitment(sk: &Rand) -> Digest {
    hash(tags::SPEND_KEY, sk)
}

/// Auditor key commitment A = H_auditor(k_a).
pub fn auditor_key_commitment(ka: &Rand) -> Digest {
    hash(tags::AUDITOR_KEY, ka)
}

/// Auditor-cipher keystream (12 elements): Poseidon2 keyed by k_a, nonce = first 7 elements of
/// the sender's old balance commitment (unique per spend). NEEDS EXTERNAL REVIEW before any
/// non-demo use.
pub fn auditor_keystream(ka: &Rand, c_old: &Digest) -> [F; 12] {
    let mut s = [F::ZERO; WIDTH];
    s[..8].copy_from_slice(ka);
    s[8..15].copy_from_slice(&c_old[..7]);
    s[15] = F::from_u32(tags::KEYSTREAM);
    let s1 = permute(s);
    let s2 = permute(s1);
    core::array::from_fn(|i| if i < 8 { s1[i] } else { s2[i - 8] })
}

/// Encrypt (v, r_o) for the auditor: ct = (v limbs || r_o) + keystream.
pub fn auditor_encrypt(ka: &Rand, c_old: &Digest, v: u64, ro: &Rand) -> [F; 12] {
    let ks = auditor_keystream(ka, c_old);
    let vl = limbs(v);
    core::array::from_fn(|i| if i < 4 { vl[i] + ks[i] } else { ro[i - 4] + ks[i] })
}

/// Decrypt an auditor ciphertext. Returns None if a limb is out of range.
pub fn auditor_decrypt(ka: &Rand, c_old: &Digest, ct: &[F; 12]) -> Option<(u64, Rand)> {
    let ks = auditor_keystream(ka, c_old);
    let mut v = 0u64;
    for i in 0..4 {
        let l = (ct[i] - ks[i]).as_canonical_u64();
        if l > 0xffff {
            return None;
        }
        v |= l << (16 * i);
    }
    let ro: Rand = core::array::from_fn(|i| ct[4 + i] - ks[4 + i]);
    Some((v, ro))
}

/// Map 32 bytes to 8 canonical field elements (each 4-byte LE word reduced mod p).
/// Used for randomness / keys derived from a seed. Bias is ~2^-4 per element for uniform
/// input; acceptable for demo keys, flagged in the security notes.
pub fn bytes_to_elems(bytes: &[u8; 32]) -> Rand {
    core::array::from_fn(|i| {
        let w = u32::from_le_bytes(bytes[4 * i..4 * i + 4].try_into().unwrap());
        F::from_u32(w % P)
    })
}

/// Pack 8 field elements as 32 bytes (4-byte LE each, canonical).
pub fn elems_to_bytes(x: &[F; 8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    for i in 0..8 {
        out[4 * i..4 * i + 4].copy_from_slice(&(x[i].as_canonical_u64() as u32).to_le_bytes());
    }
    out
}

/// Parse 32 bytes as 8 canonical field elements; None if any word is >= p.
pub fn bytes_to_digest(b: &[u8; 32]) -> Option<Digest> {
    let mut out = [F::ZERO; 8];
    for i in 0..8 {
        let w = u32::from_le_bytes(b[4 * i..4 * i + 4].try_into().unwrap());
        if w >= P {
            return None;
        }
        out[i] = F::from_u32(w);
    }
    Some(out)
}

/// The constant commitment every account starts with: balance 0, randomness 0.
/// It reveals nothing (the balance is public: zero).
pub fn zero_balance_commitment() -> Digest {
    commit_balance(0, &[F::ZERO; 8])
}

/// Bytes of `zero_balance_commitment()`; hardcoded in the program as `ZERO_COMMITMENT`.
pub const ZERO_COMMITMENT_BYTES: [u8; 32] = [
    197, 162, 206, 12, 255, 30, 174, 73, 253, 13, 136, 96, 57, 111, 197, 79, 193, 43, 85, 64, 204,
    183, 210, 102, 11, 40, 113, 104, 23, 153, 157, 43,
];

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zero_commitment_constant() {
        assert_eq!(elems_to_bytes(&zero_balance_commitment()), ZERO_COMMITMENT_BYTES);
    }
}
