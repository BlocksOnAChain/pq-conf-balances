//! STARK configuration for the streaming verifier.
//!
//! Identical to `pqcb_circuits::config::keccak::make` (verifier side) except the byte hasher:
//! Keccak-256 is the `sol_keccak256` syscall on SBF (and `solana_program::keccak` natively).
//! Both are legacy Keccak-256, so every digest is identical (D-033; checked again here by the
//! differential tests, which compare against `pqcb_circuits::verify_kind`).

use p3_baby_bear::BabyBear;
use p3_challenger::{HashChallenger, SerializingChallenger32};
use p3_commit::ExtensionMmcs;
use p3_dft::Radix2DitParallel;
use p3_field::extension::BinomialExtensionField;
use p3_fri::{FriParameters, HidingFriPcs};
use p3_merkle_tree::MerkleTreeHidingMmcs;
use p3_symmetric::{CompressionFunctionFromHasher, CryptographicHasher};
use p3_uni_stark::StarkConfig;
use pqcb_circuits::params::ProofParams;
use rand::SeedableRng;

/// The RNG type parameter of the hiding MMCS and PCS, for the verifier (D-039).
///
/// In p3-merkle-tree 0.8.0 and p3-fri 0.8.0 the RNG is read only on the prover side: salts in
/// `MerkleTreeHidingMmcs::commit`, random codewords and masks in `HidingFriPcs::commit`,
/// `commit_quotient` and `get_opt_randomization_poly_commitment`. `verify_batch` and `verify`
/// never touch it, but `Clone` reseeds it (`R::from_rng`), which with ChaCha12 cost about
/// 25k CU per verification unit on SBF. This type returns zeros and exists only to satisfy the
/// type bounds. It must never be used to prove.
#[derive(Clone, Copy, Debug, Default)]
pub struct VerifierNoRng;
impl rand::TryRng for VerifierNoRng {
    type Error = core::convert::Infallible;
    fn try_next_u32(&mut self) -> Result<u32, Self::Error> {
        Ok(0)
    }
    fn try_next_u64(&mut self) -> Result<u64, Self::Error> {
        Ok(0)
    }
    fn try_fill_bytes(&mut self, dst: &mut [u8]) -> Result<(), Self::Error> {
        dst.fill(0);
        Ok(())
    }
}
impl rand::TryCryptoRng for VerifierNoRng {}
impl SeedableRng for VerifierNoRng {
    type Seed = [u8; 32];
    fn from_seed(_seed: Self::Seed) -> Self {
        VerifierNoRng
    }
}

pub type Val = BabyBear;
pub type Challenge = BinomialExtensionField<Val, 5>;
const _: () = assert!(core::mem::size_of::<Challenge>() == core::mem::size_of::<pqcb_circuits::config::Challenge>());
pub type Dft = Radix2DitParallel<Val>;

/// Keccak-256 byte hasher (syscall on SBF).
#[derive(Copy, Clone, Debug, Default)]
pub struct SolKeccak256;

#[inline(always)]
pub fn keccak_slices(slices: &[&[u8]]) -> [u8; 32] {
    solana_program::keccak::hashv(slices).to_bytes()
}

impl CryptographicHasher<u8, [u8; 32]> for SolKeccak256 {
    const PREFER_CONTIGUOUS_INPUT: bool = true;

    fn hash_iter<I>(&self, input: I) -> [u8; 32]
    where
        I: IntoIterator<Item = u8>,
    {
        let buf: Vec<u8> = input.into_iter().collect();
        keccak_slices(&[&buf])
    }

    fn hash_iter_slices<'a, I>(&self, input: I) -> [u8; 32]
    where
        I: IntoIterator<Item = &'a [u8]>,
    {
        let mut slices: [&[u8]; 4] = [&[]; 4];
        let mut it = input.into_iter();
        let mut n = 0;
        for s in it.by_ref() {
            if n == 4 {
                let mut v: Vec<&[u8]> = slices.to_vec();
                v.push(s);
                v.extend(it);
                return keccak_slices(&v);
            }
            slices[n] = s;
            n += 1;
        }
        keccak_slices(&slices[..n])
    }

    fn hash_slice(&self, input: &[u8]) -> [u8; 32] {
        keccak_slices(&[input])
    }
}

/// Leaf hasher: same bytes as `SerializingHasher<ByteHash>` (each BabyBear element as
/// `into_bytes()`, its canonical u32 little-endian), written 4 bytes at a time into a pre-sized
/// buffer (exp/pq-options `fast-leaf`). Identical digests.
#[derive(Copy, Clone, Debug)]
pub struct FastFieldHash {
    inner: SolKeccak256,
}

impl FastFieldHash {
    pub fn new(inner: SolKeccak256) -> Self {
        Self { inner }
    }
}

impl CryptographicHasher<Val, [u8; 32]> for FastFieldHash {
    fn hash_iter<I>(&self, input: I) -> [u8; 32]
    where
        I: IntoIterator<Item = Val>,
    {
        use p3_field::RawDataSerializable;
        let it = input.into_iter();
        let mut buf: Vec<u8> = Vec::with_capacity(4 * it.size_hint().0);
        for e in it {
            buf.extend_from_slice(&e.into_bytes());
        }
        self.inner.hash_slice(&buf)
    }
}

pub type ByteHash = SolKeccak256;
pub type FieldHash = FastFieldHash;
pub type Compress = CompressionFunctionFromHasher<ByteHash, 2, 32>;
pub type ValMmcs = MerkleTreeHidingMmcs<
    Val,
    u8,
    FieldHash,
    Compress,
    VerifierNoRng,
    2,
    32,
    { pqcb_circuits::config::SALT_ELEMS },
>;
pub type ChallengeMmcs = ExtensionMmcs<Val, Challenge, ValMmcs>;
pub type Challenger = SerializingChallenger32<Val, HashChallenger<u8, ByteHash, 32>>;
pub type Pcs = HidingFriPcs<Val, Dft, ValMmcs, ChallengeMmcs, VerifierNoRng>;
pub type Config = StarkConfig<Pcs, Challenge, Challenger>;
pub type Com = <ValMmcs as p3_commit::Mmcs<Val>>::Commitment;
pub type Domain = p3_field::coset::TwoAdicMultiplicativeCoset<Val>;

/// Everything the units need. The PCS keeps its FRI parameters, input MMCS and random-codeword
/// count private, so `Cfg` builds its own copies with exactly the code that builds the PCS.
pub struct Cfg {
    pub config: Config,
    pub val_mmcs: ValMmcs,
    pub fri: FriParameters<ChallengeMmcs>,
    pub num_random_codewords: usize,
}

/// Same construction as `pqcb_circuits::config::keccak::make` (verifier side; no RNG, D-039).
pub fn make(p: &ProofParams, domain: &[u8]) -> Cfg {
    let byte_hash = SolKeccak256;
    let field_hash = FieldHash::new(byte_hash);
    let compress = Compress::new(byte_hash);
    let val_mmcs = ValMmcs::new(field_hash, compress, p.cap_height, VerifierNoRng);
    let challenge_mmcs = ChallengeMmcs::new(val_mmcs.clone());
    let fri_params = FriParameters {
        log_blowup: p.log_blowup,
        log_final_poly_len: p.log_final_poly_len,
        max_log_arity: p.max_log_arity,
        num_queries: p.num_queries(),
        batch_proof_of_work_bits: p.batch_pow_bits,
        commit_proof_of_work_bits: p.commit_pow_bits,
        query_proof_of_work_bits: p.grinding_bits,
        mmcs: challenge_mmcs.clone(),
    };
    let fri_copy = FriParameters {
        log_blowup: p.log_blowup,
        log_final_poly_len: p.log_final_poly_len,
        max_log_arity: p.max_log_arity,
        num_queries: p.num_queries(),
        batch_proof_of_work_bits: p.batch_pow_bits,
        commit_proof_of_work_bits: p.commit_pow_bits,
        query_proof_of_work_bits: p.grinding_bits,
        mmcs: challenge_mmcs,
    };
    let pcs = Pcs::new(
        Dft::default(),
        val_mmcs.clone(),
        fri_params,
        pqcb_circuits::config::NUM_RANDOM_CODEWORDS,
        VerifierNoRng,
    );
    let challenger = Challenger::from_hasher(domain.to_vec(), byte_hash);
    Cfg {
        config: Config::new(pcs, challenger).with_ood_proof_of_work_bits(p.ood_pow_bits),
        val_mmcs,
        fri: fri_copy,
        num_random_codewords: pqcb_circuits::config::NUM_RANDOM_CODEWORDS,
    }
}
