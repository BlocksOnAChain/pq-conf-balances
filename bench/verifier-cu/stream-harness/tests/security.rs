//! State-machine security of the streaming verifier, over real transactions (SBPF v3 build,
//! devnet feature set, v1 transactions, real limits). Build the .so first (run-stream.sh).
//!
//! Error codes: Custom(0x5600 + n), n = SvError (processor.rs).
use pqcb_circuits::F;
use pqcb_stream_harness::*;
use pqcb_stream_verifier::processor::{IX_CLOSE, IX_CONSUME, IX_INIT, IX_WRITE_STEP};
use pqcb_stream_verifier::sections;
use pqcb_stream_verifier::state::*;
use pqcb_stream_verifier::testkit::{init_payload, plan_order, step_payload, uniform, withdraw_proof, Rng, BUDGET, CHUNK, QPF};
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_signer::Signer;

const UNAUTHORIZED: u32 = 0x5603;
const BAD_ACCOUNT: u32 = 0x5602;
const NOT_OPEN: u32 = 0x5604;
const CHUNK_WRITTEN: u32 = 0x5605;
const BAD_CHUNK: u32 = 0x5606;
const NOT_VERIFIED: u32 = 0x5607;
const MISMATCH: u32 = 0x5608;
const ALREADY_INIT: u32 = 0x5609;
const BAD_INSTRUCTION: u32 = 0x5601;
const WRONG_REFUND: u32 = 0x560a;

fn pubs_u32(p: &[F]) -> Vec<u32> {
    use p3_field::PrimeField32;
    p.iter().map(|x| x.as_canonical_u32()).collect()
}

struct S {
    env: Env,
    auth: Keypair,
    session: Keypair,
    proof: Vec<u8>,
    pubs: Vec<F>,
}

fn fresh(seed: u64) -> S {
    let mut rng = Rng(seed);
    let (proof, pubs) = withdraw_proof(&mut rng);
    let mut env = Env::new();
    let auth = env.new_signer();
    let session = Keypair::new();
    let o = env.init_tx(&auth, &session, &proof, &pubs, None, uniform(proof.len(), CHUNK), QPF);
    assert!(o.ok, "{:?}", o.logs);
    S { env, auth, session, proof, pubs }
}

impl S {
    fn write(&mut self, i: usize) -> TxOut {
        let (a, b) = uniform(self.proof.len(), CHUNK).bounds(i);
        let k = self.session.pubkey();
        let p = self.proof[a..b].to_vec();
        self.env.write_step(&self.auth, &k, a, 255, BUDGET, &p)
    }
    fn n(&self) -> usize {
        uniform(self.proof.len(), CHUNK).n_chunks()
    }
    /// Land every chunk in the planned order (verification completes in the last one).
    fn verify_all(&mut self) {
        let (order, _) = plan_order(&self.proof, &self.pubs, uniform(self.proof.len(), CHUNK), BUDGET);
        for i in order {
            let o = self.write(i);
            assert!(o.ok, "{:?}", o.logs);
        }
        assert_eq!(self.env.status(&self.session.pubkey()), Some(ST_VERIFIED));
    }
    fn st(&self) -> Option<u8> {
        self.env.status(&self.session.pubkey())
    }
}

#[test]
fn only_the_authority_may_write_step_close_or_consume() {
    let mut s = fresh(1);
    let other = s.env.new_signer();
    let k = s.session.pubkey();
    let (a, b) = (0, CHUNK);
    let o = s.env.write_step(&other, &k, a, 255, BUDGET, &s.proof[a..b].to_vec());
    assert_eq!(o.custom_err(), Some(UNAUTHORIZED));
    let o = s.env.write_step(&other, &k, 0, 255, BUDGET, &[]);
    assert_eq!(o.custom_err(), Some(UNAUTHORIZED), "crank by another key");
    assert_eq!(s.env.close(&other, &k).custom_err(), Some(UNAUTHORIZED));
    s.verify_all();
    assert_eq!(s.env.consume(&other, &k, &pubs_u32(&s.pubs)).custom_err(), Some(UNAUTHORIZED));
    // Authority listed but not a signer (another key pays and signs).
    let mut ix = s.env.ix(IX_CLOSE, &s.auth.pubkey(), &k, true, &[]);
    ix.accounts[0] = AccountMeta::new(s.auth.pubkey(), false);
    let o = s.env.send(&[ix], &[&other]);
    assert_eq!(o.custom_err(), Some(UNAUTHORIZED));
    assert_eq!(s.st(), Some(ST_VERIFIED));
}

#[test]
fn init_is_one_shot_and_needs_a_program_owned_account() {
    let mut s = fresh(2);
    let (layout, tbl) = sections::compute_offsets(&s.proof).unwrap();
    let payload = init_payload(&s.proof, &s.pubs, layout, &tbl, uniform(s.proof.len(), CHUNK), QPF);
    let k = s.session.pubkey();
    let ix = s.env.ix(IX_INIT, &s.auth.pubkey(), &k, false, &payload);
    let o = s.env.send(&[ix.clone()], &[&s.auth]);
    assert_eq!(o.custom_err(), Some(ALREADY_INIT), "re-init (would reset progress or change the statement)");
    // Re-init after chunks landed, by the same authority, still refused.
    assert!(s.write(0).ok);
    let o = s.env.send(&[ix], &[&s.auth]);
    assert_eq!(o.custom_err(), Some(ALREADY_INIT));
    // A system-owned account cannot be a session.
    let stranger = s.env.new_signer();
    let ix = s.env.ix(IX_WRITE_STEP, &s.auth.pubkey(), &stranger.pubkey(), false, &step_payload(0, 1, 0, &[]));
    let o = s.env.send(&[ix], &[&s.auth]);
    assert_eq!(o.custom_err(), Some(BAD_ACCOUNT));
}

#[test]
fn chunks_are_write_once_and_on_the_grid() {
    let mut s = fresh(3);
    assert!(s.write(0).ok);
    let o = s.write(0);
    assert_eq!(o.custom_err(), Some(CHUNK_WRITTEN), "same bytes again");
    let k = s.session.pubkey();
    let mut evil = s.proof[..CHUNK].to_vec();
    evil[10] ^= 1;
    let o = s.env.write_step(&s.auth, &k, 0, 255, BUDGET, &evil);
    assert_eq!(o.custom_err(), Some(CHUNK_WRITTEN), "different bytes over a landed chunk");
    let o = s.env.write_step(&s.auth, &k, 1, 255, BUDGET, &s.proof[1..CHUNK + 1].to_vec());
    assert_eq!(o.custom_err(), Some(BAD_CHUNK), "misaligned");
    let o = s.env.write_step(&s.auth, &k, CHUNK, 255, BUDGET, &s.proof[CHUNK..2 * CHUNK - 1].to_vec());
    assert_eq!(o.custom_err(), Some(BAD_CHUNK), "short");
    let o = s.env.write_step(&s.auth, &k, s.proof.len(), 255, BUDGET, &[1u8]);
    assert_eq!(o.custom_err(), Some(BAD_CHUNK), "past the end");
    // Units that consumed chunk 0 cannot be redone with other bytes: the session still
    // verifies the original proof.
    s.verify_all_from(1);
}

impl S {
    fn verify_all_from(&mut self, skip_landed: usize) {
        let (order, _) = plan_order(&self.proof, &self.pubs, uniform(self.proof.len(), CHUNK), BUDGET);
        for i in order {
            if i < skip_landed {
                continue;
            }
            let o = self.write(i);
            assert!(o.ok, "{:?}", o.logs);
        }
        let k = self.session.pubkey();
        while self.st() == Some(ST_OPEN) {
            let o = self.env.write_step(&self.auth, &k, 0, 255, BUDGET, &[]);
            assert!(o.ok && o.ran != 0, "stalled");
        }
        assert_eq!(self.st(), Some(ST_VERIFIED));
    }
}

#[test]
fn no_verified_without_every_chunk_and_no_consume_before_verified() {
    let mut s = fresh(4);
    let n = s.n();
    let k = s.session.pubkey();
    // Before any data, a crank runs nothing (no unit has its inputs).
    let o = s.env.write_step(&s.auth, &k, 0, 255, BUDGET, &[]);
    assert!(o.ok && o.ran == 0);
    for i in 0..n {
        if i == 2 {
            continue;
        }
        assert!(s.write(i).ok);
    }
    for _ in 0..12 {
        let o = s.env.write_step(&s.auth, &k, 0, 255, BUDGET, &[]);
        assert!(o.ok);
    }
    assert_eq!(s.st(), Some(ST_OPEN), "a missing chunk keeps the session open");
    assert_eq!(s.env.consume(&s.auth, &k, &pubs_u32(&s.pubs)).custom_err(), Some(NOT_VERIFIED));
    assert!(s.write(2).ok);
    while s.st() == Some(ST_OPEN) {
        assert!(s.env.write_step(&s.auth, &k, 0, 255, BUDGET, &[]).ran != 0);
    }
    assert_eq!(s.st(), Some(ST_VERIFIED));
}

#[test]
fn consume_binds_the_statement_and_is_single_use() {
    let mut s = fresh(5);
    s.verify_all();
    let k = s.session.pubkey();
    let good = pubs_u32(&s.pubs);
    for i in [0usize, 8, 16, 35] {
        let mut bad = good.clone();
        bad[i] = (bad[i] + 1) % 0x7800_0001;
        assert_eq!(s.env.consume(&s.auth, &k, &bad).custom_err(), Some(MISMATCH), "pub {i}");
    }
    assert_eq!(s.env.consume(&s.auth, &k, &good[..35]).custom_err(), Some(MISMATCH), "fewer pubs");
    // Wrong kind byte.
    let mut d = vec![1u8];
    d.extend_from_slice(&(good.len() as u16).to_le_bytes());
    for p in &good {
        d.extend_from_slice(&p.to_le_bytes());
    }
    let ix = s.env.ix(IX_CONSUME, &s.auth.pubkey(), &k, true, &d);
    assert_eq!(s.env.send(&[ix], &[&s.auth]).custom_err(), Some(MISMATCH), "kind");
    let lamports = s.env.account(&k).unwrap().lamports;
    let before = s.env.account(&s.auth.pubkey()).unwrap().lamports;
    let o = s.env.consume(&s.auth, &k, &good);
    assert!(o.ok, "{:?}", o.logs);
    let after = s.env.account(&s.auth.pubkey()).unwrap().lamports;
    assert_eq!(s.st(), None, "consumed session is closed");
    assert!(after + 10_000 >= before + lamports, "rent refunded to the authority");
    // Replay: the session no longer exists as a program account.
    let o = s.env.consume(&s.auth, &k, &good);
    assert!(!o.ok, "replay must fail");
}

#[test]
fn close_refunds_abandoned_and_rejected_sessions() {
    // Abandoned mid-upload.
    let mut s = fresh(6);
    assert!(s.write(0).ok);
    let k = s.session.pubkey();
    let lamports = s.env.account(&k).unwrap().lamports;
    let before = s.env.account(&s.auth.pubkey()).unwrap().lamports;
    assert!(s.env.close(&s.auth, &k).ok);
    let after = s.env.account(&s.auth.pubkey()).unwrap().lamports;
    assert!(after + 10_000 >= before + lamports && after <= before + lamports);
    assert_eq!(s.st(), None);
    assert!(!s.write(1).ok, "no writes after close");

    // Rejected (tampered chunk): sticky, no further steps, closable.
    let mut s = fresh(7);
    let n = s.n();
    let (order, _) = plan_order(&s.proof, &s.pubs, uniform(s.proof.len(), CHUNK), BUDGET);
    let k = s.session.pubkey();
    let mut tampered = s.proof.clone();
    tampered[200] ^= 0x01; // head.commitments (T's transcript input)
    for &i in &order {
        let (a, b) = uniform(s.proof.len(), CHUNK).bounds(i);
        let o = s.env.write_step(&s.auth, &k, a, 255, BUDGET, &tampered[a..b].to_vec());
        assert!(o.ok);
        if s.st() != Some(ST_OPEN) {
            break;
        }
    }
    assert_eq!(s.st(), Some(ST_REJECTED));
    let o = s.env.write_step(&s.auth, &k, 0, 255, BUDGET, &[]);
    assert_eq!(o.custom_err(), Some(NOT_OPEN));
    assert_eq!(s.env.consume(&s.auth, &k, &pubs_u32(&s.pubs)).custom_err(), Some(NOT_VERIFIED));
    assert!(s.env.close(&s.auth, &k).ok);
    let _ = n;
}

#[test]
fn proof_hash_binds_the_bytes() {
    // The session declares keccak(proof) at Init. Land a different valid proof's bytes under
    // it (same length class): every check may pass, but H rejects.
    let mut rng = Rng(8);
    let (p1, pubs1) = withdraw_proof(&mut rng);
    let mut env = Env::new();
    let auth = env.new_signer();
    let session = Keypair::new();
    let grid = uniform(p1.len(), CHUNK);
    let (layout, tbl) = sections::compute_offsets(&p1).unwrap();
    // Init declares a hash of different bytes.
    let mut payload = init_payload(&p1, &pubs1, layout, &tbl, grid, QPF);
    payload[47] ^= 0xff; // first byte of proof_hash (refund 32 | kind 1 | cs 4 | first 4 | short 2 | len 4)
    let space = Env::session_space(p1.len());
    let lamports = env.svm.minimum_balance_for_rent_exemption(space);
    let create = solana_system_interface::instruction::create_account(&auth.pubkey(), &session.pubkey(), lamports, space as u64, &env.program);
    let init = Instruction { program_id: env.program, accounts: vec![AccountMeta::new_readonly(auth.pubkey(), true), AccountMeta::new(session.pubkey(), false)], data: [vec![IX_INIT], payload].concat() };
    assert!(env.send(&[create, init], &[&auth, &session]).ok);
    let (order, _) = plan_order(&p1, &pubs1, grid, BUDGET);
    for i in order {
        let (a, b) = grid.bounds(i);
        assert!(env.write_step(&auth, &session.pubkey(), a, 255, BUDGET, &p1[a..b]).ok);
        if env.status(&session.pubkey()) != Some(ST_OPEN) {
            break;
        }
    }
    assert_eq!(env.status(&session.pubkey()), Some(ST_REJECTED));
    let d = env.account(&session.pubkey()).unwrap().data;
    assert_eq!(d[O_REJECT_UNIT] as u32, U_H);
}

#[test]
fn verified_session_is_bound_to_its_public_inputs() {
    // A proof verified against pubs A in one session; another session with the same proof but
    // pubs B (e.g. a different amount or ctx) never reaches Verified.
    let mut rng = Rng(9);
    let (proof, pubs) = withdraw_proof(&mut rng);
    let mut bad = pubs.clone();
    use p3_field::PrimeCharacteristicRing;
    bad[35] += F::ONE; // ctx limb
    let grid = uniform(proof.len(), CHUNK);
    let order: Vec<usize> = (0..grid.n_chunks()).collect();
    let mut env = Env::new();
    let f = run_flow(&mut env, &proof, &bad, &order, grid, QPF, BUDGET);
    assert_eq!(f.final_status, Some(ST_REJECTED));
    let f = run_flow(&mut env, &proof, &pubs, &order, grid, QPF, BUDGET);
    assert_eq!(f.final_status, Some(ST_VERIFIED));
}

// ---------------------------------------------------------------------------------------------
// Refund address (D-050): the funding wallet may close (only); lamports always go to it.

/// A session whose refund address is a separate key (one-click: the wallet funds, the session
/// key is the authority).
fn fresh_refund(seed: u64) -> (S, Keypair) {
    let mut rng = Rng(seed);
    let (proof, pubs) = withdraw_proof(&mut rng);
    let mut env = Env::new();
    let auth = env.new_signer();
    let refund = env.new_signer();
    let session = Keypair::new();
    let o = env.init_tx_refund(&auth, &refund.pubkey(), &session, &proof, &pubs, uniform(proof.len(), CHUNK), QPF);
    assert!(o.ok, "{:?}", o.logs);
    (S { env, auth, session, proof, pubs }, refund)
}

fn lamports(env: &Env, a: &solana_address::Address) -> u64 {
    env.account(a).map(|x| x.lamports).unwrap_or(0)
}

/// Close or Consume signed by `signer` (fee paid by a third key, so balances show only the move).
fn send_as(s: &mut S, tag: u8, signer: &Keypair, refund: &solana_address::Address, rest: &[u8]) -> TxOut {
    let fee_payer = s.env.payer.insecure_clone();
    let ix = s.env.ix_with_refund(tag, &signer.pubkey(), &s.session.pubkey(), refund, rest);
    s.env.send(&[ix], &[&fee_payer, signer])
}

fn consume_data(pubs: &[u32]) -> Vec<u8> {
    let mut d = vec![KIND_WITHDRAW];
    d.extend_from_slice(&(pubs.len() as u16).to_le_bytes());
    for p in pubs {
        d.extend_from_slice(&p.to_le_bytes());
    }
    d
}

#[test]
fn init_records_the_refund_address() {
    let (s, refund) = fresh_refund(20);
    let d = s.env.account(&s.session.pubkey()).unwrap().data;
    assert_eq!(&d[..8], b"PQCBVS02");
    assert_eq!(&d[O_REFUND..O_REFUND + 32], refund.pubkey().as_ref());
    assert_eq!(&d[O_AUTHORITY..O_AUTHORITY + 32], s.auth.pubkey().as_ref());
    // A session that refunds to itself is refused (it could never be closed).
    let mut env = Env::new();
    let auth = env.new_signer();
    let session = Keypair::new();
    let o = env.init_tx_refund(&auth, &session.pubkey(), &session, &s.proof, &s.pubs, uniform(s.proof.len(), CHUNK), QPF);
    assert_eq!(o.custom_err(), Some(BAD_INSTRUCTION));
}

#[test]
fn refund_may_only_close() {
    let (mut s, refund) = fresh_refund(21);
    let k = s.session.pubkey();
    // Write a chunk, crank, consume: all refused for the refund key.
    let (a, b) = uniform(s.proof.len(), CHUNK).bounds(0);
    let chunk = s.proof[a..b].to_vec();
    assert_eq!(s.env.write_step(&refund, &k, a, 255, BUDGET, &chunk).custom_err(), Some(UNAUTHORIZED), "refund writes");
    assert_eq!(s.env.write_step(&refund, &k, 0, 255, BUDGET, &[]).custom_err(), Some(UNAUTHORIZED), "refund cranks");
    s.verify_all();
    let good = pubs_u32(&s.pubs);
    let o = send_as(&mut s, IX_CONSUME, &refund, &refund.pubkey(), &consume_data(&good));
    assert_eq!(o.custom_err(), Some(UNAUTHORIZED), "refund consumes");
    assert_eq!(s.st(), Some(ST_VERIFIED));
    // Close by the refund key: lamports go to it, exactly.
    let rent = lamports(&s.env, &k);
    let before = lamports(&s.env, &refund.pubkey());
    let o = send_as(&mut s, IX_CLOSE, &refund, &refund.pubkey(), &[]);
    assert!(o.ok, "{:?}", o.logs);
    assert_eq!(lamports(&s.env, &refund.pubkey()), before + rent, "refund receives the whole rent");
    assert_eq!(s.st(), None);
}

#[test]
fn refund_cancels_an_open_session_mid_upload() {
    let (mut s, refund) = fresh_refund(22);
    let k = s.session.pubkey();
    assert!(s.write(0).ok);
    assert!(s.write(1).ok);
    let rent = lamports(&s.env, &k);
    let auth_before = lamports(&s.env, &s.auth.pubkey());
    let before = lamports(&s.env, &refund.pubkey());
    let o = send_as(&mut s, IX_CLOSE, &refund, &refund.pubkey(), &[]);
    assert!(o.ok, "{:?}", o.logs);
    assert_eq!(lamports(&s.env, &refund.pubkey()), before + rent);
    assert_eq!(lamports(&s.env, &s.auth.pubkey()), auth_before, "the authority gets nothing");
    assert!(!s.write(2).ok, "no writes after the refund key closed it");
}

#[test]
fn no_third_key_may_close_and_lamports_only_go_to_refund() {
    let (mut s, refund) = fresh_refund(23);
    let k = s.session.pubkey();
    let other = s.env.new_signer();
    // A third key, naming the right refund account or itself.
    assert_eq!(send_as(&mut s, IX_CLOSE, &other, &refund.pubkey(), &[]).custom_err(), Some(UNAUTHORIZED));
    assert_eq!(send_as(&mut s, IX_CLOSE, &other, &other.pubkey(), &[]).custom_err(), Some(UNAUTHORIZED));
    // The authority or the refund key naming a wrong destination.
    let auth = s.auth.insecure_clone();
    assert_eq!(send_as(&mut s, IX_CLOSE, &auth, &auth.pubkey(), &[]).custom_err(), Some(WRONG_REFUND), "authority → itself");
    assert_eq!(send_as(&mut s, IX_CLOSE, &auth, &other.pubkey(), &[]).custom_err(), Some(WRONG_REFUND), "authority → third");
    assert_eq!(send_as(&mut s, IX_CLOSE, &refund, &other.pubkey(), &[]).custom_err(), Some(WRONG_REFUND), "refund → third");
    // Refund account missing, or passed read-only.
    let fee_payer = s.env.payer.insecure_clone();
    let mut ix = s.env.ix_with_refund(IX_CLOSE, &auth.pubkey(), &k, &refund.pubkey(), &[]);
    ix.accounts.truncate(2);
    assert_eq!(s.env.send(&[ix], &[&fee_payer, &auth]).custom_err(), Some(BAD_ACCOUNT), "no refund account");
    let mut ix = s.env.ix_with_refund(IX_CLOSE, &auth.pubkey(), &k, &refund.pubkey(), &[]);
    ix.accounts[2] = AccountMeta::new_readonly(refund.pubkey(), false);
    assert_eq!(s.env.send(&[ix], &[&fee_payer, &auth]).custom_err(), Some(BAD_ACCOUNT), "read-only refund");
    assert_eq!(s.st(), Some(ST_OPEN), "nothing changed");
    // The authority's normal Close: lamports go to the refund address, not to the signer.
    let rent = lamports(&s.env, &k);
    let (rb, ab) = (lamports(&s.env, &refund.pubkey()), lamports(&s.env, &auth.pubkey()));
    let o = send_as(&mut s, IX_CLOSE, &auth, &refund.pubkey(), &[]);
    assert!(o.ok, "{:?}", o.logs);
    assert_eq!(lamports(&s.env, &refund.pubkey()), rb + rent);
    assert_eq!(lamports(&s.env, &auth.pubkey()), ab);
}

#[test]
fn consume_needs_authority_verified_statement_and_pays_refund() {
    let (mut s, refund) = fresh_refund(24);
    let k = s.session.pubkey();
    let good = pubs_u32(&s.pubs);
    let auth = s.auth.insecure_clone();
    // Not Verified yet.
    assert_eq!(send_as(&mut s, IX_CONSUME, &auth, &refund.pubkey(), &consume_data(&good)).custom_err(), Some(NOT_VERIFIED));
    s.verify_all();
    // Another statement.
    let mut bad = good.clone();
    bad[3] = (bad[3] + 1) % 0x7800_0001;
    assert_eq!(send_as(&mut s, IX_CONSUME, &auth, &refund.pubkey(), &consume_data(&bad)).custom_err(), Some(MISMATCH));
    // Another key.
    let other = s.env.new_signer();
    assert_eq!(send_as(&mut s, IX_CONSUME, &other, &refund.pubkey(), &consume_data(&good)).custom_err(), Some(UNAUTHORIZED));
    // The authority, but the rent sent to itself.
    assert_eq!(send_as(&mut s, IX_CONSUME, &auth, &auth.pubkey(), &consume_data(&good)).custom_err(), Some(WRONG_REFUND));
    assert_eq!(s.st(), Some(ST_VERIFIED));
    let rent = lamports(&s.env, &k);
    let (rb, ab) = (lamports(&s.env, &refund.pubkey()), lamports(&s.env, &auth.pubkey()));
    let o = send_as(&mut s, IX_CONSUME, &auth, &refund.pubkey(), &consume_data(&good));
    assert!(o.ok, "{:?}", o.logs);
    assert_eq!(lamports(&s.env, &refund.pubkey()), rb + rent, "consume pays the refund address");
    assert_eq!(lamports(&s.env, &auth.pubkey()), ab);
    assert_eq!(s.st(), None);
}

#[test]
fn a_session_closed_by_refund_cannot_be_consumed() {
    // In a later transaction: the account no longer exists as a program account.
    let (mut s, refund) = fresh_refund(25);
    s.verify_all();
    let good = pubs_u32(&s.pubs);
    assert!(send_as(&mut s, IX_CLOSE, &refund, &refund.pubkey(), &[]).ok);
    let auth = s.auth.insecure_clone();
    assert_eq!(send_as(&mut s, IX_CONSUME, &auth, &refund.pubkey(), &consume_data(&good)).custom_err(), Some(BAD_ACCOUNT));
    // In the same transaction: the zeroed account fails the magic check.
    let (mut s, refund) = fresh_refund(26);
    s.verify_all();
    let k = s.session.pubkey();
    let fee_payer = s.env.payer.insecure_clone();
    let close = s.env.ix_with_refund(IX_CLOSE, &refund.pubkey(), &k, &refund.pubkey(), &[]);
    let consume = s.env.ix_with_refund(IX_CONSUME, &s.auth.pubkey(), &k, &refund.pubkey(), &consume_data(&good));
    let o = s.env.send(&[close, consume], &[&fee_payer, &refund, &s.auth]);
    assert_eq!(o.custom_err(), Some(BAD_ACCOUNT), "{:?}", o.logs);
    assert_eq!(s.st(), Some(ST_VERIFIED), "the failed transaction changed nothing");
}
