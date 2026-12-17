use p3_air::BaseAir;
fn main() {
    for k in pqcb_circuits::Kind::all() {
        let a = pqcb_circuits::AnyAir::new(k);
        let m = a.machine();
        let per = m.periodic();
        let cells: usize = per.iter().map(|c| c.len()).sum();
        let long = per.iter().filter(|c| c.len() == m.rows()).count();
        let w = match &a { pqcb_circuits::AnyAir::Transfer(x) => x.width(), pqcb_circuits::AnyAir::Apply(x) => x.width(), pqcb_circuits::AnyAir::Withdraw(x) => x.width() };
        println!("{:9} rows {:5} blocks {:3} width {:3} pubs {:3} periodic cols {:3} (full-length {:3}) cells {:7} = {} B", k.name(), m.rows(), m.blocks.len(), w, m.num_public, per.len(), long, cells, cells * 4);
    }
}
