//! Every tunable parameter of the pqcb circuits lives here, so the Phase 1 settings sweep
//! changes one place.
//!
//! Field: BabyBear (p = 2^31 - 2^27 + 1), degree-4 binomial extension for challenges.
//! In-circuit hash: Poseidon2, width 16, S-box x^7, 8 full + 13 partial rounds, using the
//! round constants shipped with `p3-baby-bear` 0.8.0 (Grain LFSR, `default_babybear_poseidon2_16`).
//! Sponge: rate 8, capacity 8, output 8 elements (~248 bits).

use crate::Kind;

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

/// Base configuration (transfer and apply; withdraw differs only in the final polynomial).
///
/// D-038: 20 query-PoW bits, 8 PoW bits at the batch-combination, FRI-commit and out-of-domain
/// sites, with the degree-5 challenge field (`config::Challenge`). D-039: final FRI polynomial
/// 32 (log 5). D-068 (stage 3b, P4): blowup 256 (log 8, was 128), 14 queries
/// (ceil((128 - 20) / 8), was 16). Plonky3 0.8.0's own calculator gives >= 128 bits conjectured
/// for every kind at its own parameters (tests/security.rs).
const BASE_PARAMS: ProofParams = ProofParams {
    log_blowup: 8,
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

/// Transfer parameters (D-068).
pub const TRANSFER_PARAMS: ProofParams = BASE_PARAMS;
/// Apply parameters (D-068).
pub const APPLY_PARAMS: ProofParams = BASE_PARAMS;
/// Withdraw parameters (D-068, Q3): final FRI polynomial 64 (log 6). Withdraw's LDE is 2^12, so
/// with arity 8 FRI stops after one fold round instead of two. Transfer and apply keep log 5
/// (log 6 makes their proofs bigger: they still need two rounds and the final polynomial doubles).
pub const WITHDRAW_PARAMS: ProofParams = ProofParams { log_final_poly_len: 6, ..BASE_PARAMS };

/// The proof parameters of `kind`: the prover, the native verifier, the on-chain streaming
/// verifier and the SDK all pick parameters through this function (D-068).
pub const fn params_for(kind: Kind) -> ProofParams {
    match kind {
        Kind::Transfer => TRANSFER_PARAMS,
        Kind::Apply => APPLY_PARAMS,
        Kind::Withdraw => WITHDRAW_PARAMS,
    }
}

/// Revision of the pqcb AIRs (constraint system and trace layout), part of the vk label.
/// 1: degree-8 Poseidon2 rounds (up to stage 3a). 2: degree-4 rounds with S-box aux columns
/// (stage 3b, P3, D-067). Bump on any change to a constraint, column or periodic column.
pub const AIR_REVISION: u32 = 2;

/// Revision of the local Plonky3 proof-layout changes, part of the vk label (D-075). 0: upstream
/// Plonky3 0.8.0 layout (Stage 3b, the mainnet design basis; the label then has no `-lay` field
/// and equals the 3b label). 1: P1, one salt per hashed Merkle leaf (Stage 3c.1, devnet demo only).
/// 2: P1 + P2, the randomisation polynomial committed in the trace's Merkle tree and bound in the
/// first transcript step (Stage 3c.2, D-076, devnet demo only).
/// Bump on any patch that changes what a proof contains.
pub const PLONKY3_LAYOUT: u32 = 2;

/// Version of the vk preimage format `pqcb/vk/v{N}/{kind}/{label}`. v1 (up to stage 3a): the
/// label was the parameter label only. v2 (D-068): `vk_label_of`.
pub const VK_FORMAT: u32 = 2;

/// Everything that fixes the proof format of one kind, as a label: FRI/PoW parameters (with the
/// query count), Merkle salt elements, hiding random codewords, challenge extension degree, the
/// AIR revision and the Plonky3 layout revision (`-lay{N}`, omitted for 0, D-075). Two
/// configurations that can produce different proofs never share a label.
pub fn vk_label_of(
    p: &ProofParams,
    salt_elems: usize,
    random_codewords: usize,
    ext_degree: usize,
    air_revision: u32,
    plonky3_layout: u32,
) -> String {
    let mut l = format!(
        "{}-q{}-t{}-s{}-z{}-e{}-air{}",
        p.label(),
        p.num_queries(),
        p.target_bits,
        salt_elems,
        random_codewords,
        ext_degree,
        air_revision
    );
    if plonky3_layout != 0 {
        l.push_str(&format!("-lay{plonky3_layout}"));
    }
    l
}

/// The vk label of `kind` at the configured parameters.
pub fn vk_label(kind: Kind) -> String {
    vk_label_of(
        &params_for(kind),
        crate::config::SALT_ELEMS,
        crate::config::NUM_RANDOM_CODEWORDS,
        crate::config::CHALLENGE_DEGREE,
        AIR_REVISION,
        PLONKY3_LAYOUT,
    )
}

/// The vk preimage of `kind` with an explicit label: `pqcb/vk/v2/{kind}/{label}`.
pub fn vk_preimage_of(kind: Kind, label: &str) -> String {
    format!("pqcb/vk/v{}/{}/{}", VK_FORMAT, kind.name(), label)
}

/// Keccak-256 of a vk preimage (legacy Keccak, as `sol_keccak256` and the SDK's `keccak`).
pub fn vk_hash_of(kind: Kind, label: &str) -> [u8; 32] {
    use p3_symmetric::CryptographicHasher;
    p3_keccak::Keccak256Hash {}.hash_iter(vk_preimage_of(kind, label).into_bytes())
}

/// The vk hash of `kind` that a mint stores in `MintConfig.vk_hash` (SPEC, Accounts).
pub fn vk_hash(kind: Kind) -> [u8; 32] {
    vk_hash_of(kind, &vk_label(kind))
}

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
