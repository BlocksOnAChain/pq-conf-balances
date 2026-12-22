//! Plonky3 STARK configurations: BabyBear, degree-5 extension (D-038; was degree 4),
//! zero-knowledge (hiding) FRI, Keccak-256 or SHA-256 for Merkle trees and the Fiat-Shamir
//! transcript.

use p3_baby_bear::BabyBear;
use p3_challenger::{HashChallenger, SerializingChallenger32};
use p3_commit::ExtensionMmcs;
use p3_dft::Radix2DitParallel;
use p3_field::extension::BinomialExtensionField;
use p3_fri::{FriParameters, HidingFriPcs};
use p3_keccak::Keccak256Hash;
use p3_merkle_tree::MerkleTreeHidingMmcs;
use p3_sha256::Sha256;
use p3_symmetric::{CompressionFunctionFromHasher, SerializingHasher};
use p3_uni_stark::StarkConfig;
use rand::rngs::StdRng;
use rand::SeedableRng;

use crate::params::ProofParams;

pub type Val = BabyBear;
/// Degree-5 binomial extension of BabyBear (~154-bit challenge field). Degree 4 (~124 bits)
/// capped Plonky3's calculated soundness near 100 bits (batch combination, DEEP-ALI terms).
pub type Challenge = BinomialExtensionField<Val, CHALLENGE_DEGREE>;
/// Degree of the challenge extension field (part of the vk label, `params::vk_label`).
pub const CHALLENGE_DEGREE: usize = 5;
pub type Dft = Radix2DitParallel<Val>;
/// Field elements of Merkle-leaf salt (zero-knowledge hiding). D-068 (stage 3b): 5 elements
/// (5 x 31 = 155 bits; was 4, about 124 bits). Part of the vk label (`params::vk_label`).
pub const SALT_ELEMS: usize = 5;
// Stage 3c (D-075): the prover and every verifier must use the P1 hiding MMCS (one salt per hashed
// Merkle leaf). The marker exists only in bench/verifier-cu/patches/p3-merkle-tree, so a build
// against unpatched crates.io p3-merkle-tree fails here instead of producing incompatible proofs.
const _: () = assert!(p3_merkle_tree::PQCB_SALT_PER_LEAF);
// Stage 3c.2 (D-076): likewise P2 (the randomisation polynomial R in the trace's Merkle tree). The
// three markers exist only in bench/verifier-cu/patches/{p3-commit,p3-fri,p3-uni-stark}; without
// the p3-fri override the trait default would commit no R, so all three are asserted.
const _: () = assert!(p3_commit::PQCB_R_WITH_TRACE && p3_fri::PQCB_R_WITH_TRACE && p3_uni_stark::PQCB_R_WITH_TRACE);
/// Random codewords added by the hiding PCS. p3-fri 0.8.0 `HidingFriPcs` requires at least the
/// extension degree (hiding_pcs.rs:158, 325).
pub const NUM_RANDOM_CODEWORDS: usize = 5;

macro_rules! hash_config {
    ($name:ident, $mod:ident, $H:ty, $mk:expr) => {
        pub mod $mod {
            use super::*;
            pub type ByteHash = $H;
            pub type FieldHash = SerializingHasher<ByteHash>;
            pub type Compress = CompressionFunctionFromHasher<ByteHash, 2, 32>;
            pub type ValMmcs = MerkleTreeHidingMmcs<Val, u8, FieldHash, Compress, StdRng, 2, 32, SALT_ELEMS>;
            pub type ChallengeMmcs = ExtensionMmcs<Val, Challenge, ValMmcs>;
            pub type Challenger = SerializingChallenger32<Val, HashChallenger<u8, ByteHash, 32>>;
            pub type Pcs = HidingFriPcs<Val, Dft, ValMmcs, ChallengeMmcs, StdRng>;
            pub type Config = StarkConfig<Pcs, Challenge, Challenger>;

            /// Build a config. `seed` drives the ZK randomness: pass fresh OS entropy for real
            /// proofs (see `os_seed`); a fixed seed is only for reproducible tests.
            pub fn make(p: &ProofParams, domain: &[u8], seed: [u8; 32]) -> Config {
                let byte_hash: ByteHash = $mk;
                let field_hash = FieldHash::new(byte_hash);
                let compress = Compress::new(byte_hash);
                let mut s2 = seed;
                s2[0] ^= 0x5a;
                let val_mmcs = ValMmcs::new(field_hash, compress, p.cap_height, StdRng::from_seed(seed));
                let challenge_mmcs = ChallengeMmcs::new(val_mmcs.clone());
                let fri_params = FriParameters {
                    log_blowup: p.log_blowup,
                    log_final_poly_len: p.log_final_poly_len,
                    max_log_arity: p.max_log_arity,
                    num_queries: p.num_queries(),
                    batch_proof_of_work_bits: p.batch_pow_bits,
                    commit_proof_of_work_bits: p.commit_pow_bits,
                    query_proof_of_work_bits: p.grinding_bits,
                    mmcs: challenge_mmcs,
                };
                let pcs = Pcs::new(Dft::default(), val_mmcs, fri_params, NUM_RANDOM_CODEWORDS, StdRng::from_seed(s2));
                let challenger = Challenger::from_hasher(domain.to_vec(), byte_hash);
                Config::new(pcs, challenger).with_ood_proof_of_work_bits(p.ood_pow_bits)
            }
        }
        pub use $mod::Config as $name;
    };
}

hash_config!(KeccakConfig, keccak, Keccak256Hash, Keccak256Hash {});
hash_config!(Sha256Config, sha256, Sha256, Sha256 {});

/// 32 bytes of OS entropy for the zero-knowledge randomness.
pub fn os_seed() -> [u8; 32] {
    let mut s = [0u8; 32];
    getrandom::fill(&mut s).expect("OS randomness unavailable");
    s
}

/// Fiat-Shamir domain separator per circuit kind (the challenger's initial state).
///
/// The version is the proof format: `v2` since D-038 (degree-5 field, blowup 128, site grinding,
/// final polynomial 32). `v1` proofs (degree-4 field) do not verify under these parameters
/// anyway; the bump makes the break explicit in the transcript. Not related to the HKDF salt
/// "pqcb/v1" in `crypto/`, which stays.
pub fn domain(kind: crate::Kind) -> Vec<u8> {
    format!("pqcb/v2/{}", kind.name()).into_bytes()
}
