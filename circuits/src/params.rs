//! Every tunable parameter of the pqcb circuits lives here, so the Phase 1 settings sweep
//! changes one place.
//!
//! Field: BabyBear (p = 2^31 - 2^27 + 1), degree-4 binomial extension for challenges.
//! In-circuit hash: Poseidon2, width 16, S-box x^7, 8 full + 13 partial rounds, using the
//! round constants shipped with `p3-baby-bear` 0.8.0 (Grain LFSR, `default_babybear_poseidon2_16`).
//! Sponge: rate 8, capacity 8, output 8 elements (~248 bits).

/// Poseidon2 state width.
pub const WIDTH: usize = 16;
/// Sponge rate (elements absorbed per permutation).
pub const RATE: usize = 8;
/// Commitment / hash output size in BabyBear elements (8 x 31 bits = 248 bits = 32 bytes packed).
pub const OUT: usize = 8;
/// Half the number of full rounds.
pub const HALF_FULL_ROUNDS: usize = 4;
/// Number of partial rounds for width 16.
pub const PARTIAL_ROUNDS: usize = 13;
/// Rows of trace per Poseidon2 permutation block (power of two >= 8 + 13 + 1).
pub const BLOCK_ROWS: usize = 32;
/// Row inside a block at which the permutation output is available.
pub const OUT_ROW: usize = 2 * HALF_FULL_ROUNDS + PARTIAL_ROUNDS; // 21
/// Range-check window length (bits per limb).
pub const LIMB_BITS: usize = 16;
/// Bits allowed for an Apply carry (sum of 9 limbs < 2^20, so carry < 2^4; 5 bits is enough).
pub const CARRY_BITS: usize = 5;
/// Amounts are u64 split into 4 little-endian 16-bit limbs.
pub const LIMBS: usize = 4;
/// Randomness per commitment, in field elements (8 x 31 = 248 bits).
pub const RAND_ELEMS: usize = 8;
/// Number of pending-note slots in one Apply proof.
pub const APPLY_SLOTS: usize = 8;

/// Domain-separation tags placed in the first capacity element.
pub mod tags {
    pub const BALANCE: u32 = 1; // C = H(b, r)
    pub const SPEND_KEY: u32 = 2; // K = H(sk)
    pub const NOTE: u32 = 3; // cm = H(v, r_o)
    pub const AUDITOR_KEY: u32 = 4; // A = H(k_a)
    pub const KEYSTREAM: u32 = 5; // auditor cipher keystream
    pub const PAD: u32 = 6; // padding blocks
}

/// One proof-system configuration in the sweep.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct ProofParams {
    /// log2 of the FRI blowup factor.
    pub log_blowup: usize,
    /// Proof-of-work bits ground before sampling FRI queries.
    pub grinding_bits: usize,
    /// log2 of the maximum FRI folding arity.
    pub max_log_arity: usize,
    /// log2 of the final FRI polynomial length.
    pub log_final_poly_len: usize,
    /// Merkle cap height (2^h roots sent once; every path is h nodes shorter).
    pub cap_height: usize,
    /// Merkle / Fiat-Shamir hash.
    pub hash: MerkleHash,
    /// Conjectured security target (ethSTARK conjecture: log_blowup * queries + grinding).
    /// Only sets the query count; the security claim comes from Plonky3's calculator
    /// (`tests/security.rs`).
    pub target_bits: usize,
    /// Proof-of-work bits ground before the FRI batch-combination challenge (p3-fri 0.8.0
    /// `FriParameters::batch_proof_of_work_bits`).
    #[serde(default)]
    pub batch_pow_bits: usize,
    /// Proof-of-work bits ground before each FRI commit-phase folding challenge
    /// (`FriParameters::commit_proof_of_work_bits`).
    #[serde(default)]
    pub commit_pow_bits: usize,
    /// Proof-of-work bits ground before the out-of-domain point zeta
    /// (p3-uni-stark 0.8.0 `StarkConfig::with_ood_proof_of_work_bits`).
    #[serde(default)]
    pub ood_pow_bits: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum MerkleHash {
    Keccak256,
    Sha256,
}

impl MerkleHash {
    pub fn name(&self) -> &'static str {
        match self {
            MerkleHash::Keccak256 => "keccak256",
            MerkleHash::Sha256 => "sha256",
        }
    }
}

impl ProofParams {
    /// Number of FRI queries needed for `target_bits` under the ethSTARK conjecture.
    pub fn num_queries(&self) -> usize {
        let need = self.target_bits.saturating_sub(self.grinding_bits);
        need.div_ceil(self.log_blowup)
    }

    pub fn label(&self) -> String {
        let mut s = format!(
            "{}-b{}-g{}-a{}-c{}-f{}",
            self.hash.name(),
            1usize << self.log_blowup,
            self.grinding_bits,
            1usize << self.max_log_arity,
            self.cap_height,
            self.log_final_poly_len
        );
        if self.batch_pow_bits + self.commit_pow_bits + self.ood_pow_bits > 0 {
            s.push_str(&format!("-p{}.{}.{}", self.batch_pow_bits, self.commit_pow_bits, self.ood_pow_bits));
        }
        s
    }
}

/// The configuration the program, SDK and demo use.
///
/// D-038: blowup 128 (log 7), 16 queries (ceil((128 - 20) / 7)), 20 query-PoW bits,
/// 8 PoW bits at the batch-combination, FRI-commit and out-of-domain sites, with the degree-5
/// challenge field (`config::Challenge`). Plonky3 0.8.0's own calculator gives >= 128 bits
/// conjectured for all three circuits (tests/security.rs). Before: blowup 32, 22 queries, no
/// site grinding, degree-4 field: about 99-101 bits conjectured (Phase 1 sweep, D-011).
/// D-039: final FRI polynomial 32 (log 5, was 8): smaller proofs, same calculator result.
pub const DEFAULT_PARAMS: ProofParams = ProofParams {
    log_blowup: 7,
    grinding_bits: 20,
    max_log_arity: 3,
    log_final_poly_len: 5,
    cap_height: 0,
    hash: MerkleHash::Keccak256,
    target_bits: 128,
    batch_pow_bits: 8,
    commit_pow_bits: 8,
    ood_pow_bits: 8,
};

/// The settings sweep: blowup 16 vs 32, grinding 16/20/24, Keccak vs SHA-256, FRI arity 2 vs 8,
/// plus Merkle cap height and final polynomial length on the best arity.
pub fn sweep() -> Vec<ProofParams> {
    let mut v = Vec::new();
    for hash in [MerkleHash::Keccak256, MerkleHash::Sha256] {
        for log_blowup in [4usize, 5] {
            for grinding_bits in [16usize, 20, 24] {
                for max_log_arity in [1usize, 3] {
                    v.push(ProofParams {
                        log_blowup,
                        grinding_bits,
                        max_log_arity,
                        log_final_poly_len: 0,
                        cap_height: 0,
                        hash,
                        target_bits: 128,
                        batch_pow_bits: 0,
                        commit_pow_bits: 0,
                        ood_pow_bits: 0,
                    });
                }
            }
        }
    }
    for log_blowup in [4usize, 5] {
        for cap_height in [0usize, 3, 4, 5] {
            for log_final_poly_len in [0usize, 3] {
                if cap_height == 0 && log_final_poly_len == 0 {
                    continue; // already in the grid above
                }
                v.push(ProofParams {
                    log_blowup,
                    grinding_bits: 20,
                    max_log_arity: 3,
                    log_final_poly_len,
                    cap_height,
                    hash: MerkleHash::Keccak256,
                    target_bits: 128,
                    batch_pow_bits: 0,
                    commit_pow_bits: 0,
                    ood_pow_bits: 0,
                });
            }
        }
    }
    v
}
