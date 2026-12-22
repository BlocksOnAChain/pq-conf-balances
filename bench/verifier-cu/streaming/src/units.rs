//! Verification units.
//!
//! `p3_uni_stark::verify` (Plonky3 0.8.0) accepts a proof exactly when every check on its path
//! passes. Apart from the Fiat-Shamir transcript, those checks do not feed each other: the
//! transcript reads only commitments, claimed evaluations, grinding witnesses and the final
//! polynomial, never the result of a Merkle check, a fold or the constraint check. So the
//! verifier splits into units that each run some of the checks, with every check of the
//! reference run exactly once over the same values:
//!
//! ```text
//!   T     transcript: everything `verify_inner` does before and around the opening argument
//!         except the opening argument's own checks, plus the transcript part of
//!         `TwoAdicFriPcs::verify` and `verify_fri` (challenges, PoW, shape checks).
//!         Stores alpha, zeta, periodic values, the FRI batching challenge, betas, query
//!         indices, final polynomial and a summary of the opening claims.
//!   C     the constraint check at zeta (`recompose_quotient_from_chunks`, `verify_constraints`).
//!   M[b]  input batch b: the shape checks and the Merkle multi-opening check of `open_inputs`
//!         for batch b, and batch b's terms of every query's reduced openings.
//!   F[k]  queries of range k: `fold_query` and the final-polynomial check of `verify_fri`.
//!   P[r]  commit-phase round r: the shape checks and the Merkle multi-opening check of round r.
//!   H     keccak(proof bytes) equals the hash bound at Init.
//! ```
//!
//! Each function below cites the reference lines it reproduces. Checks the reference runs in a
//! different place (all of them only reject) are noted where they land. Field arithmetic is
//! exact, so sums accumulated in another order are identical.

use alloc::vec;
use alloc::vec::Vec;

use p3_air::BaseAir;
use p3_challenger::FieldChallenger;
use p3_commit::{
    BatchOpeningRef, CommitmentWithOpeningPoints, Mmcs, Pcs, PolynomialSpace, UnivariateStarkPcs,
};
use p3_field::{
    batch_multiplicative_inverse, dot_product, BasedVectorSpace, Field, PrimeCharacteristicRing,
    TwoAdicField,
};
use p3_fri::verifier::fold_query;
use p3_fri::{
    fold_schedule, CommitPhaseMultiStep, FriFoldingStrategy, FriShape, PcsShape,
    PcsVerifierTranscript, TwoAdicFriFolding, VerifierTranscript,
};
use p3_matrix::Dimensions;
use p3_merkle_tree::PrunedMerklePaths;
use p3_uni_stark::{
    prepare_opening_claims, process_preprocessed_trace, recompose_quotient_from_chunks,
    validate_degree_bits, verify_constraints, OpeningClaims, StarkGenericConfig, StarkShape,
    StarkVerifierTranscript,
};
use p3_util::{checked_log_size_sum, log2_strict_usize, reverse_bits_len};
use serde::{Deserialize, Serialize};

use crate::config::{Cfg, Challenge, Challenger, Com, Config, Domain, Pcs as PcsT, Val, ValMmcs};
use crate::sections::{CommitProof, Head, InputOpening, InputProof, Rows, Siblings, Tail};

pub type SC = Config;

/// What the units need from an AIR: exactly the bounds `p3_uni_stark::verify` puts on it.
pub trait VAir: BaseAir<Val> + for<'a> p3_air::Air<p3_uni_stark::VerifierConstraintFolder<'a, SC>> {}
impl<T: BaseAir<Val> + for<'a> p3_air::Air<p3_uni_stark::VerifierConstraintFolder<'a, SC>>> VAir for T {}

/// The AIR seen by `prepare_opening_claims` with its periodic columns hidden, so that p3 does not
/// interpolate them (for apply that needs more than the 256 KiB heap). T evaluates the same
/// columns at zeta itself (`periodic_at`); everything else is delegated unchanged.
struct NoPeriodic<'a, A>(&'a A);
impl<A: BaseAir<Val>> BaseAir<Val> for NoPeriodic<'_, A> {
    fn width(&self) -> usize {
        self.0.width()
    }
    fn preprocessed_trace(&self) -> Option<p3_matrix::dense::RowMajorMatrix<Val>> {
        self.0.preprocessed_trace()
    }
    fn preprocessed_width(&self) -> usize {
        self.0.preprocessed_width()
    }
    fn main_next_row_columns(&self) -> Vec<usize> {
        self.0.main_next_row_columns()
    }
    fn preprocessed_next_row_columns(&self) -> Vec<usize> {
        self.0.preprocessed_next_row_columns()
    }
    fn num_public_values(&self) -> usize {
        self.0.num_public_values()
    }
    fn max_constraint_degree(&self) -> Option<usize> {
        self.0.max_constraint_degree()
    }
}
impl<'b, A: VAir> p3_air::Air<p3_uni_stark::VerifierConstraintFolder<'b, SC>> for NoPeriodic<'_, A> {
    fn eval(&self, builder: &mut p3_uni_stark::VerifierConstraintFolder<'b, SC>) {
        self.0.eval(builder)
    }
}

/// The AIR's periodic columns at `zeta` over `domain`, equal to
/// `domain.evaluate_periodic_columns_at(PeriodicColumns::new(cols, n)?, zeta)` (verifier.rs
/// `prepare_opening_claims`). Columns as long as the trace (the machine's one-hot selectors) are
/// evaluated in closed form, sum_i c_i L_i(zeta) over their non-zero entries, with the Lagrange
/// basis of the coset x_i = s w^i:
///     L_i(x) = (x^n - s^n) x_i / (n s^n (x - x_i)).
/// The interpolant of n values on n points is unique, so this is the same field element p3's
/// barycentric `interpolate_coset` returns; it needs O(non-zeros) memory instead of O(n * cols).
/// Shorter columns go through p3's own batched evaluation. `zeta` is off the domain (checked by
/// `prepare_opening_claims` before this runs), so no x - x_i is zero.
pub fn periodic_at(domain: Domain, cols: &[Vec<Val>], zeta: Challenge) -> Result<Vec<Challenge>, Reject> {
    use p3_commit::PeriodicColumns;
    let n = domain.size();
    PeriodicColumns::new(cols, n).map_err(|_| Reject(code::OPENING_CLAIMS))?;
    let short: Vec<Vec<Val>> = cols.iter().filter(|c| c.len() != n).cloned().collect();
    let short_vals = domain.evaluate_periodic_columns_at(PeriodicColumns::new(&short, n).map_err(|_| Reject(code::OPENING_CLAIMS))?, zeta);
    let s = domain.shift();
    let sn = s.exp_u64(n as u64);
    let w = Val::two_adic_generator(log2_strict_usize(n));
    let factor = (zeta.exp_u64(n as u64) - Challenge::from(sn)) * Challenge::from((Val::from_usize(n) * sn).inverse());
    let mut out = Vec::with_capacity(cols.len());
    let mut si = 0;
    for c in cols {
        if c.len() != n {
            out.push(short_vals[si]);
            si += 1;
            continue;
        }
        let nz: Vec<(Val, Val)> = c.iter().enumerate().filter(|(_, v)| !v.is_zero()).map(|(i, v)| (*v, s * w.exp_u64(i as u64))).collect();
        let dens: Vec<Challenge> = nz.iter().map(|(_, x)| zeta - Challenge::from(*x)).collect();
        let inv = batch_multiplicative_inverse(&dens);
        let mut acc = Challenge::ZERO;
        for ((v, x), d) in nz.iter().zip(inv) {
            acc += d * (*v * *x);
        }
        out.push(acc * factor);
    }
    Ok(out)
}

/// A proof rejection: which check failed. Codes are stable within this prototype.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reject(pub u32);

pub mod code {
    pub const DECODE_HEAD: u32 = 1;
    pub const DECODE_INPUT: u32 = 2;
    pub const DECODE_CP: u32 = 3;
    pub const DECODE_TAIL: u32 = 4;
    pub const DEGREE_BITS: u32 = 10;
    pub const PREPROCESSED: u32 = 11;
    pub const QUOTIENT_DOMAIN: u32 = 12;
    pub const RANDOMIZATION: u32 = 13;
    pub const PUBLIC_VALUES_LEN: u32 = 14;
    pub const TRACE_NEXT: u32 = 15;
    pub const OPENED_SHAPE: u32 = 16;
    pub const OOD_POW_CANONICAL: u32 = 17;
    pub const STARK_TRANSCRIPT: u32 = 18;
    pub const OPENING_CLAIMS: u32 = 19;
    pub const HIDING_SHAPE: u32 = 20;
    pub const POW_CANONICAL: u32 = 21;
    pub const PCS_TRANSCRIPT: u32 = 22;
    pub const FRI_PARAMS: u32 = 23;
    pub const FRI_NO_MATRICES: u32 = 24;
    pub const FRI_MAX_HEIGHT: u32 = 25;
    pub const FRI_ROUND_COUNT: u32 = 26;
    pub const FRI_FINAL_POLY_LEN: u32 = 27;
    pub const FRI_TRANSCRIPT: u32 = 28;
    pub const INPUT_BATCH_COUNT: u32 = 29;
    pub const OOD_MISMATCH: u32 = 30;
    pub const INPUT_SHAPE: u32 = 40;
    pub const INPUT_MERKLE: u32 = 41;
    pub const OPENING_POINT_IS_QUERY_POINT: u32 = 42;
    pub const POINT_EVAL_COUNT: u32 = 43;
    pub const RO_AT_BLOWUP: u32 = 50;
    pub const FOLD: u32 = 51;
    pub const FINAL_POLY_MISMATCH: u32 = 52;
    pub const CP_SHAPE: u32 = 60;
    pub const CP_MERKLE: u32 = 61;
    pub const PROOF_HASH: u32 = 70;
}

fn rej<T>(c: u32) -> Result<T, Reject> {
    Err(Reject(c))
}

/// log2(number of quotient chunks) for the pqcb AIRs (transfer, apply, withdraw: the same), which `verify` derives by symbolic
/// evaluation of the AIR on every call. It depends only on the AIR and the trace height, so it
/// is pinned here like a verifying-key entry (the D-033 `verify_with_log_quotient_chunks`
/// variant). The test `logq_constant_matches_symbolic` checks this function equals the symbolic
/// derivation for every degree the PCS admits (log heights 1..=27): 2, except base height 1.
/// Stage 3b P3 (D-067): the AIRs' maximum constraint degree is 4, so this is
/// log2_ceil(4 + is_zk - 1) = 2, i.e. 1 << (2 + is_zk) = 8 quotient chunks (was 3 / 16 at degree 8).
pub const LOG_QUOTIENT_CHUNKS: usize = 2;
pub fn log_quotient_chunks(degree_bits: usize) -> usize {
    if degree_bits <= 1 {
        0
    } else {
        LOG_QUOTIENT_CHUNKS
    }
}

/// One opening point of one matrix, as the reduced openings need it.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PointInfo {
    pub z: Challenge,
    pub n_values: usize,
    /// Start of this point's alpha powers in its height's ladder (`open_inputs`).
    pub offset: usize,
    /// sum_j alpha^(offset+j) * p_j(z)  (`open_inputs` "point_reductions").
    pub sum_at_z: Challenge,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MatInfo {
    pub log_domain: usize,
    pub points: Vec<PointInfo>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct BatchInfo {
    pub commit: Com,
    pub mats: Vec<MatInfo>,
}

/// Everything T derives that later units need (stored in the session account).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TOut {
    pub alpha: Challenge,
    pub zeta: Challenge,
    pub periodic_values: Vec<Challenge>,
    pub degree_bits: usize,
    pub fri_alpha: Challenge,
    pub betas: Vec<Challenge>,
    pub indices: Vec<usize>,
    pub log_arities: Vec<usize>,
    pub log_global_max_height: usize,
    pub final_poly: Vec<Challenge>,
    pub batches: Vec<BatchInfo>,
    pub cp_commits: Vec<Com>,
    /// Distinct matrix log-heights (domain + blowup), descending: the keys of every query's
    /// reduced-openings map in `open_inputs`.
    pub heights_desc: Vec<usize>,
    /// Number of alpha powers `open_inputs` computes (largest ladder).
    pub alpha_pow_len: usize,
}

/// Hiding budget of `HidingFriPcs` (p3-fri 0.8.0 hiding_pcs.rs:145-150, private there).
fn hiding_budget(num_queries: usize, extension_degree: usize, num_points: usize) -> Option<usize> {
    extension_degree
        .checked_mul(num_points.max(1))?
        .checked_add(num_queries)?
        .checked_mul(2)
}

/// `check_canonical_pow_witnesses` (p3-fri 0.8.0 verifier.rs:382-412, pub(crate) there).
fn check_canonical_pow(cfg: &Cfg, head: &Head, tail: &Tail) -> Result<(), Reject> {
    let p = &cfg.fri;
    if p.batch_proof_of_work_bits == 0 && head.batch_pow_witness != Val::ZERO {
        return rej(code::POW_CANONICAL);
    }
    if p.commit_proof_of_work_bits == 0 && head.commit_pow_witnesses.iter().any(|w| *w != Val::ZERO) {
        return rej(code::POW_CANONICAL);
    }
    if p.query_proof_of_work_bits == 0 && tail.query_pow_witness != Val::ZERO {
        return rej(code::POW_CANONICAL);
    }
    Ok(())
}

struct FriPrefixOut {
    fri_alpha: Challenge,
    betas: Vec<Challenge>,
    indices: Vec<usize>,
    log_arities: Vec<usize>,
    log_global_max_height: usize,
}

/// `HidingFriPcs::verify_with_preprocessing` (hiding_pcs.rs:308-415), then
/// `TwoAdicFriPcs::verify` (two_adic_pcs.rs:832-892), then `verify_fri` up to and including
/// `transcript.finish()` (verifier.rs:477-710). The rest of `verify_fri` is M, F and P.
#[allow(clippy::too_many_arguments)]
fn pcs_prefix(
    cfg: &Cfg,
    rounds: &mut [CommitmentWithOpeningPoints<Challenge, Com, Domain>],
    head: &Head,
    tail: &Tail,
    challenger: &mut Challenger,
    preprocessed_commitment: Option<usize>,
    nr_table: usize,
) -> Result<FriPrefixOut, Reject> {
    let d = <Challenge as BasedVectorSpace<Val>>::DIMENSION;
    // --- HidingFriPcs::verify_with_preprocessing ---
    if let Some(index) = preprocessed_commitment {
        if index >= rounds.len() {
            return rej(code::HIDING_SHAPE);
        }
    }
    if cfg.num_random_codewords < d {
        return rej(code::HIDING_SHAPE);
    }
    let rand = &head.rand_opened;
    if rand.len() != rounds.len() {
        return rej(code::HIDING_SHAPE);
    }
    for (round_idx, (round, rand_round)) in rounds.iter_mut().zip(rand.iter()).enumerate() {
        if rand_round.len() != round.matrices.len() {
            return rej(code::HIDING_SHAPE);
        }
        for (mat, rand_mat) in round.matrices.iter_mut().zip(rand_round.iter()) {
            let mask_height = mat.domain.size() / 2;
            if !hiding_budget(cfg.fri.num_queries, d, mat.points.len()).is_some_and(|req| mask_height >= req) {
                return rej(code::HIDING_SHAPE);
            }
            if rand_mat.len() != mat.points.len() {
                return rej(code::HIDING_SHAPE);
            }
            let expected = if preprocessed_commitment == Some(round_idx) { 0 } else { cfg.num_random_codewords };
            for (point, rand_point) in mat.points.iter_mut().zip(rand_mat.iter()) {
                if rand_point.len() != expected {
                    return rej(code::HIDING_SHAPE);
                }
                point.values.extend(rand_point);
            }
        }
    }
    let rounds: &[CommitmentWithOpeningPoints<Challenge, Com, Domain>] = rounds;

    // --- TwoAdicFriPcs::verify ---
    check_canonical_pow(cfg, head, tail)?;
    let mut transcript =
        PcsVerifierTranscript::<Challenger, Val, Challenge>::new(challenger, PcsShape::from_claims(&cfg.fri, rounds));
    transcript.claimed_openings(rounds).map_err(|_| Reject(code::PCS_TRANSCRIPT))?;
    let fri_alpha = transcript.batch_phase(Some(head.batch_pow_witness)).map_err(|_| Reject(code::PCS_TRANSCRIPT))?;

    let result = transcript.delegate(|challenger| fri_prefix(cfg, rounds, head, tail, challenger, nr_table));
    transcript.finish();
    let (betas, indices, log_arities, log_global_max_height) = result?;
    Ok(FriPrefixOut { fri_alpha, betas, indices, log_arities, log_global_max_height })
}

/// `verify_fri` lines 477-710 (to `transcript.finish()`), with the proof's commit-phase
/// openings represented by the section table's round count `nr_table`. The per-round sibling
/// shape checks of lines 559-585 run in P[r] (they only reject).
#[allow(clippy::type_complexity)]
fn fri_prefix(
    cfg: &Cfg,
    claims: &[CommitmentWithOpeningPoints<Challenge, Com, Domain>],
    head: &Head,
    tail: &Tail,
    challenger: &mut Challenger,
    nr_table: usize,
) -> Result<(Vec<Challenge>, Vec<usize>, Vec<usize>, usize), Reject> {
    let params = &cfg.fri;
    let folding: TwoAdicFriFolding<Vec<InputOpening>, <ValMmcs as Mmcs<Val>>::Error> =
        TwoAdicFriFolding(core::marker::PhantomData);
    if params.num_queries == 0 || params.log_blowup == 0 || params.max_log_arity == 0 {
        return rej(code::FRI_PARAMS);
    }
    if claims.iter().all(|c| c.matrices.is_empty()) {
        return rej(code::FRI_NO_MATRICES);
    }
    let mut input_log_heights: Vec<usize> = claims
        .iter()
        .flat_map(|c| c.matrices.iter().map(|m| log2_strict_usize(m.domain.size()) + params.log_blowup))
        .collect();
    input_log_heights.sort_unstable_by(|a, b| b.cmp(a));
    input_log_heights.dedup();
    let log_global_max_height = input_log_heights[0];
    if log_global_max_height > Val::TWO_ADICITY {
        return rej(code::FRI_MAX_HEIGHT);
    }
    let log_arities =
        fold_schedule(&input_log_heights, params.log_blowup + params.log_final_poly_len, params.max_log_arity);
    let num_rounds = log_arities.len();
    // verifier.rs:553-558: proof.commit_phase_openings.len() != num_rounds.
    if nr_table != num_rounds {
        return rej(code::FRI_ROUND_COUNT);
    }
    check_canonical_pow(cfg, head, tail)?;
    if tail.final_poly.len() != params.final_poly_len() {
        return rej(code::FRI_FINAL_POLY_LEN);
    }
    let mut transcript = VerifierTranscript::<Challenger, Val, Challenge>::new(
        challenger,
        FriShape::with_schedule(
            params,
            log_arities.clone(),
            log_global_max_height + <_ as FriFoldingStrategy<Val, Challenge>>::extra_query_index_bits(&folding),
        ),
    );
    let betas = transcript
        .commit_rounds(&head.commit_phase_commits, &head.commit_pow_witnesses)
        .map_err(|_| Reject(code::FRI_TRANSCRIPT))?;
    let indices = transcript
        .query_phase(&tail.final_poly, Some(tail.query_pow_witness))
        .map_err(|_| Reject(code::FRI_TRANSCRIPT))?;
    transcript.finish();
    Ok((betas, indices, log_arities, log_global_max_height))
}

/// Unit T. Reproduces `verify_inner` (p3-uni-stark 0.8.0 verifier.rs:526-776, patched copy
/// with line numbers shifted by the visibility comments) up to the constraint check, with
/// `log_num_quotient_chunks` pinned (D-033), and the transcript part of the opening argument.
pub fn unit_t<A: VAir>(
    cfg: &Cfg,
    air: &A,
    head: &Head,
    tail: &Tail,
    public_values: &[Val],
    nb_table: usize,
    nr_table: usize,
) -> Result<TOut, Reject> {
    let config = &cfg.config;
    let commitments = &head.commitments;
    let opened_values = &head.opened_values;
    let degree_bits = tail.degree_bits;
    let ood_pow_witness = tail.ood_pow_witness;

    assert!(
        <A as BaseAir<Val>>::public_boundary_io(air)
            .is_empty(),
        "uni-stark does not support boundary-IO public values"
    );

    let pcs = config.pcs();
    let (base_degree_bits, degree) = validate_degree_bits(
        None,
        degree_bits,
        config.is_zk(),
        <PcsT as UnivariateStarkPcs<Challenge, Challenger>>::log_min_trace_height(pcs),
        <PcsT as UnivariateStarkPcs<Challenge, Challenger>>::log_max_trace_height(pcs),
    )
    .map_err(|_| Reject(code::DEGREE_BITS))?;
    let trace_domain = <PcsT as Pcs<Challenge, Challenger>>::natural_domain_for_degree(pcs, degree);
    let (preprocessed_width, preprocessed) =
        process_preprocessed_trace::<SC, A>(air, opened_values, None).map_err(|_| Reject(code::PREPROCESSED))?;

    let log_num_quotient_chunks = log_quotient_chunks(degree_bits);
    let (_, num_quotient_chunks) =
        checked_log_size_sum(log_num_quotient_chunks, config.is_zk()).ok_or(Reject(code::QUOTIENT_DOMAIN))?;
    let init_trace_domain =
        <PcsT as Pcs<Challenge, Challenger>>::natural_domain_for_degree(pcs, degree >> config.is_zk());
    let (_quotient_domain_log_size, quotient_domain_size) =
        checked_log_size_sum(degree_bits, log_num_quotient_chunks).ok_or(Reject(code::QUOTIENT_DOMAIN))?;
    let quotient_domain =
        trace_domain.try_create_disjoint_domain(quotient_domain_size).ok_or(Reject(code::QUOTIENT_DOMAIN))?;
    let quotient_chunks_domains = quotient_domain.split_domains(num_quotient_chunks);
    let randomized_quotient_chunks_domains: Vec<Domain> = quotient_chunks_domains
        .iter()
        .map(|domain| {
            <PcsT as Pcs<Challenge, Challenger>>::natural_domain_for_degree(pcs, domain.size() << config.is_zk())
        })
        .collect();
    let zk = <PcsT as UnivariateStarkPcs<Challenge, Challenger>>::ZK;
    // Stage 3c.2 P2 (D-076): R is committed in the trace's tree, so the proof carries R's opening
    // at zeta under ZK but never a separate randomization commitment (patched verifier.rs, same
    // check).
    if (opened_values.random.is_some() != zk) || commitments.random.is_some() {
        return rej(code::RANDOMIZATION);
    }
    let air_width = <A as BaseAir<Val>>::width(air);
    if public_values.len() != <A as BaseAir<Val>>::num_public_values(air) {
        return rej(code::PUBLIC_VALUES_LEN);
    }
    if !<A as BaseAir<Val>>::main_next_row_columns(air).is_empty() {
        if opened_values.trace_next.as_ref().is_none_or(|v| v.len() != air_width) {
            return rej(code::TRACE_NEXT);
        }
    } else if opened_values.trace_next.is_some() {
        return rej(code::TRACE_NEXT);
    }
    let dim = <Challenge as BasedVectorSpace<Val>>::DIMENSION;
    let valid_shape = opened_values.trace_local.len() == air_width
        && opened_values.quotient_chunks.len() == num_quotient_chunks
        && opened_values.quotient_chunks.iter().all(|qc| qc.len() == dim)
        && opened_values.random.as_ref().is_none_or(|r| r.len() == dim);
    if !valid_shape {
        return rej(code::OPENED_SHAPE);
    }
    if config.ood_proof_of_work_bits() == 0 && ood_pow_witness != Val::ZERO {
        return rej(code::OOD_POW_CANONICAL);
    }
    let preprocessed_commit = preprocessed.as_ref().map(|(commit, _)| commit.clone());
    let preprocessed_index = preprocessed.as_ref().map(|_| p3_uni_stark::StarkOpeningLayout::new(zk).preprocessed);

    let mut challenger = config.initialise_challenger();
    let mut transcript = StarkVerifierTranscript::<Challenger, Val, Challenge>::new(
        &mut challenger,
        StarkShape::new::<Val, A>(
            air,
            preprocessed_width,
            degree_bits,
            base_degree_bits,
            num_quotient_chunks,
            zk,
            config.ood_proof_of_work_bits(),
        ),
    );
    let alpha = transcript
        .constraint_phase::<Com>(commitments.trace.clone(), preprocessed_commit, public_values)
        .map_err(|_| Reject(code::STARK_TRANSCRIPT))?;
    let zeta = transcript
        .ood_phase::<Com>(commitments.quotient_chunks.clone(), commitments.random.clone(), ood_pow_witness)
        .map_err(|_| Reject(code::STARK_TRANSCRIPT))?;

    let hidden = NoPeriodic(air);
    let prepared = prepare_opening_claims::<SC, NoPeriodic<'_, A>>(
        &hidden,
        commitments,
        opened_values,
        preprocessed,
        trace_domain,
        init_trace_domain,
        &randomized_quotient_chunks_domains,
        zeta,
    );

    let checked: Result<_, Reject> = transcript.delegate(|challenger| {
        let OpeningClaims { periodic_values: hidden_periodic, mut claims } = prepared.map_err(|_| Reject(code::OPENING_CLAIMS))?;
        debug_assert!(hidden_periodic.is_empty());
        // D-038: the periodic values at zeta moved to unit Z (they read only zeta and
        // the AIR, never the challenger), so T fits 1.4M CU with the degree-5 field.
        let fri = pcs_prefix(cfg, &mut claims, head, tail, challenger, preprocessed_index, nr_table)?;
        Ok((Vec::new(), claims, fri))
    });
    transcript.finish();
    let (periodic_values, claims, fri) = checked?;

    // open_inputs (verifier.rs:1112-1117): input_openings.len() != claims.len().
    if nb_table != claims.len() {
        return rej(code::INPUT_BATCH_COUNT);
    }

    // open_inputs (verifier.rs:1268-1301): alpha powers and per-point reductions at z.
    let log_blowup = cfg.fri.log_blowup;
    let mut ladder_lens = alloc::collections::BTreeMap::<usize, usize>::new();
    for c in &claims {
        for m in &c.matrices {
            let lh = log2_strict_usize(m.domain.size()) + log_blowup;
            for p in &m.points {
                *ladder_lens.entry(lh).or_insert(0) += p.values.len();
            }
        }
    }
    let alpha_pow_len = ladder_lens.values().copied().max().unwrap_or(0);
    let alpha_powers: Vec<Challenge> = fri.fri_alpha.powers().collect_n(alpha_pow_len);
    let mut ladder_offsets = alloc::collections::BTreeMap::<usize, usize>::new();
    let mut heights: Vec<usize> = Vec::new();
    let mut batches = Vec::with_capacity(claims.len());
    for c in &claims {
        let mut mats = Vec::with_capacity(c.matrices.len());
        for m in &c.matrices {
            let log_domain = log2_strict_usize(m.domain.size());
            let lh = log_domain + log_blowup;
            heights.push(lh);
            let mut points = Vec::with_capacity(m.points.len());
            for p in &m.points {
                let off = ladder_offsets.entry(lh).or_insert(0);
                let start = *off;
                *off += p.values.len();
                let sum_at_z = dot_product(alpha_powers[start..*off].iter().copied(), p.values.iter().copied());
                points.push(PointInfo { z: p.point, n_values: p.values.len(), offset: start, sum_at_z });
            }
            mats.push(MatInfo { log_domain, points });
        }
        batches.push(BatchInfo { commit: c.commitment.clone(), mats });
    }
    heights.sort_unstable_by(|a, b| b.cmp(a));
    heights.dedup();

    Ok(TOut {
        alpha,
        zeta,
        periodic_values,
        degree_bits,
        fri_alpha: fri.fri_alpha,
        betas: fri.betas,
        indices: fri.indices,
        log_arities: fri.log_arities,
        log_global_max_height: fri.log_global_max_height,
        final_poly: tail.final_poly.clone(),
        batches,
        cp_commits: head.commit_phase_commits.clone(),
        heights_desc: heights,
        alpha_pow_len,
    })
}

/// Unit Z (D-038): the AIR's periodic columns at zeta, `periodic_at` over the initial
/// trace domain, exactly as T computed them before the split (same function, same inputs:
/// `t.zeta` and `t.degree_bits` that T wrote). Writes them into `t.periodic_values` for C.
pub fn unit_z<A: VAir>(cfg: &Cfg, air: &A, t: &mut TOut) -> Result<(), Reject> {
    let config = &cfg.config;
    let pcs = config.pcs();
    let degree = 1usize << t.degree_bits;
    let init_trace_domain =
        <PcsT as Pcs<Challenge, Challenger>>::natural_domain_for_degree(pcs, degree >> config.is_zk());
    t.periodic_values = periodic_at(init_trace_domain, &air.periodic_columns(), t.zeta)?;
    Ok(())
}

/// Unit C: the end of `verify_inner` (recompose the quotient at zeta, check the constraints).
pub fn unit_c<A: VAir>(cfg: &Cfg, air: &A, head: &Head, t: &TOut, public_values: &[Val]) -> Result<(), Reject> {
    let config = &cfg.config;
    let pcs = config.pcs();
    let opened_values = &head.opened_values;
    let degree = 1usize << t.degree_bits;
    let trace_domain = <PcsT as Pcs<Challenge, Challenger>>::natural_domain_for_degree(pcs, degree);
    let logq = log_quotient_chunks(t.degree_bits);
    let (_, num_quotient_chunks) = checked_log_size_sum(logq, config.is_zk())
        .ok_or(Reject(code::QUOTIENT_DOMAIN))?;
    let (_, quotient_domain_size) =
        checked_log_size_sum(t.degree_bits, logq).ok_or(Reject(code::QUOTIENT_DOMAIN))?;
    let quotient_domain =
        trace_domain.try_create_disjoint_domain(quotient_domain_size).ok_or(Reject(code::QUOTIENT_DOMAIN))?;
    let quotient_chunks_domains = quotient_domain.split_domains(num_quotient_chunks);
    let init_trace_domain =
        <PcsT as Pcs<Challenge, Challenger>>::natural_domain_for_degree(pcs, degree >> config.is_zk());
    let quotient = recompose_quotient_from_chunks::<SC>(&quotient_chunks_domains, &opened_values.quotient_chunks, t.zeta);
    let air_width = <A as BaseAir<Val>>::width(air);
    let zeros;
    let trace_next_slice = match &opened_values.trace_next {
        Some(v) => v.as_slice(),
        None => {
            zeros = Challenge::zero_vec(air_width);
            &zeros
        }
    };
    // The pqcb AIRs have no preprocessed trace (T enforced preprocessed_width == 0, no opening).
    verify_constraints::<SC, A, ()>(
        air,
        &opened_values.trace_local,
        trace_next_slice,
        opened_values.preprocessed_local(),
        None,
        &t.periodic_values,
        public_values,
        init_trace_domain,
        t.zeta,
        t.alpha,
        quotient,
    )
    .map_err(|_| Reject(code::OOD_MISMATCH))
}

/// Shapes and Merkle data of input batch `b`, shared by R[b] and M[b].
fn batch_geometry(cfg: &Cfg, t: &TOut, b: usize) -> Result<(Vec<Dimensions>, Vec<usize>), Reject> {
    let params = &cfg.fri;
    let batch = &t.batches[b];
    let indices = &t.indices;
    let batch_heights: Vec<usize> = batch.mats.iter().map(|m| (1usize << m.log_domain) << params.log_blowup).collect();
    let mut batch_dims = Vec::with_capacity(batch.mats.len());
    for (h, m) in batch_heights.iter().zip(&batch.mats) {
        let first = m.points.first().ok_or(Reject(code::INPUT_SHAPE))?;
        batch_dims.push(Dimensions { width: first.n_values, height: *h });
    }
    let reduced_indices: Vec<usize> = batch_heights
        .iter()
        .max()
        .map(|&h| {
            let bits_reduced = t.log_global_max_height - log2_strict_usize(h);
            indices.iter().map(|&i| i >> bits_reduced).collect()
        })
        .unwrap_or_else(|| vec![0; indices.len()]);
    Ok((batch_dims, reduced_indices))
}

/// Unit M[b]: the Merkle multi-opening check of input batch `b` in `open_inputs`
/// (verifier.rs:1119-1191). Runs after R[b], which has done the batch's shape checks.
pub fn unit_mb(cfg: &Cfg, t: &TOut, b: usize, rows: &Rows, proof: &InputProof) -> Result<(), Reject> {
    let (batch_dims, reduced_indices) = batch_geometry(cfg, t, b)?;
    cfg.val_mmcs
        .verify_multi_batch(&t.batches[b].commit, &batch_dims, &reduced_indices, rows, proof)
        .map_err(|_| Reject(code::INPUT_MERKLE))
}

/// Unit R[b]: `open_inputs` (verifier.rs:1093-1418) restricted to input batch `b`'s opened
/// rows: its shape checks (1119-1160), the denominators of its matrices (1193-1230), and its
/// terms of each query's reduced openings (1303-1383), added into `ro` (`ro[q * heights + h]`,
/// h indexing `t.heights_desc`). The batch's Merkle check is unit M[b].
pub fn unit_r(cfg: &Cfg, t: &TOut, b: usize, rows: &Rows, ro: &mut [Challenge]) -> Result<(), Reject> {
    let params = &cfg.fri;
    let batch = &t.batches[b];
    let indices = &t.indices;
    let nh = t.heights_desc.len();
    if rows.len() != indices.len() {
        return rej(code::INPUT_SHAPE);
    }
    for ov in rows {
        if ov.len() != batch.mats.len() {
            return rej(code::INPUT_SHAPE);
        }
    }
    // Same early rejection as the reference's dimension construction.
    batch_geometry(cfg, t, b)?;

    // Reduced-opening terms. The reference adds, for every (query, matrix, point),
    //     (sum_at_z - sum_at_x) * 1/(z - x)
    // where x depends only on (query, log_height). Terms with the same (log_height, z) share the
    // factor 1/(z - x), so they are summed first and multiplied once:
    //     sum_m (a_m - b_m) * c  =  (sum_m (a_m - b_m)) * c        (exact field arithmetic)
    // giving the same field element. The zero-denominator check covers the same values.
    let nq = indices.len();
    let alpha_powers: Vec<Challenge> = t.fri_alpha.powers().collect_n(t.alpha_pow_len);
    // groups[q] = [(h index, z, accumulated sum_at_z - sum_at_x)]
    let mut groups: Vec<Vec<(usize, Challenge, Challenge)>> = Vec::with_capacity(nq);
    for q in 0..nq {
        let mut g: Vec<(usize, Challenge, Challenge)> = Vec::new();
        for (mat_opening, m) in rows[q].iter().zip(&batch.mats) {
            let log_height = m.log_domain + params.log_blowup;
            let h = t.heights_desc.iter().position(|&x| x == log_height).expect("height listed by T");
            for p in &m.points {
                if mat_opening.len() != p.n_values {
                    return rej(code::POINT_EVAL_COUNT);
                }
                let sum_at_x: Challenge = dot_product(
                    alpha_powers[p.offset..p.offset + mat_opening.len()].iter().copied(),
                    mat_opening.iter().copied(),
                );
                let term = p.sum_at_z - sum_at_x;
                match g.iter_mut().find(|(gh, gz, _)| *gh == h && *gz == p.z) {
                    Some(e) => e.2 += term,
                    None => g.push((h, p.z, term)),
                }
            }
        }
        groups.push(g);
    }
    let mut denominators = Vec::new();
    for (q, g) in groups.iter().enumerate() {
        for (h, z, _) in g {
            let log_height = t.heights_desc[*h];
            let bits_reduced = t.log_global_max_height - log_height;
            let rev_reduced_index = reverse_bits_len(indices[q] >> bits_reduced, log_height);
            let x = Val::GENERATOR * Val::two_adic_generator(log_height).exp_u64(rev_reduced_index as u64);
            let denominator = *z - x;
            if denominator.is_zero() {
                return rej(code::OPENING_POINT_IS_QUERY_POINT);
            }
            denominators.push(denominator);
        }
    }
    let inv = batch_multiplicative_inverse(&denominators);
    let mut k = 0;
    for (q, g) in groups.iter().enumerate() {
        for (h, _, acc) in g {
            ro[q * nh + h] += *acc * inv[k];
            k += 1;
        }
    }
    Ok(())
}

/// Unit F for queries `qs`: the per-query tail of `open_inputs` (1376-1381), `fold_query` and
/// the final-polynomial check of `verify_fri` (712-753). `cp` holds every round's section.
/// Writes, for each round and query, the value folded into that round at the query's position
/// (`folded[r * nq + q]`), from which P[r] rebuilds the row `fold_query` would have pushed.
pub fn unit_f(
    cfg: &Cfg,
    t: &TOut,
    qs: core::ops::Range<usize>,
    cp: &[Siblings],
    ro: &[Challenge],
    folded: &mut [Challenge],
) -> Result<(), Reject> {
    let params = &cfg.fri;
    let folding: TwoAdicFriFolding<Vec<InputOpening>, <ValMmcs as Mmcs<Val>>::Error> =
        TwoAdicFriFolding(core::marker::PhantomData);
    let nq = t.indices.len();
    let nh = t.heights_desc.len();
    let log_final_height = params.log_blowup + params.log_final_poly_len;
    let extra = <_ as FriFoldingStrategy<Val, Challenge>>::extra_query_index_bits(&folding);
    for q in qs {
        let reduced: Vec<(usize, Challenge)> = (0..nh).map(|h| (t.heights_desc[h], ro[q * nh + h])).collect();
        if let Some((_, v)) = reduced.iter().find(|(lh, _)| *lh == params.log_blowup) {
            if !v.is_zero() {
                return rej(code::RO_AT_BLOWUP);
            }
        }
        // One-query views of each round: the query's siblings, and an empty proof that
        // fold_query never reads.
        let mut steps: Vec<CommitPhaseMultiStep<Challenge, crate::config::ChallengeMmcs>> = Vec::with_capacity(cp.len());
        for c in cp {
            let s = c.get(q).ok_or(Reject(code::CP_SHAPE))?;
            steps.push(CommitPhaseMultiStep {
                sibling_values: vec![s.clone()],
                opening_proof: (Vec::new(), PrunedMerklePaths { sibling_hashes: Vec::new() }),
            });
        }
        let mut domain_index = t.indices[q] >> extra;
        let mut gi: Vec<Vec<usize>> = vec![Vec::new(); cp.len()];
        let mut rows: Vec<Vec<Vec<Vec<Challenge>>>> = vec![Vec::new(); cp.len()];
        let folded_eval = fold_query::<_, Val, Challenge, crate::config::ChallengeMmcs>(
            &folding,
            0,
            &mut domain_index,
            &t.betas,
            &t.log_arities,
            &steps,
            reduced,
            t.log_global_max_height,
            log_final_height,
            &mut gi,
            &mut rows,
        )
        .map_err(|_| Reject(code::FOLD))?;
        let x = Val::two_adic_generator(t.log_global_max_height)
            .exp_u64(reverse_bits_len(domain_index, t.log_global_max_height) as u64);
        let eval: Challenge = horner(&t.final_poly, x);
        if eval != folded_eval {
            return rej(code::FINAL_POLY_MISMATCH);
        }
        // Record the value fold_query placed at index_in_group in each round's row.
        let mut di = t.indices[q] >> extra;
        for (r, &la) in t.log_arities.iter().enumerate() {
            let arity = 1usize << la;
            let in_group = di % arity;
            folded[r * nq + q] = rows[r][0][0][in_group];
            di >>= la;
        }
    }
    Ok(())
}

/// `proof.final_poly.iter().copied().horner(x)` (p3-field `Horner` over an extension
/// polynomial at a base-field point), written out with the same operation order.
fn horner(poly: &[Challenge], x: Val) -> Challenge {
    use p3_field::HornerIter;
    poly.iter().copied().horner(x)
}

/// Unit P[r]: `verify_fri`'s sibling shape checks for round r (559-585) and the round's
/// Merkle multi-opening check (755-785). Rows are rebuilt exactly as `fold_query` builds them.
pub fn unit_p(cfg: &Cfg, t: &TOut, r: usize, sib: &Siblings, proof: &CommitProof, folded: &[Challenge]) -> Result<(), Reject> {
    let params = &cfg.fri;
    let folding: TwoAdicFriFolding<Vec<InputOpening>, <ValMmcs as Mmcs<Val>>::Error> =
        TwoAdicFriFolding(core::marker::PhantomData);
    let extra = <_ as FriFoldingStrategy<Val, Challenge>>::extra_query_index_bits(&folding);
    let nq = t.indices.len();
    let log_arity = t.log_arities[r];
    let arity = 1usize << log_arity;
    if sib.len() != params.num_queries {
        return rej(code::CP_SHAPE);
    }
    for s in sib {
        if s.len() != arity - 1 {
            return rej(code::CP_SHAPE);
        }
    }
    let log_current_height = t.log_global_max_height - t.log_arities[..r].iter().sum::<usize>();
    let log_folded_height = log_current_height - log_arity;
    let mut group_indices = Vec::with_capacity(nq);
    let mut rows: Vec<Vec<Vec<Challenge>>> = Vec::with_capacity(nq);
    for q in 0..nq {
        let mut di = t.indices[q] >> extra;
        for &la in &t.log_arities[..r] {
            di >>= la;
        }
        let index_in_group = di % arity;
        let mut evals = Challenge::zero_vec(arity);
        evals[index_in_group] = folded[r * nq + q];
        let siblings = &sib[q];
        let mut sibling_idx = 0;
        for (j, e) in evals.iter_mut().enumerate() {
            if j != index_in_group {
                *e = siblings[sibling_idx];
                sibling_idx += 1;
            }
        }
        group_indices.push(di >> log_arity);
        rows.push(vec![evals]);
    }
    let dims = &[Dimensions { width: arity, height: 1 << log_folded_height }];
    params
        .mmcs
        .verify_multi_batch(&t.cp_commits[r], dims, &group_indices, &rows, proof)
        .map_err(|_| Reject(code::CP_MERKLE))
}

// Silence unused-import lints for items only some cfgs use.
#[allow(unused)]
fn _uses(_: BatchOpeningRef<'_, Val, ValMmcs>, _: &dyn Fn(&mut Challenger) -> Val) {}
#[allow(unused)]
fn _uses2<C: FieldChallenger<Val>>(_: C) {}
