//! Positive, property and negative tests for the three circuits (SPEC section 5).
//! Run with `cargo test -p pqcb-circuits --release` (debug builds also work, slower).

use p3_field::PrimeCharacteristicRing;
use pqcb_circuits::apply::{self, ApplyWitness, Note};
use pqcb_circuits::common::*;
use pqcb_circuits::params::{MerkleHash, ProofParams};
use pqcb_circuits::transfer::{self, TransferWitness};
use pqcb_circuits::withdraw::{self, WithdrawWitness};
use pqcb_circuits::{prove_and_verify, prove_kind, verify_kind, Kind, F};

/// Small, fast parameters for tests (NOT secure; benches use the real ones).
const TP: ProofParams = ProofParams {
    log_blowup: 4,
    grinding_bits: 0,
    max_log_arity: 1,
    log_final_poly_len: 0,
    cap_height: 0,
    hash: MerkleHash::Keccak256,
    target_bits: 40,
    batch_pow_bits: 0,
    commit_pow_bits: 0,
    ood_pow_bits: 0,
};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn rand(&mut self) -> Rand {
        core::array::from_fn(|_| F::from_u32((self.next() % 2013265921) as u32))
    }
}

fn ctx(tag: u32) -> Digest {
    core::array::from_fn(|i| F::from_u32(tag * 100 + i as u32))
}

fn tw(rng: &mut Rng, b: u64, v: u64) -> TransferWitness {
    TransferWitness { sk: rng.rand(), b, r: rng.rand(), v, r_new: rng.rand(), r_o: rng.rand(), k_a: rng.rand() }
}

// ---------- happy paths ----------

#[test]
fn transfer_happy_path() {
    let mut rng = Rng(1);
    let m = transfer::machine();
    let w = tw(&mut rng, 1_000_000, 250_000);
    let (t, p) = transfer::honest_trace(&m, &w, ctx(1));
    assert!(prove_and_verify(Kind::Transfer, &TP, t, &p, &p));
    // Auditor can decrypt the amount from public values.
    let pubv = w.public(ctx(1));
    let (v, ro) = auditor_decrypt(&w.k_a, &pubv.c_old, &pubv.ct_aud).unwrap();
    assert_eq!(v, 250_000);
    assert_eq!(commit_note(v, &ro), pubv.cm);
}

#[test]
fn transfer_full_balance_and_zero() {
    let mut rng = Rng(2);
    let m = transfer::machine();
    for (b, v) in [(u64::MAX, u64::MAX), (5, 0), (0, 0), (1 << 48, 1)] {
        let w = tw(&mut rng, b, v);
        let (t, p) = transfer::honest_trace(&m, &w, ctx(1));
        assert!(prove_and_verify(Kind::Transfer, &TP, t, &p, &p), "b={b} v={v}");
    }
}

#[test]
fn transfer_sha256_config() {
    let mut rng = Rng(3);
    let m = transfer::machine();
    let w = tw(&mut rng, 77, 7);
    let (t, p) = transfer::honest_trace(&m, &w, ctx(1));
    let sp = ProofParams { hash: MerkleHash::Sha256, ..TP };
    assert!(prove_and_verify(Kind::Transfer, &sp, t, &p, &p));
}

#[test]
fn withdraw_happy_path() {
    let mut rng = Rng(4);
    let m = withdraw::machine();
    let w = WithdrawWitness { sk: rng.rand(), b: 900, r: rng.rand(), v: 100, r_new: rng.rand() };
    let (t, p) = withdraw::honest_trace(&m, &w, ctx(2));
    assert!(prove_and_verify(Kind::Withdraw, &TP, t, &p, &p));
}

fn apply_w(rng: &mut Rng, b: u64, vals: &[Option<u64>], deposit: u64) -> ApplyWitness {
    let notes = vals
        .iter()
        .map(|v| {
            let r = rng.rand();
            match v {
                Some(v) => (commit_note(*v, &r), Some(Note { v: *v, r })),
                None => (commit_note(rng.next() % 1000, &r), None), // a note we can't open
            }
        })
        .collect();
    ApplyWitness { sk: rng.rand(), b, r: rng.rand(), r_new: rng.rand(), notes, deposit }
}

#[test]
fn apply_happy_path_with_skip_and_deposit() {
    let mut rng = Rng(5);
    let m = apply::machine();
    let w = apply_w(&mut rng, 10, &[Some(5), None, Some(70_000), Some(u32::MAX as u64)], 1234);
    assert_eq!(w.new_balance(), 10 + 5 + 70_000 + u32::MAX as u64 + 1234);
    let (t, p) = apply::honest_trace(&m, &w, ctx(3));
    assert!(prove_and_verify(Kind::Apply, &TP, t, &p, &p));
}

#[test]
fn apply_full_eight_slots_and_empty() {
    let mut rng = Rng(6);
    let m = apply::machine();
    let vals: Vec<Option<u64>> = (0..8).map(|i| Some(u16::MAX as u64 * (i + 1))).collect();
    let w = apply_w(&mut rng, u64::MAX - 3_000_000, &vals, 0);
    let (t, p) = apply::honest_trace(&m, &w, ctx(3));
    assert!(prove_and_verify(Kind::Apply, &TP, t, &p, &p));
    let w0 = apply_w(&mut rng, 42, &[], 0);
    let (t, p) = apply::honest_trace(&m, &w0, ctx(3));
    assert!(prove_and_verify(Kind::Apply, &TP, t, &p, &p));
}

// ---------- property test over random amounts ----------

#[test]
fn property_random_amounts() {
    let mut rng = Rng(0xdead_beef);
    let mt = transfer::machine();
    let mw = withdraw::machine();
    for _ in 0..4 {
        let b = rng.next() >> (rng.next() % 64);
        let v = if b == 0 { 0 } else { rng.next() % (b + 1) };
        let w = tw(&mut rng, b, v);
        let (t, p) = transfer::honest_trace(&mt, &w, ctx(9));
        assert!(prove_and_verify(Kind::Transfer, &TP, t, &p, &p), "transfer b={b} v={v}");
        let ww = WithdrawWitness { sk: rng.rand(), b, r: rng.rand(), v, r_new: rng.rand() };
        let (t, p) = withdraw::honest_trace(&mw, &ww, ctx(9));
        assert!(prove_and_verify(Kind::Withdraw, &TP, t, &p, &p), "withdraw b={b} v={v}");
    }
}

// ---------- negative tests ----------

#[test]
fn neg_transfer_amount_above_balance() {
    let mut rng = Rng(10);
    let m = transfer::machine();
    let w = tw(&mut rng, 100, 101);
    let (t, p) = transfer::build_trace(&m, &w.registers(), ctx(1));
    assert!(!prove_and_verify(Kind::Transfer, &TP, t, &p, &p));
}

#[test]
fn neg_withdraw_amount_above_balance() {
    let mut rng = Rng(11);
    let m = withdraw::machine();
    let w = WithdrawWitness { sk: rng.rand(), b: 100, r: rng.rand(), v: 101, r_new: rng.rand() };
    let (t, p) = withdraw::build_trace(&m, &w.registers(), limbs(101), ctx(1));
    assert!(!prove_and_verify(Kind::Withdraw, &TP, t, &p, &p));
}

#[test]
fn neg_transfer_field_wraparound() {
    // v limb 0 = p - 1 (i.e. -1 in the field): b' = b + 1 with no borrow. Only the range check
    // on v can catch it.
    let mut rng = Rng(12);
    let m = transfer::machine();
    let w = tw(&mut rng, 100, 0);
    let mut regs = w.registers();
    regs[transfer::R_V] = F::NEG_ONE;
    regs[transfer::R_BP] = F::from_u32(101);
    let (t, p) = transfer::build_trace(&m, &regs, ctx(1));
    assert!(!prove_and_verify(Kind::Transfer, &TP, t, &p, &p));
}

#[test]
fn neg_withdraw_field_wraparound_in_new_balance() {
    // Public v limb = 2, b limb = 1, attacker sets b' limb = p - 1 with no borrow.
    let mut rng = Rng(13);
    let m = withdraw::machine();
    let w = WithdrawWitness { sk: rng.rand(), b: 1, r: rng.rand(), v: 0, r_new: rng.rand() };
    let mut regs = w.registers();
    regs[withdraw::R_BP] = F::NEG_ONE;
    let (t, p) = withdraw::build_trace(&m, &regs, limbs(2), ctx(1));
    assert!(!prove_and_verify(Kind::Withdraw, &TP, t, &p, &p));
}

#[test]
fn neg_transfer_wrong_sk() {
    let mut rng = Rng(14);
    let m = transfer::machine();
    let w = tw(&mut rng, 500, 5);
    let honest = w.public(ctx(1));
    let mut bad = w.clone();
    bad.sk = rng.rand();
    let (t, p) = transfer::build_trace(&m, &bad.registers(), ctx(1));
    // Verify against the account's real K: must fail.
    let mut pv = p.clone();
    pv[transfer::P_K..transfer::P_K + 8].copy_from_slice(&honest.k);
    assert!(!prove_and_verify(Kind::Transfer, &TP, t.clone(), &p, &pv));
    // And proving directly against the real K must also fail.
    assert!(!prove_and_verify(Kind::Transfer, &TP, t, &pv, &pv));
}

#[test]
fn neg_transfer_wrong_recipient_in_public_inputs() {
    let mut rng = Rng(15);
    let m = transfer::machine();
    let w = tw(&mut rng, 500, 5);
    let (t, p) = transfer::honest_trace(&m, &w, ctx(1));
    let mut pv = p.clone();
    pv[transfer::P_CTX..transfer::P_CTX + 8].copy_from_slice(&ctx(2)); // other recipient
    assert!(!prove_and_verify(Kind::Transfer, &TP, t, &p, &pv));
}

#[test]
fn neg_transfer_stale_c_old() {
    let mut rng = Rng(16);
    let m = transfer::machine();
    let w = tw(&mut rng, 500, 5);
    let (t, p) = transfer::honest_trace(&m, &w, ctx(1));
    let mut pv = p.clone();
    pv[transfer::P_C_OLD..transfer::P_C_OLD + 8].copy_from_slice(&commit_balance(495, &rng.rand()));
    assert!(!prove_and_verify(Kind::Transfer, &TP, t, &p, &pv));
}

#[test]
fn neg_tampered_proof_byte() {
    let mut rng = Rng(17);
    let m = transfer::machine();
    let w = tw(&mut rng, 500, 5);
    let (t, p) = transfer::honest_trace(&m, &w, ctx(1));
    let proof = prove_kind(Kind::Transfer, &TP, t, &p, [1u8; 32]);
    assert!(verify_kind(Kind::Transfer, &TP, &proof, &p).is_ok());
    let mut rejected = 0;
    let positions = [proof.len() / 7, proof.len() / 3, proof.len() / 2, proof.len() - 9];
    for pos in positions {
        let mut bad = proof.clone();
        bad[pos] ^= 0x01;
        if verify_kind(Kind::Transfer, &TP, &bad, &p).is_err() {
            rejected += 1;
        }
    }
    assert_eq!(rejected, positions.len());
}

#[test]
fn neg_transfer_wrong_auditor_ciphertext() {
    let mut rng = Rng(18);
    let m = transfer::machine();
    let w = tw(&mut rng, 500, 5);
    let (t, p) = transfer::honest_trace(&m, &w, ctx(1));
    let mut pv = p.clone();
    pv[transfer::P_CT] += F::ONE; // claims amount 6 to the auditor
    assert!(!prove_and_verify(Kind::Transfer, &TP, t.clone(), &pv, &pv));
    assert!(!prove_and_verify(Kind::Transfer, &TP, t, &p, &pv));
}

#[test]
fn neg_apply_skipped_note_still_counted() {
    let mut rng = Rng(19);
    let m = apply::machine();
    let w = apply_w(&mut rng, 10, &[Some(5), None], 0);
    let regs = apply::build_registers(&m, &w, Some((1, 1_000_000)));
    let (t, p) = apply::build_trace(&m, &regs, &w.cms(), 0, ctx(3));
    assert!(!prove_and_verify(Kind::Apply, &TP, t, &p, &p));
}

#[test]
fn neg_apply_wrong_note_opening() {
    let mut rng = Rng(20);
    let m = apply::machine();
    let mut w = apply_w(&mut rng, 10, &[Some(5), Some(6)], 0);
    // Claim note 1 is worth more than it commits to.
    if let Some(n) = w.notes[1].1.as_mut() {
        n.v = 600;
    }
    let regs = apply::build_registers(&m, &w, None);
    let (t, p) = apply::build_trace(&m, &regs, &w.cms(), 0, ctx(3));
    assert!(!prove_and_verify(Kind::Apply, &TP, t, &p, &p));
}

#[test]
fn neg_apply_overflow_past_2_64() {
    let mut rng = Rng(21);
    let m = apply::machine();
    let w = apply_w(&mut rng, u64::MAX, &[Some(1)], 0);
    let regs = apply::build_registers(&m, &w, None);
    let (t, p) = apply::build_trace(&m, &regs, &w.cms(), 0, ctx(3));
    assert!(!prove_and_verify(Kind::Apply, &TP, t, &p, &p));
}
