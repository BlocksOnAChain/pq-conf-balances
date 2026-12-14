//! pqcb client crypto: seed-derived keys, ML-KEM-768 + X25519 hybrid channels, a hash ratchet,
//! AES-256-GCM note payloads, 24-word seed backup and 2-of-3 Shamir "demo key shares".
//!
//! No key here is derived from an Ed25519 signature: everything comes from a separate 32-byte
//! seed through HKDF-SHA256 with one label per key (SPEC "Client crypto").
//!
//! Not audited. See docs/DECISIONS.md D-014.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use hkdf::Hkdf;
use ml_kem::kem::Decapsulate;
use ml_kem::EncapsulateDeterministic;
use ml_kem::{EncodedSizeUser, KemCore, MlKem768, B32};
use sha2::Sha256;
use sha3::{Digest as _, Sha3_256};
use x25519_dalek::{PublicKey as XPublic, StaticSecret};
use zeroize::Zeroize;

pub const SEED_LEN: usize = 32;
pub const MLKEM_PK_LEN: usize = 1184;
pub const MLKEM_CT_LEN: usize = 1088;
pub const X25519_LEN: usize = 32;
/// Viewing public key = ML-KEM-768 encapsulation key ‖ X25519 public key.
pub const VIEW_PK_LEN: usize = MLKEM_PK_LEN + X25519_LEN;
/// Hybrid ciphertext = ML-KEM-768 ciphertext ‖ ephemeral X25519 public key.
pub const HYBRID_CT_LEN: usize = MLKEM_CT_LEN + X25519_LEN;
/// Note plaintext: amount u64 LE ‖ 8 field elements (u32 LE).
pub const NOTE_PT_LEN: usize = 8 + 32;
/// Sealed note: ratchet index u32 LE ‖ AES-256-GCM(ciphertext ‖ tag).
pub const SEALED_NOTE_LEN: usize = 4 + NOTE_PT_LEN + 16;
/// Auditor channel payload: hybrid ciphertext ‖ AES-256-GCM(k_a 32 bytes ‖ tag).
pub const AUDITOR_CHANNEL_LEN: usize = HYBRID_CT_LEN + 32 + 16;

const SALT: &[u8] = b"pqcb/v1";
/// BabyBear modulus (keys proved in-circuit are 8 field elements).
pub const P: u32 = 0x7800_0001;

#[derive(Debug, PartialEq, Eq)]
pub enum CryptoError {
    BadLength,
    BadMnemonic,
    Decrypt,
    Kem,
    Shares,
}

pub type Result<T> = core::result::Result<T, CryptoError>;

fn hkdf(ikm: &[u8], info: &[&[u8]], out: &mut [u8]) {
    let h = Hkdf::<Sha256>::new(Some(SALT), ikm);
    let info: Vec<u8> = info.concat();
    h.expand(&info, out).expect("hkdf output length");
}

/// 8 BabyBear elements from 64 HKDF bytes (u64 mod p; bias < 2^-32).
fn hkdf_elems(ikm: &[u8], info: &[&[u8]]) -> [u32; 8] {
    let mut b = [0u8; 64];
    hkdf(ikm, info, &mut b);
    let out = core::array::from_fn(|i| (u64::from_le_bytes(b[8 * i..8 * i + 8].try_into().unwrap()) % P as u64) as u32);
    b.zeroize();
    out
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).expect("OS randomness");
    b
}

// ---------------------------------------------------------------- seed + backup

pub fn new_seed() -> [u8; SEED_LEN] {
    random_bytes()
}

/// 24-word BIP-39 English encoding of the 32-byte seed (backup only; the seed is NOT a wallet
/// recovery phrase and is never fed through the BIP-39 PBKDF).
pub fn seed_to_words(seed: &[u8; SEED_LEN]) -> String {
    bip39::Mnemonic::from_entropy(seed).expect("32 bytes").to_string()
}

pub fn words_to_seed(words: &str) -> Result<[u8; SEED_LEN]> {
    let m = bip39::Mnemonic::parse(words.trim()).map_err(|_| CryptoError::BadMnemonic)?;
    let (e, n) = m.to_entropy_array();
    if n != SEED_LEN {
        return Err(CryptoError::BadMnemonic);
    }
    Ok(e[..SEED_LEN].try_into().unwrap())
}

// ---------------------------------------------------------------- per-account keys

/// Spend key sk = HKDF(seed, "pqcb/spend") as 8 field elements. K = H(sk) goes on-chain.
pub fn spend_key(seed: &[u8; SEED_LEN]) -> [u32; 8] {
    hkdf_elems(seed, &[b"pqcb/spend"])
}

/// Per-epoch auditor key k_a = HKDF(seed, "pqcb/auditor" ‖ mint ‖ epoch). A = H(k_a) on-chain.
pub fn auditor_key(seed: &[u8; SEED_LEN], mint: &[u8; 32], epoch: u32) -> [u32; 8] {
    hkdf_elems(seed, &[b"pqcb/auditor", mint, &epoch.to_le_bytes()])
}

/// Fresh balance/note randomness as 8 field elements.
pub fn random_elems() -> [u32; 8] {
    let b: [u8; 64] = random_bytes();
    core::array::from_fn(|i| (u64::from_le_bytes(b[8 * i..8 * i + 8].try_into().unwrap()) % P as u64) as u32)
}

/// ML-KEM-768 + X25519 viewing key pair from HKDF(seed, "pqcb/view").
pub struct ViewKeys {
    dk: <MlKem768 as KemCore>::DecapsulationKey,
    ek: <MlKem768 as KemCore>::EncapsulationKey,
    x_sk: StaticSecret,
}

impl ViewKeys {
    pub fn derive(seed: &[u8]) -> Self {
        let mut m = [0u8; 96];
        hkdf(seed, &[b"pqcb/view"], &mut m);
        let d = B32::try_from(&m[0..32]).unwrap();
        let z = B32::try_from(&m[32..64]).unwrap();
        let (dk, ek) = MlKem768::generate_deterministic(&d, &z);
        let x: [u8; 32] = m[64..96].try_into().unwrap();
        m.zeroize();
        ViewKeys { dk, ek, x_sk: StaticSecret::from(x) }
    }

    /// 1,216 bytes: ML-KEM-768 encapsulation key ‖ X25519 public key.
    pub fn public(&self) -> Vec<u8> {
        let mut v = self.ek.as_bytes().to_vec();
        v.extend_from_slice(XPublic::from(&self.x_sk).as_bytes());
        v
    }

    /// Hash stored on-chain as the viewing-key hash (keccak in the program; SHA3 here would
    /// differ, so the SDK computes keccak itself — this is only a local fingerprint).
    pub fn fingerprint(&self) -> [u8; 32] {
        Sha3_256::digest(self.public()).into()
    }

    /// Recover the channel root key from a hybrid ciphertext addressed to us.
    pub fn decapsulate(&self, ct: &[u8]) -> Result<[u8; 32]> {
        if ct.len() != HYBRID_CT_LEN {
            return Err(CryptoError::BadLength);
        }
        let kct = ml_kem::Ciphertext::<MlKem768>::try_from(&ct[..MLKEM_CT_LEN]).map_err(|_| CryptoError::BadLength)?;
        let ss_k = self.dk.decapsulate(&kct).map_err(|_| CryptoError::Kem)?;
        let eph: [u8; 32] = ct[MLKEM_CT_LEN..].try_into().unwrap();
        let ss_x = self.x_sk.diffie_hellman(&XPublic::from(eph));
        Ok(combine(ss_k.as_slice(), ss_x.as_bytes(), ct, &self.public()))
    }
}

/// Hybrid combiner: chain_0 = HKDF(ss_mlkem ‖ ss_x25519, "pqcb/channel" ‖ SHA3(ct ‖ pk)).
/// Binding the ciphertext and recipient key into `info` follows the X-Wing style of combiner
/// so a break of one component alone does not reveal the key.
fn combine(ss_k: &[u8], ss_x: &[u8], ct: &[u8], pk: &[u8]) -> [u8; 32] {
    let mut ikm = [ss_k, ss_x].concat();
    let t: [u8; 32] = Sha3_256::new().chain_update(ct).chain_update(pk).finalize().into();
    let mut out = [0u8; 32];
    hkdf(&ikm, &[b"pqcb/channel", &t], &mut out);
    ikm.zeroize();
    out
}

/// Encapsulate to a viewing public key. `rand` = 64 fresh random bytes (32 for ML-KEM's m,
/// 32 for the ephemeral X25519 secret). Returns (hybrid ciphertext, chain_0).
pub fn encapsulate(recipient_pk: &[u8], rand: &[u8; 64]) -> Result<(Vec<u8>, [u8; 32])> {
    if recipient_pk.len() != VIEW_PK_LEN {
        return Err(CryptoError::BadLength);
    }
    let ek_bytes = ml_kem::Encoded::<<MlKem768 as KemCore>::EncapsulationKey>::try_from(&recipient_pk[..MLKEM_PK_LEN])
        .map_err(|_| CryptoError::BadLength)?;
    let ek = <MlKem768 as KemCore>::EncapsulationKey::from_bytes(&ek_bytes);
    let m = B32::try_from(&rand[..32]).unwrap();
    let (kct, ss_k) = ek.encapsulate_deterministic(&m).map_err(|_| CryptoError::Kem)?;
    let eph = StaticSecret::from(<[u8; 32]>::try_from(&rand[32..]).unwrap());
    let their: [u8; 32] = recipient_pk[MLKEM_PK_LEN..].try_into().unwrap();
    let ss_x = eph.diffie_hellman(&XPublic::from(their));
    let mut ct = kct.to_vec();
    ct.extend_from_slice(XPublic::from(&eph).as_bytes());
    let chain0 = combine(ss_k.as_slice(), ss_x.as_bytes(), &ct, recipient_pk);
    Ok((ct, chain0))
}

// ---------------------------------------------------------------- ratchet

/// chain_{n+1} = SHA3-256("pqcb/ratchet" ‖ chain_n). Holders keep only the newest chain key,
/// so a key stolen today cannot decrypt earlier notes (forward secrecy).
pub fn ratchet_step(chain: &[u8; 32]) -> [u8; 32] {
    Sha3_256::new().chain_update(b"pqcb/ratchet").chain_update(chain).finalize().into()
}

pub fn chain_at(chain0: &[u8; 32], n: u32) -> [u8; 32] {
    let mut c = *chain0;
    for _ in 0..n {
        c = ratchet_step(&c);
    }
    c
}

/// k_n = HKDF(chain_n, "pqcb/msg").
pub fn message_key(chain_n: &[u8; 32]) -> [u8; 32] {
    let mut k = [0u8; 32];
    hkdf(chain_n, &[b"pqcb/msg"], &mut k);
    k
}

// ---------------------------------------------------------------- note payloads

/// Seal (v, r_o) for the recipient under message key n. `aad` should be the note commitment cm.
/// Every message key is used once, so a fixed all-zero nonce is safe.
pub fn seal_note(chain_n: &[u8; 32], n: u32, v: u64, r_o: &[u32; 8], aad: &[u8]) -> Vec<u8> {
    let mut pt = [0u8; NOTE_PT_LEN];
    pt[..8].copy_from_slice(&v.to_le_bytes());
    for (i, x) in r_o.iter().enumerate() {
        pt[8 + 4 * i..12 + 4 * i].copy_from_slice(&x.to_le_bytes());
    }
    let mut key = message_key(chain_n);
    let c = Aes256Gcm::new_from_slice(&key).unwrap();
    key.zeroize();
    let ct = c.encrypt(Nonce::from_slice(&[0u8; 12]), Payload { msg: &pt, aad }).expect("encrypt");
    pt.zeroize();
    let mut out = n.to_le_bytes().to_vec();
    out.extend_from_slice(&ct);
    out
}

/// Index n of a sealed note (clear, so the recipient knows how far to ratchet).
pub fn sealed_index(sealed: &[u8]) -> Result<u32> {
    if sealed.len() != SEALED_NOTE_LEN {
        return Err(CryptoError::BadLength);
    }
    Ok(u32::from_le_bytes(sealed[..4].try_into().unwrap()))
}

pub fn open_note(chain_n: &[u8; 32], sealed: &[u8], aad: &[u8]) -> Result<(u64, [u32; 8])> {
    sealed_index(sealed)?;
    let key = message_key(chain_n);
    let c = Aes256Gcm::new_from_slice(&key).unwrap();
    let pt = c.decrypt(Nonce::from_slice(&[0u8; 12]), Payload { msg: &sealed[4..], aad }).map_err(|_| CryptoError::Decrypt)?;
    let v = u64::from_le_bytes(pt[..8].try_into().unwrap());
    let r = core::array::from_fn(|i| u32::from_le_bytes(pt[8 + 4 * i..12 + 4 * i].try_into().unwrap()));
    Ok((v, r))
}

// ---------------------------------------------------------------- auditor channel

/// Encrypt k_a to the auditor's viewing key. `aad` binds account address and epoch.
pub fn seal_auditor_channel(auditor_pk: &[u8], k_a: &[u32; 8], aad: &[u8], rand: &[u8; 64]) -> Result<Vec<u8>> {
    let (mut out, chain0) = encapsulate(auditor_pk, rand)?;
    let mut key = message_key(&chain0);
    let c = Aes256Gcm::new_from_slice(&key).unwrap();
    key.zeroize();
    let pt: Vec<u8> = k_a.iter().flat_map(|x| x.to_le_bytes()).collect();
    out.extend(c.encrypt(Nonce::from_slice(&[0u8; 12]), Payload { msg: &pt, aad }).expect("encrypt"));
    Ok(out)
}

pub fn open_auditor_channel(auditor: &ViewKeys, payload: &[u8], aad: &[u8]) -> Result<[u32; 8]> {
    if payload.len() != AUDITOR_CHANNEL_LEN {
        return Err(CryptoError::BadLength);
    }
    let chain0 = auditor.decapsulate(&payload[..HYBRID_CT_LEN])?;
    let key = message_key(&chain0);
    let c = Aes256Gcm::new_from_slice(&key).unwrap();
    let pt = c.decrypt(Nonce::from_slice(&[0u8; 12]), Payload { msg: &payload[HYBRID_CT_LEN..], aad }).map_err(|_| CryptoError::Decrypt)?;
    let k = core::array::from_fn(|i| u32::from_le_bytes(pt[4 * i..4 * i + 4].try_into().unwrap()));
    if k.iter().any(|&x| x >= P) {
        return Err(CryptoError::Decrypt);
    }
    Ok(k)
}

// ---------------------------------------------------------------- 2-of-3 Shamir (demo key shares)

fn gf_mul(mut a: u8, mut b: u8) -> u8 {
    let mut p = 0u8;
    while b != 0 {
        if b & 1 != 0 {
            p ^= a;
        }
        let hi = a & 0x80;
        a <<= 1;
        if hi != 0 {
            a ^= 0x1b;
        }
        b >>= 1;
    }
    p
}

fn gf_inv(a: u8) -> u8 {
    // a^254 in GF(2^8)
    let mut r = 1u8;
    let mut x = a;
    let mut e = 254u8;
    while e != 0 {
        if e & 1 != 0 {
            r = gf_mul(r, x);
        }
        x = gf_mul(x, x);
        e >>= 1;
    }
    r
}

/// Split a 32-byte secret into 3 shares (x = 1, 2, 3), any 2 recover it. Share = x ‖ 32 bytes.
/// SPEC §10 fallback: "Demo key shares" — one process holds all three in the demo.
pub fn split_2_of_3(secret: &[u8; 32], rand: &[u8; 32]) -> [[u8; 33]; 3] {
    core::array::from_fn(|i| {
        let x = (i + 1) as u8;
        let mut s = [0u8; 33];
        s[0] = x;
        for j in 0..32 {
            s[1 + j] = secret[j] ^ gf_mul(rand[j], x);
        }
        s
    })
}

pub fn combine_2_of_3(a: &[u8], b: &[u8]) -> Result<[u8; 32]> {
    if a.len() != 33 || b.len() != 33 || a[0] == b[0] || a[0] == 0 || b[0] == 0 || a[0] > 3 || b[0] > 3 {
        return Err(CryptoError::Shares);
    }
    let (xa, xb) = (a[0], b[0]);
    // Lagrange at 0: f(0) = ya * xb/(xa+xb) + yb * xa/(xa+xb)   (char 2: minus = plus)
    let inv = gf_inv(xa ^ xb);
    let la = gf_mul(xb, inv);
    let lb = gf_mul(xa, inv);
    Ok(core::array::from_fn(|j| gf_mul(a[1 + j], la) ^ gf_mul(b[1 + j], lb)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes() {
        let vk = ViewKeys::derive(&[1u8; 32]);
        assert_eq!(vk.public().len(), VIEW_PK_LEN);
        let (ct, _) = encapsulate(&vk.public(), &[2u8; 64]).unwrap();
        assert_eq!(ct.len(), HYBRID_CT_LEN);
    }

    #[test]
    fn deterministic_keys_from_seed() {
        let s = [7u8; 32];
        assert_eq!(ViewKeys::derive(&s).public(), ViewKeys::derive(&s).public());
        assert_eq!(spend_key(&s), spend_key(&s));
        assert_ne!(spend_key(&s), spend_key(&[8u8; 32]));
        assert!(spend_key(&s).iter().all(|&x| x < P));
        assert_ne!(auditor_key(&s, &[0; 32], 1), auditor_key(&s, &[0; 32], 2));
    }

    #[test]
    fn channel_roundtrip_and_ratchet() {
        let bob = ViewKeys::derive(&new_seed());
        let (ct, c0) = encapsulate(&bob.public(), &random_bytes()).unwrap();
        assert_eq!(bob.decapsulate(&ct).unwrap(), c0);
        let eve = ViewKeys::derive(&new_seed());
        assert_ne!(eve.decapsulate(&ct).unwrap(), c0); // ML-KEM implicit rejection
        let cm = [9u8; 32];
        let r = random_elems();
        let sealed = seal_note(&chain_at(&c0, 3), 3, 250_000, &r, &cm);
        assert_eq!(sealed.len(), SEALED_NOTE_LEN);
        let n = sealed_index(&sealed).unwrap();
        assert_eq!(open_note(&chain_at(&c0, n), &sealed, &cm).unwrap(), (250_000, r));
        assert_eq!(open_note(&chain_at(&c0, 2), &sealed, &cm), Err(CryptoError::Decrypt));
        assert_eq!(open_note(&chain_at(&c0, 3), &sealed, &[0u8; 32]), Err(CryptoError::Decrypt));
    }

    #[test]
    fn tampered_ciphertext_fails() {
        let bob = ViewKeys::derive(&new_seed());
        let (mut ct, c0) = encapsulate(&bob.public(), &random_bytes()).unwrap();
        ct[MLKEM_CT_LEN + 1] ^= 1; // X25519 half
        assert_ne!(bob.decapsulate(&ct).unwrap(), c0);
    }

    #[test]
    fn auditor_channel() {
        let aud = ViewKeys::derive(&new_seed());
        let ka = auditor_key(&[3u8; 32], &[4u8; 32], 1);
        let p = seal_auditor_channel(&aud.public(), &ka, b"acct|1", &random_bytes()).unwrap();
        assert_eq!(p.len(), AUDITOR_CHANNEL_LEN);
        assert_eq!(open_auditor_channel(&aud, &p, b"acct|1").unwrap(), ka);
        assert!(open_auditor_channel(&aud, &p, b"acct|2").is_err());
    }

    #[test]
    fn words_roundtrip() {
        let s = new_seed();
        let w = seed_to_words(&s);
        assert_eq!(w.split_whitespace().count(), 24);
        assert_eq!(words_to_seed(&w).unwrap(), s);
        let mut bad: Vec<&str> = w.split_whitespace().collect();
        bad.swap(0, 1);
        if bad[0] != bad[1] {
            assert!(words_to_seed(&bad.join(" ")).is_err() || words_to_seed(&bad.join(" ")).unwrap() != s);
        }
    }

    #[test]
    fn shamir_any_two() {
        let s = new_seed();
        let sh = split_2_of_3(&s, &random_bytes());
        for (i, j) in [(0, 1), (0, 2), (1, 2), (2, 0)] {
            assert_eq!(combine_2_of_3(&sh[i], &sh[j]).unwrap(), s);
        }
        assert!(combine_2_of_3(&sh[0], &sh[0]).is_err());
    }
}
