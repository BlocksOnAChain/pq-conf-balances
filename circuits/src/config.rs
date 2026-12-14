//! Plonky3 STARK configurations: BabyBear, degree-4 extension, zero-knowledge (hiding) FRI,
//! Keccak-256 or SHA-256 for Merkle trees and the Fiat-Shamir transcript.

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
pub type Challenge = BinomialExtensionField<Val, 4>;
pub type Dft = Radix2DitParallel<Val>;
/// Field elements of Merkle-leaf salt (zero-knowledge hiding).
pub const SALT_ELEMS: usize = 4;
/// Random codewords added by the hiding PCS.
pub const NUM_RANDOM_CODEWORDS: usize = 4;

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
                    batch_proof_of_work_bits: 0,
                    commit_proof_of_work_bits: 0,
                    query_proof_of_work_bits: p.grinding_bits,
                    mmcs: challenge_mmcs,
                };
                let pcs = Pcs::new(Dft::default(), val_mmcs, fri_params, NUM_RANDOM_CODEWORDS, StdRng::from_seed(s2));
                let challenger = Challenger::from_hasher(domain.to_vec(), byte_hash);
                Config::new(pcs, challenger)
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
pub fn domain(kind: crate::Kind) -> Vec<u8> {
    format!("pqcb/v1/{}", kind.name()).into_bytes()
}
