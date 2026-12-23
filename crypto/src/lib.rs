//! pqcb client crypto: seed-derived keys, X-Wing (ML-KEM-768 + X25519) channels, a seed-derived
//! pair secret per channel, a hash ratchet, AES-256-GCM note payloads, 24-word seed backup and
//! 2-of-3 Shamir "demo key shares".
//!
//! No key here is derived from an Ed25519 signature: everything comes from a separate 32-byte
//! seed through HKDF-SHA256 with one label per key (SPEC "Client crypto").
//!
//! X-Wing is draft-connolly-cfrg-xwing-kem-11 (an IETF individual draft, not an RFC), implemented
//! by the RustCrypto `x-wing` crate 0.1.1, used as released. Neither that crate nor this code is
//! audited. See docs/DECISIONS.md D-044..D-047 (D-014 is superseded for viewing keys and channels).

use aes_gcm::aead::{Aead, KeyInit as _, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use hkdf::Hkdf;
use sha2::Sha256;
use sha3::{Digest as _, Sha3_256};
use x_wing::{Decapsulate as _, Decapsulator as _, Encapsulate as _, KeyExport as _};
use zeroize::Zeroize;

pub const SEED_LEN: usize = 32;
/// Format version carried as the first byte of every channel payload and sealed note (D-047).
/// Readers reject any other value.
pub const FORMAT_VERSION: u8 = 2;
/// X-Wing encapsulation key = ML-KEM-768 encapsulation key (1,184) ‖ X25519 public key (32)
/// (draft-11 §5.1, §5.2).
pub const VIEW_PK_LEN: usize = x_wing::ENCAPSULATION_KEY_SIZE;
/// X-Wing ciphertext = ML-KEM-768 ciphertext (1,088) ‖ X25519 ciphertext (32) (draft-11 §5.1, §5.4).
pub const KEM_CT_LEN: usize = x_wing::CIPHERTEXT_SIZE;
/// Wrapped 32-byte secret: version ‖ X-Wing ciphertext ‖ AES-256-GCM(secret ‖ tag).
pub const WRAP_LEN: usize = 1 + KEM_CT_LEN + 32 + 16;
/// Pair channel payload (logged as ChannelOpened by a Transfer): the wrapped chain_0.
pub const CHANNEL_PAYLOAD_LEN: usize = WRAP_LEN;
/// Auditor channel payload (logged by OpenAuditorChannel): the wrapped k_a.
pub const AUDITOR_CHANNEL_LEN: usize = WRAP_LEN;
/// Note plaintext: amount u64 LE ‖ 8 field elements (u32 LE).
pub const NOTE_PT_LEN: usize = 8 + 32;
/// Sealed note header: version ‖ ratchet index u32 LE (both in the clear).
pub const NOTE_HDR_LEN: usize = 1 + 4;
/// Sealed note: header ‖ AES-256-GCM(plaintext ‖ tag).
pub const SEALED_NOTE_LEN: usize = NOTE_HDR_LEN + NOTE_PT_LEN + 16;

const SALT: &[u8] = b"pqcb/v1";
/// Wrap kinds: domain-separate the pair channel from the auditor channel.
const KIND_PAIR: u8 = 1;
const KIND_AUDITOR: u8 = 2;
/// BabyBear modulus (keys proved in-circuit are 8 field elements).
pub const P: u32 = 0x7800_0001;

#[derive(Debug, PartialEq, Eq)]
pub enum CryptoError {
    BadLength,
    BadMnemonic,
    Decrypt,
    Kem,
    Shares,
    /// The payload's format version byte is not FORMAT_VERSION.
    Version,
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

fn gcm_seal(key: &[u8; 32], pt: &[u8], aad: &[u8]) -> Vec<u8> {
    // Every key passed here is used for exactly one message, so the all-zero nonce is safe.
    Aes256Gcm::new_from_slice(key).unwrap().encrypt(Nonce::from_slice(&[0u8; 12]), Payload { msg: pt, aad }).expect("encrypt")
}

fn gcm_open(key: &[u8; 32], ct: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    Aes256Gcm::new_from_slice(key).unwrap().decrypt(Nonce::from_slice(&[0u8; 12]), Payload { msg: ct, aad }).map_err(|_| CryptoError::Decrypt)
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

/// X-Wing viewing key pair. The 32-byte X-Wing decapsulation key is
/// sk = HKDF(seed, "pqcb/view/xwing"); the crate expands it with SHAKE256 into the ML-KEM-768 and
/// X25519 keys (draft-11 §5.2 `expandDecapsulationKey`).
pub struct ViewKeys {
    dk: x_wing::DecapsulationKey,
}

impl ViewKeys {
    pub fn derive(seed: &[u8]) -> Self {
        let mut sk = [0u8; x_wing::DECAPSULATION_KEY_SIZE];
        hkdf(seed, &[b"pqcb/view/xwing"], &mut sk);
        let dk = x_wing::DecapsulationKey::from(sk);
        sk.zeroize();
        ViewKeys { dk }
    }

    /// 1,216 bytes: the X-Wing encapsulation key (ML-KEM-768 ek ‖ X25519 pk).
    pub fn public(&self) -> Vec<u8> {
        self.dk.encapsulation_key().to_bytes().to_vec()
    }

    /// Local fingerprint (SHA3-256 of the public key). The on-chain viewing-key hash is keccak,
    /// computed by the program and the SDK.
    pub fn fingerprint(&self) -> [u8; 32] {
        Sha3_256::digest(self.public()).into()
    }

    /// X-Wing shared secret for a ciphertext addressed to us. X-Wing decapsulation never fails
    /// (ML-KEM implicit rejection); a wrong or tampered ciphertext gives an unrelated secret, which
    /// the AES-GCM layer in `unwrap` then rejects.
    fn decapsulate(&self, ct: &[u8]) -> Result<[u8; 32]> {
        let ct = x_wing::Ciphertext::try_from(ct).map_err(|_| CryptoError::BadLength)?;
        Ok(self.dk.decapsulate(&ct).into())
    }
}

fn wrap_key(ss: &[u8; 32], kind: u8) -> [u8; 32] {
    let mut k = [0u8; 32];
    hkdf(ss, &[b"pqcb/wrap/v2", &[kind]], &mut k);
    k
}

/// Wrap a 32-byte secret to an X-Wing public key:
/// FORMAT_VERSION ‖ ct ‖ AES-256-GCM(HKDF(ss, "pqcb/wrap/v2" ‖ kind), secret, aad = version ‖ kind ‖ ctx)
/// with (ct, ss) = X-Wing.Encapsulate(pk), randomized from the OS RNG (draft-11 §5.4).
/// `EncapsulationKey::try_from` runs the FIPS 203 §7.2 encapsulation-key check (draft-11 §4).
fn wrap(recipient_pk: &[u8], secret: &[u8; 32], kind: u8, ctx: &[u8]) -> Result<Vec<u8>> {
    if recipient_pk.len() != VIEW_PK_LEN {
        return Err(CryptoError::BadLength);
    }
    let ek = x_wing::EncapsulationKey::try_from(recipient_pk).map_err(|_| CryptoError::Kem)?;
    let (ct, ss) = ek.encapsulate();
    let mut ss: [u8; 32] = ss.into();
    let mut k = wrap_key(&ss, kind);
    ss.zeroize();
    let mut out = Vec::with_capacity(WRAP_LEN);
    out.push(FORMAT_VERSION);
    out.extend_from_slice(&ct);
    out.extend(gcm_seal(&k, secret, &[&[FORMAT_VERSION, kind][..], ctx].concat()));
    k.zeroize();
    Ok(out)
}

fn unwrap(vk: &ViewKeys, payload: &[u8], kind: u8, ctx: &[u8]) -> Result<[u8; 32]> {
    if payload.len() != WRAP_LEN {
        return Err(CryptoError::BadLength);
    }
    if payload[0] != FORMAT_VERSION {
        return Err(CryptoError::Version);
    }
    let mut ss = vk.decapsulate(&payload[1..1 + KEM_CT_LEN])?;
    let mut k = wrap_key(&ss, kind);
    ss.zeroize();
    let pt = gcm_open(&k, &payload[1 + KEM_CT_LEN..], &[&[FORMAT_VERSION, kind][..], ctx].concat());
    k.zeroize();
    let mut pt = pt?;
    let out: [u8; 32] = pt[..].try_into().map_err(|_| CryptoError::Decrypt)?;
    pt.zeroize();
    Ok(out)
}

// ---------------------------------------------------------------- pair channels

/// Stateless pair secret: the root of the (from → to) channel, re-derivable from the sender's
/// seed alone (D-045):
/// chain_0 = HKDF(seed, "pqcb/pair/v2" ‖ mint_config ‖ from_account ‖ to_account ‖ to_viewing_key_hash).
/// All inputs are fixed-length, so the encoding is unambiguous.
pub fn pair_secret(seed: &[u8; SEED_LEN], mint: &[u8; 32], from: &[u8; 32], to: &[u8; 32], to_vk_hash: &[u8; 32]) -> [u8; 32] {
    let mut c = [0u8; 32];
    hkdf(seed, &[b"pqcb/pair/v2", mint, from, to, to_vk_hash], &mut c);
    c
}

/// The channel payload that delivers chain_0 to the recipient (CHANNEL_PAYLOAD_LEN bytes).
/// The AAD binds it to (mint, from, to), so it cannot be replayed for another pair.
pub fn seal_pair_channel(recipient_pk: &[u8], chain0: &[u8; 32], mint: &[u8; 32], from: &[u8; 32], to: &[u8; 32]) -> Result<Vec<u8>> {
    wrap(recipient_pk, chain0, KIND_PAIR, &[&mint[..], from, to].concat())
}

/// Recover chain_0 from a channel payload addressed to `vk`. Fails (Decrypt) for a payload
/// that is not for this key or this (mint, from, to), or that was modified.
pub fn open_pair_channel(vk: &ViewKeys, payload: &[u8], mint: &[u8; 32], from: &[u8; 32], to: &[u8; 32]) -> Result<[u8; 32]> {
    unwrap(vk, payload, KIND_PAIR, &[&mint[..], from, to].concat())
}

// ---------------------------------------------------------------- ratchet

/// chain_{n+1} = SHA3-256("pqcb/ratchet" ‖ chain_n). A wallet that keeps only the newest chain
/// key cannot decrypt earlier notes from its stored state (the seed re-derives chain_0, D-045).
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

/// Per-note key k_n = HKDF(chain_n, "pqcb/msg/v2" ‖ cm). Binding the note commitment cm (fresh
/// 256-bit r_o per note) gives every note its own key even if an index n is reused (D-045).
/// k_n is the single-transfer disclosure key (D-046): it opens this note only.
pub fn note_key(chain_n: &[u8; 32], cm: &[u8; 32]) -> [u8; 32] {
    let mut k = [0u8; 32];
    hkdf(chain_n, &[b"pqcb/msg/v2", cm], &mut k);
    k
}

// ---------------------------------------------------------------- note payloads

/// Seal (v, r_o) for the recipient: FORMAT_VERSION ‖ n ‖ AES-256-GCM(k_n, v ‖ r_o, aad = version ‖ n ‖ cm).
pub fn seal_note(chain_n: &[u8; 32], n: u32, v: u64, r_o: &[u32; 8], cm: &[u8; 32]) -> Vec<u8> {
    let mut pt = [0u8; NOTE_PT_LEN];
    pt[..8].copy_from_slice(&v.to_le_bytes());
    for (i, x) in r_o.iter().enumerate() {
        pt[8 + 4 * i..12 + 4 * i].copy_from_slice(&x.to_le_bytes());
    }
    let mut out = Vec::with_capacity(SEALED_NOTE_LEN);
    out.push(FORMAT_VERSION);
    out.extend_from_slice(&n.to_le_bytes());
    let mut key = note_key(chain_n, cm);
    let ct = gcm_seal(&key, &pt, &[&out[..], cm].concat());
    key.zeroize();
    pt.zeroize();
    out.extend_from_slice(&ct);
    out
}

/// Index n of a sealed note (clear, so the recipient knows how far to ratchet).
pub fn sealed_index(sealed: &[u8]) -> Result<u32> {
    if sealed.len() != SEALED_NOTE_LEN {
        return Err(CryptoError::BadLength);
    }
    if sealed[0] != FORMAT_VERSION {
        return Err(CryptoError::Version);
    }
    Ok(u32::from_le_bytes(sealed[1..NOTE_HDR_LEN].try_into().unwrap()))
}

pub fn open_note(chain_n: &[u8; 32], sealed: &[u8], cm: &[u8; 32]) -> Result<(u64, [u32; 8])> {
    open_note_with_key(&note_key(chain_n, cm), sealed, cm)
}

/// Open a sealed note with its key k_n alone (disclosure verifiers, D-046).
pub fn open_note_with_key(kn: &[u8; 32], sealed: &[u8], cm: &[u8; 32]) -> Result<(u64, [u32; 8])> {
    sealed_index(sealed)?;
    let mut pt = gcm_open(kn, &sealed[NOTE_HDR_LEN..], &[&sealed[..NOTE_HDR_LEN], cm].concat())?;
    let v = u64::from_le_bytes(pt[..8].try_into().unwrap());
    let r = core::array::from_fn(|i| u32::from_le_bytes(pt[8 + 4 * i..12 + 4 * i].try_into().unwrap()));
    pt.zeroize();
    Ok((v, r))
}

// ---------------------------------------------------------------- encrypted balance opening (D-080)

/// Stored in ConfidentialAccount.decryptable_state: nonce [12] ‖ AES-256-GCM(b u64 ‖ r 8×u32 ‖ tag).
pub const BALANCE_PT_LEN: usize = 8 + 32;
pub const DECRYPTABLE_STATE_LEN: usize = 12 + BALANCE_PT_LEN + 16;
const BALANCE_LABEL: &[u8] = b"pqcb/balance/v1";

/// Per-account key of the encrypted balance opening: HKDF(seed, "pqcb/balance/v1" ‖ account).
/// From the seed only (never from an Ed25519 signature).
pub fn balance_key(seed: &[u8; SEED_LEN], account: &[u8; 32]) -> [u8; 32] {
    let mut k = [0u8; 32];
    hkdf(seed, &[BALANCE_LABEL, account], &mut k);
    k
}

fn balance_aad(account: &[u8; 32], c: &[u8; 32]) -> Vec<u8> {
    [BALANCE_LABEL, account, c].concat()
}

/// Seal the opening (b, r) of the commitment `c` of `account`. The key is reused for every update
/// of the account, so the nonce is random (96 bits; NIST SP 800-38D §8.2.2 random construction,
/// far below 2^32 invocations per key). The aad binds the account and `c`, so a state copied
/// from another account or another commitment fails to open.
pub fn seal_balance(key: &[u8; 32], account: &[u8; 32], c: &[u8; 32], b: u64, r: &[u32; 8]) -> [u8; DECRYPTABLE_STATE_LEN] {
    let mut pt = [0u8; BALANCE_PT_LEN];
    pt[..8].copy_from_slice(&b.to_le_bytes());
    for (i, x) in r.iter().enumerate() {
        pt[8 + 4 * i..12 + 4 * i].copy_from_slice(&x.to_le_bytes());
    }
    let nonce: [u8; 12] = random_bytes();
    let ct = Aes256Gcm::new_from_slice(key).unwrap().encrypt(Nonce::from_slice(&nonce), Payload { msg: &pt, aad: &balance_aad(account, c) }).expect("encrypt");
    pt.zeroize();
    let mut out = [0u8; DECRYPTABLE_STATE_LEN];
    out[..12].copy_from_slice(&nonce);
    out[12..].copy_from_slice(&ct);
    out
}

/// Open a decryptable state for (`account`, `c`). The caller must still check H(b, r) = c: AES-GCM
/// authenticates the bytes, not that the sealed opening is the right one (a wallet bug could
/// seal a wrong opening under the right key).
pub fn open_balance(key: &[u8; 32], account: &[u8; 32], c: &[u8; 32], state: &[u8]) -> Result<(u64, [u32; 8])> {
    if state.len() != DECRYPTABLE_STATE_LEN {
        return Err(CryptoError::BadLength);
    }
    let mut pt = Aes256Gcm::new_from_slice(key)
        .unwrap()
        .decrypt(Nonce::from_slice(&state[..12]), Payload { msg: &state[12..], aad: &balance_aad(account, c) })
        .map_err(|_| CryptoError::Decrypt)?;
    let b = u64::from_le_bytes(pt[..8].try_into().unwrap());
    let r: [u32; 8] = core::array::from_fn(|i| u32::from_le_bytes(pt[8 + 4 * i..12 + 4 * i].try_into().unwrap()));
    pt.zeroize();
    if r.iter().any(|&x| x >= P) {
        return Err(CryptoError::Decrypt);
    }
    Ok((b, r))
}

// ---------------------------------------------------------------- auditor channel

/// Wrap k_a to the auditor's X-Wing key (AUDITOR_CHANNEL_LEN bytes). `aad` binds account address
/// and epoch.
pub fn seal_auditor_channel(auditor_pk: &[u8], k_a: &[u32; 8], aad: &[u8]) -> Result<Vec<u8>> {
    let mut pt = [0u8; 32];
    for (i, x) in k_a.iter().enumerate() {
        pt[4 * i..4 * i + 4].copy_from_slice(&x.to_le_bytes());
    }
    let out = wrap(auditor_pk, &pt, KIND_AUDITOR, aad);
    pt.zeroize();
    out
}

pub fn open_auditor_channel(auditor: &ViewKeys, payload: &[u8], aad: &[u8]) -> Result<[u32; 8]> {
    let mut pt = unwrap(auditor, payload, KIND_AUDITOR, aad)?;
    let k: [u32; 8] = core::array::from_fn(|i| u32::from_le_bytes(pt[4 * i..4 * i + 4].try_into().unwrap()));
    pt.zeroize();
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

    fn flip(p: &[u8], i: usize) -> Vec<u8> {
        let mut q = p.to_vec();
        q[i] ^= 1;
        q
    }

    #[test]
    fn balance_state_roundtrip_and_tamper() {
        let seed = [3u8; 32];
        let (acct, other) = ([1u8; 32], [2u8; 32]);
        let c = [9u8; 32];
        let k = balance_key(&seed, &acct);
        assert_ne!(k, balance_key(&seed, &other));
        assert_ne!(k, balance_key(&[4u8; 32], &acct));
        let r = [5u32, 6, 7, 8, 9, 10, 11, 12];
        let st = seal_balance(&k, &acct, &c, 1234, &r);
        assert_eq!(st.len(), 68);
        assert_eq!(open_balance(&k, &acct, &c, &st).unwrap(), (1234, r));
        // Fresh nonce per seal.
        assert_ne!(st, seal_balance(&k, &acct, &c, 1234, &r));
        // Any flipped byte, another account, another commitment or another seed's key fail.
        for i in 0..st.len() {
            assert_eq!(open_balance(&k, &acct, &c, &flip(&st, i)), Err(CryptoError::Decrypt), "byte {i}");
        }
        assert!(open_balance(&k, &other, &c, &st).is_err());
        assert!(open_balance(&k, &acct, &[8u8; 32], &st).is_err());
        assert!(open_balance(&balance_key(&[4u8; 32], &acct), &acct, &c, &st).is_err());
        assert_eq!(open_balance(&k, &acct, &c, &st[..67]), Err(CryptoError::BadLength));
    }

    #[test]
    fn sizes() {
        assert_eq!((VIEW_PK_LEN, KEM_CT_LEN, WRAP_LEN, SEALED_NOTE_LEN), (1216, 1120, 1169, 61));
        let vk = ViewKeys::derive(&[1u8; 32]);
        assert_eq!(vk.public().len(), VIEW_PK_LEN);
        let p = seal_pair_channel(&vk.public(), &[5u8; 32], &[0; 32], &[1; 32], &[2; 32]).unwrap();
        assert_eq!(p.len(), CHANNEL_PAYLOAD_LEN);
        assert_eq!(p[0], FORMAT_VERSION);
    }

    #[test]
    fn deterministic_keys_from_seed() {
        let s = [7u8; 32];
        assert_eq!(ViewKeys::derive(&s).public(), ViewKeys::derive(&s).public());
        assert_ne!(ViewKeys::derive(&s).public(), ViewKeys::derive(&[8u8; 32]).public());
        assert_eq!(spend_key(&s), spend_key(&s));
        assert_ne!(spend_key(&s), spend_key(&[8u8; 32]));
        assert!(spend_key(&s).iter().all(|&x| x < P));
        assert_ne!(auditor_key(&s, &[0; 32], 1), auditor_key(&s, &[0; 32], 2));
    }

    /// Pins the viewing-key derivation (label "pqcb/view/xwing" → X-Wing sk → draft-11 §5.2
    /// expansion). Any change to the label or the KEM changes this value and every account key.
    #[test]
    fn view_key_pinned() {
        let vk = ViewKeys::derive(&[0x42u8; 32]);
        let mut sk = [0u8; 32];
        hkdf(&[0x42u8; 32], &[b"pqcb/view/xwing"], &mut sk);
        let raw = x_wing::DecapsulationKey::from(sk);
        assert_eq!(vk.public(), raw.encapsulation_key().to_bytes().to_vec());
        let hex: String = vk.fingerprint().iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, VIEW_KEY_PIN);
    }
    const VIEW_KEY_PIN: &str = "a52e9afd0448533d96f9ead5d9d92a62eb65ed95f57b0060953f810f7c1ef9d3";

    #[test]
    fn pair_secret_deterministic_and_separated() {
        let (s, m, f, t, h) = ([1u8; 32], [2u8; 32], [3u8; 32], [4u8; 32], [5u8; 32]);
        let c = pair_secret(&s, &m, &f, &t, &h);
        assert_eq!(c, pair_secret(&s, &m, &f, &t, &h));
        for other in [
            pair_secret(&[9; 32], &m, &f, &t, &h),
            pair_secret(&s, &[9; 32], &f, &t, &h),
            pair_secret(&s, &m, &[9; 32], &t, &h),
            pair_secret(&s, &m, &f, &[9; 32], &h),
            pair_secret(&s, &m, &f, &t, &[9; 32]),
            pair_secret(&s, &m, &t, &f, &h), // reverse direction
        ] {
            assert_ne!(c, other);
        }
        let mut v = [0u8; 32];
        hkdf(&s, &[b"pqcb/view/xwing"], &mut v);
        assert_ne!(c, v);
    }

    #[test]
    fn pair_channel_roundtrip_and_negatives() {
        let bob = ViewKeys::derive(&new_seed());
        let (m, f, t) = ([1u8; 32], [2u8; 32], [3u8; 32]);
        let c0 = pair_secret(&new_seed(), &m, &f, &t, &bob.fingerprint());
        let p = seal_pair_channel(&bob.public(), &c0, &m, &f, &t).unwrap();
        assert_eq!(open_pair_channel(&bob, &p, &m, &f, &t).unwrap(), c0);
        // Randomized encapsulation: the same chain_0 wraps to a different payload every time.
        let p2 = seal_pair_channel(&bob.public(), &c0, &m, &f, &t).unwrap();
        assert_ne!(p, p2);
        assert_eq!(open_pair_channel(&bob, &p2, &m, &f, &t).unwrap(), c0);
        // Wrong recipient.
        let eve = ViewKeys::derive(&new_seed());
        assert_eq!(open_pair_channel(&eve, &p, &m, &f, &t), Err(CryptoError::Decrypt));
        // Copied to another pair or mint.
        assert_eq!(open_pair_channel(&bob, &p, &m, &[9; 32], &t), Err(CryptoError::Decrypt));
        assert_eq!(open_pair_channel(&bob, &p, &m, &f, &[9; 32]), Err(CryptoError::Decrypt));
        assert_eq!(open_pair_channel(&bob, &p, &[9; 32], &f, &t), Err(CryptoError::Decrypt));
        // Flipped bit in ct_M, ct_X, the AES-GCM body and the tag.
        for i in [1 + 10, 1 + 1088 + 1, 1 + KEM_CT_LEN + 3, WRAP_LEN - 1] {
            assert_eq!(open_pair_channel(&bob, &flip(&p, i), &m, &f, &t), Err(CryptoError::Decrypt), "byte {i}");
        }
        // Wrong version byte, wrong length.
        let mut v = p.clone();
        v[0] = 1;
        assert_eq!(open_pair_channel(&bob, &v, &m, &f, &t), Err(CryptoError::Version));
        assert_eq!(open_pair_channel(&bob, &p[1..], &m, &f, &t), Err(CryptoError::BadLength));
        assert_eq!(open_pair_channel(&bob, &[&p[..], &[0]].concat(), &m, &f, &t), Err(CryptoError::BadLength));
        // A pair payload is not an auditor payload (kind separation), even with the same AAD bytes.
        let ctx = [&m[..], &f, &t].concat();
        assert_eq!(open_auditor_channel(&bob, &p, &ctx), Err(CryptoError::Decrypt));
        // Bad recipient key length.
        assert_eq!(seal_pair_channel(&bob.public()[1..], &c0, &m, &f, &t), Err(CryptoError::BadLength));
    }

    /// A malformed ML-KEM encapsulation key (a coefficient ≥ q) is refused at encapsulation
    /// (FIPS 203 §7.2 modulus check, required by draft-11 §4).
    #[test]
    fn encapsulation_key_check() {
        let mut pk = ViewKeys::derive(&[1u8; 32]).public();
        pk[0] = 0xff;
        pk[1] |= 0x0f; // first 12-bit coefficient = 0xfff ≥ 3329
        assert_eq!(seal_pair_channel(&pk, &[0; 32], &[0; 32], &[0; 32], &[0; 32]), Err(CryptoError::Kem));
    }

    #[test]
    fn note_roundtrip_ratchet_and_cm_binding() {
        let c0 = [7u8; 32];
        let cm = [9u8; 32];
        let r = random_elems();
        let sealed = seal_note(&chain_at(&c0, 3), 3, 250_000, &r, &cm);
        assert_eq!(sealed.len(), SEALED_NOTE_LEN);
        assert_eq!(sealed[0], FORMAT_VERSION);
        let n = sealed_index(&sealed).unwrap();
        assert_eq!(n, 3);
        assert_eq!(open_note(&chain_at(&c0, n), &sealed, &cm).unwrap(), (250_000, r));
        assert_eq!(open_note(&chain_at(&c0, 2), &sealed, &cm), Err(CryptoError::Decrypt));
        assert_eq!(open_note(&chain_at(&c0, 3), &sealed, &[0u8; 32]), Err(CryptoError::Decrypt));
        // k_n binds cm: same chain_n, different cm → different key.
        assert_ne!(note_key(&chain_at(&c0, 3), &cm), note_key(&chain_at(&c0, 3), &[8u8; 32]));
        // Same n reused for two different notes (e.g. after a restore that under-counts): the keys
        // differ, so AES-GCM never sees one (key, nonce) twice.
        let cm2 = [10u8; 32];
        let s2 = seal_note(&chain_at(&c0, 3), 3, 1, &r, &cm2);
        assert_ne!(note_key(&chain_at(&c0, 3), &cm), note_key(&chain_at(&c0, 3), &cm2));
        assert_eq!(open_note(&chain_at(&c0, 3), &s2, &cm2).unwrap(), (1, r));
        // The clear header is authenticated: change n or the version and the note is refused.
        let mut h = sealed.clone();
        h[1] ^= 1;
        assert_eq!(open_note(&chain_at(&c0, 3), &h, &cm), Err(CryptoError::Decrypt));
        let mut v = sealed.clone();
        v[0] = 1;
        assert_eq!(sealed_index(&v), Err(CryptoError::Version));
        assert_eq!(open_note(&chain_at(&c0, 3), &v, &cm), Err(CryptoError::Version));
        assert_eq!(sealed_index(&sealed[1..]), Err(CryptoError::BadLength));
    }

    /// (cm, sealed note, amount, r_o)
    type TestNote = ([u8; 32], Vec<u8>, u64, [u32; 8]);

    /// Single-transfer disclosure (D-046): k_2 opens note 2 and no other note on the channel.
    #[test]
    fn disclosure_reveals_one() {
        let c0 = pair_secret(&new_seed(), &[1; 32], &[2; 32], &[3; 32], &[4; 32]);
        let notes: Vec<TestNote> = (0..5u32)
            .map(|n| {
                let cm: [u8; 32] = random_bytes();
                let r = random_elems();
                let v = 1000 + n as u64;
                (cm, seal_note(&chain_at(&c0, n), n, v, &r, &cm), v, r)
            })
            .collect();
        let k2 = note_key(&chain_at(&c0, 2), &notes[2].0);
        assert_eq!(open_note_with_key(&k2, &notes[2].1, &notes[2].0).unwrap(), (notes[2].2, notes[2].3));
        for (i, (cm, sealed, _, _)) in notes.iter().enumerate() {
            if i != 2 {
                assert_eq!(open_note_with_key(&k2, sealed, cm), Err(CryptoError::Decrypt), "note {i}");
            }
        }
        // Forgeries: a tampered ciphertext, the wrong cm, or another note's key.
        assert_eq!(open_note_with_key(&k2, &flip(&notes[2].1, 10), &notes[2].0), Err(CryptoError::Decrypt));
        assert_eq!(open_note_with_key(&k2, &notes[2].1, &notes[3].0), Err(CryptoError::Decrypt));
        let k3 = note_key(&chain_at(&c0, 3), &notes[3].0);
        assert_eq!(open_note_with_key(&k3, &notes[2].1, &notes[2].0), Err(CryptoError::Decrypt));
    }

    #[test]
    fn auditor_channel() {
        let aud = ViewKeys::derive(&new_seed());
        let ka = auditor_key(&[3u8; 32], &[4u8; 32], 1);
        let p = seal_auditor_channel(&aud.public(), &ka, b"acct|1").unwrap();
        assert_eq!(p.len(), AUDITOR_CHANNEL_LEN);
        assert_eq!(open_auditor_channel(&aud, &p, b"acct|1").unwrap(), ka);
        assert_eq!(open_auditor_channel(&aud, &p, b"acct|2"), Err(CryptoError::Decrypt));
        assert_eq!(open_auditor_channel(&ViewKeys::derive(&new_seed()), &p, b"acct|1"), Err(CryptoError::Decrypt));
        assert_eq!(open_auditor_channel(&aud, &flip(&p, 1 + 1100), b"acct|1"), Err(CryptoError::Decrypt));
        let mut v = p.clone();
        v[0] = 3;
        assert_eq!(open_auditor_channel(&aud, &v, b"acct|1"), Err(CryptoError::Version));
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
