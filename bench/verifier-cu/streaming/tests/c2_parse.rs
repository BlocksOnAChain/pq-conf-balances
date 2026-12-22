//! C2 parse differential (Stage 3b.3, D-069): every hand-written decoder (`wire`, used by the
//! units through `sections::parse_*` and `processor::load_tout`) must give exactly what the
//! generic postcard + serde decoder gives (`sections::reference`): the same rejection, or the
//! same value (compared by re-serializing both).
//!
//! Inputs, for real proofs of all three kinds (`params_for(kind)`, D-068) and the `TOut`
//! blobs T and Z write for them:
//! - the honest bytes (both must accept);
//! - every truncation (each prefix length 0..len);
//! - one mutation at every byte position (xor 0x80, 0xff, +1, a random single-bit flip, in turn);
//! - extensions (1 byte 0x00, 1 byte 0xff, 4 bytes);
//! - at every varint (lengths, `usize` fields): overlong re-encodings of the same value at every
//!   length up to 10 bytes, an 11-byte encoding, a 10th byte of 1 and of 2, value 0, value ± 1,
//!   2^32, u64::MAX;
//! - at every `Option` tag: 0, 1, 2, 0xff;
//! - at every field element: P - 1, P, P + 1, u32::MAX.
//!
//! The varint, tag and field-element positions come from tracing the reference serializer over
//! the decoded value (`Tracer`), which must cover the bytes exactly.
//!
//! Run: cargo test --release -p pqcb-stream-verifier --test c2_parse -- --nocapture

use std::collections::BTreeMap;

use pqcb_stream_verifier::config::Val;
use pqcb_stream_verifier::processor::cfg_for;
use pqcb_stream_verifier::sections::{self, reference, Layout};
use pqcb_stream_verifier::testkit::{proof_of, Rng};
use pqcb_stream_verifier::{units, wire};
use serde::ser::{self, Impossible, Serialize};

const P: u32 = 0x7800_0001;

fn ser<T: Serialize>(t: &T) -> Vec<u8> {
    postcard::to_allocvec(t).unwrap()
}

// ------------------------------------------------------------------------------------------
// Tracer: a serde Serializer that records where postcard puts each varint, Option tag and
// field element (MontyField31 serializes as a 4-tuple of u8 in binary formats).

#[derive(Default)]
struct Tracer {
    pos: usize,
    varints: Vec<usize>,
    tags: Vec<usize>,
    vals: Vec<usize>,
}

fn vlen(mut v: u64) -> usize {
    let mut n = 1;
    while v >= 0x80 {
        v >>= 7;
        n += 1;
    }
    n
}

#[derive(Debug)]
struct E;
impl std::fmt::Display for E {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("tracer")
    }
}
impl std::error::Error for E {}
impl ser::Error for E {
    fn custom<T: std::fmt::Display>(_: T) -> Self {
        E
    }
}

impl Tracer {
    fn varint(&mut self, v: u64) {
        self.varints.push(self.pos);
        self.pos += vlen(v);
    }
}

macro_rules! unsupported {
    ($($f:ident($($t:ty),*)),*) => {$(
        fn $f(self, $(_: $t),*) -> Result<(), E> { unimplemented!(stringify!($f)) }
    )*};
}

impl ser::Serializer for &mut Tracer {
    type Ok = ();
    type Error = E;
    type SerializeSeq = Self;
    type SerializeTuple = Self;
    type SerializeTupleStruct = Self;
    type SerializeTupleVariant = Impossible<(), E>;
    type SerializeMap = Impossible<(), E>;
    type SerializeStruct = Self;
    type SerializeStructVariant = Impossible<(), E>;

    // Binary format, like postcard: field elements take their fixed 4-byte form.
    fn is_human_readable(&self) -> bool {
        false
    }

    fn serialize_u8(self, _: u8) -> Result<(), E> {
        self.pos += 1;
        Ok(())
    }
    fn serialize_u16(self, v: u16) -> Result<(), E> {
        self.varint(v as u64);
        Ok(())
    }
    fn serialize_u32(self, v: u32) -> Result<(), E> {
        self.varint(v as u64);
        Ok(())
    }
    fn serialize_u64(self, v: u64) -> Result<(), E> {
        self.varint(v);
        Ok(())
    }
    unsupported!(serialize_bool(bool), serialize_i8(i8), serialize_i16(i16), serialize_i32(i32), serialize_i64(i64),
        serialize_f32(f32), serialize_f64(f64), serialize_char(char), serialize_str(&str), serialize_bytes(&[u8]),
        serialize_unit_variant(&'static str, u32, &'static str));
    fn serialize_none(self) -> Result<(), E> {
        self.tags.push(self.pos);
        self.pos += 1;
        Ok(())
    }
    fn serialize_some<T: ?Sized + Serialize>(self, v: &T) -> Result<(), E> {
        self.tags.push(self.pos);
        self.pos += 1;
        v.serialize(self)
    }
    fn serialize_unit(self) -> Result<(), E> {
        Ok(())
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<(), E> {
        Ok(())
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(self, _: &'static str, v: &T) -> Result<(), E> {
        v.serialize(self)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(self, _: &'static str, _: u32, _: &'static str, _: &T) -> Result<(), E> {
        unimplemented!()
    }
    fn serialize_seq(self, len: Option<usize>) -> Result<Self, E> {
        self.varint(len.expect("known length") as u64);
        Ok(self)
    }
    fn serialize_tuple(self, len: usize) -> Result<Self, E> {
        if len == 4 {
            self.vals.push(self.pos);
        }
        Ok(self)
    }
    fn serialize_tuple_struct(self, _: &'static str, _: usize) -> Result<Self, E> {
        Ok(self)
    }
    fn serialize_tuple_variant(self, _: &'static str, _: u32, _: &'static str, _: usize) -> Result<Impossible<(), E>, E> {
        unimplemented!()
    }
    fn serialize_map(self, _: Option<usize>) -> Result<Impossible<(), E>, E> {
        unimplemented!()
    }
    fn serialize_struct(self, _: &'static str, _: usize) -> Result<Self, E> {
        Ok(self)
    }
    fn serialize_struct_variant(self, _: &'static str, _: u32, _: &'static str, _: usize) -> Result<Impossible<(), E>, E> {
        unimplemented!()
    }
}

impl ser::SerializeSeq for &mut Tracer {
    type Ok = ();
    type Error = E;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<(), E> {
        v.serialize(&mut **self)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}
impl ser::SerializeTuple for &mut Tracer {
    type Ok = ();
    type Error = E;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<(), E> {
        v.serialize(&mut **self)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}
impl ser::SerializeTupleStruct for &mut Tracer {
    type Ok = ();
    type Error = E;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<(), E> {
        v.serialize(&mut **self)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}
impl ser::SerializeStruct for &mut Tracer {
    type Ok = ();
    type Error = E;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, _: &'static str, v: &T) -> Result<(), E> {
        v.serialize(&mut **self)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}

fn trace<T: Serialize>(v: &T, len: usize) -> Tracer {
    let mut t = Tracer::default();
    v.serialize(&mut t).unwrap();
    assert_eq!(t.pos, len, "tracer must cover the bytes exactly");
    assert_eq!(ser(v).len(), len);
    t
}

// ------------------------------------------------------------------------------------------
// Decoder pairs.

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Dec {
    Head { nb: usize },
    Rows,
    Iprf,
    Sib { r: usize, nr: usize },
    Cprf,
    TOut,
}

impl Dec {
    fn name(self) -> &'static str {
        match self {
            Dec::Head { .. } => "head",
            Dec::Rows => "rows",
            Dec::Iprf => "iprf",
            Dec::Sib { .. } => "sib",
            Dec::Cprf => "cprf",
            Dec::TOut => "tout",
        }
    }
    /// (hand, reference): None = rejected, Some(bytes) = the value, re-serialized.
    fn run(self, b: &[u8]) -> (Option<Vec<u8>>, Option<Vec<u8>>) {
        match self {
            Dec::Head { nb } => (sections::parse_head(b, nb).map(|v| ser(&v)), reference::head(b, nb).map(|v| ser(&v))),
            Dec::Rows => (sections::parse_rows(b).map(|v| ser(&v)), reference::rows(b).map(|v| ser(&v))),
            Dec::Iprf => (sections::parse_iprf(b).map(|v| ser(&v)), reference::iprf(b).map(|v| ser(&v))),
            Dec::Sib { r, nr } => (sections::parse_sib(b, r, nr).map(|v| ser(&v)), reference::sib(b, r, nr).map(|v| ser(&v))),
            Dec::Cprf => (sections::parse_cprf(b).map(|v| ser(&v)), reference::cprf(b).map(|v| ser(&v))),
            Dec::TOut => (wire::tout(b).map(|v| ser(&v)), reference::tout(b).map(|v| ser(&v))),
        }
    }
}

#[derive(Default, Clone, Copy)]
struct Count {
    cases: usize,
    acc: usize,
    rej: usize,
}

struct Stats(BTreeMap<&'static str, Count>);

impl Stats {
    fn check(&mut self, d: Dec, b: &[u8], what: &str) -> bool {
        let (h, r) = d.run(b);
        assert_eq!(h.is_some(), r.is_some(), "{} ({what}): accept/reject differ (hand {}, reference {})", d.name(), h.is_some(), r.is_some());
        assert_eq!(h, r, "{} ({what}): values differ", d.name());
        let c = self.0.entry(d.name()).or_default();
        c.cases += 1;
        if h.is_some() {
            c.acc += 1;
        } else {
            c.rej += 1;
        }
        h.is_some()
    }
}

fn enc_varint(mut v: u64) -> Vec<u8> {
    let mut o = Vec::new();
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            o.push(b);
            return o;
        }
        o.push(b | 0x80);
    }
}

/// The varint at `p`: (value, encoded length), postcard rules (input is a valid encoding).
fn read_varint(b: &[u8], p: usize) -> (u64, usize) {
    let mut v = 0u64;
    for i in 0..10 {
        let x = b[p + i];
        v |= ((x & 0x7f) as u64) << (7 * i);
        if x & 0x80 == 0 {
            return (v, i + 1);
        }
    }
    unreachable!()
}

/// `v` padded to exactly `n` bytes (overlong when n > minimal), or None if it does not fit.
fn padded(v: u64, n: usize) -> Option<Vec<u8>> {
    let mut e = enc_varint(v);
    if e.len() > n {
        return None;
    }
    while e.len() < n {
        let last = e.len() - 1;
        e[last] |= 0x80;
        e.push(0);
    }
    Some(e)
}

fn splice(b: &[u8], p: usize, old: usize, new: &[u8]) -> Vec<u8> {
    let mut m = b[..p].to_vec();
    m.extend_from_slice(new);
    m.extend_from_slice(&b[p + old..]);
    m
}

fn mutate_all(st: &mut Stats, d: Dec, b: &[u8], t: &Tracer, rng: &mut Rng) {
    assert!(st.check(d, b, "honest"), "{}: honest bytes must decode", d.name());
    // Every truncation.
    for cut in 0..b.len() {
        st.check(d, &b[..cut], "truncation");
    }
    // One mutation at every byte.
    for i in 0..b.len() {
        let mut m = b.to_vec();
        m[i] = match i % 4 {
            0 => m[i] ^ 0x80,
            1 => 0xff,
            2 => m[i].wrapping_add(1),
            _ => m[i] ^ (1u8 << (rng.next() % 8)),
        };
        if m[i] != b[i] {
            st.check(d, &m, "byte mutation");
        }
    }
    // Extensions.
    for ext in [&[0u8][..], &[0xff], &[1, 2, 3, 4]] {
        let mut m = b.to_vec();
        m.extend_from_slice(ext);
        st.check(d, &m, "extension");
    }
    // Varints.
    for &p in &t.varints {
        let (v, n) = read_varint(b, p);
        for len in n + 1..=10 {
            st.check(d, &splice(b, p, n, &padded(v, len).unwrap()), "overlong varint");
        }
        // 11 bytes: postcard reads at most 10.
        let mut e11 = padded(v, 10).unwrap();
        let l = e11.len() - 1;
        e11[l] |= 0x80;
        e11.push(0);
        st.check(d, &splice(b, p, n, &e11), "11-byte varint");
        // 10th byte 1 (2^63 + v, the largest accepted range) and 2 (rejected).
        for last in [1u8, 2] {
            let mut e = padded(v & ((1 << 63) - 1), 10).unwrap();
            e[9] = last;
            st.check(d, &splice(b, p, n, &e), "10th varint byte");
        }
        for nv in [0, v.wrapping_add(1), v.saturating_sub(1), 1 << 32, u64::MAX] {
            if nv != v {
                st.check(d, &splice(b, p, n, &enc_varint(nv)), "varint value");
            }
        }
    }
    // Option tags.
    for &p in &t.tags {
        for tv in [0u8, 1, 2, 0xff] {
            if tv != b[p] {
                let mut m = b.to_vec();
                m[p] = tv;
                st.check(d, &m, "option tag");
            }
        }
    }
    // Field elements.
    for &p in &t.vals {
        for x in [P - 1, P, P + 1, u32::MAX] {
            let mut m = b.to_vec();
            m[p..p + 4].copy_from_slice(&x.to_le_bytes());
            st.check(d, &m, "field element");
        }
    }
}

/// T's and Z's `TOut` blobs for `proof` (the bytes the program writes into the session).
fn touts(kind: u8, proof: &[u8], pubs: &[Val], l: Layout, t: &[u32]) -> Vec<Vec<u8>> {
    let sec = |i: usize| &proof[t[i] as usize..t[i + 1] as usize];
    let cfg = cfg_for(kind);
    let head = reference::head(sec(l.head()), l.nb).unwrap();
    let tail = sections::parse_tail(sec(l.tail())).unwrap();
    units_t_z(&cfg, kind, &head, &tail, pubs, l)
}

fn units_t_z(cfg: &pqcb_stream_verifier::config::Cfg, kind: u8, head: &sections::Head, tail: &sections::Tail, pubs: &[Val], l: Layout) -> Vec<Vec<u8>> {
    macro_rules! go {
        ($air:expr) => {{
            let mut t = units::unit_t(cfg, $air, head, tail, pubs, l.nb, l.nr).expect("honest T");
            let a = ser(&t);
            units::unit_z(cfg, $air, &mut t).expect("honest Z");
            vec![a, ser(&t)]
        }};
    }
    match kind {
        0 => go!(&pqcb_circuits::transfer::TransferAir::default()),
        1 => go!(&pqcb_circuits::apply::ApplyAir::default()),
        _ => go!(&pqcb_circuits::withdraw::WithdrawAir::default()),
    }
}

/// The preprocessed-opening shapes (`Deserialize for OpenedValues` checks), which single-byte
/// mutations of a proof without preprocessed columns cannot reach: splice flat encodings in
/// place of the two `None` tags (preprocessed_local, preprocessed_next).
fn preprocessed_shapes(st: &mut Stats, nb: usize, b: &[u8], t: &Tracer) {
    // Tags in order: commitments.random, trace_next, preprocessed_local, preprocessed_next, random.
    let p = t.tags[2];
    assert_eq!(t.tags[3], p + 1);
    assert_eq!(&b[p..p + 2], &[0, 0], "pqcb AIRs have no preprocessed columns");
    let ch = |k: u8| -> Vec<u8> { (0..5u32).flat_map(|j| (j * 7 + k as u32).to_le_bytes()).collect() };
    let cat = |parts: &[&[u8]]| -> Vec<u8> { parts.concat() };
    let shapes: Vec<(Vec<u8>, &str)> = vec![
        (vec![1, 0, 0], "empty local, no next (reject)"),
        (cat(&[&[0, 1, 1], &ch(1)]), "next without local (reject)"),
        (cat(&[&[1, 1], &ch(1), &[0]]), "local only (accept)"),
        (cat(&[&[1, 2], &ch(1), &ch(2), &[0]]), "local width 2 only (accept)"),
        (cat(&[&[1, 1], &ch(1), &[1, 1], &ch(3)]), "local and next, same width (accept)"),
        (cat(&[&[1, 1], &ch(1), &[1, 2], &ch(3), &ch(4)]), "next wider (reject)"),
        (cat(&[&[1, 2], &ch(1), &ch(2), &[1, 1], &ch(3)]), "next narrower (reject)"),
        (cat(&[&[1, 1], &ch(1), &[1, 0]]), "empty next (reject)"),
        (cat(&[&[1, 0, 1, 0]]), "both empty (reject)"),
        (cat(&[&[1, 1], &ch(1), &[2]]), "bad next tag (reject)"),
    ];
    for (s, what) in shapes {
        let m = splice(b, p, 2, &s);
        let ok = st.check(Dec::Head { nb }, &m, what);
        assert_eq!(ok, what.ends_with("(accept)"), "{what}");
    }
}

#[test]
fn monty_values_match_serde() {
    for m in [0u32, 1, 2, 12345, 0x3840_0000, P - 2, P - 1] {
        let v: Val = postcard::from_bytes(&m.to_le_bytes()).unwrap();
        assert_eq!(wire::from_monty_checked(m), Some(v), "m = {m}");
    }
    for m in [P, P + 1, u32::MAX] {
        assert!(postcard::from_bytes::<Val>(&m.to_le_bytes()).is_err());
        assert_eq!(wire::from_monty_checked(m), None);
    }
}

#[test]
fn hand_decoders_match_postcard() {
    let proofs_per_kind: usize = std::env::var("C2_PROOFS").ok().and_then(|v| v.parse().ok()).unwrap_or(2);
    let mut rng = Rng(0xc2c2_3b03);
    let mut st = Stats(BTreeMap::new());
    for kind in [0u8, 1, 2] {
        for _ in 0..proofs_per_kind {
            let (proof, pubs) = proof_of(kind, &mut rng);
            let (l, t) = sections::compute_offsets(&proof).unwrap();
            let sec = |i: usize| proof[t[i] as usize..t[i + 1] as usize].to_vec();
            // head (+ the input-openings length)
            let b = sec(l.head());
            let h = reference::head(&b, l.nb).unwrap();
            let tr = trace(&(&h, l.nb), b.len());
            mutate_all(&mut st, Dec::Head { nb: l.nb }, &b, &tr, &mut rng);
            preprocessed_shapes(&mut st, l.nb, &b, &tr);
            for bi in 0..l.nb {
                let b = sec(l.rows(bi));
                let tr = trace(&reference::rows(&b).unwrap(), b.len());
                mutate_all(&mut st, Dec::Rows, &b, &tr, &mut rng);
                let b = sec(l.iprf(bi));
                let tr = trace(&reference::iprf(&b).unwrap(), b.len());
                mutate_all(&mut st, Dec::Iprf, &b, &tr, &mut rng);
            }
            for r in 0..l.nr {
                let b = sec(l.sib(r));
                let v = reference::sib(&b, r, l.nr).unwrap();
                let tr = if r == 0 { trace(&(l.nr, &v), b.len()) } else { trace(&v, b.len()) };
                mutate_all(&mut st, Dec::Sib { r, nr: l.nr }, &b, &tr, &mut rng);
                let b = sec(l.cprf(r));
                let tr = trace(&reference::cprf(&b).unwrap(), b.len());
                mutate_all(&mut st, Dec::Cprf, &b, &tr, &mut rng);
            }
            for b in touts(kind, &proof, &pubs, l, &t) {
                let tr = trace(&reference::tout(&b).unwrap(), b.len());
                mutate_all(&mut st, Dec::TOut, &b, &tr, &mut rng);
            }
        }
    }
    let mut total = 0;
    for (name, c) in &st.0 {
        println!("c2 differential {name}: {} cases, {} accepted (values equal), {} rejected by both, 0 mismatches", c.cases, c.acc, c.rej);
        total += c.cases;
    }
    println!("c2 differential total: {total} cases, 0 mismatches ({proofs_per_kind} proofs per kind)");
}
