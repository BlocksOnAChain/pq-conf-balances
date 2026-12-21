//! X-Wing known-answer tests: the 3 vectors of draft-connolly-cfrg-xwing-kem-11 Appendix C.
//!
//! `xwing-draft11-vectors.json` was extracted from the draft text
//! <https://www.ietf.org/archive/id/draft-connolly-cfrg-xwing-kem-11.txt> (Appendix C, fields
//! seed, sk, pk, eseed, ct, ss); it equals `spec/test-vectors.json` in
//! github.com/dconnolly/draft-connolly-cfrg-xwing-kem and the crate's own `tests/test-vectors.json`.
//! This checks the `x-wing` crate as we use it (D-044).

use x_wing::{Decapsulate, Decapsulator, KeyExport};

fn hex(s: &str) -> Vec<u8> {
    assert!(s.len().is_multiple_of(2));
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn xwing_draft11_appendix_c() {
    let v: serde_json::Value = serde_json::from_str(include_str!("xwing-draft11-vectors.json")).unwrap();
    let v = v.as_array().unwrap();
    assert_eq!(v.len(), 3);
    for (i, t) in v.iter().enumerate() {
        let f = |k: &str| hex(t[k].as_str().unwrap());
        let sk: [u8; 32] = f("sk").try_into().unwrap();
        // GenerateKeyPair = GenerateKeyPairDerand(random(32)) and sk is that seed (draft-11 §5.2.1).
        assert_eq!(f("seed"), sk.to_vec(), "vector {i}: seed");
        let dk = x_wing::DecapsulationKey::from(sk);
        let pk = dk.encapsulation_key();
        assert_eq!(pk.to_bytes().to_vec(), f("pk"), "vector {i}: pk");
        // EncapsulateDerand(pk, eseed) (draft-11 §5.4.1; the crate's test-only entry point).
        let eseed: [u8; 64] = f("eseed").try_into().unwrap();
        let (ct, ss) = pk.encapsulate_deterministic(&eseed.into());
        assert_eq!(ct.to_vec(), f("ct"), "vector {i}: ct");
        assert_eq!(ss.to_vec(), f("ss"), "vector {i}: ss");
        assert_eq!(dk.decapsulate(&ct).to_vec(), f("ss"), "vector {i}: decapsulate");
        // The public key is parsed back through the checked constructor used by `wrap`.
        let pk2 = x_wing::EncapsulationKey::try_from(&f("pk")[..]).unwrap();
        assert_eq!(&pk2, pk, "vector {i}: pk parse");
    }
}
