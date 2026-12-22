use p3_air::BaseAir;
use p3_commit::{Pcs, UnivariateStarkPcs};
use p3_uni_stark::StarkGenericConfig;
use pqcb_stream_verifier::config::{Challenge, Challenger, Pcs as PcsT};
fn run<A: BaseAir<pqcb_circuits::F> + p3_air::Air<p3_air::symbolic::SymbolicAirBuilder<pqcb_circuits::F>>>(name: &str, air: &A, kind: pqcb_circuits::Kind) {
    let c = pqcb_stream_verifier::config::make(&pqcb_circuits::params::params_for(kind), &pqcb_circuits::config::domain(kind));
    let pcs = c.config.pcs();
    let lo = <PcsT as UnivariateStarkPcs<Challenge, Challenger>>::log_min_trace_height(pcs);
    let hi = <PcsT as UnivariateStarkPcs<Challenge, Challenger>>::log_max_trace_height(pcs);
    let mut t = vec![];
    for d in lo..=hi {
        let Ok((b, _)) = p3_uni_stark::validate_degree_bits(None, d, c.config.is_zk(), lo, hi) else { continue };
        let dom = <PcsT as Pcs<Challenge, Challenger>>::natural_domain_for_degree(pcs, 1usize << b);
        let layout = p3_air::symbolic::AirLayout { preprocessed_width: 0, main_width: air.width(), num_public_values: air.num_public_values(), num_periodic_columns: air.num_periodic_columns(), ..Default::default() };
        t.push((d, p3_uni_stark::get_log_num_quotient_chunks_for_domain::<pqcb_circuits::F, _>(air, layout, dom, c.config.is_zk())));
    }
    println!("{name} {t:?}");
}
fn main() {
    run("transfer", &pqcb_circuits::transfer::TransferAir::default(), pqcb_circuits::Kind::Transfer);
    run("apply", &pqcb_circuits::apply::ApplyAir::default(), pqcb_circuits::Kind::Apply);
    run("withdraw", &pqcb_circuits::withdraw::WithdrawAir::default(), pqcb_circuits::Kind::Withdraw);
}
