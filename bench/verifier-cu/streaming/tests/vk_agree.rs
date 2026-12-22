//! The on-chain verifier builds each kind's configuration from that kind's own parameters
//! (D-068): its FRI parameters, random codewords and challenge degree match the inputs of the
//! kind's vk label (`pqcb_circuits::params::vk_label`), so the vk hash a mint stores names exactly
//! the proof format this verifier accepts.
use p3_field::BasedVectorSpace;
use pqcb_circuits::params::{params_for, vk_label_of, AIR_REVISION, PLONKY3_LAYOUT};
use pqcb_stream_verifier::config::{Challenge, Val};
use pqcb_stream_verifier::processor::{cfg_for, circuit_kind, nq_of};
use pqcb_stream_verifier::state::{KIND_APPLY, KIND_TRANSFER, KIND_WITHDRAW};

#[test]
fn verifier_config_matches_vk_label_inputs() {
    for kind in [KIND_TRANSFER, KIND_APPLY, KIND_WITHDRAW] {
        let k = circuit_kind(kind).unwrap();
        let p = params_for(k);
        let c = cfg_for(kind);
        assert_eq!(c.fri.log_blowup, p.log_blowup);
        assert_eq!(c.fri.log_final_poly_len, p.log_final_poly_len);
        assert_eq!(c.fri.max_log_arity, p.max_log_arity);
        assert_eq!(c.fri.num_queries, p.num_queries());
        assert_eq!(nq_of(kind), p.num_queries());
        assert_eq!(c.fri.batch_proof_of_work_bits, p.batch_pow_bits);
        assert_eq!(c.fri.commit_proof_of_work_bits, p.commit_pow_bits);
        assert_eq!(c.fri.query_proof_of_work_bits, p.grinding_bits);
        let ext = <Challenge as BasedVectorSpace<Val>>::DIMENSION;
        // The verifier's MMCS salt is `pqcb_circuits::config::SALT_ELEMS` (config.rs ValMmcs).
        // The verifier's MMCS is the P1 one (layout 1, D-075): the patched p3-merkle-tree marker.
        const { assert!(p3_merkle_tree::PQCB_SALT_PER_LEAF) };
        let label = vk_label_of(&p, pqcb_circuits::config::SALT_ELEMS, c.num_random_codewords, ext, AIR_REVISION, PLONKY3_LAYOUT);
        assert_eq!(label, pqcb_circuits::params::vk_label(k), "kind {kind}");
    }
    // Withdraw uses final polynomial log 6, transfer and apply log 5 (Q3, withdraw only).
    assert_eq!(cfg_for(KIND_WITHDRAW).fri.log_final_poly_len, 6);
    assert_eq!(cfg_for(KIND_TRANSFER).fri.log_final_poly_len, 5);
    assert_eq!(cfg_for(KIND_APPLY).fri.log_final_poly_len, 5);
}
