//! vk-hash separation (D-068): the vk label covers every input that fixes the proof format, so
//! proofs of different AIRs or parameters can never share a vk hash.
//!
//! Run: cargo test -p pqcb-circuits --test vk

use std::collections::HashSet;

use pqcb_circuits::config::{CHALLENGE_DEGREE, NUM_RANDOM_CODEWORDS, SALT_ELEMS};
use pqcb_circuits::params::{self, params_for, vk_hash, vk_hash_of, vk_label, vk_label_of, ProofParams, AIR_REVISION};
use pqcb_circuits::Kind;

fn hash(kind: Kind, p: &ProofParams, salt: usize, rc: usize, ext: usize, air: u32) -> [u8; 32] {
    vk_hash_of(kind, &vk_label_of(p, salt, rc, ext, air))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[test]
fn keccak_is_legacy_keccak256() {
    // Keccak-256("") (legacy padding, as sol_keccak256 and the SDK's keccak), not SHA3-256("").
    use p3_symmetric::CryptographicHasher;
    let h: [u8; 32] = p3_keccak::Keccak256Hash {}.hash_iter(Vec::<u8>::new());
    assert_eq!(hex(&h), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
}

#[test]
fn configured_labels_cover_salt_air_and_per_kind_params() {
    for k in Kind::all() {
        let l = vk_label(k);
        println!("{:8} {} {}", k.name(), l, hex(&vk_hash(k)));
        assert!(l.contains(&format!("-s{SALT_ELEMS}-")), "{l}");
        assert!(l.ends_with(&format!("-air{AIR_REVISION}")), "{l}");
        assert!(l.contains(&format!("-q{}-", params_for(k).num_queries())), "{l}");
        assert!(l.starts_with(&params_for(k).label()), "{l}");
    }
    // The three kinds never share a vk hash.
    let hs: HashSet<_> = Kind::all().iter().map(|&k| vk_hash(k)).collect();
    assert_eq!(hs.len(), 3);
}

#[test]
fn different_configurations_give_different_vk_hashes() {
    let k = Kind::Transfer;
    let base = params_for(k);
    let now = hash(k, &base, SALT_ELEMS, NUM_RANDOM_CODEWORDS, CHALLENGE_DEGREE, AIR_REVISION);
    assert_eq!(now, vk_hash(k));

    // Old AIR revision (pre-P3) vs new.
    assert_ne!(now, hash(k, &base, SALT_ELEMS, NUM_RANDOM_CODEWORDS, CHALLENGE_DEGREE, 1));
    // Salt 4 vs 5.
    assert_eq!(SALT_ELEMS, 5);
    assert_ne!(now, hash(k, &base, 4, NUM_RANDOM_CODEWORDS, CHALLENGE_DEGREE, AIR_REVISION));
    // Random codewords and challenge degree.
    assert_ne!(now, hash(k, &base, SALT_ELEMS, NUM_RANDOM_CODEWORDS + 1, CHALLENGE_DEGREE, AIR_REVISION));
    assert_ne!(now, hash(k, &base, SALT_ELEMS, NUM_RANDOM_CODEWORDS, 4, AIR_REVISION));
    // Withdraw parameters under the transfer kind: same kind, different parameters.
    let w = params_for(Kind::Withdraw);
    assert_ne!(base, w);
    assert_ne!(now, hash(k, &w, SALT_ELEMS, NUM_RANDOM_CODEWORDS, CHALLENGE_DEGREE, AIR_REVISION));
    // Every single parameter field (including the query target, which the old label missed).
    let variants = [
        ProofParams { log_blowup: base.log_blowup - 1, ..base },
        ProofParams { grinding_bits: base.grinding_bits + 1, ..base },
        ProofParams { max_log_arity: base.max_log_arity - 1, ..base },
        ProofParams { log_final_poly_len: base.log_final_poly_len + 1, ..base },
        ProofParams { cap_height: base.cap_height + 1, ..base },
        ProofParams { hash: params::MerkleHash::Sha256, ..base },
        ProofParams { target_bits: base.target_bits + 8, ..base },
        ProofParams { batch_pow_bits: base.batch_pow_bits + 1, ..base },
        ProofParams { commit_pow_bits: base.commit_pow_bits + 1, ..base },
        ProofParams { ood_pow_bits: base.ood_pow_bits + 1, ..base },
    ];
    let mut seen = HashSet::from([now]);
    for v in &variants {
        assert!(seen.insert(hash(k, v, SALT_ELEMS, NUM_RANDOM_CODEWORDS, CHALLENGE_DEGREE, AIR_REVISION)), "{v:?}");
    }
    // The stage 3a vk (format v1: "pqcb/vk/v1/{kind}/{params label}" at blowup 128) differs too.
    use p3_symmetric::CryptographicHasher;
    let v1: [u8; 32] = p3_keccak::Keccak256Hash {}.hash_iter(b"pqcb/vk/v1/transfer/keccak256-b128-g20-a8-c0-f5-p8.8.8".to_vec());
    assert_ne!(now, v1);
}

#[test]
fn per_kind_parameters() {
    // P4 for every kind; Q3 (final polynomial log 6) for withdraw only.
    for k in Kind::all() {
        let p = params_for(k);
        assert_eq!(p.log_blowup, 8, "{}", k.name());
        assert_eq!(p.num_queries(), 14, "{}", k.name());
    }
    assert_eq!(params_for(Kind::Transfer).log_final_poly_len, 5);
    assert_eq!(params_for(Kind::Apply).log_final_poly_len, 5);
    assert_eq!(params_for(Kind::Withdraw).log_final_poly_len, 6);
}
