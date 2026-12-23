//! WASM bindings for the pqcb client: key derivation, X-Wing channels, note sealing, Poseidon2
//! commitments, and the Plonky3 provers. Runs in a browser Web Worker or in Node; proving never
//! leaves the client (SPEC "Proving runs on the client only").
//!
//! Field elements cross the boundary as `u32` arrays (canonical BabyBear values) and digests as
//! 32-byte arrays (8 × u32 LE). Amounts are `u64` (JS BigInt).

use p3_field::{PrimeCharacteristicRing, PrimeField64};
use pqcb_circuits::apply::{ApplyWitness, Note};
use pqcb_circuits::common::{self as cc, Digest, Rand};
use pqcb_circuits::params::{self as pp, params_for};
use pqcb_circuits::transfer::TransferWitness;
use pqcb_circuits::withdraw::WithdrawWitness;
use pqcb_circuits::{apply, config, prove_kind, transfer, verify_kind, withdraw, Kind, F};
use pqcb_crypto as pc;
use sha3::{Digest as _, Keccak256};
use wasm_bindgen::prelude::*;

const P: u32 = pc::P;

fn err<E: core::fmt::Debug>(e: E) -> JsError {
    JsError::new(&format!("{e:?}"))
}

fn rand_of(x: &[u32]) -> Result<Rand, JsError> {
    if x.len() != 8 || x.iter().any(|&v| v >= P) {
        return Err(JsError::new("expected 8 canonical field elements"));
    }
    Ok(core::array::from_fn(|i| F::from_u32(x[i])))
}
fn digest_of(b: &[u8]) -> Result<Digest, JsError> {
    let a: [u8; 32] = b.try_into().map_err(|_| JsError::new("expected 32 bytes"))?;
    cc::bytes_to_digest(&a).ok_or_else(|| JsError::new("non-canonical digest"))
}
fn u32s(x: &[F]) -> Vec<u32> {
    x.iter().map(|e| e.as_canonical_u64() as u32).collect()
}
fn pubs_bytes(p: &[F]) -> Vec<u8> {
    p.iter().flat_map(|x| (x.as_canonical_u64() as u32).to_le_bytes()).collect()
}
fn pubs_of(b: &[u8]) -> Result<Vec<F>, JsError> {
    if !b.len().is_multiple_of(4) {
        return Err(JsError::new("public inputs must be u32 words"));
    }
    b.chunks(4)
        .map(|w| {
            let v = u32::from_le_bytes(w.try_into().unwrap());
            if v >= P {
                Err(JsError::new("non-canonical public input"))
            } else {
                Ok(F::from_u32(v))
            }
        })
        .collect()
}
fn arr32(b: &[u8]) -> Result<[u8; 32], JsError> {
    b.try_into().map_err(|_| JsError::new("expected 32 bytes"))
}
fn kind_of(k: &str) -> Result<Kind, JsError> {
    match k {
        "transfer" => Ok(Kind::Transfer),
        "apply" => Ok(Kind::Apply),
        "withdraw" => Ok(Kind::Withdraw),
        _ => Err(JsError::new("kind must be transfer | apply | withdraw")),
    }
}

// ------------------------------------------------------------------ keys and backup

#[wasm_bindgen(js_name = newSeed)]
pub fn new_seed() -> Vec<u8> {
    pc::new_seed().to_vec()
}

#[wasm_bindgen(js_name = seedToWords)]
pub fn seed_to_words(seed: &[u8]) -> Result<String, JsError> {
    Ok(pc::seed_to_words(&arr32(seed)?))
}

#[wasm_bindgen(js_name = wordsToSeed)]
pub fn words_to_seed(words: &str) -> Result<Vec<u8>, JsError> {
    Ok(pc::words_to_seed(words).map_err(err)?.to_vec())
}

#[wasm_bindgen(js_name = spendKey)]
pub fn spend_key(seed: &[u8]) -> Result<Vec<u32>, JsError> {
    Ok(pc::spend_key(&arr32(seed)?).to_vec())
}

/// K = H(sk), 32 bytes.
#[wasm_bindgen(js_name = spendKeyCommitment)]
pub fn spend_key_commitment(sk: &[u32]) -> Result<Vec<u8>, JsError> {
    Ok(cc::elems_to_bytes(&cc::spend_key_commitment(&rand_of(sk)?)).to_vec())
}

#[wasm_bindgen(js_name = auditorKey)]
pub fn auditor_key(seed: &[u8], mint: &[u8], epoch: u32) -> Result<Vec<u32>, JsError> {
    Ok(pc::auditor_key(&arr32(seed)?, &arr32(mint)?, epoch).to_vec())
}

/// A = H(k_a), 32 bytes.
#[wasm_bindgen(js_name = auditorKeyCommitment)]
pub fn auditor_key_commitment(ka: &[u32]) -> Result<Vec<u8>, JsError> {
    Ok(cc::elems_to_bytes(&cc::auditor_key_commitment(&rand_of(ka)?)).to_vec())
}

/// Viewing public key (X-Wing encapsulation key: ML-KEM-768 ek ‖ X25519 pk), 1,216 bytes.
#[wasm_bindgen(js_name = viewPublicKey)]
pub fn view_public_key(seed: &[u8]) -> Vec<u8> {
    pc::ViewKeys::derive(seed).public()
}

#[wasm_bindgen(js_name = randomElems)]
pub fn random_elems() -> Vec<u32> {
    pc::random_elems().to_vec()
}

// ------------------------------------------------------------------ channels (D-045)

/// Stateless pair secret chain_0 for the channel (from → to), from the sender's seed:
/// HKDF(seed, "pqcb/pair/v2" ‖ mintConfig ‖ from ‖ to ‖ toViewingKeyHash).
#[wasm_bindgen(js_name = pairSecret)]
pub fn pair_secret(seed: &[u8], mint: &[u8], from: &[u8], to: &[u8], to_vk_hash: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(pc::pair_secret(&arr32(seed)?, &arr32(mint)?, &arr32(from)?, &arr32(to)?, &arr32(to_vk_hash)?).to_vec())
}

/// OpenChannel payload (1,169 bytes): version ‖ X-Wing ct ‖ AES-256-GCM(chain_0), bound to (mint, from, to).
#[wasm_bindgen(js_name = sealChannel)]
pub fn seal_channel(recipient_pk: &[u8], chain0: &[u8], mint: &[u8], from: &[u8], to: &[u8]) -> Result<Vec<u8>, JsError> {
    pc::seal_pair_channel(recipient_pk, &arr32(chain0)?, &arr32(mint)?, &arr32(from)?, &arr32(to)?).map_err(err)
}

/// chain_0 from an OpenChannel payload addressed to the holder of `seed`. Throws if the payload is
/// not for this key or this (mint, from, to), was modified, or has another format version.
#[wasm_bindgen(js_name = openChannel)]
pub fn open_channel(seed: &[u8], payload: &[u8], mint: &[u8], from: &[u8], to: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(pc::open_pair_channel(&pc::ViewKeys::derive(seed), payload, &arr32(mint)?, &arr32(from)?, &arr32(to)?).map_err(err)?.to_vec())
}

#[wasm_bindgen(js_name = chainAt)]
pub fn chain_at(chain0: &[u8], n: u32) -> Result<Vec<u8>, JsError> {
    Ok(pc::chain_at(&arr32(chain0)?, n).to_vec())
}

#[wasm_bindgen(js_name = sealNote)]
pub fn seal_note(chain0: &[u8], n: u32, v: u64, r_o: &[u32], cm: &[u8]) -> Result<Vec<u8>, JsError> {
    let r: [u32; 8] = r_o.try_into().map_err(|_| JsError::new("r_o: 8 elements"))?;
    Ok(pc::seal_note(&pc::chain_at(&arr32(chain0)?, n), n, v, &r, &arr32(cm)?))
}

#[wasm_bindgen(js_name = sealedIndex)]
pub fn sealed_index(sealed: &[u8]) -> Result<u32, JsError> {
    pc::sealed_index(sealed).map_err(err)
}

fn amount_and_rand(v: u64, r: &[u32; 8]) -> Vec<u32> {
    let mut out = vec![v as u32, (v >> 32) as u32];
    out.extend_from_slice(r);
    out
}

/// Returns [v_lo, v_hi, r_o × 8] as u32s (v = v_lo + 2^32 v_hi).
#[wasm_bindgen(js_name = openNote)]
pub fn open_note(chain0: &[u8], sealed: &[u8], cm: &[u8]) -> Result<Vec<u32>, JsError> {
    let n = pc::sealed_index(sealed).map_err(err)?;
    let (v, r) = pc::open_note(&pc::chain_at(&arr32(chain0)?, n), sealed, &arr32(cm)?).map_err(err)?;
    Ok(amount_and_rand(v, &r))
}

/// Per-note key k_n = HKDF(chain_n, "pqcb/msg/v2" ‖ cm): the single-transfer disclosure key (D-046).
#[wasm_bindgen(js_name = noteKey)]
pub fn note_key(chain0: &[u8], n: u32, cm: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(pc::note_key(&pc::chain_at(&arr32(chain0)?, n), &arr32(cm)?).to_vec())
}

/// Open one sealed note with its key k_n alone. Returns [v_lo, v_hi, r_o × 8] or throws.
#[wasm_bindgen(js_name = openNoteWithKey)]
pub fn open_note_with_key(kn: &[u8], sealed: &[u8], cm: &[u8]) -> Result<Vec<u32>, JsError> {
    let (v, r) = pc::open_note_with_key(&arr32(kn)?, sealed, &arr32(cm)?).map_err(err)?;
    Ok(amount_and_rand(v, &r))
}

#[wasm_bindgen(js_name = sealAuditorChannel)]
pub fn seal_auditor_channel(auditor_pk: &[u8], ka: &[u32], aad: &[u8]) -> Result<Vec<u8>, JsError> {
    let k: [u32; 8] = ka.try_into().map_err(|_| JsError::new("ka: 8 elements"))?;
    pc::seal_auditor_channel(auditor_pk, &k, aad).map_err(err)
}

#[wasm_bindgen(js_name = openAuditorChannel)]
pub fn open_auditor_channel(auditor_seed: &[u8], payload: &[u8], aad: &[u8]) -> Result<Vec<u32>, JsError> {
    Ok(pc::open_auditor_channel(&pc::ViewKeys::derive(auditor_seed), payload, aad).map_err(err)?.to_vec())
}

/// Decrypt a transfer's auditor ciphertext (12 u32) with k_a and the sender's C_old.
/// Returns [v_lo, v_hi, r_o × 8] or throws.
#[wasm_bindgen(js_name = auditorDecrypt)]
pub fn auditor_decrypt(ka: &[u32], c_old: &[u8], ct: &[u32]) -> Result<Vec<u32>, JsError> {
    if ct.len() != 12 || ct.iter().any(|&x| x >= P) {
        return Err(JsError::new("ct: 12 field elements"));
    }
    let ctf: [F; 12] = core::array::from_fn(|i| F::from_u32(ct[i]));
    let (v, r) = cc::auditor_decrypt(&rand_of(ka)?, &digest_of(c_old)?, &ctf).ok_or_else(|| JsError::new("auditor ciphertext does not decode"))?;
    let mut out = vec![v as u32, (v >> 32) as u32];
    out.extend(u32s(&r));
    Ok(out)
}

#[wasm_bindgen(js_name = splitShares)]
pub fn split_shares(secret: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(pc::split_2_of_3(&arr32(secret)?, &pc::random_bytes()).concat())
}

#[wasm_bindgen(js_name = combineShares)]
pub fn combine_shares(a: &[u8], b: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(pc::combine_2_of_3(a, b).map_err(err)?.to_vec())
}

// ------------------------------------------------------------------ commitments and hashes

#[wasm_bindgen(js_name = commitBalance)]
pub fn commit_balance(b: u64, r: &[u32]) -> Result<Vec<u8>, JsError> {
    Ok(cc::elems_to_bytes(&cc::commit_balance(b, &rand_of(r)?)).to_vec())
}

#[wasm_bindgen(js_name = commitNote)]
pub fn commit_note(v: u64, r: &[u32]) -> Result<Vec<u8>, JsError> {
    Ok(cc::elems_to_bytes(&cc::commit_note(v, &rand_of(r)?)).to_vec())
}

#[wasm_bindgen(js_name = zeroCommitment)]
pub fn zero_commitment() -> Vec<u8> {
    cc::ZERO_COMMITMENT_BYTES.to_vec()
}

#[wasm_bindgen]
pub fn keccak(data: &[u8]) -> Vec<u8> {
    Keccak256::digest(data).to_vec()
}

/// Same as the program's `verifier::ctx_digest` (label `pqcb/ctx/v2`, D-078). `aux` is
/// `ctxAux(...)` of the instruction's other non-proof bytes.
#[wasm_bindgen(js_name = ctxDigest)]
pub fn ctx_digest(program: &[u8], underlying_mint: &[u8], kind: u8, bound: &[u8], epoch: u32, aux: &[u8]) -> Result<Vec<u8>, JsError> {
    let aux = arr32(aux)?;
    let h = Keccak256::new()
        .chain_update(b"pqcb/ctx/v2")
        .chain_update(program)
        .chain_update(underlying_mint)
        .chain_update([kind])
        .chain_update(bound)
        .chain_update(epoch.to_le_bytes())
        .chain_update(aux)
        .finalize();
    let mut out = [0u8; 32];
    for i in 0..8 {
        let w = u32::from_le_bytes(h[4 * i..4 * i + 4].try_into().unwrap()) % P;
        out[4 * i..4 * i + 4].copy_from_slice(&w.to_le_bytes());
    }
    Ok(out.to_vec())
}

/// Same as the program's `verifier::ctx_aux`: keccak256("pqcb/ctx-aux/v2" ‖ len‖decryptable_state
/// ‖ len‖payload ‖ len‖channel), lengths u32 LE (D-078).
#[wasm_bindgen(js_name = ctxAux)]
pub fn ctx_aux(decryptable_state: &[u8], payload: &[u8], channel: &[u8]) -> Vec<u8> {
    let mut h = Keccak256::new().chain_update(b"pqcb/ctx-aux/v2");
    for part in [decryptable_state, payload, channel] {
        h = h.chain_update((part.len() as u32).to_le_bytes()).chain_update(part);
    }
    h.finalize().to_vec()
}

// ------------------------------------------------------------------ encrypted balance opening (D-079)

/// ConfidentialAccount.decryptable_state for the opening (b, r) of `c` (68 bytes): AES-256-GCM
/// under HKDF(seed, "pqcb/balance/v1" ‖ account), random nonce, aad binds account and c.
/// Refuses an opening that does not commit to `c`.
#[wasm_bindgen(js_name = sealBalance)]
pub fn seal_balance(seed: &[u8], account: &[u8], c: &[u8], b: u64, r: &[u32]) -> Result<Vec<u8>, JsError> {
    balance::seal(seed, account, c, b, r).map_err(JsError::new)
}

/// Opening `[b_lo, b_hi, r × 8]` of the on-chain commitment `c` from the account's
/// decryptable_state. An all-zero state (never written) opens only C = H(0, 0). Fails unless the
/// state decrypts under this seed and the opening commits to `c` (a tampered or stale state is
/// detected here, by the wallet; the program does not check it).
#[wasm_bindgen(js_name = openBalance)]
pub fn open_balance(seed: &[u8], account: &[u8], c: &[u8], state: &[u8]) -> Result<Vec<u32>, JsError> {
    balance::open(seed, account, c, state).map_err(JsError::new)
}

/// Native core of sealBalance / openBalance (JsError cannot be built outside wasm, so tests call these).
mod balance {
    use super::*;
    type R<T> = core::result::Result<T, &'static str>;

    fn a32(b: &[u8]) -> R<[u8; 32]> {
        b.try_into().map_err(|_| "expected 32 bytes")
    }
    fn rand(x: &[u32]) -> R<Rand> {
        if x.len() != 8 || x.iter().any(|&v| v >= P) {
            return Err("expected 8 canonical field elements");
        }
        Ok(core::array::from_fn(|i| F::from_u32(x[i])))
    }

    pub fn seal(seed: &[u8], account: &[u8], c: &[u8], b: u64, r: &[u32]) -> R<Vec<u8>> {
        let (account, c) = (a32(account)?, a32(c)?);
        let rr = rand(r)?;
        if cc::elems_to_bytes(&cc::commit_balance(b, &rr)) != c {
            return Err("pqcb: the opening does not commit to c");
        }
        let mut k = pc::balance_key(&a32(seed)?, &account);
        let out = pc::seal_balance(&k, &account, &c, b, &r.try_into().unwrap());
        k.fill(0);
        Ok(out.to_vec())
    }

    pub fn open(seed: &[u8], account: &[u8], c: &[u8], state: &[u8]) -> R<Vec<u32>> {
        let (account, c) = (a32(account)?, a32(c)?);
        if state.len() == pc::DECRYPTABLE_STATE_LEN && state.iter().all(|&x| x == 0) {
            if c != cc::ZERO_COMMITMENT_BYTES {
                return Err("pqcb: no decryptable state for a non-zero commitment");
            }
            return Ok(vec![0; 10]);
        }
        let mut k = pc::balance_key(&a32(seed)?, &account);
        let got = pc::open_balance(&k, &account, &c, state);
        k.fill(0);
        let (b, r) = got.map_err(|_| "pqcb: decryptable state does not decrypt under this seed (tampered or foreign)")?;
        if cc::elems_to_bytes(&cc::commit_balance(b, &rand(&r)?)) != c {
            return Err("pqcb: decryptable state does not open the on-chain commitment");
        }
        let mut out = vec![b as u32, (b >> 32) as u32];
        out.extend_from_slice(&r);
        Ok(out)
    }
}

/// Section table of a proof for the on-chain streaming verifier (D-035): `[nb, nr, offsets...]`
/// (see `pqcb_circuits::sections`). Client-side only; proving and the proof format are unchanged.
#[wasm_bindgen(js_name = proofSections)]
pub fn proof_sections(proof: &[u8]) -> Result<Vec<u32>, JsError> {
    let (nb, nr, t) = pqcb_circuits::sections::compute_offsets(proof).ok_or_else(|| JsError::new("proof does not decode"))?;
    let mut v = vec![nb as u32, nr as u32];
    v.extend(t);
    Ok(v)
}

// ------------------------------------------------------------------ proving

/// A proof plus its public inputs (u32 LE words; layout per circuit, see circuits/src/*.rs).
#[wasm_bindgen]
pub struct ProofOut {
    proof: Vec<u8>,
    pubs: Vec<u8>,
}

#[wasm_bindgen]
impl ProofOut {
    #[wasm_bindgen(getter)]
    pub fn proof(&self) -> Vec<u8> {
        self.proof.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn pubs(&self) -> Vec<u8> {
        self.pubs.clone()
    }
}

fn check_witness(ok: bool, what: &str) -> Result<(), JsError> {
    if ok {
        Ok(())
    } else {
        Err(JsError::new(what))
    }
}

/// Transfer v from a balance (b, r) to a note (v, r_o); new balance randomness r_new.
#[wasm_bindgen(js_name = proveTransfer)]
#[allow(clippy::too_many_arguments)]
pub fn prove_transfer(sk: &[u32], b: u64, r: &[u32], v: u64, r_new: &[u32], r_o: &[u32], ka: &[u32], ctx: &[u8]) -> Result<ProofOut, JsError> {
    check_witness(v <= b, "amount above balance")?;
    let w = TransferWitness { sk: rand_of(sk)?, b, r: rand_of(r)?, v, r_new: rand_of(r_new)?, r_o: rand_of(r_o)?, k_a: rand_of(ka)? };
    let (t, p) = transfer::honest_trace(&transfer::machine(), &w, digest_of(ctx)?);
    let proof = prove_kind(Kind::Transfer, &params_for(Kind::Transfer), t, &p, config::os_seed());
    Ok(ProofOut { proof, pubs: pubs_bytes(&p) })
}

/// Apply up to 8 notes plus a public deposit. `cms` = n × 32 bytes; `vs` = n amounts;
/// `rs` = n × 8 elements; `known[i]` = 0 to skip note i (opening unknown / bad).
#[wasm_bindgen(js_name = proveApply)]
#[allow(clippy::too_many_arguments)]
pub fn prove_apply(sk: &[u32], b: u64, r: &[u32], r_new: &[u32], cms: &[u8], vs: &[u64], rs: &[u32], known: &[u8], deposit: u64, ctx: &[u8]) -> Result<ProofOut, JsError> {
    let n = vs.len();
    check_witness(n <= 8 && cms.len() == 32 * n && rs.len() == 8 * n && known.len() == n, "apply: inconsistent note arrays (max 8)")?;
    let mut notes = Vec::with_capacity(n);
    for i in 0..n {
        let cm = digest_of(&cms[32 * i..32 * i + 32])?;
        let opening = if known[i] != 0 { Some(Note { v: vs[i], r: rand_of(&rs[8 * i..8 * i + 8])? }) } else { None };
        if let Some(o) = &opening {
            check_witness(cc::commit_note(o.v, &o.r) == cm, "apply: note opening does not match its commitment")?;
        }
        notes.push((cm, opening));
    }
    let w = ApplyWitness { sk: rand_of(sk)?, b, r: rand_of(r)?, r_new: rand_of(r_new)?, notes, deposit };
    check_witness(w.b.checked_add(w.credited()).is_some(), "apply: balance overflow")?;
    let (t, p) = apply::honest_trace(&apply::machine(), &w, digest_of(ctx)?);
    let proof = prove_kind(Kind::Apply, &params_for(Kind::Apply), t, &p, config::os_seed());
    Ok(ProofOut { proof, pubs: pubs_bytes(&p) })
}

#[wasm_bindgen(js_name = proveWithdraw)]
pub fn prove_withdraw(sk: &[u32], b: u64, r: &[u32], v: u64, r_new: &[u32], ctx: &[u8]) -> Result<ProofOut, JsError> {
    check_witness(v <= b, "amount above balance")?;
    let w = WithdrawWitness { sk: rand_of(sk)?, b, r: rand_of(r)?, v, r_new: rand_of(r_new)? };
    let (t, p) = withdraw::honest_trace(&withdraw::machine(), &w, digest_of(ctx)?);
    let proof = prove_kind(Kind::Withdraw, &params_for(Kind::Withdraw), t, &p, config::os_seed());
    Ok(ProofOut { proof, pubs: pubs_bytes(&p) })
}

/// Full Plonky3 verification (used by the attestor service).
#[wasm_bindgen]
pub fn verify(kind: &str, proof: &[u8], pubs: &[u8]) -> Result<bool, JsError> {
    Ok(verify_kind(kind_of(kind)?, &params_for(kind_of(kind)?), proof, &pubs_of(pubs)?).is_ok())
}

/// vk label of a proof kind: its parameters, query count, salt size, random codewords, challenge
/// degree, AIR revision (D-068) and Plonky3 layout revision (D-075), e.g.
/// "keccak256-b256-g20-a8-c0-f5-p8.8.8-q14-t128-s5-z5-e5-air2-lay2".
#[wasm_bindgen(js_name = vkLabel)]
pub fn vk_label(kind: &str) -> Result<String, JsError> {
    Ok(pp::vk_label(kind_of(kind)?))
}

/// vk hash of a proof kind: keccak256("pqcb/vk/v2/{kind}/{vkLabel}"), the value a mint stores in
/// `MintConfig.vk_hash` (D-068).
#[wasm_bindgen(js_name = vkHash)]
pub fn vk_hash(kind: &str) -> Result<Vec<u8>, JsError> {
    Ok(pp::vk_hash(kind_of(kind)?).to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_roundtrip_native() {
        let seed = [5u8; 32];
        let sk = spend_key(&seed).unwrap();
        let ka = auditor_key(&seed, &[1u8; 32], 1).unwrap();
        let r = random_elems();
        let (rn, ro) = (random_elems(), random_elems());
        let ctx = ctx_digest(&[1; 32], &[2; 32], 0, &[3; 32], 1, &ctx_aux(&[0; 68], &[7; 61], &[])).ok().unwrap();
        let out = prove_transfer(&sk, 1000, &r, 300, &rn, &ro, &ka, &ctx).ok().unwrap();
        assert!(verify("transfer", &out.proof, &out.pubs).ok().unwrap());
        // Auditor decrypts the amount from the public ciphertext.
        let pubs: Vec<u32> = out.pubs.chunks(4).map(|w| u32::from_le_bytes(w.try_into().unwrap())).collect();
        let c_old = &out.pubs[0..32];
        let ct = &pubs[transfer::P_CT..transfer::P_CT + 12];
        let d = auditor_decrypt(&ka, c_old, ct).ok().unwrap();
        assert_eq!(d[0] as u64 | ((d[1] as u64) << 32), 300);
        assert_eq!(&d[2..], &ro[..]);
        let _ = F::ZERO;
    }

    #[test]
    fn balance_state_opens_only_its_commitment() {
        let seed = [5u8; 32];
        let acct = [9u8; 32];
        let r = random_elems();
        let c = commit_balance(700, &r).ok().unwrap();
        let st = balance::seal(&seed, &acct, &c, 700, &r).unwrap();
        assert_eq!(st.len(), 68);
        let got = balance::open(&seed, &acct, &c, &st).unwrap();
        assert_eq!((got[0] as u64 | ((got[1] as u64) << 32), &got[2..]), (700, &r[..]));
        // A wrong opening is refused at sealing time.
        assert!(balance::seal(&seed, &acct, &c, 701, &r).is_err());
        // Tampered state, another seed, another account, another commitment: refused.
        for i in [0usize, 11, 12, 30, 51, 52, 67] {
            let mut t = st.clone();
            t[i] ^= 1;
            assert!(balance::open(&seed, &acct, &c, &t).is_err(), "byte {i}");
        }
        assert!(balance::open(&[6u8; 32], &acct, &c, &st).is_err());
        assert!(balance::open(&seed, &[8u8; 32], &c, &st).is_err());
        let c2 = commit_balance(700, &random_elems()).ok().unwrap();
        assert!(balance::open(&seed, &acct, &c2, &st).is_err());
        // All-zero state opens H(0, 0) only.
        assert_eq!(balance::open(&seed, &acct, &cc::ZERO_COMMITMENT_BYTES, &[0; 68]).unwrap(), vec![0; 10]);
        assert!(balance::open(&seed, &acct, &c, &[0; 68]).is_err());
    }
}
