//! withdraw_log_quotient_chunks equals what `p3_uni_stark::verify` derives by symbolic
//! evaluation (verifier.rs `get_log_num_quotient_chunks_for_domain`), for every degree the
//! PCS admits, so pinning it cannot change which proofs are accepted.

use p3_air::BaseAir;
use p3_commit::{Pcs, UnivariateStarkPcs};
use p3_uni_stark::StarkGenericConfig;
use pqcb_stream_verifier::config::{Challenge, Challenger, Pcs as PcsT};
use pqcb_stream_verifier::processor::cfg;
use pqcb_stream_verifier::units::withdraw_log_quotient_chunks;

#[test]
fn logq_constant_matches_symbolic() {
    let c = cfg();
    let pcs = c.config.pcs();
    let air = pqcb_circuits::withdraw::WithdrawAir::default();
    let lo = <PcsT as UnivariateStarkPcs<Challenge, Challenger>>::log_min_trace_height(pcs);
    let hi = <PcsT as UnivariateStarkPcs<Challenge, Challenger>>::log_max_trace_height(pcs);
    let mut checked = 0;
    let mut table = Vec::new();
    for degree_bits in lo..=hi {
        // validate_degree_bits admits degree_bits in [lo, hi]; base = degree_bits - is_zk.
        let Ok((base_bits, _)) = p3_uni_stark::validate_degree_bits(None, degree_bits, c.config.is_zk(), lo, hi) else { continue };
        let dom = <PcsT as Pcs<Challenge, Challenger>>::natural_domain_for_degree(pcs, 1usize << base_bits);
        let layout = p3_air::symbolic::AirLayout {
            preprocessed_width: 0,
            main_width: air.width(),
            num_public_values: air.num_public_values(),
            num_periodic_columns: air.num_periodic_columns(),
            ..Default::default()
        };
        let got = p3_uni_stark::get_log_num_quotient_chunks_for_domain::<pqcb_circuits::F, _>(&air, layout, dom, c.config.is_zk());
        assert_eq!(got, withdraw_log_quotient_chunks(degree_bits), "degree_bits {degree_bits}");
        table.push((degree_bits, got));
        checked += 1;
    }
    eprintln!("table {table:?}");
    eprintln!("log trace heights {lo}..={hi}: {checked} admitted degrees, all equal");
    assert!(checked > 0);
}
