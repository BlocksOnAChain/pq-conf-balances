//! D-039: the fmt-free `InteractionPattern::render_alternate_bytes` (patches/p3-challenger)
//! must produce exactly the bytes of `format!("{p:#}")`, which `pattern_hash` hashes upstream.

use p3_baby_bear::BabyBear;
use p3_challenger::fs::{Hierarchy, Interaction, InteractionPattern, Kind, Length};
use p3_field::extension::BinomialExtensionField;

#[test]
fn fast_render_matches_display() {
    type EF5 = BinomialExtensionField<BabyBear, 5>;
    for n in [0usize, 3, 9, 10, 11, 99, 100, 250] {
        let mut steps: Vec<Interaction> = Vec::new();
        steps.push(Interaction::opaque(Hierarchy::Begin, Kind::Protocol, "stark", Length::None));
        for i in 0..n {
            let len = match i % 4 {
                0 => Length::None,
                1 => Length::Scalar,
                2 => Length::Fixed(i * 1000 + 7),
                _ => Length::Bounded(i * 37),
            };
            let kind = [Kind::Public, Kind::Message, Kind::Hint, Kind::Challenge, Kind::Salt][i % 5];
            steps.push(match i % 4 {
                0 => Interaction::algebra::<BabyBear, BabyBear>(Hierarchy::Atomic, kind, "base", len),
                1 => Interaction::algebra::<BabyBear, EF5>(Hierarchy::Atomic, kind, "ext5 value", len),
                2 => Interaction::bytes(Hierarchy::Atomic, kind, "digest", len),
                _ => Interaction::opaque(Hierarchy::Atomic, kind, "commitment", len),
            });
        }
        steps.push(Interaction::opaque(Hierarchy::End, Kind::Protocol, "stark", Length::None));
        let p = InteractionPattern::new(steps).expect("valid pattern");
        let a = format!("{p:#}");
        assert_eq!(p.render_alternate_bytes(), a.as_bytes(), "n = {n}");
    }
}
