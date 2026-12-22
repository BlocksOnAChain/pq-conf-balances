//! Usage: pqcb-sv-refcheck <corpus>. For every case, `pqcb_circuits::verify_kind` (unpatched except P1, D-075:
//! crates.io p3; circuit picked by the number of public values: 60 transfer, 100 apply, 36
//! withdraw) must give the verdict recorded by the bench workspace (reference and streaming).
use pqcb_circuits::params::params_for;
use pqcb_circuits::{verify_kind, Kind, F};
use p3_field::PrimeCharacteristicRing;

fn main() {
    let path = std::env::args().nth(1).expect("corpus path");
    let d = std::fs::read(path).unwrap();
    let mut i = 0;
    let u32_at = |d: &[u8], i: &mut usize| {
        let v = u32::from_le_bytes(d[*i..*i + 4].try_into().unwrap());
        *i += 4;
        v
    };
    let (mut n, mut acc, mut bad) = (0, 0, 0);
    while i < d.len() {
        let len = u32_at(&d, &mut i) as usize;
        let proof = d[i..i + len].to_vec();
        i += len;
        let np = u32_at(&d, &mut i) as usize;
        let pubs: Vec<F> = (0..np).map(|_| F::from_u32(u32_at(&d, &mut i))).collect();
        let (r, s) = (d[i] == 1, d[i + 1] == 1);
        i += 2;
        let kind = match np { 60 => Kind::Transfer, 100 => Kind::Apply, _ => Kind::Withdraw };
        let v = verify_kind(kind, &params_for(kind), &proof, &pubs).is_ok();
        if v != r || v != s {
            bad += 1;
        }
        n += 1;
        acc += v as usize;
    }
    println!("refcheck (crates.io p3 without the SBF patches; P1 only): cases={n} accepted={acc} mismatches={bad}");
    assert_eq!(bad, 0);
}
