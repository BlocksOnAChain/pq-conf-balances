//! InitTail (D-071): the grid ends with a tail chunk that lands in Init's transaction, next to a
//! separate short chunk. Real transactions on LiteSVM (SBPF v3 build, devnet feature set, v1
//! transactions, real limits, SV_TX_MAX bytes per transaction). Build the .so first (run-stream.sh
//! or scripts/build-verifier.sh devnet with SV_SO).
//!
//! Error codes: Custom(0x5600 + n), n = SvError (processor.rs).
use pqcb_circuits::F;
use pqcb_stream_harness::*;
use pqcb_stream_verifier::processor::{IX_INIT, IX_INIT_TAIL, IX_WRITE_STEP};
use pqcb_stream_verifier::sections;
use pqcb_stream_verifier::state::*;
use pqcb_stream_verifier::testkit::{init_payload_for, plan, plan_order, proof_of, simulate, step_payload, withdraw_proof, Rng, BUDGET, INIT_TAIL_BUDGET, QPF};
use solana_keypair::Keypair;
use solana_signer::Signer;

const UNAUTHORIZED: u32 = 0x5603;
const BAD_ACCOUNT: u32 = 0x5602;
const CHUNK_WRITTEN: u32 = 0x5605;
const BAD_CHUNK: u32 = 0x5606;
const BAD_INSTRUCTION: u32 = 0x5601;

struct S {
    env: Env,
    auth: Keypair,
    session: Keypair,
    proof: Vec<u8>,
    pubs: Vec<F>,
    grid: Grid,
}

/// A withdraw proof and its Init + tail grid; nothing sent yet.
fn setup(seed: u64) -> S {
    let mut rng = Rng(seed);
    let (proof, pubs) = withdraw_proof(&mut rng);
    let mut env = Env::new();
    let grid = env.init_tail_grid(&proof, &pubs, QPF).expect("an init-tail grid");
    let auth = env.new_signer();
    S { env, auth, session: Keypair::new(), proof, pubs, grid }
}

impl S {
    fn key(&self) -> solana_address::Address {
        self.session.pubkey()
    }
    fn create_init(&self) -> Vec<solana_instruction::Instruction> {
        let t = sections::compute_offsets(&self.proof).unwrap();
        self.env.create_init_ixs(&self.auth, &self.auth.pubkey(), &self.session, &self.proof, &self.pubs, t, self.grid, QPF)
    }
    fn tail_ix(&self) -> solana_instruction::Instruction {
        self.env.tail_step_ix(&self.auth, &self.key(), &self.proof, self.grid, INIT_TAIL_BUDGET)
    }
    /// The first transaction: [create, InitTail(chunk 0), WriteStep(tail)].
    fn first_tx(&mut self) -> TxOut {
        let mut ixs = self.create_init();
        ixs.push(self.tail_ix());
        let o = self.env.send(&ixs, &[&self.auth, &self.session]);
        assert!(o.size <= v1_max(), "first transaction {} bytes", o.size);
        o
    }
    fn write(&mut self, i: usize) -> TxOut {
        let (a, b) = self.grid.bounds(i);
        let p = self.proof[a..b].to_vec();
        let k = self.key();
        self.env.write_step(&self.auth, &k, a, 255, BUDGET, &p)
    }
    fn write_at(&mut self, off: usize, bytes: &[u8]) -> TxOut {
        let k = self.key();
        self.env.write_step(&self.auth, &k, off, 255, BUDGET, bytes)
    }
    fn st(&self) -> Option<u8> {
        self.env.status(&self.key())
    }
    fn tail(&self) -> (usize, usize) {
        self.grid.bounds(self.grid.tail_index().unwrap())
    }
    fn body_order(&self) -> Vec<usize> {
        plan_order(&self.proof, &self.pubs, self.grid, BUDGET).0
    }
    fn crank_until_done(&mut self) -> usize {
        let mut cranks = 0;
        while self.st() == Some(ST_OPEN) && cranks < 40 {
            let k = self.key();
            let o = self.env.write_step(&self.auth, &k, 0, 255, BUDGET, &[]);
            cranks += 1;
            if !o.ok || o.ran == 0 {
                break;
            }
        }
        cranks
    }
}

/// Every kind: the first transaction lands chunk 0 and the tail and runs T there; the planned
/// body order then verifies with the planned cranks; every transaction fits. Also with the short
/// chunk at a body position other than the last (the second short chunk next to the tail).
#[test]
fn init_tail_flows_verify_for_every_kind() {
    let mut rng = Rng(0x7a11);
    for kind in [0u8, 1, 2] {
        let (proof, pubs) = proof_of(kind, &mut rng);
        let env = Env::new();
        let g = env.init_tail_grid(&proof, &pubs, QPF).expect("grid");
        let (layout, tbl) = sections::compute_offsets(&proof).unwrap();
        assert_eq!(g.bounds(g.tail_index().unwrap()), (tbl[layout.tail()] as usize, proof.len()));
        // Heuristic plan with the short chunk forced to every body position: take the first two.
        let k0 = (g.first > 0) as usize;
        let shorts = [SHORT_LAST, k0];
        for short in shorts {
            let grid = Grid { short, ..g };
            let p = plan(kind, pubs.len(), layout, &tbl, grid, BUDGET, BUDGET, None).expect("plan");
            assert!(!p.order.contains(&grid.tail_index().unwrap()));
            let mut s = S { env: Env::new(), auth: Keypair::new(), session: Keypair::new(), proof: proof.clone(), pubs: pubs.clone(), grid };
            s.auth = s.env.new_signer();
            let o = s.first_tx();
            assert!(o.ok, "kind {kind}: {:?} {:?}", o.err, o.logs);
            // The program runs exactly the units the planner simulates, in every transaction.
            let mut budgets = vec![BUDGET; p.order.len()];
            *budgets.last_mut().unwrap() = BUDGET;
            let (steps, _) = simulate(kind, pubs.len(), layout, &tbl, grid, &p.order, &budgets);
            let mask = |v: &[u32]| v.iter().fold(0u32, |m, u| m | (1 << u));
            assert_eq!(o.ran, mask(&steps[0]), "kind {kind}: first transaction units");
            // T runs there exactly when chunk 0 holds the whole head section.
            assert_eq!(o.ran & (1 << U_T) != 0, (tbl[layout.head() + 1] as usize) <= grid.first, "kind {kind}: T in the first transaction");
            for (j, &i) in p.order.iter().enumerate() {
                let o = s.write(i);
                assert!(o.ok && o.size <= v1_max(), "kind {kind} chunk {i}: {:?}", o.logs);
                assert_eq!(o.ran, mask(&steps[j + 1]), "kind {kind} chunk {i}: units as simulated");
            }
            let cranks = s.crank_until_done();
            assert_eq!(s.st(), Some(ST_VERIFIED), "kind {kind} short {short}");
            assert_eq!(cranks, p.cranks, "kind {kind}: cranks as planned");
        }
    }
}

/// The tail WriteStep before InitTail in the same transaction fails, and the whole transaction
/// (account creation included) is rolled back.
#[test]
fn tail_before_init_is_rejected() {
    let mut s = setup(11);
    let mut ixs = s.create_init();
    ixs.insert(1, s.tail_ix());
    let o = s.env.send(&ixs, &[&s.auth, &s.session]);
    assert_eq!(o.custom_err(), Some(BAD_ACCOUNT));
    assert_eq!(s.st(), None, "nothing was created");
    // The intended order still works afterwards.
    assert!(s.first_tx().ok);
}

/// Wrong signer, wrong session or a session the verifier does not own.
#[test]
fn tail_needs_the_authority_and_a_verifier_owned_session() {
    let mut s = setup(12);
    // Tail step signed by another key in the first transaction: the whole transaction fails.
    let other = s.env.new_signer();
    let mut ixs = s.create_init();
    let (a, b) = s.tail();
    ixs.push(s.env.ix(IX_WRITE_STEP, &other.pubkey(), &s.key(), false, &step_payload(a, 255, INIT_TAIL_BUDGET, &s.proof[a..b])));
    let o = s.env.send(&ixs, &[&s.auth, &s.session, &other]);
    assert_eq!(o.custom_err(), Some(UNAUTHORIZED));
    assert_eq!(s.st(), None);
    // InitTail on an account the system program owns.
    let plain = s.env.new_signer();
    let t = sections::compute_offsets(&s.proof).unwrap();
    let payload = init_payload_for(&s.auth.pubkey().to_bytes(), &s.proof, &s.pubs, t.0, &t.1, s.grid, QPF);
    let ix = s.env.ix(IX_INIT_TAIL, &s.auth.pubkey(), &plain.pubkey(), false, &payload);
    let o = s.env.send(&[ix], &[&s.auth]);
    assert_eq!(o.custom_err(), Some(BAD_ACCOUNT));
    // This session's tail written into another authority's session (same grid, same ledger).
    assert!(s.first_tx().ok);
    let owner2 = s.env.new_signer();
    let other_session = Keypair::new();
    let t = sections::compute_offsets(&s.proof).unwrap();
    let ixs = s.env.create_init_ixs(&owner2, &owner2.pubkey(), &other_session, &s.proof, &s.pubs, t, s.grid, QPF);
    assert!(s.env.send(&ixs, &[&owner2, &other_session]).ok);
    let o = s.env.write_step(&s.auth, &other_session.pubkey(), a, 255, BUDGET, &s.proof[a..b]);
    assert_eq!(o.custom_err(), Some(UNAUTHORIZED), "tail into a session of another authority");
}

/// The tail chunk is write-once and exact: no replay, no different bytes, nothing crossing the
/// body/tail boundary, no truncated or extended tail.
#[test]
fn tail_is_write_once_and_on_the_grid() {
    let mut s = setup(13);
    assert!(s.first_tx().ok);
    let (a, b) = s.tail();
    let tail = s.proof[a..b].to_vec();
    assert_eq!(s.write_at(a, &tail).custom_err(), Some(CHUNK_WRITTEN), "replayed tail");
    let mut evil = tail.clone();
    evil[0] ^= 1;
    assert_eq!(s.write_at(a, &evil).custom_err(), Some(CHUNK_WRITTEN), "different tail bytes");
    // Crossing the boundary: the last body chunk extended into the tail, and a window over it.
    let last_body = s.grid.tail_index().unwrap() - 1;
    let (la, lb) = s.grid.bounds(last_body);
    assert_eq!(lb, a);
    let over = s.proof[la..lb + 1].to_vec();
    assert_eq!(s.write_at(la, &over).custom_err(), Some(BAD_CHUNK), "body chunk into the tail");
    let win = s.proof[a - 8..a + 8].to_vec();
    assert_eq!(s.write_at(a - 8, &win).custom_err(), Some(BAD_CHUNK), "window across the boundary");
    assert_eq!(s.write_at(a + 1, &tail[1..]).custom_err(), Some(BAD_CHUNK), "inside the tail");
    // The last body chunk itself still lands.
    assert!(s.write(last_body).ok);

    // A fresh session whose tail has not landed: truncated or extended tails are refused.
    let mut f = setup(14);
    let o = {
        let ixs = f.create_init();
        f.env.send(&ixs, &[&f.auth, &f.session])
    };
    assert!(o.ok, "{:?}", o.logs);
    let (a, b) = f.tail();
    let t = f.proof[a..b].to_vec();
    assert_eq!(f.write_at(a, &t[..t.len() - 1]).custom_err(), Some(BAD_CHUNK), "truncated tail");
    let mut ext = t.clone();
    ext.push(0);
    assert_eq!(f.write_at(a, &ext).custom_err(), Some(BAD_CHUNK), "tail past the end");
    assert_eq!(f.write_at(f.proof.len(), &[1]).custom_err(), Some(BAD_CHUNK), "past the end");
    assert!(f.write_at(a, &t).ok, "the exact tail lands");
}

/// Without the tail chunk the session never verifies; landing it later completes it.
#[test]
fn no_verified_without_the_tail() {
    let mut s = setup(15);
    let o = {
        let ixs = s.create_init();
        s.env.send(&ixs, &[&s.auth, &s.session])
    };
    assert!(o.ok);
    for i in s.body_order() {
        assert!(s.write(i).ok);
    }
    s.crank_until_done();
    assert_eq!(s.st(), Some(ST_OPEN), "T needs the tail section; H needs every chunk");
    let (a, b) = s.tail();
    let t = s.proof[a..b].to_vec();
    assert!(s.write_at(a, &t).ok);
    s.crank_until_done();
    assert_eq!(s.st(), Some(ST_VERIFIED));
}

/// A tampered tail never verifies (the proof hash and the units bind every byte): honest Init,
/// tail bytes with one bit flipped, then the honest body.
#[test]
fn tampered_tail_is_rejected() {
    let mut s = setup(16);
    let honest = s.proof.clone();
    let (a, b) = s.tail();
    for flip in [0usize, (b - a) / 2, b - a - 1] {
        let mut bad = honest.clone();
        bad[a + flip] ^= 0x40;
        s.session = Keypair::new();
        let mut ixs = s.create_init();
        ixs.push(s.env.tail_step_ix(&s.auth, &s.key(), &bad, s.grid, INIT_TAIL_BUDGET));
        let o = s.env.send(&ixs, &[&s.auth, &s.session]);
        assert!(o.ok, "{:?}", o.logs);
        for i in s.body_order() {
            if !s.write(i).ok || s.st() != Some(ST_OPEN) {
                break;
            }
        }
        s.crank_until_done();
        assert_ne!(s.st(), Some(ST_VERIFIED), "flip at tail byte {flip}");
        assert_eq!(s.st(), Some(ST_REJECTED), "flip at tail byte {flip}");
    }
}

/// InitTail's grid fields are checked: no empty tail, at least one body chunk, a tail inside the
/// proof, the short chunk never at the tail's index, and the two Init forms are not
/// interchangeable.
#[test]
fn init_tail_parameters_are_checked() {
    let mut s = setup(17);
    let t = sections::compute_offsets(&s.proof).unwrap();
    let len = s.proof.len();
    // Each case: a new session account (created in the same transaction) and one Init form.
    let send = |s: &mut S, tag: u8, payload: Vec<u8>| -> TxOut {
        s.session = Keypair::new();
        let mut ixs = s.create_init();
        ixs[1] = s.env.ix(tag, &s.auth.pubkey(), &s.key(), false, &payload);
        s.env.send(&ixs, &[&s.auth, &s.session])
    };
    let pay = |g: Grid| init_payload_for(&[3u8; 32], &s.proof, &s.pubs, t.0, &t.1, g, QPF);
    let honest = pay(s.grid);
    let mut empty = pay(Grid { tail: 0, ..s.grid });
    let plain = empty.clone();
    // tail_len 0 under InitTail: a zero tail field after short_idx (offset 32 + 1 + 4 + 4 + 2).
    empty.splice(43..43, [0u8; 4]);
    let no_body = pay(Grid { tail: len - s.grid.first, ..s.grid });
    let past = pay(Grid { tail: len + 1, ..s.grid });
    let ti = s.grid.tail_index().unwrap();
    let short_at_tail = pay(Grid { short: ti, ..s.grid });
    // Honest InitTail is accepted (control).
    assert!(send(&mut s, IX_INIT_TAIL, honest.clone()).ok);
    assert_eq!(send(&mut s, IX_INIT_TAIL, empty).custom_err(), Some(BAD_INSTRUCTION), "empty tail");
    assert_eq!(send(&mut s, IX_INIT_TAIL, no_body).custom_err(), Some(BAD_INSTRUCTION), "no body chunk");
    assert_eq!(send(&mut s, IX_INIT_TAIL, past).custom_err(), Some(BAD_INSTRUCTION), "tail past the proof");
    assert_eq!(send(&mut s, IX_INIT_TAIL, short_at_tail).custom_err(), Some(BAD_INSTRUCTION), "short at the tail");
    // The forms are not interchangeable.
    assert!(!send(&mut s, IX_INIT, honest).ok, "InitTail payload under Init");
    assert!(!send(&mut s, IX_INIT_TAIL, plain).ok, "Init payload under InitTail");
}
