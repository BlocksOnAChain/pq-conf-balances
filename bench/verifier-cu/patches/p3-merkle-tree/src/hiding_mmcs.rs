use alloc::vec::Vec;
use core::ops::Deref;

use itertools::Itertools;
use p3_commit::{BatchOpening, BatchOpeningRef, Mmcs};
use p3_field::PackedValue;
use p3_matrix::dense::RowMajorMatrix;
use p3_matrix::stack::HorizontalPair;
use p3_matrix::{Dimensions, Matrix};
use p3_symmetric::{CryptographicHasher, PseudoCompressionFunction};
use p3_util::zip_eq::zip_eq;
use rand::distr::{Distribution, StandardUniform};
use rand::{CryptoRng, SeedableRng};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use spin::Mutex;

use crate::mmcs::check_widths;
use crate::pruning::PrunedMerklePaths;
use crate::{MerkleCap, MerkleTree, MerkleTreeError, MerkleTreeMmcs};

/// A vector commitment scheme backed by a `MerkleTree`.
///
/// pqcb patch P1 (Stage 3c, devnet demo only, docs/DECISIONS.md D-075): one salt per hashed
/// leaf. Upstream 0.8.0 appends `SALT_ELEMS` salt columns to every committed matrix; the inner
/// tree then hashes the rows of all same-height matrices into one leaf, so a leaf built from k
/// matrices carried k salts. Here only the last matrix of each height (in input order) carries
/// salt columns ([`salt_carriers`]), so every hashed leaf carries exactly one fresh salt. The
/// proofs' salt vectors hold one entry per height group instead of one per matrix.
///
/// This is similar to `MerkleTreeMmcs`, but each leaf is "salted" with random elements. This is
/// done to turn the Merkle tree into a hiding commitment. See e.g. Section 3 of
/// [Interactive Oracle Proofs](https://eprint.iacr.org/2016/116).
///
/// `SALT_ELEMS` should be set such that the product of `SALT_ELEMS` with the size of the value
/// (`P::Value`) is at least the target security parameter.
///
/// `R` is bounded by [`CryptoRng`], which rules out generators known to be unsuitable for
/// cryptographic use. The bound does not replace proper seeding: the salts only hide the leaves
/// if the generator is also seeded from unpredictable entropy, so production callers should seed
/// from the operating system.
///
/// Generics:
/// - `P`: a leaf value
/// - `PW`: an element of a digest
/// - `H`: the leaf hasher
/// - `C`: the digest compression function
/// - `R`: a random number generator for blinding leaves
#[derive(Debug)]
pub struct MerkleTreeHidingMmcs<
    P,
    PW,
    H,
    C,
    R,
    const N: usize,
    const DIGEST_ELEMS: usize,
    const SALT_ELEMS: usize,
> {
    inner: MerkleTreeMmcs<P, PW, H, C, N, DIGEST_ELEMS>,
    rng: Mutex<R>,
}

impl<P, PW, H, C, R, const N: usize, const DIGEST_ELEMS: usize, const SALT_ELEMS: usize>
    MerkleTreeHidingMmcs<P, PW, H, C, R, N, DIGEST_ELEMS, SALT_ELEMS>
{
    /// Create a new `MerkleTreeHidingMmcs` with the given hash and compression functions.
    ///
    /// # Arguments
    /// * `hash` - The hash function used to hash individual matrix rows (leaf level).
    /// * `compress` - The compression function used to hash internal tree nodes.
    /// * `cap_height` - The height of the Merkle cap. A cap_height of 0 uses only the root,
    ///   while a cap_height of h uses all hashes from the h-th level below the root (2^h
    ///   in the case of a binary tree)
    /// * `rng` - A random number generator for generating salts.
    pub const fn new(hash: H, compress: C, cap_height: usize, rng: R) -> Self {
        let inner = MerkleTreeMmcs::new(hash, compress, cap_height);
        Self {
            inner,
            rng: Mutex::new(rng),
        }
    }

    pub const fn cap_height(&self) -> usize {
        self.inner.cap_height()
    }
}

/// Cloning forks the RNG stream by drawing a fresh seed from the source RNG, so the clone and the
/// original never salt two commitments with the same sequence. This mirrors `HidingFriPcs`, and it
/// is also what lets `R` be a generator that deliberately withholds `Clone`.
impl<P, PW, H, C, R, const N: usize, const DIGEST_ELEMS: usize, const SALT_ELEMS: usize> Clone
    for MerkleTreeHidingMmcs<P, PW, H, C, R, N, DIGEST_ELEMS, SALT_ELEMS>
where
    MerkleTreeMmcs<P, PW, H, C, N, DIGEST_ELEMS>: Clone,
    R: CryptoRng + SeedableRng,
{
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
            rng: Mutex::new(R::from_rng(&mut *self.rng.lock())),
        }
    }
}

/// Marker of the pqcb P1 patch (D-075): `true` in this crate, absent upstream. pqcb-circuits
/// asserts it at compile time, so no prover or verifier can build against the unpatched crate.
pub const PQCB_SALT_PER_LEAF: bool = true;

/// P1: which matrices carry the salt of their leaf. `carriers[i]` is true when no later matrix
/// has the same height, i.e. matrix `i` is the last of its height in input order.
///
/// The inner tree hashes the rows of the matrices of one height into one leaf
/// (`MerkleTree::new`: a stable sort by descending height, then `peeking_take_while` on equal
/// height for the first layer and equal padded height for injected layers). The geometry gate
/// `validate_commit_reachable_heights` (mmcs/geometry.rs:116-135), run by every commit and
/// verification, admits exactly one height per power-of-two size, so "equal padded height" and
/// "equal height" select the same matrices and every leaf contains **exactly one** carrier. The
/// prover (`commit`, `open_*`) and the verifier (`verify_*`) both derive the carriers from the
/// heights alone.
pub fn salt_carriers(heights: &[usize]) -> Vec<bool> {
    (0..heights.len())
        .map(|i| !heights[i + 1..].contains(&heights[i]))
        .collect()
}

/// P1: the salt columns of one committed matrix: `SALT_ELEMS` wide for a carrier, 0 wide
/// otherwise. The height is stored, unlike `RowMajorMatrix` (whose height is
/// `values.len() / width`, 0 at width 0), so a zero-width block still pairs with its matrix in
/// `HorizontalPair`.
#[derive(Clone, Debug)]
pub struct SaltColumns<T> {
    values: Vec<T>,
    width: usize,
    height: usize,
}

impl<T: Clone + Send + Sync> Matrix<T> for SaltColumns<T> {
    fn width(&self) -> usize {
        self.width
    }

    fn height(&self) -> usize {
        self.height
    }

    unsafe fn row_subseq_unchecked(
        &self,
        r: usize,
        start: usize,
        end: usize,
    ) -> impl IntoIterator<Item = T, IntoIter = impl Iterator<Item = T> + Send + Sync> {
        let base = r * self.width;
        self.values[base + start..base + end].iter().cloned()
    }

    unsafe fn row_subslice_unchecked(
        &self,
        r: usize,
        start: usize,
        end: usize,
    ) -> impl Deref<Target = [T]> {
        let base = r * self.width;
        &self.values[base + start..base + end]
    }
}

/// P1: split each opened salted row into its unsalted prefix, and collect the salt suffix of the
/// carriers only (one salt per height group).
fn split_salted_rows<T: Clone>(
    rows: Vec<Vec<T>>,
    carriers: &[bool],
    salt_elems: usize,
) -> (Vec<Vec<T>>, Vec<Vec<T>>) {
    let mut opened = Vec::with_capacity(rows.len());
    let mut salts = Vec::new();
    for (row, &carrier) in rows.into_iter().zip(carriers) {
        if carrier {
            let (a, b) = row.split_at(row.len() - salt_elems);
            opened.push(a.to_vec());
            salts.push(b.to_vec());
        } else {
            opened.push(row);
        }
    }
    (opened, salts)
}

/// P1: re-attach the per-group salts to the carriers' rows. `Err(WrongBatchSize)` when the salt
/// count is not the carrier count.
fn attach_salts<T: Copy, Row: AsRef<[T]>>(
    rows: &[Row],
    salts: &[Vec<T>],
    carriers: &[bool],
) -> Result<Vec<Vec<T>>, MerkleTreeError> {
    let expected = carriers.iter().filter(|&&c| c).count();
    if salts.len() != expected {
        return Err(MerkleTreeError::WrongBatchSize {
            expected,
            got: salts.len(),
        });
    }
    let mut salt_iter = salts.iter();
    Ok(rows
        .iter()
        .zip(carriers)
        .map(|(row, &carrier)| {
            let mut v = row.as_ref().to_vec();
            if carrier {
                // Count checked above: one salt per carrier.
                v.extend_from_slice(salt_iter.next().expect("one salt per carrier"));
            }
            v
        })
        .collect())
}

/// P1: matrix dimensions widened by the salt columns of the carriers.
fn salted_dims(dimensions: &[Dimensions], carriers: &[bool], salt_elems: usize) -> Vec<Dimensions> {
    dimensions
        .iter()
        .zip(carriers)
        .map(|(dims, &carrier)| Dimensions {
            width: dims.width + if carrier { salt_elems } else { 0 },
            height: dims.height,
        })
        .collect_vec()
}

impl<P, PW, H, C, R, const N: usize, const DIGEST_ELEMS: usize, const SALT_ELEMS: usize>
    Mmcs<P::Value> for MerkleTreeHidingMmcs<P, PW, H, C, R, N, DIGEST_ELEMS, SALT_ELEMS>
where
    P: PackedValue,
    P::Value: Serialize + DeserializeOwned,
    PW: PackedValue,
    H: CryptographicHasher<P::Value, [PW::Value; DIGEST_ELEMS]>
        + CryptographicHasher<P, [PW; DIGEST_ELEMS]>
        + Sync,
    C: PseudoCompressionFunction<[PW::Value; DIGEST_ELEMS], N>
        + PseudoCompressionFunction<[PW; DIGEST_ELEMS], N>
        + Sync,
    R: CryptoRng + SeedableRng + Send,
    PW::Value: Eq + Clone,
    [PW::Value; DIGEST_ELEMS]: Serialize + for<'de> Deserialize<'de>,
    StandardUniform: Distribution<P::Value>,
{
    type ProverData<M> = MerkleTree<
        P::Value,
        PW::Value,
        HorizontalPair<M, SaltColumns<P::Value>>,
        N,
        DIGEST_ELEMS,
    >;
    type Commitment = MerkleCap<P::Value, [PW::Value; DIGEST_ELEMS]>;
    /// The first item is salts, one per height group (P1; upstream: one per matrix); the second
    /// is the usual Merkle proof (sibling digests).
    type Proof = (Vec<Vec<P::Value>>, Vec<[PW::Value; DIGEST_ELEMS]>);
    /// The first item is the per-query salts (`salts[q][g]`, one per height group `g` in input
    /// order of the groups' last matrices; P1, upstream `salts[q][m]` per matrix).
    /// The second is the shared pruned multiproof.
    type MultiProof = (
        Vec<Vec<Vec<P::Value>>>,
        PrunedMerklePaths<PW::Value, DIGEST_ELEMS>,
    );
    type Error = MerkleTreeError;

    fn commit<M: Matrix<P::Value>>(
        &self,
        inputs: Vec<M>,
    ) -> (Self::Commitment, Self::ProverData<M>) {
        let mut rng = self.rng.lock();
        let heights = inputs.iter().map(|m| m.height()).collect_vec();
        let carriers = salt_carriers(&heights);
        let salted_inputs = inputs
            .into_iter()
            .zip(carriers)
            .map(|(mat, carrier)| {
                let height = mat.height();
                // P1: fresh CSPRNG salt columns for the carrier of each height group only.
                let salts = if carrier {
                    SaltColumns {
                        values: RowMajorMatrix::<P::Value>::rand(&mut *rng, height, SALT_ELEMS)
                            .values,
                        width: SALT_ELEMS,
                        height,
                    }
                } else {
                    SaltColumns {
                        values: Vec::new(),
                        width: 0,
                        height,
                    }
                };
                HorizontalPair::new(mat, salts)
            })
            .collect();
        self.inner.commit(salted_inputs)
    }

    fn open_batch<M: Matrix<P::Value>>(
        &self,
        index: usize,
        prover_data: &Self::ProverData<M>,
    ) -> BatchOpening<P::Value, Self> {
        let (salted_openings, siblings) = self.inner.open_batch(index, prover_data).unpack();
        let carriers = salt_carriers(&prover_data.leaves.iter().map(|m| m.height()).collect_vec());
        let (openings, salts) = split_salted_rows(salted_openings, &carriers, SALT_ELEMS);
        BatchOpening::new(openings, (salts, siblings))
    }

    fn get_matrices<'a, M: Matrix<P::Value>>(
        &self,
        prover_data: &'a Self::ProverData<M>,
    ) -> Vec<&'a M> {
        prover_data.leaves.iter().map(|mat| &mat.left).collect()
    }

    fn verify_batch(
        &self,
        commit: &Self::Commitment,
        dimensions: &[Dimensions],
        index: usize,
        batch_opening: BatchOpeningRef<'_, P::Value, Self>,
    ) -> Result<(), Self::Error> {
        let (opened_values, (salts, siblings)) = batch_opening.unpack();

        // Pin each opened row to its matrix width before salting.
        // The inner tree only sees salted widths.
        // Without this, an over-long row could be masked by an under-long salt.
        check_widths(dimensions, opened_values)?;

        // P1: one salt per height group, attached to the group's last matrix.
        let carriers = salt_carriers(&dimensions.iter().map(|d| d.height).collect_vec());
        let opened_salted_values = attach_salts(opened_values, salts, &carriers)?;

        // The inner tree commits to rows widened by the salt columns,
        // so the widths must be widened the same way.
        let salted_dimensions = salted_dims(dimensions, &carriers, SALT_ELEMS);

        self.inner.verify_batch(
            commit,
            &salted_dimensions,
            index,
            BatchOpeningRef::new(&opened_salted_values, siblings),
        )
    }

    fn open_multi_batch<M: Matrix<P::Value>>(
        &self,
        indices: &[usize],
        prover_data: &Self::ProverData<M>,
    ) -> (Vec<Vec<Vec<P::Value>>>, Self::MultiProof) {
        // The inner tree opens salted rows: each row is `real_row ++ salt`.
        let (salted_values, pruned) = self.inner.open_multi_batch(indices, prover_data);
        let carriers = salt_carriers(&prover_data.leaves.iter().map(|m| m.height()).collect_vec());

        // Split every salted row back into its unsalted prefix; keep the carriers' salt suffix.
        let (opened_values, salts): (Vec<_>, Vec<_>) = salted_values
            .into_iter()
            .map(|rows_at_index| split_salted_rows(rows_at_index, &carriers, SALT_ELEMS))
            .unzip();

        (opened_values, (salts, pruned))
    }

    fn verify_multi_batch<Row: AsRef<[P::Value]> + PartialEq>(
        &self,
        commit: &Self::Commitment,
        dimensions: &[Dimensions],
        indices: &[usize],
        opened_values: &[Vec<Row>],
        proof: &Self::MultiProof,
    ) -> Result<(), Self::Error> {
        let (salts, pruned) = proof;
        // P1: one salt per height group, attached to the group's last matrix.
        let carriers = salt_carriers(&dimensions.iter().map(|d| d.height).collect_vec());

        // Re-attach salts query by query, mirroring the single-opening path.
        let mut salted_values = Vec::with_capacity(opened_values.len());
        let expected_salt_batches = opened_values.len();
        let got_salt_batches = salts.len();
        for (rows, salts_at_index) in zip_eq(
            opened_values,
            salts,
            MerkleTreeError::WrongBatchSize {
                expected: expected_salt_batches,
                got: got_salt_batches,
            },
        )? {
            // Pin each unsalted row to its matrix width before salting.
            // The inner tree only sees salted widths.
            // An over-long row could otherwise hide behind an under-long salt.
            check_widths(dimensions, rows)?;

            salted_values.push(attach_salts(rows, salts_at_index, &carriers)?);
        }

        // The inner tree commits to salt-widened rows, so widen the dimensions to match.
        let salted_dimensions = salted_dims(dimensions, &carriers, SALT_ELEMS);

        self.inner
            .verify_multi_batch(commit, &salted_dimensions, indices, &salted_values, pruned)
    }
}

#[cfg(test)]
mod tests {
    use alloc::string::ToString;
    use alloc::vec;

    use itertools::Itertools;
    use p3_baby_bear::{BabyBear, Poseidon2BabyBear};
    use p3_commit::Mmcs;
    use p3_field::{Field, PrimeCharacteristicRing};
    use p3_matrix::Matrix;
    use p3_matrix::dense::RowMajorMatrix;
    use p3_symmetric::{PaddingFreeSponge, TruncatedPermutation};
    use p3_util::assert_sync;
    use rand::SeedableRng;
    use rand::rngs::{SmallRng, StdRng};

    use super::MerkleTreeHidingMmcs;
    use crate::MerkleTreeError;

    type F = BabyBear;
    const SALT_ELEMS: usize = 4;

    type Perm = Poseidon2BabyBear<16>;
    type MyHash = PaddingFreeSponge<Perm, 16, 8, 8>;
    type MyCompress = TruncatedPermutation<Perm, 2, 8, 16>;
    type MyMmcs = MerkleTreeHidingMmcs<
        <F as Field>::Packing,
        <F as Field>::Packing,
        MyHash,
        MyCompress,
        StdRng,
        2,
        8,
        SALT_ELEMS,
    >;

    #[test]
    #[should_panic]
    fn mismatched_heights() {
        let mut rng = SmallRng::seed_from_u64(1);
        let perm = Perm::new_from_rng_128(&mut rng);
        let hash = MyHash::new(perm.clone());
        let compress = MyCompress::new(perm);
        let mmcs = MyMmcs::new(hash, compress, 0, StdRng::seed_from_u64(0));

        // attempt to commit to a mat with 8 rows and a mat with 7 rows. this should panic.
        let large_mat = RowMajorMatrix::new([1, 2, 3, 4, 5, 6, 7, 8].map(F::from_u8).to_vec(), 1);
        let small_mat = RowMajorMatrix::new([1, 2, 3, 4, 5, 6, 7].map(F::from_u8).to_vec(), 1);
        let _ = mmcs.commit(vec![large_mat, small_mat]);
    }

    /// Invariant: cloning forks the salt stream.
    ///
    /// The usual wiring hands a clone of the value MMCS to the extension MMCS, so a clone that
    /// copied the generator would salt two commitments with the same sequence and undo the
    /// hiding. Committing the same matrix through the original and through its clone must
    /// therefore land on different commitments.
    #[test]
    fn clone_forks_the_salt_stream() {
        let mut rng = SmallRng::seed_from_u64(1);
        let mat = RowMajorMatrix::<F>::rand(&mut rng, 16, 3);
        let perm = Perm::new_from_rng_128(&mut rng);
        let hash = MyHash::new(perm.clone());
        let compress = MyCompress::new(perm);

        let mmcs = MyMmcs::new(hash, compress, 0, StdRng::seed_from_u64(0));
        let forked = mmcs.clone();

        let (commit, _) = mmcs.commit(vec![mat.clone()]);
        let (forked_commit, _) = forked.commit(vec![mat]);

        assert_ne!(
            commit, forked_commit,
            "a clone must not reuse the original's salt stream",
        );
    }

    #[test]
    fn different_widths() -> Result<(), MerkleTreeError> {
        let mut rng = SmallRng::seed_from_u64(1);
        // 10 mats with 32 rows where the ith mat has i + 1 cols
        let mats = (0..10)
            .map(|i| RowMajorMatrix::<F>::rand(&mut rng, 32, i + 1))
            .collect_vec();
        let perm = Perm::new_from_rng_128(&mut rng);
        let hash = MyHash::new(perm.clone());
        let compress = MyCompress::new(perm);
        let mmcs = MyMmcs::new(hash, compress, 0, StdRng::seed_from_u64(0));

        let dims = mats.iter().map(|m| m.dimensions()).collect_vec();

        let (commit, prover_data) = mmcs.commit(mats);
        let batch_proof = mmcs.open_batch(17, &prover_data);
        mmcs.verify_batch(&commit, &dims, 17, (&batch_proof).into())
    }

    #[test]
    fn verify_rejects_wrong_row_width() {
        let mut rng = SmallRng::seed_from_u64(2);
        let perm = Perm::new_from_rng_128(&mut rng);
        let hash = MyHash::new(perm.clone());
        let compress = MyCompress::new(perm);

        // Commit to one matrix of width 4 through the hiding wrapper.
        let mat = RowMajorMatrix::<F>::rand(&mut rng, 8, 4);
        let dims = vec![mat.dimensions()];
        let mmcs = MyMmcs::new(hash, compress, 0, StdRng::seed_from_u64(0));
        let (commit, prover_data) = mmcs.commit(vec![mat]);

        // Mutation: append one extra element to the opened row.
        //
        //     opened row:  [a, b, c, d, EXTRA]   (5 values, width is 4)
        let mut opening = mmcs.open_batch(3, &prover_data);
        opening.opened_values[0].push(F::ONE);

        // The width is checked on the unsalted row, before salt columns are appended.
        //
        //     expected: 4 (matrix width)
        //     got:      5 (opened row length)
        let err = mmcs
            .verify_batch(&commit, &dims, 3, (&opening).into())
            .expect_err("row longer than the matrix width must be rejected");
        assert!(matches!(
            err,
            MerkleTreeError::WrongWidth {
                matrix: 0,
                expected: 4,
                got: 5,
            }
        ));
    }

    #[test]
    fn verify_reports_the_opening_and_salt_counts() {
        let mut rng = SmallRng::seed_from_u64(5);
        let perm = Perm::new_from_rng_128(&mut rng);
        let hash = MyHash::new(perm.clone());
        let compress = MyCompress::new(perm);
        let mat = RowMajorMatrix::<F>::rand(&mut rng, 8, 4);
        let dims = vec![mat.dimensions()];
        let mmcs = MyMmcs::new(hash, compress, 0, StdRng::seed_from_u64(0));
        let (commit, prover_data) = mmcs.commit(vec![mat]);
        let mut opening = mmcs.open_batch(3, &prover_data);
        opening.opening_proof.0.clear();

        let error = mmcs
            .verify_batch(&commit, &dims, 3, (&opening).into())
            .expect_err("an opening without its salt row must be rejected");
        assert_eq!(
            error.to_string(),
            "batch size mismatch: expected 1 entries, got 0"
        );
    }

    #[test]
    fn hiding_mmcs_is_sync() {
        assert_sync::<MyMmcs>();
    }

    #[test]
    fn multi_opening_round_trip() {
        let mut rng = SmallRng::seed_from_u64(3);
        // Three matrices of equal height but widths 2, 3, 4.
        let mats = (0..3)
            .map(|i| RowMajorMatrix::<F>::rand(&mut rng, 16, i + 2))
            .collect_vec();
        let dims = mats.iter().map(|m| m.dimensions()).collect_vec();
        let perm = Perm::new_from_rng_128(&mut rng);
        let hash = MyHash::new(perm.clone());
        let compress = MyCompress::new(perm);
        let mmcs = MyMmcs::new(hash, compress, 0, StdRng::seed_from_u64(0));
        let (commit, prover_data) = mmcs.commit(mats);

        // Open four leaves at once.
        // Indices must be ascending and distinct.
        let indices = vec![1usize, 4, 9, 15];
        let (opened, proof) = mmcs.open_multi_batch(&indices, &prover_data);

        // One opened row set per query, one row per committed matrix.
        assert_eq!(opened.len(), indices.len());
        assert!(opened.iter().all(|rows| rows.len() == dims.len()));

        // The salt suffix is stripped: each returned row matches its matrix width.
        for rows in &opened {
            for (row, dim) in rows.iter().zip(&dims) {
                assert_eq!(row.len(), dim.width);
            }
        }

        // The single shared multiproof authenticates every opened row.
        mmcs.verify_multi_batch(&commit, &dims, &indices, &opened, &proof)
            .expect("round-trip multi-opening must verify");
    }

    #[test]
    fn verify_multi_rejects_wrong_row_width() {
        let mut rng = SmallRng::seed_from_u64(4);
        // Commit to one matrix of width 4 through the hiding wrapper.
        let mat = RowMajorMatrix::<F>::rand(&mut rng, 8, 4);
        let dims = vec![mat.dimensions()];
        let perm = Perm::new_from_rng_128(&mut rng);
        let hash = MyHash::new(perm.clone());
        let compress = MyCompress::new(perm);
        let mmcs = MyMmcs::new(hash, compress, 0, StdRng::seed_from_u64(0));
        let (commit, prover_data) = mmcs.commit(vec![mat]);

        let indices = vec![2usize, 5];
        let (mut opened, proof) = mmcs.open_multi_batch(&indices, &prover_data);

        // Mutation: append one extra element to the first query's only row.
        //
        //     query 0 row:  [a, b, c, d, EXTRA]   (5 values, width is 4)
        opened[0][0].push(F::ONE);

        // The unsalted width is checked before salt columns are re-appended.
        // An over-long row cannot hide behind an under-long salt.
        //
        //     expected: 4 (matrix width)
        //     got:      5 (opened row length)
        let err = mmcs
            .verify_multi_batch(&commit, &dims, &indices, &opened, &proof)
            .expect_err("row longer than the matrix width must be rejected");
        assert!(matches!(
            err,
            MerkleTreeError::WrongWidth {
                matrix: 0,
                expected: 4,
                got: 5,
            }
        ));
    }

    #[test]
    fn verify_multi_reports_the_query_and_salt_counts() {
        let mut rng = SmallRng::seed_from_u64(6);
        let perm = Perm::new_from_rng_128(&mut rng);
        let hash = MyHash::new(perm.clone());
        let compress = MyCompress::new(perm);
        let mat = RowMajorMatrix::<F>::rand(&mut rng, 8, 4);
        let dims = vec![mat.dimensions()];
        let mmcs = MyMmcs::new(hash, compress, 0, StdRng::seed_from_u64(0));
        let (commit, prover_data) = mmcs.commit(vec![mat]);
        let indices = vec![2usize, 5];
        let (opened, mut proof) = mmcs.open_multi_batch(&indices, &prover_data);

        proof.0.pop();
        let error = mmcs
            .verify_multi_batch(&commit, &dims, &indices, &opened, &proof)
            .expect_err("each query must carry one salt batch");
        assert_eq!(
            error.to_string(),
            "batch size mismatch: expected 2 entries, got 1"
        );

        let (_, mut proof) = mmcs.open_multi_batch(&indices, &prover_data);
        proof.0[0].clear();
        let error = mmcs
            .verify_multi_batch(&commit, &dims, &indices, &opened, &proof)
            .expect_err("each opened matrix row must carry one salt row");
        assert_eq!(
            error.to_string(),
            "batch size mismatch: expected 1 entries, got 0"
        );
    }

    /// P1: same-height matrices share one salt; each height group carries exactly one.
    #[test]
    fn p1_one_salt_per_height_group() {
        let mut rng = SmallRng::seed_from_u64(7);
        // Heights 32, 32, 16, 32, 16, 8: groups {0, 1, 3} (carrier 3), {2, 4} (carrier 4), {5}.
        let heights = [32usize, 32, 16, 32, 16, 8];
        assert_eq!(
            super::salt_carriers(&heights),
            vec![false, false, false, true, true, true]
        );
        let mats = heights
            .iter()
            .enumerate()
            .map(|(i, &h)| RowMajorMatrix::<F>::rand(&mut rng, h, i + 1))
            .collect_vec();
        let dims = mats.iter().map(|m| m.dimensions()).collect_vec();
        let perm = Perm::new_from_rng_128(&mut rng);
        let mmcs = MyMmcs::new(
            MyHash::new(perm.clone()),
            MyCompress::new(perm),
            0,
            StdRng::seed_from_u64(0),
        );
        let (commit, prover_data) = mmcs.commit(mats);

        let opening = mmcs.open_batch(9, &prover_data);
        assert_eq!(opening.opening_proof.0.len(), 3, "one salt per height group");
        assert!(opening.opening_proof.0.iter().all(|s| s.len() == SALT_ELEMS));
        for (row, dim) in opening.opened_values.iter().zip(&dims) {
            assert_eq!(row.len(), dim.width);
        }
        mmcs.verify_batch(&commit, &dims, 9, (&opening).into())
            .expect("P1 opening must verify");

        let indices = vec![0usize, 9, 31];
        let (opened, proof) = mmcs.open_multi_batch(&indices, &prover_data);
        assert!(proof.0.iter().all(|q| q.len() == 3));
        mmcs.verify_multi_batch(&commit, &dims, &indices, &opened, &proof)
            .expect("P1 multi-opening must verify");
    }

    /// P1: every group's salt is bound into its leaf hash. Changing any one salt element of any
    /// group, dropping a salt, adding one, or shortening one is rejected.
    #[test]
    fn p1_every_group_salt_is_bound() {
        let mut rng = SmallRng::seed_from_u64(8);
        let heights = [16usize, 16, 16, 8, 4, 4];
        let mats = heights
            .iter()
            .map(|&h| RowMajorMatrix::<F>::rand(&mut rng, h, 3))
            .collect_vec();
        let dims = mats.iter().map(|m| m.dimensions()).collect_vec();
        let perm = Perm::new_from_rng_128(&mut rng);
        let mmcs = MyMmcs::new(
            MyHash::new(perm.clone()),
            MyCompress::new(perm),
            0,
            StdRng::seed_from_u64(1),
        );
        let (commit, prover_data) = mmcs.commit(mats);
        let indices = vec![1usize, 6, 13];
        let (opened, proof) = mmcs.open_multi_batch(&indices, &prover_data);
        mmcs.verify_multi_batch(&commit, &dims, &indices, &opened, &proof)
            .expect("untampered");
        for q in 0..indices.len() {
            assert_eq!(proof.0[q].len(), 3);
            for g in 0..3 {
                for e in 0..SALT_ELEMS {
                    let mut bad = proof.clone();
                    bad.0[q][g][e] += F::ONE;
                    assert!(
                        mmcs.verify_multi_batch(&commit, &dims, &indices, &opened, &bad)
                            .is_err(),
                        "tampered salt q{q} g{g} e{e} must be rejected"
                    );
                }
                let mut short = proof.clone();
                short.0[q][g].pop();
                assert!(mmcs.verify_multi_batch(&commit, &dims, &indices, &opened, &short).is_err());
            }
            let mut dropped = proof.clone();
            dropped.0[q].pop();
            assert!(mmcs.verify_multi_batch(&commit, &dims, &indices, &opened, &dropped).is_err());
            let mut extra = proof.clone();
            extra.0[q].push(vec![F::ZERO; SALT_ELEMS]);
            assert!(mmcs.verify_multi_batch(&commit, &dims, &indices, &opened, &extra).is_err());
        }
        let opening = mmcs.open_batch(5, &prover_data);
        for g in 0..3 {
            let mut bad = opening.clone();
            bad.opening_proof.0[g][0] += F::ONE;
            assert!(mmcs.verify_batch(&commit, &dims, 5, (&bad).into()).is_err());
        }
    }

    /// P1: each group's salt is fresh CSPRNG output: two commitments of the same matrices
    /// differ in every group's salt, and no salt is all zero.
    #[test]
    fn p1_salts_are_fresh_per_group() {
        let mut rng = SmallRng::seed_from_u64(9);
        let heights = [16usize, 16, 8];
        let mats = heights
            .iter()
            .map(|&h| RowMajorMatrix::<F>::rand(&mut rng, h, 2))
            .collect_vec();
        let perm = Perm::new_from_rng_128(&mut rng);
        let mmcs = MyMmcs::new(
            MyHash::new(perm.clone()),
            MyCompress::new(perm),
            0,
            StdRng::seed_from_u64(2),
        );
        let (c1, d1) = mmcs.commit(mats.clone());
        let (c2, d2) = mmcs.commit(mats);
        assert_ne!(c1, c2);
        let o1 = mmcs.open_batch(3, &d1);
        let o2 = mmcs.open_batch(3, &d2);
        for g in 0..2 {
            assert_ne!(o1.opening_proof.0[g], o2.opening_proof.0[g]);
            assert!(o1.opening_proof.0[g].iter().any(|x| *x != F::ZERO));
        }
    }
}
