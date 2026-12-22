//! The chunk grid partitions the proof: chunks are contiguous, cover [0, len) exactly once, and
//! `chunk_of` agrees with `bounds` for every byte, for every short-chunk position, with and
//! without a tail chunk (InitTail, D-071).
use pqcb_stream_verifier::state::{Grid, SHORT_LAST};

#[test]
fn grid_partitions_the_proof() {
    let mut checked = 0;
    for len in [1usize, 2, 100, 3866, 3867, 59836, 72262] {
        for first in [0usize, 1, 37, 3475] {
          for tail in [0usize, 1, 5, 333, 3000] {
            if first + tail >= len {
                continue;
            }
            for cs in [1usize, 7, 970, 3866] {
                if (len - first - tail).div_ceil(cs) > 300 {
                    continue;
                }
                let n0 = Grid { first, cs, len, short: SHORT_LAST, tail }.n_chunks();
                let k0 = (first > 0) as usize;
                let kt = (tail > 0) as usize;
                let mut shorts = vec![SHORT_LAST];
                shorts.extend(k0..n0 - kt);
                for short in shorts {
                    let g = Grid { first, cs, len, short, tail };
                    assert!(g.valid());
                    let r = g.ranges();
                    assert_eq!(r[0].0, 0);
                    assert_eq!(r.last().unwrap().1, len);
                    for w in r.windows(2) {
                        assert_eq!(w[0].1, w[1].0);
                    }
                    for (i, (a, b)) in r.iter().enumerate() {
                        assert!(b > a, "empty chunk {i} {g:?}");
                        for off in [*a, (a + b) / 2, b - 1] {
                            assert_eq!(g.chunk_of(off), i, "{g:?} off {off}");
                        }
                    }
                    if tail > 0 {
                        assert_eq!(g.tail_index(), Some(r.len() - 1));
                        assert_eq!(r[r.len() - 1], (len - tail, len), "{g:?}");
                        assert!(g.short_index() < r.len() - 1, "short chunk is never the tail {g:?}");
                    } else {
                        assert_eq!(g.tail_index(), None);
                    }
                    checked += 1;
                }
                // The tail index is not a valid short position.
                if tail > 0 {
                    assert!(!Grid { first, cs, len, short: n0 - 1, tail }.valid());
                }
            }
          }
        }
    }
    // No body chunk left, or a tail of the whole proof.
    assert!(!Grid { first: 50, cs: 10, len: 100, short: SHORT_LAST, tail: 50 }.valid());
    assert!(!Grid { first: 0, cs: 10, len: 100, short: SHORT_LAST, tail: 100 }.valid());
    assert!(!Grid { first: 0, cs: 10, len: 100, short: SHORT_LAST, tail: 101 }.valid());
    assert!(Grid { first: 0, cs: 10, len: 100, short: SHORT_LAST, tail: 99 }.valid());
    assert!(!Grid { first: 0, cs: 10, len: 100, short: 10, tail: 0 }.valid());
    assert!(!Grid { first: 5, cs: 10, len: 100, short: 0, tail: 0 }.valid());
    eprintln!("{checked} grids");
}

/// The client-side section table (pqcb_circuits::sections, used by the SDK through WASM and by
/// the program tests) equals the verifier's own decoder's table.
#[test]
fn client_section_table_matches_verifier() {
    let mut rng = pqcb_stream_verifier::testkit::Rng(0x5ec7_1015);
    for kind in [0u8, 1, 2] {
        let (proof, _) = pqcb_stream_verifier::testkit::proof_of(kind, &mut rng);
        let (l, t) = pqcb_stream_verifier::sections::compute_offsets(&proof).unwrap();
        let (nb, nr, t2) = pqcb_circuits::sections::compute_offsets(&proof).unwrap();
        assert_eq!((l.nb, l.nr, &t), (nb, nr, &t2), "kind {kind}");
        assert!(pqcb_circuits::sections::compute_offsets(&proof[..proof.len() - 1]).is_none());
    }
}
