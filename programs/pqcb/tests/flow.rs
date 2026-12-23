//! Full flow in LiteSVM with real Plonky3 proofs verified ON-CHAIN by the streaming verifier
//! program (D-035): configure -> deposit -> apply -> transfer -> apply -> withdraw, CU per
//! instruction, the five attack-lab cases, and the verify-session binding checks that replace
//! the attestation checks. Requires `pnpm build:program` first (loads target/deploy/*.so and
//! target/deploy-verifier/*.so, SBPF v0 as on the local validator).
//!
//! Run: pnpm build:program && cargo test -p pqcb-program --release

use std::collections::BTreeMap;

use litesvm::LiteSVM;
use p3_field::PrimeCharacteristicRing;
use pqcb_circuits::apply::{ApplyWitness, Note};
use pqcb_circuits::common::*;
use pqcb_circuits::params::params_for;
use pqcb_circuits::transfer::TransferWitness;
use pqcb_circuits::withdraw::WithdrawWitness;
use pqcb_circuits::{apply, prove_kind, transfer, withdraw, Kind, F};
use pqcb_program::error::PqcbError;
use pqcb_program::instructions::tag;
use pqcb_program::state::{buffer_kind, ConfidentialAccount, MintConfig, BUF_HDR};
use pqcb_program::verifier::session;
use pqcb_program::{util, verifier};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

type P3 = solana_program::pubkey::Pubkey;

fn a(p: &P3) -> Address {
    Address::new_from_array(p.to_bytes())
}
fn p3(x: &Address) -> P3 {
    P3::new_from_array(x.to_bytes())
}

const TOKEN: Address = Address::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const SYSTEM: Address = Address::from_str_const("11111111111111111111111111111111");
const COMPUTE_BUDGET: Address = Address::from_str_const("ComputeBudget111111111111111111111111111111");
/// Max bytes of buffer data per legacy (1232-byte) transaction we use for chunk writes.
const CHUNK: usize = 1000;
/// Proof bytes per WriteStep in a legacy transaction (with the two compute-budget instructions).
const SV_CHUNK: usize = 900;
const SV_BUDGET: u32 = 1_380_000;
const SV_QPF: u8 = 6;

struct Env {
    svm: LiteSVM,
    program: Address,
    payer: Keypair,
    authority: Keypair,
    verifier: Address,
    underlying: Address,
    vault: Address,
    mint_cfg: Address,
    vault_auth: Address,
    cu: BTreeMap<String, u64>,
    tx_counts: BTreeMap<String, usize>,
    /// Refund address new buffers and verify sessions record (D-050). None = the payer
    /// (keypair path); one-click tests set the funding wallet.
    refund: Option<Address>,
}


struct User {
    kp: Keypair,
    acct: Address,
    token: Address,
    sk: Rand,
    ka: Rand,
    // Local wallet state: current opening of C.
    b: u64,
    r: Rand,
    /// Wallet seed: keys the account's decryptable_state (D-080).
    seed: [u8; 32],
}

/// The decryptable_state a wallet writes for the opening (b, r) of `u`'s new commitment (D-080).
fn dstate(u: &User, b: u64, r: &Rand) -> [u8; 68] {
    let c = elems_to_bytes(&commit_balance(b, r));
    let r32 = r.map(|x| p3_field::PrimeField64::as_canonical_u64(&x) as u32);
    let acct = u.acct.to_bytes();
    pqcb_crypto::seal_balance(&pqcb_crypto::balance_key(&u.seed, &acct), &acct, &c, b, &r32)
}

fn rand_elems(seed: u64) -> Rand {
    let mut x = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    core::array::from_fn(|_| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        F::from_u32((x % 2013265921) as u32)
    })
}

fn mint_data(decimals: u8, supply: u64) -> Vec<u8> {
    let mut d = vec![0u8; 82];
    d[36..44].copy_from_slice(&supply.to_le_bytes());
    d[44] = decimals;
    d[45] = 1; // initialized
    d
}
fn token_data(mint: &Address, owner: &Address, amount: u64) -> Vec<u8> {
    let mut d = vec![0u8; 165];
    d[..32].copy_from_slice(mint.as_ref());
    d[32..64].copy_from_slice(owner.as_ref());
    d[64..72].copy_from_slice(&amount.to_le_bytes());
    d[108] = 1; // AccountState::Initialized
    d
}
fn token_amount(svm: &LiteSVM, acc: &Address) -> u64 {
    let d = svm.get_account(acc).unwrap().data;
    u64::from_le_bytes(d[64..72].try_into().unwrap())
}

fn err_code(e: &litesvm::types::FailedTransactionMetadata) -> Option<u32> {
    let s = format!("{:?}", e.err);
    // TransactionError::InstructionError(_, Custom(n))
    s.split("Custom(").nth(1).and_then(|t| t.split(')').next()).and_then(|n| n.parse().ok())
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        let program_kp_bytes: Vec<u8> = serde_json::from_str(
            &std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/pqcb_program-keypair.json")).unwrap(),
        )
        .unwrap();
        let program = Keypair::try_from(&program_kp_bytes[..]).unwrap().pubkey();
        svm.add_program_from_file(program, concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/pqcb_program.so"))
            .unwrap();
        let vkp: Vec<u8> = serde_json::from_str(
            &std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy-verifier/pqcb_stream_verifier-keypair.json")).unwrap(),
        )
        .unwrap();
        let verifier = Keypair::try_from(&vkp[..]).unwrap().pubkey();
        svm.add_program_from_file(verifier, concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy-verifier/pqcb_stream_verifier.so"))
            .expect("build the verifier first: pnpm build:program");
        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 1_000_000_000_000).unwrap();
        let authority = Keypair::new();
        let underlying = Address::new_unique();
        svm.set_account(underlying, Account { lamports: 1_000_000_000, data: mint_data(6, 10_000_000_000), owner: TOKEN, executable: false, rent_epoch: 0 })
            .unwrap();
        let (mint_cfg, _) = util::mint_pda(&p3(&program), &p3(&underlying));
        let (vault_auth, _) = util::vault_authority(&p3(&program), &mint_cfg);
        let vault = Address::new_unique();
        svm.set_account(vault, Account { lamports: 1_000_000_000, data: token_data(&underlying, &a(&vault_auth), 0), owner: TOKEN, executable: false, rent_epoch: 0 })
            .unwrap();
        Env {
            svm,
            program,
            payer,
            authority,
            verifier,
            underlying,
            vault,
            mint_cfg: a(&mint_cfg),
            vault_auth: a(&vault_auth),
            cu: BTreeMap::new(),
            tx_counts: BTreeMap::new(),
            refund: None,
        }
    }

    fn send(&mut self, ixs: &[Instruction], extra: &[&Keypair]) -> Result<u64, (Option<u32>, Vec<String>)> {
        let mut signers: Vec<&Keypair> = vec![&self.payer];
        signers.extend_from_slice(extra);
        let msg = Message::new(ixs, Some(&self.payer.pubkey()));
        let tx = Transaction::new(&signers, msg, self.svm.latest_blockhash());
        // Optional A/B check (D-032): PQCB_AB_SO=<other .so> replays every transaction against a
        // clone of the current state running the other build and asserts equal CU on success.
        let ab = std::env::var("PQCB_AB_SO").ok().map(|so| {
            let mut alt = self.svm.clone();
            alt.add_program_from_file(self.program, so).unwrap();
            // Keep only the CU; box the failure so the Result stays small (clippy::result_large_err).
            alt.send_transaction(tx.clone()).map(|m| m.compute_units_consumed).map_err(Box::new)
        });
        let r = self.svm.send_transaction(tx);
        if let (Some(alt), Ok(m)) = (&ab, &r) {
            let alt_cu = *alt.as_ref().expect("A/B build failed where this build succeeded");
            assert_eq!(alt_cu, m.compute_units_consumed, "A/B CU differs");
            println!("PQCB_AB_CU {} {}", m.compute_units_consumed, alt_cu);
        }
        self.svm.expire_blockhash();
        match r {
            Ok(m) => Ok(m.compute_units_consumed),
            Err(e) => Err((err_code(&e), e.meta.logs.clone())),
        }
    }

    /// Send with `fee_payer` instead of `self.payer` (one-click: the wallet pays its own transactions).
    fn send_as(&mut self, fee_payer: &Keypair, ixs: &[Instruction], extra: &[&Keypair]) -> Result<u64, (Option<u32>, Vec<String>)> {
        let saved = std::mem::replace(&mut self.payer, fee_payer.insecure_clone());
        let r = self.send(ixs, extra);
        self.payer = saved;
        r
    }

    fn ix(&self, data: Vec<u8>, accounts: Vec<AccountMeta>) -> Instruction {
        Instruction { program_id: self.program, accounts, data }
    }

    /// Create + init + write a buffer. Returns (buffer address, tx count).
    fn upload(&mut self, kind: u8, bytes: &[u8]) -> (Address, usize) {
        let buf = Keypair::new();
        let space = BUF_HDR + bytes.len();
        let lamports = self.svm.minimum_balance_for_rent_exemption(space);
        let create = solana_system_interface_v3::instruction::create_account(&self.payer.pubkey(), &buf.pubkey(), lamports, space as u64, &self.program);
        let mut init = vec![tag::INIT_PROOF_BUFFER, kind];
        init.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        init.extend_from_slice(self.refund_addr().as_ref());
        let init_ix = self.ix(init, vec![AccountMeta::new(self.payer.pubkey(), true), AccountMeta::new(buf.pubkey(), false)]);
        self.send(&[create, init_ix], &[&buf]).expect("create buffer");
        let mut txs = 1;
        for (i, c) in bytes.chunks(CHUNK).enumerate() {
            let mut d = vec![tag::WRITE_PROOF_CHUNK];
            d.extend_from_slice(&((i * CHUNK) as u32).to_le_bytes());
            d.extend_from_slice(c);
            let ix = self.ix(d, vec![AccountMeta::new_readonly(self.payer.pubkey(), true), AccountMeta::new(buf.pubkey(), false)]);
            let cu = self.send(&[ix], &[]).expect("write chunk");
            self.cu.insert("WriteProofChunk".into(), cu);
            txs += 1;
        }
        (buf.pubkey(), txs)
    }

    fn cb_ixs() -> [Instruction; 2] {
        let mut lim = vec![2u8];
        lim.extend_from_slice(&1_400_000u32.to_le_bytes());
        let mut heap = vec![1u8];
        heap.extend_from_slice(&(256u32 * 1024).to_le_bytes());
        [Instruction { program_id: COMPUTE_BUDGET, accounts: vec![], data: lim }, Instruction { program_id: COMPUTE_BUDGET, accounts: vec![], data: heap }]
    }

    /// Verifier instruction signed by the payer. Close (2) and Consume (3) also name the
    /// session's recorded refund account (D-050).
    fn sv_ix(&self, data: Vec<u8>, session: &Address) -> Instruction {
        let mut accounts = vec![AccountMeta::new(self.payer.pubkey(), true), AccountMeta::new(*session, false)];
        if data.first().is_some_and(|t| *t == 2 || *t == 3) {
            accounts.push(AccountMeta::new(self.session_refund(session), false));
        }
        Instruction { program_id: self.verifier, accounts, data }
    }

    /// The refund address new buffers and sessions get (D-050).
    fn refund_addr(&self) -> Address {
        self.refund.unwrap_or(self.payer.pubkey())
    }

    /// A session's recorded refund address (the payer if the account is not a session).
    fn session_refund(&self, session: &Address) -> Address {
        match self.svm.get_account(session) {
            Some(a) if a.data.len() >= session::DATA_OFF && a.data[..8] == session::MAGIC => {
                Address::new_from_array(a.data[session::O_REFUND..session::O_REFUND + 32].try_into().unwrap())
            }
            _ => self.payer.pubkey(),
        }
    }

    fn session_status(&self, session: &Address) -> Option<u8> {
        self.svm.get_account(session).filter(|a| a.data.len() > session::O_STATUS).map(|a| a.data[session::O_STATUS])
    }

    /// Create + Init a verify session for (kind, proof, pubs), section table from `table_of`
    /// (normally the proof itself). Uniform grid, no chunk in Init. Returns (session, txs).
    fn open_session(&mut self, kind: u8, proof: &[u8], pubs: &[u8], table_of: &[u8]) -> (Address, usize) {
        let (nb, nr, table) = pqcb_circuits::sections::compute_offsets(table_of).expect("section table");
        let sess = Keypair::new();
        let space = session::DATA_OFF + proof.len();
        let lamports = self.svm.minimum_balance_for_rent_exemption(space);
        let create = solana_system_interface_v3::instruction::create_account(&self.payer.pubkey(), &sess.pubkey(), lamports, space as u64, &self.verifier);
        let mut d = vec![0u8];
        d.extend_from_slice(self.refund_addr().as_ref());
        d.push(kind);
        d.extend_from_slice(&(SV_CHUNK as u32).to_le_bytes());
        d.extend_from_slice(&0u32.to_le_bytes());
        d.extend_from_slice(&0xFFFFu16.to_le_bytes());
        d.extend_from_slice(&(proof.len() as u32).to_le_bytes());
        d.extend_from_slice(&solana_program::keccak::hash(proof).to_bytes());
        d.extend_from_slice(&[nb as u8, nr as u8, SV_QPF]);
        for t in table {
            d.extend_from_slice(&t.to_le_bytes());
        }
        d.extend_from_slice(&((pubs.len() / 4) as u16).to_le_bytes());
        d.extend_from_slice(pubs);
        let init = self.sv_ix(d, &sess.pubkey());
        self.send(&[create, init], &[&sess]).expect("init session");
        (sess.pubkey(), 1)
    }

    /// Land every chunk (in order), then crank until the session leaves Open. Returns (txs, max CU).
    fn verify_session(&mut self, session: &Address, proof: &[u8]) -> (usize, u64) {
        let (mut txs, mut max_cu) = (0, 0);
        let step = |off: usize, bytes: &[u8]| {
            let mut d = vec![1u8];
            d.extend_from_slice(&(off as u32).to_le_bytes());
            d.push(255);
            d.extend_from_slice(&SV_BUDGET.to_le_bytes());
            d.extend_from_slice(bytes);
            d
        };
        const OPEN: u8 = 1;
        for (i, c) in proof.chunks(SV_CHUNK).enumerate() {
            if self.session_status(session) != Some(OPEN) {
                break; // Rejected: later writes fail NotOpen
            }
            let [a, b] = Self::cb_ixs();
            let ix = self.sv_ix(step(i * SV_CHUNK, c), session);
            let cu = self.send(&[a, b, ix], &[]).expect("write step");
            max_cu = max_cu.max(cu);
            txs += 1;
        }
        for _ in 0..8 {
            if self.session_status(session) != Some(OPEN) {
                break;
            }
            let [a, b] = Self::cb_ixs();
            let ix = self.sv_ix(step(0, &[]), session);
            let cu = self.send(&[a, b, ix], &[]).expect("crank");
            max_cu = max_cu.max(cu);
            txs += 1;
        }
        let prev = *self.cu.get("VerifierMaxTx").unwrap_or(&0);
        self.cu.insert("VerifierMaxTx".into(), max_cu.max(prev));
        (txs, max_cu)
    }

    /// Upload and verify a proof on-chain: (session, txs).
    fn verified(&mut self, kind: u8, proof: &[u8], pubs: &[u8], table_of: &[u8]) -> (Address, usize) {
        let (sess, t0) = self.open_session(kind, proof, pubs, table_of);
        let (t1, _) = self.verify_session(&sess, proof);
        (sess, t0 + t1)
    }

    fn init_mint(&mut self, bps: u16) {
        let mut d = vec![tag::INITIALIZE_MINT];
        d.extend_from_slice(&bps.to_le_bytes());
        d.extend_from_slice(&1u32.to_le_bytes()); // auditor epoch
        d.extend_from_slice(&[7u8; 32]); // auditor key hash
        d.extend_from_slice(self.authority.pubkey().as_ref()); // freeze authority
        d.extend_from_slice(self.verifier.as_ref()); // MintConfig.verifier (D-035)
        d.extend_from_slice(&[1u8; 96]); // vk hashes
        d.push(0);
        let ix = self.ix(
            d,
            vec![
                AccountMeta::new(self.payer.pubkey(), true),
                AccountMeta::new_readonly(self.authority.pubkey(), true),
                AccountMeta::new(self.mint_cfg, false),
                AccountMeta::new_readonly(self.underlying, false),
                AccountMeta::new_readonly(self.vault, false),
                AccountMeta::new_readonly(SYSTEM, false),
            ],
        );
        let auth = self.authority.insecure_clone();
        let cu = self.send(&[ix], &[&auth]).expect("init mint");
        self.cu.insert("InitializeMint".into(), cu);
    }

    fn new_user(&mut self, seed: u64, tokens: u64) -> User {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 10_000_000_000).unwrap();
        let (acct, _) = util::account_pda(&p3(&self.program), &p3(&self.mint_cfg), &p3(&kp.pubkey()));
        let token = Address::new_unique();
        self.svm
            .set_account(token, Account { lamports: 1_000_000_000, data: token_data(&self.underlying, &kp.pubkey(), tokens), owner: TOKEN, executable: false, rent_epoch: 0 })
            .unwrap();
        let sk = rand_elems(seed);
        let ka = rand_elems(seed + 1000);
        // Viewing keys (X-Wing encapsulation key, 1,216 B). Real keys come from the SDK
        // (Phase 3); the program only hashes and logs them, so test bytes suffice here.
        let keys: Vec<u8> = (0..1216).map(|i| (i as u8) ^ (seed as u8)).collect();
        let (buf, _) = self.upload(buffer_kind::KEYS, &keys);
        let mut d = vec![tag::CONFIGURE_ACCOUNT];
        d.extend_from_slice(&elems_to_bytes(&spend_key_commitment(&sk)));
        let ix = self.ix(
            d,
            vec![
                AccountMeta::new(self.payer.pubkey(), true),
                AccountMeta::new_readonly(kp.pubkey(), true),
                AccountMeta::new_readonly(self.mint_cfg, false),
                AccountMeta::new(a(&acct), false),
                AccountMeta::new(buf, false),
                AccountMeta::new_readonly(SYSTEM, false),
            ],
        );
        let k2 = kp.insecure_clone();
        let cu = self.send(&[ix], &[&k2]).expect("configure");
        self.cu.insert("ConfigureAccount".into(), cu);
        // Auditor channel for the current epoch.
        let payload: Vec<u8> = vec![9u8; 1120];
        let (buf, _) = self.upload(buffer_kind::CHANNEL, &payload);
        let mut d = vec![tag::OPEN_AUDITOR_CHANNEL];
        d.extend_from_slice(&elems_to_bytes(&auditor_key_commitment(&ka)));
        d.extend_from_slice(&1u32.to_le_bytes());
        let ix = self.ix(
            d,
            vec![
                AccountMeta::new_readonly(kp.pubkey(), true),
                AccountMeta::new_readonly(self.mint_cfg, false),
                AccountMeta::new(a(&acct), false),
                AccountMeta::new(buf, false),
                AccountMeta::new(self.payer.pubkey(), false),
            ],
        );
        let cu = self.send(&[ix], &[&k2]).expect("auditor channel");
        self.cu.insert("OpenAuditorChannel".into(), cu);
        User { kp, acct: a(&acct), token, sk, ka, b: 0, r: [F::ZERO; 8], seed: [seed as u8; 32] }
    }

    fn account(&self, u: &User) -> ConfidentialAccount {
        ConfidentialAccount::load(&self.svm.get_account(&u.acct).unwrap().data).unwrap()
    }
    fn mint(&self) -> MintConfig {
        MintConfig::load(&self.svm.get_account(&self.mint_cfg).unwrap().data).unwrap()
    }

    fn ctx(&self, kind: u8, bound: &Address, epoch: u32, aux: &[u8; 32]) -> Digest {
        bytes_to_digest(&verifier::ctx_digest(&p3(&self.program), &p3(&self.underlying), kind, &p3(bound), epoch, aux)).unwrap()
    }

    fn deposit(&mut self, u: &User, amount: u64) -> u64 {
        let ix = self.deposit_ix(u, amount);
        let k = u.kp.insecure_clone();
        self.send(&[ix], &[&k]).expect("deposit")
    }

    fn deposit_ix(&self, u: &User, amount: u64) -> Instruction {
        let mut d = vec![tag::DEPOSIT];
        d.extend_from_slice(&amount.to_le_bytes());
        self.ix(
            d,
            vec![
                AccountMeta::new_readonly(u.kp.pubkey(), true),
                AccountMeta::new(self.mint_cfg, false),
                AccountMeta::new(u.acct, false),
                AccountMeta::new(u.token, false),
                AccountMeta::new_readonly(self.underlying, false),
                AccountMeta::new(self.vault, false),
                AccountMeta::new_readonly(TOKEN, false),
            ],
        )
    }

    /// Send and return the transaction's log lines (panics on failure).
    fn send_logs(&mut self, ixs: &[Instruction], extra: &[&Keypair]) -> Vec<String> {
        let mut signers: Vec<&Keypair> = vec![&self.payer];
        signers.extend_from_slice(extra);
        let tx = Transaction::new(&signers, Message::new(ixs, Some(&self.payer.pubkey())), self.svm.latest_blockhash());
        let r = self.svm.send_transaction(tx).expect("transaction");
        self.svm.expire_blockhash();
        r.logs
    }
}

/// Which verify session a proof-bearing instruction is sent with.
#[derive(Clone, Copy)]
enum Sess {
    /// Upload and verify `Prepared::proof` on-chain (the honest path).
    Verify,
    /// An already prepared session.
    Given(Address),
    /// No session at all: a fresh address that holds no account.
    None,
}

/// A prepared proof-bearing instruction (so attacks can tamper with pieces).
struct Prepared {
    proof: Vec<u8>,
    pubs: Vec<u8>,
    data: Vec<u8>,
}

fn pubs_bytes(p: &[F]) -> Vec<u8> {
    p.iter().flat_map(|x| (p3_field::PrimeField64::as_canonical_u64(x) as u32).to_le_bytes()).collect()
}

fn prepare_apply(env: &Env, u: &User, notes: &[(Digest, Option<Note>)], r_new: Rand) -> (Prepared, u64) {
    let dep = env.account(u).pending_deposits;
    prepare_apply_dep(env, u, notes, r_new, dep)
}

/// Apply proof over `notes` (in this order) and `deposit`; data `c_old | c_new | n | deposit |
/// decryptable_state` (D-042, D-080).
fn prepare_apply_dep(env: &Env, u: &User, notes: &[(Digest, Option<Note>)], r_new: Rand, deposit: u64) -> (Prepared, u64) {
    let w = ApplyWitness { sk: u.sk, b: u.b, r: u.r, r_new, notes: notes.to_vec(), deposit };
    let ds = dstate(u, w.new_balance(), &r_new);
    let ctx = env.ctx(buffer_kind::APPLY, &u.acct, 0, &verifier::ctx_aux(&ds, &[], &[]));
    let (t, p) = apply::honest_trace(&apply::machine(), &w, ctx);
    let proof = prove_kind(Kind::Apply, &params_for(Kind::Apply), t, &p, pqcb_circuits::config::os_seed());
    let pubs = pubs_bytes(&p);
    let mut d = vec![tag::APPLY_PENDING_BALANCE];
    d.extend_from_slice(&elems_to_bytes(&commit_balance(u.b, &u.r)));
    d.extend_from_slice(&elems_to_bytes(&w.public(ctx).c_new));
    d.push(notes.len() as u8);
    d.extend_from_slice(&deposit.to_le_bytes());
    d.extend_from_slice(&ds);
    (Prepared { proof, pubs, data: d }, w.new_balance())
}

fn session_for(env: &mut Env, kind: u8, pr: &Prepared, how: Sess) -> (Address, usize) {
    match how {
        Sess::Verify => env.verified(kind, &pr.proof, &pr.pubs, &pr.proof),
        Sess::Given(a) => (a, 0),
        Sess::None => (Address::new_unique(), 0),
    }
}

fn submit_apply(env: &mut Env, u: &User, pr: &Prepared, how: Sess) -> Result<u64, (Option<u32>, Vec<String>)> {
    let (sess, txs) = session_for(env, buffer_kind::APPLY, pr, how);
    env.tx_counts.insert("apply".into(), txs + 1);
    let ix = env.ix(
        pr.data.clone(),
        vec![
            AccountMeta::new_readonly(env.mint_cfg, false),
            AccountMeta::new(u.acct, false),
            AccountMeta::new(sess, false),
            AccountMeta::new(env.payer.pubkey(), true),
            AccountMeta::new_readonly(env.verifier, false),
            AccountMeta::new(env.session_refund(&sess), false),
        ],
    );
    env.send(&[ix], &[])
}

struct TransferOut {
    pr: Prepared,
    note: Note,
    cm: Digest,
    new_b: u64,
    r_new: Rand,
}

fn prepare_transfer(env: &Env, from: &User, to: &User, v: u64, seed: u64) -> TransferOut {
    prepare_transfer_payload(env, from, to, v, seed, &[0xABu8; 70]) // recipient AES-GCM payload (real one built by the SDK)
}

/// Transfer data `c_old | c_new | cm | ct_aud | recipient | decryptable_state | len | payload`;
/// the decryptable_state and the payload are bound through ctx (D-079).
fn prepare_transfer_payload(env: &Env, from: &User, to: &User, v: u64, seed: u64, payload: &[u8]) -> TransferOut {
    prepare_transfer_ctx(env, from, to, v, seed, payload, &[], None)
}

/// As `prepare_transfer_payload`; `ctx_override` replaces the program's ctx (attack tests only).
/// `channel`: the channel payload the transfer opens itself (D-082), empty for none.
#[allow(clippy::too_many_arguments)]
fn prepare_transfer_ctx(env: &Env, from: &User, to: &User, v: u64, seed: u64, payload: &[u8], channel: &[u8], ctx_override: Option<Digest>) -> TransferOut {
    let w = TransferWitness { sk: from.sk, b: from.b, r: from.r, v, r_new: rand_elems(seed), r_o: rand_elems(seed + 1), k_a: from.ka };
    let ds = dstate(from, w.new_balance(), &w.r_new);
    let ctx = ctx_override.unwrap_or_else(|| env.ctx(buffer_kind::TRANSFER, &to.acct, 1, &verifier::ctx_aux(&ds, payload, channel)));
    let (t, p) = transfer::honest_trace(&transfer::machine(), &w, ctx);
    let proof = prove_kind(Kind::Transfer, &params_for(Kind::Transfer), t, &p, pqcb_circuits::config::os_seed());
    let pubv = w.public(ctx);
    let mut d = vec![tag::TRANSFER];
    d.extend_from_slice(&elems_to_bytes(&pubv.c_old));
    d.extend_from_slice(&elems_to_bytes(&pubv.c_new));
    d.extend_from_slice(&elems_to_bytes(&pubv.cm));
    for x in pubv.ct_aud {
        d.extend_from_slice(&(p3_field::PrimeField64::as_canonical_u64(&x) as u32).to_le_bytes());
    }
    d.extend_from_slice(to.acct.as_ref());
    d.extend_from_slice(&ds);
    d.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    d.extend_from_slice(payload);
    TransferOut { pr: Prepared { proof, pubs: pubs_bytes(&p), data: d }, note: Note { v, r: w.r_o }, cm: pubv.cm, new_b: w.new_balance(), r_new: w.r_new }
}

fn transfer_ix(env: &Env, from: &User, to_acct: Address, pr: &Prepared, sess: Address, verifier: Address) -> Instruction {
    env.ix(
        pr.data.clone(),
        vec![
            AccountMeta::new_readonly(env.mint_cfg, false),
            AccountMeta::new(from.acct, false),
            AccountMeta::new(to_acct, false),
            AccountMeta::new(sess, false),
            AccountMeta::new(env.payer.pubkey(), true),
            AccountMeta::new_readonly(verifier, false),
            AccountMeta::new(env.session_refund(&sess), false),
        ],
    )
}

fn submit_transfer(env: &mut Env, from: &User, to_acct: Address, pr: &Prepared, how: Sess) -> Result<u64, (Option<u32>, Vec<String>)> {
    let (sess, txs) = session_for(env, buffer_kind::TRANSFER, pr, how);
    env.tx_counts.insert("transfer".into(), txs + 1);
    let ix = transfer_ix(env, from, to_acct, pr, sess, env.verifier);
    env.send(&[ix], &[])
}

fn prepare_withdraw(env: &Env, u: &User, v: u64, r_new: Rand, dest: &Address) -> Prepared {
    let w = WithdrawWitness { sk: u.sk, b: u.b, r: u.r, v, r_new };
    let ds = dstate(u, u.b - v, &r_new);
    let ctx = env.ctx(buffer_kind::WITHDRAW, dest, 0, &verifier::ctx_aux(&ds, &[], &[]));
    let (t, p) = withdraw::honest_trace(&withdraw::machine(), &w, ctx);
    let proof = prove_kind(Kind::Withdraw, &params_for(Kind::Withdraw), t, &p, pqcb_circuits::config::os_seed());
    let pubv = w.public(ctx);
    let mut d = vec![tag::WITHDRAW];
    d.extend_from_slice(&elems_to_bytes(&pubv.c_old));
    d.extend_from_slice(&elems_to_bytes(&pubv.c_new));
    d.extend_from_slice(&v.to_le_bytes());
    d.extend_from_slice(&ds);
    Prepared { proof, pubs: pubs_bytes(&p), data: d }
}

fn submit_withdraw(env: &mut Env, u: &User, pr: &Prepared, dest: &Address, how: Sess) -> Result<u64, (Option<u32>, Vec<String>)> {
    let (sess, txs) = session_for(env, buffer_kind::WITHDRAW, pr, how);
    env.tx_counts.insert("withdraw".into(), txs + 1);
    let ix = env.ix(
        pr.data.clone(),
        vec![
            AccountMeta::new(env.mint_cfg, false),
            AccountMeta::new(u.acct, false),
            AccountMeta::new(sess, false),
            AccountMeta::new(env.payer.pubkey(), true),
            AccountMeta::new_readonly(env.verifier, false),
            AccountMeta::new(env.vault, false),
            AccountMeta::new_readonly(env.vault_auth, false),
            AccountMeta::new(*dest, false),
            AccountMeta::new_readonly(env.underlying, false),
            AccountMeta::new_readonly(TOKEN, false),
            AccountMeta::new(env.session_refund(&sess), false),
        ],
    );
    env.send(&[ix], &[])
}

fn expect_err(r: Result<u64, (Option<u32>, Vec<String>)>, e: PqcbError) {
    match r {
        Ok(_) => panic!("expected {:?}, got success", e),
        Err((code, logs)) => {
            assert_eq!(code, Some(e as u32), "expected {:?}; logs: {:#?}", e, logs);
            // D-032: the failure path logs the error name next to the code.
            let line = format!("Program log: Error: {:?} ({})", e, e as u32);
            assert!(logs.contains(&line), "missing {:?}; logs: {:#?}", line, logs);
            assert_eq!(PqcbError::name(e as u32), format!("{:?}", e));
        }
    }
}

#[test]
fn zero_commitment_matches_circuits() {
    assert_eq!(pqcb_program::state::ZERO_COMMITMENT, ZERO_COMMITMENT_BYTES);
}

#[test]
fn full_flow_and_attack_lab() {
    let mut env = Env::new();
    env.init_mint(500); // 5% of the pool per hour
    let mut alice = env.new_user(1, 5_000_000);
    let mut bob = env.new_user(2, 0);
    let carol = env.new_user(3, 0);

    // Deposit 1,000,000 and apply it.
    let cu = env.deposit(&alice, 1_000_000);
    env.cu.insert("Deposit".into(), cu);
    assert_eq!(token_amount(&env.svm, &env.vault), 1_000_000);
    let r1 = rand_elems(11);
    let (pr, nb) = prepare_apply(&env, &alice, &[], r1);
    let cu = submit_apply(&mut env, &alice, &pr, Sess::Verify).expect("apply deposit");
    env.cu.insert("ApplyPendingBalance".into(), cu);
    alice.b = nb;
    alice.r = r1;
    assert_eq!(env.account(&alice).c, elems_to_bytes(&commit_balance(1_000_000, &r1)));

    // Transfer 250,000 to Bob.
    let t1 = prepare_transfer(&env, &alice, &bob, 250_000, 100);
    let cu = submit_transfer(&mut env, &alice, bob.acct, &t1.pr, Sess::Verify).expect("transfer");
    env.cu.insert("Transfer".into(), cu);

    alice.b = t1.new_b;
    alice.r = t1.r_new;
    assert_eq!(env.account(&bob).pending_count, 1);

    // Bob applies the note.
    let rb = rand_elems(22);
    let (pr, nb) = prepare_apply(&env, &bob, &[(t1.cm, Some(t1.note.clone()))], rb);
    submit_apply(&mut env, &bob, &pr, Sess::Verify).expect("bob apply");
    bob.b = nb;
    bob.r = rb;
    assert_eq!(bob.b, 250_000);
    assert_eq!(env.account(&bob).pending_count, 0);

    // Alice withdraws 40,000 (limit 5% of 1,000,000 = 50,000 per window).
    let rw = rand_elems(33);
    let w1 = prepare_withdraw(&env, &alice, 40_000, rw, &alice.token);
    let cu = submit_withdraw(&mut env, &alice, &w1, &alice.token.clone(), Sess::Verify).expect("withdraw");
    env.cu.insert("Withdraw".into(), cu);
    alice.b -= 40_000;
    alice.r = rw;
    assert_eq!(token_amount(&env.svm, &env.vault), 960_000);
    assert_eq!(env.mint().withdrawals_total, 40_000);

    let honest_tx_counts = env.tx_counts.clone();
    // ---------- attack lab ----------
    // 1. Tampered proof: one flipped byte. The on-chain verifier rejects the session
    //    (status Rejected), so the transfer finds no Verified session -> ProofInvalid.
    let t2 = prepare_transfer(&env, &alice, &bob, 1_000, 200);
    let mut bad = t2.pr.proof.clone();
    let mid = bad.len() / 2;
    bad[mid] ^= 1;
    let (bad_sess, _) = env.verified(buffer_kind::TRANSFER, &bad, &t2.pr.pubs, &t2.pr.proof);
    assert_eq!(env.session_status(&bad_sess), Some(3), "the verifier must reject a tampered proof");
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t2.pr, Sess::Given(bad_sess)), PqcbError::ProofInvalid);

    // 2. Replay the first transfer -> StaleCommitment.

    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t1.pr, Sess::Verify), PqcbError::StaleCommitment);

    // 3. Redirect a valid proof for Bob to Carol -> WrongRecipient.
    expect_err(submit_transfer(&mut env, &alice, carol.acct, &t2.pr, Sess::None), PqcbError::WrongRecipient);
    //    ...and if the attacker also rewrites the claimed recipient, the proof no longer matches.
    let mut redirected = Prepared { proof: t2.pr.proof.clone(), pubs: t2.pr.pubs.clone(), data: t2.pr.data.clone() };
    let off = 1 + 32 * 3 + 48;
    redirected.data[off..off + 32].copy_from_slice(carol.acct.as_ref());
    //    (the session is Verified for Bob's public values, which no longer match).
    let (t2_sess, _) = env.verified(buffer_kind::TRANSFER, &t2.pr.proof, &t2.pr.pubs, &t2.pr.proof);
    expect_err(submit_transfer(&mut env, &alice, carol.acct, &redirected, Sess::Given(t2_sess)), PqcbError::ProofInvalid);

    // 4. Drain beyond deposits (garbage proof, no verify session at all) -> CapExceeded, before
    //    the session is looked at.
    let mut drain = prepare_withdraw(&env, &alice, 10, rand_elems(44), &alice.token);
    drain.data[1 + 64..1 + 72].copy_from_slice(&2_000_000u64.to_le_bytes());
    drain.proof = vec![0u8; 64];
    expect_err(submit_withdraw(&mut env, &alice, &drain, &alice.token.clone(), Sess::None), PqcbError::CapExceeded);

    // 5. Withdraw too fast: a valid proof for 20,000 but only 8,000 left in this window -> RateLimited.
    let fast = prepare_withdraw(&env, &alice, 20_000, rand_elems(55), &alice.token);
    expect_err(submit_withdraw(&mut env, &alice, &fast, &alice.token.clone(), Sess::Verify), PqcbError::RateLimited);

    // The legitimate second transfer still works after all of that.
    // ---------- verify-session binding (replaces the attestation checks) ----------
    let t2s = env.verified(buffer_kind::TRANSFER, &t2.pr.proof, &t2.pr.pubs, &t2.pr.proof).0;
    // Wrong verifier program account (a program that is not MintConfig.verifier) -> InvalidAccount.
    let ix = transfer_ix(&env, &alice, bob.acct, &t2.pr, t2s, env.program);
    expect_err(env.send(&[ix], &[]), PqcbError::InvalidAccount);
    // Session authority must sign: another signer is refused (ProofInvalid).
    let other = Keypair::new();
    env.svm.airdrop(&other.pubkey(), 1_000_000_000).unwrap();
    let mut ix = transfer_ix(&env, &alice, bob.acct, &t2.pr, t2s, env.verifier);
    ix.accounts[4] = AccountMeta::new(other.pubkey(), true);
    expect_err(env.send(&[ix], &[&other]), PqcbError::ProofInvalid);
    // A session of another circuit kind with other public values -> ProofInvalid.
    let w_other = prepare_withdraw(&env, &alice, 1, rand_elems(66), &alice.token);
    let ws = env.verified(buffer_kind::WITHDRAW, &w_other.proof, &w_other.pubs, &w_other.proof).0;
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t2.pr, Sess::Given(ws)), PqcbError::ProofInvalid);
    // A session still Open (every chunk but the last landed) -> ProofInvalid.
    let (open_s, _) = env.open_session(buffer_kind::TRANSFER, &t2.pr.proof, &t2.pr.pubs, &t2.pr.proof);
    let cut = t2.pr.proof.len() - t2.pr.proof.len() % SV_CHUNK;
    let partial = t2.pr.proof[..cut].to_vec();
    env.verify_session(&open_s, &partial);
    assert_eq!(env.session_status(&open_s), Some(1), "a session with a missing chunk stays Open");
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t2.pr, Sess::Given(open_s)), PqcbError::ProofInvalid);
    // A session owned by another program (same bytes, wrong owner) -> InvalidAccount.
    let mut fake = env.svm.get_account(&t2s).unwrap();
    fake.owner = env.program;
    let fake_addr = Address::new_unique();
    env.svm.set_account(fake_addr, fake).unwrap();
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t2.pr, Sess::Given(fake_addr)), PqcbError::InvalidAccount);

    // The legitimate second transfer works with its Verified session, which it consumes.
    let cu = submit_transfer(&mut env, &alice, bob.acct, &t2.pr, Sess::Given(t2s)).expect("transfer 2");
    assert!(env.svm.get_account(&t2s).is_none_or(|a| a.lamports == 0), "the session is consumed (closed)");
    env.cu.insert("Transfer#2".into(), cu);

    // Freeze blocks a transfer.
    alice.b = t2.new_b;
    alice.r = t2.r_new;
    let mut d = vec![tag::FREEZE];
    d.truncate(1);
    let auth = env.authority.insecure_clone();
    let ix = env.ix(d, vec![AccountMeta::new_readonly(auth.pubkey(), true), AccountMeta::new_readonly(env.mint_cfg, false), AccountMeta::new(alice.acct, false)]);
    let cu = env.send(&[ix], &[&auth]).expect("freeze");
    env.cu.insert("Freeze".into(), cu);
    let t3 = prepare_transfer(&env, &alice, &bob, 1, 300);
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t3.pr, Sess::None), PqcbError::AccountFrozen);

    // Report.
    let report = serde_json::json!({ "cu_litesvm": env.cu, "tx_count_legacy_1232": honest_tx_counts, "chunk_bytes": SV_CHUNK });
    println!("PQCB_LITESVM_REPORT {}", report);
    // Merge into bench/results.json (the only source of metrics for UI/docs).
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/results.json");
    let mut root: serde_json::Value = std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_else(|| serde_json::json!({}));
    root["onchain"] = serde_json::json!({
        "source": "programs/pqcb/tests/flow.rs (LiteSVM 0.18.4, program built with cargo build-sbf)",
        "verification": "on-chain: streaming Plonky3 verifier program (target/deploy-verifier, SBPF v0), session consumed by the pqcb instruction (D-035)",
        "cu": env.cu,
        "tx_count_legacy_1232": honest_tx_counts,
        "tx_count_note": "uniform grid, chunks in proof order, cranks until Verified, then the pqcb instruction alone (no planner; the SDK's planned counts are in e2e_localnet)",
        "chunk_bytes": SV_CHUNK,
    });
    std::fs::write(path, serde_json::to_string_pretty(&root).unwrap() + "\n").unwrap();
}

/// Opening of `u`'s on-chain commitment read from its decryptable_state with the seed alone
/// (what `restoreAccount` does, D-080). Err if it does not decrypt or does not open C.
fn restore_opening(env: &Env, u: &User) -> Result<(u64, Rand), String> {
    let acc = env.account(u);
    let key = pqcb_crypto::balance_key(&u.seed, &u.acct.to_bytes());
    let (b, r) = pqcb_crypto::open_balance(&key, &u.acct.to_bytes(), &acc.c, &acc.decryptable_state).map_err(|e| format!("{e:?}"))?;
    let r = r.map(F::from_u32);
    if elems_to_bytes(&commit_balance(b, &r)) != acc.c {
        return Err("does not open C".into());
    }
    Ok((b, r))
}

fn set_inbox(env: &mut Env, signer: &Keypair, acct: Address, policy: u8, allow: &[Address]) -> Result<u64, (Option<u32>, Vec<String>)> {
    let mut d = vec![tag::SET_INBOX_POLICY, policy, allow.len() as u8];
    for k in allow {
        d.extend_from_slice(k.as_ref());
    }
    let ix = env.ix(d, vec![AccountMeta::new_readonly(signer.pubkey(), true), AccountMeta::new(acct, false)]);
    let k = signer.insecure_clone();
    env.send(&[ix], &[&k])
}

/// Stage 4 (D-079, D-080, D-081). Every non-proof byte of a proof-bearing instruction is bound
/// through ctx: a payload or decryptable_state swapped after proving is rejected, and a proof
/// made under the v1 ctx label cannot be consumed. The decryptable_state written by apply,
/// transfer and withdraw restores the opening from the seed alone; a tampered one is detected.
/// The inbox policy rejects blocked senders even with a valid Verified session.
#[test]
fn stage4_ctx_binding_decryptable_state_inbox() {
    let mut env = Env::new();
    env.init_mint(10_000);
    let mut alice = env.new_user(1, 5_000_000);
    let mut bob = env.new_user(2, 0);
    let carol = env.new_user(3, 0);

    // Fresh account: all-zero decryptable_state, C = H(0, 0).
    let acc = env.account(&alice);
    assert_eq!(acc.decryptable_state, [0u8; 68]);
    assert_eq!((acc.inbox_policy, acc.allow_count), (pqcb_program::state::inbox::OPEN, 0));
    assert_eq!(ConfidentialAccount::LEN, 700);

    deposit_and_apply(&mut env, &mut alice, 1_000_000, 11);
    assert_eq!(restore_opening(&env, &alice).unwrap(), (alice.b, alice.r), "apply writes the decryptable_state");

    // ---------- A1: payload and decryptable_state bound through ctx ----------
    let payload = [0x11u8; 61];
    let t1 = prepare_transfer_payload(&env, &alice, &bob, 250_000, 100, &payload);
    let (s1, _) = env.verified(buffer_kind::TRANSFER, &t1.pr.proof, &t1.pr.pubs, &t1.pr.proof);
    let ds_off = 1 + 32 * 3 + 48 + 32;
    let pl_off = ds_off + 68 + 2;
    // Payload swapped after proving (same length) -> ProofInvalid.
    let mut swapped = Prepared { proof: t1.pr.proof.clone(), pubs: t1.pr.pubs.clone(), data: t1.pr.data.clone() };
    swapped.data[pl_off..pl_off + 61].copy_from_slice(&[0x22u8; 61]);
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &swapped, Sess::Given(s1)), PqcbError::ProofInvalid);
    // Payload of another length -> ProofInvalid.
    let mut longer = Prepared { proof: t1.pr.proof.clone(), pubs: t1.pr.pubs.clone(), data: t1.pr.data[..pl_off - 2].to_vec() };
    longer.data.extend_from_slice(&62u16.to_le_bytes());
    longer.data.extend_from_slice(&[0x11u8; 62]);
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &longer, Sess::Given(s1)), PqcbError::ProofInvalid);
    // Sender's decryptable_state swapped after proving (a valid seal of another opening) -> ProofInvalid.
    let mut ds_swap = Prepared { proof: t1.pr.proof.clone(), pubs: t1.pr.pubs.clone(), data: t1.pr.data.clone() };
    ds_swap.data[ds_off..ds_off + 68].copy_from_slice(&dstate(&alice, 999, &rand_elems(7)));
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &ds_swap, Sess::Given(s1)), PqcbError::ProofInvalid);

    // ---------- A3: inbox policy, checked before the (valid) proof ----------
    // Only the owner can set it; malformed policies are refused.
    expect_err(set_inbox(&mut env, &carol.kp, bob.acct, 2, &[]), PqcbError::Unauthorized);
    let bob_kp = bob.kp.insecure_clone();
    expect_err(set_inbox(&mut env, &bob_kp, bob.acct, 3, &[]), PqcbError::InvalidInstruction);
    expect_err(set_inbox(&mut env, &bob_kp, bob.acct, 1, &[carol.kp.pubkey(); 5]), PqcbError::InvalidInstruction);
    expect_err(set_inbox(&mut env, &bob_kp, bob.acct, 0, &[carol.kp.pubkey()]), PqcbError::InvalidInstruction);
    // Duplicate allowlist entries and trailing bytes after the list are refused (4.R N2).
    expect_err(set_inbox(&mut env, &bob_kp, bob.acct, 1, &[carol.kp.pubkey(), alice.kp.pubkey(), carol.kp.pubkey()]), PqcbError::InvalidInstruction);
    for tail in [&[0u8][..], &[0u8; 32][..]] {
        let mut d = vec![tag::SET_INBOX_POLICY, 1, 1];
        d.extend_from_slice(carol.kp.pubkey().as_ref());
        d.extend_from_slice(tail);
        let ix = env.ix(d, vec![AccountMeta::new_readonly(bob_kp.pubkey(), true), AccountMeta::new(bob.acct, false)]);
        expect_err(env.send(&[ix], &[&bob_kp]), PqcbError::InvalidInstruction);
        let mut d = vec![tag::SET_INBOX_POLICY, 2, 0];
        d.extend_from_slice(tail);
        let ix = env.ix(d, vec![AccountMeta::new_readonly(bob_kp.pubkey(), true), AccountMeta::new(bob.acct, false)]);
        expect_err(env.send(&[ix], &[&bob_kp]), PqcbError::InvalidInstruction);
    }
    assert_eq!(env.account(&bob).inbox_policy, pqcb_program::state::inbox::OPEN, "refused policies change nothing");
    // Closed rejects every sender.
    let cu_policy = set_inbox(&mut env, &bob_kp, bob.acct, 2, &[]).expect("set Closed");
    env.cu.insert("SetInboxPolicy".into(), cu_policy);
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t1.pr, Sess::Given(s1)), PqcbError::InboxClosed);
    // AllowList without Alice rejects her.
    set_inbox(&mut env, &bob_kp, bob.acct, 1, &[carol.kp.pubkey()]).expect("set AllowList [carol]");
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t1.pr, Sess::Given(s1)), PqcbError::SenderNotAllowed);
    // AllowList with Alice admits her: the same Verified session is consumed.
    set_inbox(&mut env, &bob_kp, bob.acct, 1, &[carol.kp.pubkey(), alice.kp.pubkey()]).expect("set AllowList [carol, alice]");
    let acc = env.account(&bob);
    assert_eq!((acc.inbox_policy, acc.allow_count, acc.allowlist[1]), (1, 2, p3(&alice.kp.pubkey())));
    let cu = submit_transfer(&mut env, &alice, bob.acct, &t1.pr, Sess::Given(s1)).expect("allowed transfer");
    env.cu.insert("Transfer (stage4)".into(), cu);
    alice.b = t1.new_b;
    alice.r = t1.r_new;
    assert_eq!(env.account(&bob).pending_count, 1);

    // ---------- A2: seed-only restore after a transfer; tampered state detected ----------
    assert_eq!(restore_opening(&env, &alice).unwrap(), (750_000, t1.r_new), "transfer writes the sender's decryptable_state");
    let mut tampered = env.svm.get_account(&alice.acct).unwrap();
    let ds_at = ConfidentialAccount::LEN - 68 - 2 - 32 * 4;
    tampered.data[ds_at + 20] ^= 1;
    let alice_view = env.svm.get_account(&alice.acct).unwrap();
    env.svm.set_account(alice.acct, tampered).unwrap();
    assert!(restore_opening(&env, &alice).is_err(), "a tampered decryptable_state must not restore");
    // A decryptable_state copied from another account does not open this one either.
    let bob_state = env.account(&bob).decryptable_state;
    let mut copied = alice_view.clone();
    copied.data[ds_at..ds_at + 68].copy_from_slice(&bob_state);
    env.svm.set_account(alice.acct, copied).unwrap();
    assert!(restore_opening(&env, &alice).is_err());
    env.svm.set_account(alice.acct, alice_view).unwrap();
    assert!(restore_opening(&env, &alice).is_ok());

    // ---------- A1: a proof made under the v1 ctx label is refused ----------
    let v1 = solana_program::keccak::hashv(&[b"pqcb/ctx/v1", env.program.as_ref(), env.underlying.as_ref(), &[buffer_kind::TRANSFER], bob.acct.as_ref(), &1u32.to_le_bytes()]).to_bytes();
    let mut v1c = [0u8; 32];
    for i in 0..8 {
        let w = u32::from_le_bytes(v1[4 * i..4 * i + 4].try_into().unwrap()) % verifier::P;
        v1c[4 * i..4 * i + 4].copy_from_slice(&w.to_le_bytes());
    }
    let old = prepare_transfer_ctx(&env, &alice, &bob, 1_000, 200, &payload, &[], Some(bytes_to_digest(&v1c).unwrap()));
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &old.pr, Sess::Verify), PqcbError::ProofInvalid);

    // ---------- withdraw and apply: decryptable_state bound and written ----------
    let rw = rand_elems(33);
    let w1 = prepare_withdraw(&env, &alice, 40_000, rw, &alice.token);
    let (ws, _) = env.verified(buffer_kind::WITHDRAW, &w1.proof, &w1.pubs, &w1.proof);
    let mut w_swap = Prepared { proof: w1.proof.clone(), pubs: w1.pubs.clone(), data: w1.data.clone() };
    let n = w_swap.data.len();
    w_swap.data[n - 68..].copy_from_slice(&dstate(&alice, 1, &rand_elems(8)));
    expect_err(submit_withdraw(&mut env, &alice, &w_swap, &alice.token.clone(), Sess::Given(ws)), PqcbError::ProofInvalid);
    submit_withdraw(&mut env, &alice, &w1, &alice.token.clone(), Sess::Given(ws)).expect("withdraw");
    alice.b -= 40_000;
    alice.r = rw;
    assert_eq!(restore_opening(&env, &alice).unwrap(), (710_000, rw), "withdraw writes the decryptable_state");

    let rb = rand_elems(22);
    let (pr, nb) = prepare_apply(&env, &bob, &[(t1.cm, Some(t1.note.clone()))], rb);
    let (as_, _) = env.verified(buffer_kind::APPLY, &pr.proof, &pr.pubs, &pr.proof);
    let mut a_swap = Prepared { proof: pr.proof.clone(), pubs: pr.pubs.clone(), data: pr.data.clone() };
    let n = a_swap.data.len();
    a_swap.data[n - 68] ^= 1;
    expect_err(submit_apply(&mut env, &bob, &a_swap, Sess::Given(as_)), PqcbError::ProofInvalid);
    submit_apply(&mut env, &bob, &pr, Sess::Given(as_)).expect("bob apply");
    bob.b = nb;
    bob.r = rb;
    assert_eq!(restore_opening(&env, &bob).unwrap(), (250_000, rb));

    // Report (merged by A5 into stage4."4.A").
    let report = serde_json::json!({ "cu_litesvm": env.cu, "confidential_account_len": ConfidentialAccount::LEN });
    println!("PQCB_STAGE4_REPORT {}", report);
}

/// Stage 4.A4 (D-082): the first transfer opens the channel itself. The CHANNEL buffer's bytes are
/// bound through ctx, logged as ChannelOpened next to Transferred, and the buffer is closed; no
/// owner signature is involved. A buffer with other bytes, a missing buffer, a wrong refund
/// address or a buffer of another kind are rejected.
#[test]
fn stage4_channel_opened_inside_transfer() {
    let mut env = Env::new();
    env.init_mint(10_000);
    let mut alice = env.new_user(1, 5_000_000);
    let bob = env.new_user(2, 0);
    deposit_and_apply(&mut env, &mut alice, 1_000_000, 11);
    let channel: Vec<u8> = (0..1169u32).map(|i| (i * 7) as u8).collect();
    let payload = [0x33u8; 61];
    let t = prepare_transfer_ctx(&env, &alice, &bob, 100_000, 100, &payload, &channel, None);
    let (sess, _) = env.verified(buffer_kind::TRANSFER, &t.pr.proof, &t.pr.pubs, &t.pr.proof);
    let with = |env: &Env, buf: Address, dest: Address| {
        let mut ix = transfer_ix(env, &alice, bob.acct, &t.pr, sess, env.verifier);
        ix.accounts.push(AccountMeta::new(buf, false));
        ix.accounts.push(AccountMeta::new(dest, false));
        ix
    };
    let refund = env.refund_addr();
    // Buffer holding other bytes -> ProofInvalid.
    let mut other = channel.clone();
    other[0] ^= 1;
    let (bad_buf, _) = env.upload(buffer_kind::CHANNEL, &other);
    let ix = with(&env, bad_buf, refund);
    expect_err(env.send(&[ix], &[]), PqcbError::ProofInvalid);
    // No buffer: the proof's ctx covers a channel the instruction does not carry -> ProofInvalid.
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t.pr, Sess::Given(sess)), PqcbError::ProofInvalid);
    // Buffer without its refund account -> NotEnoughAccountKeys (not a pqcb error code).
    let (buf, _) = env.upload(buffer_kind::CHANNEL, &channel);
    let mut ix = with(&env, buf, refund);
    ix.accounts.pop();
    assert!(env.send(&[ix], &[]).is_err());
    // Wrong refund address -> Unauthorized; buffer of another kind -> InvalidAccount.
    let ix = with(&env, buf, bob.acct);
    expect_err(env.send(&[ix], &[]), PqcbError::Unauthorized);
    let (keys_buf, _) = env.upload(buffer_kind::KEYS, &channel);
    let ix = with(&env, keys_buf, refund);
    expect_err(env.send(&[ix], &[]), PqcbError::InvalidAccount);
    // Honest: one instruction consumes the session, logs ChannelOpened then Transferred, closes the buffer.
    let ix = with(&env, buf, refund);
    let logs = env.send_logs(&[ix], &[]);
    let datas: Vec<&String> = logs.iter().filter(|l| l.starts_with("Program data: ")).collect();
    let tag_of = |l: &str| l.split(' ').nth(3).map(|x| x.to_string());
    assert_eq!(datas.len(), 2, "{logs:#?}");
    assert_eq!(tag_of(datas[0]).as_deref(), Some("Ag=="), "ChannelOpened (event 2) first");
    assert_eq!(tag_of(datas[1]).as_deref(), Some("BQ=="), "Transferred (event 5) second");
    assert!(env.svm.get_account(&buf).is_none_or(|a| a.lamports == 0), "the channel buffer is closed");
    assert_eq!(env.account(&bob).pending_count, 1);
    alice.b = t.new_b;
    alice.r = t.r_new;
    assert_eq!(restore_opening(&env, &alice).unwrap(), (900_000, t.r_new));
}

/// Send a transfer `from -> to` with its own verified session and update the sender's wallet state.
fn send_transfer(env: &mut Env, from: &mut User, to: &User, v: u64, seed: u64) -> TransferOut {
    let t = prepare_transfer(env, from, to, v, seed);
    submit_transfer(env, from, to.acct, &t.pr, Sess::Verify).expect("transfer");
    from.b = t.new_b;
    from.r = t.r_new;
    t
}

fn deposit_and_apply(env: &mut Env, u: &mut User, amount: u64, seed: u64) {
    env.deposit(u, amount);
    let r = rand_elems(seed);
    let (pr, nb) = prepare_apply(env, u, &[], r);
    submit_apply(env, u, &pr, Sess::Verify).expect("apply deposit");
    u.b = nb;
    u.r = r;
}

fn assert_pending(env: &Env, u: &User, cms: &[Digest], applied: u64, deposits: u64) {
    let acc = env.account(u);
    assert_eq!(acc.pending_count, cms.len() as u64, "pending count");
    assert_eq!(acc.applied_count, applied, "applied count");
    assert_eq!(acc.pending_deposits, deposits, "pending deposits");
    for (i, slot) in acc.pending.iter().enumerate() {
        let want = cms.get(i).map(elems_to_bytes).unwrap_or([0u8; 32]);
        assert_eq!(*slot, want, "pending slot {i}");
    }
}

/// Stage 2a (D-042): an Apply proof stays valid when notes and deposits land during its upload;
/// it applies exactly the stored prefix it was proved against. Plus the cap and the negative cases
/// (skip, reorder, forged note, double apply, more than pending, deposit not bound).
#[test]
fn apply_pending_slots_race_and_negatives() {
    let mut env = Env::new();
    env.init_mint(10_000);
    let mut alice = env.new_user(1, 5_000_000);
    let mut bob = env.new_user(2, 300_000);
    let mut carol = env.new_user(3, 5_000_000);
    deposit_and_apply(&mut env, &mut alice, 2_000_000, 11);

    // ---- deposit-only Apply with a deposit landing mid-upload ----
    env.deposit(&carol, 500_000);
    let rc = rand_elems(12);
    let (pr, nb) = prepare_apply(&env, &carol, &[], rc);
    let (sess, _) = env.verified(buffer_kind::APPLY, &pr.proof, &pr.pubs, &pr.proof);
    env.deposit(&carol, 100_000); // lands after the proof was made and uploaded
    submit_apply(&mut env, &carol, &pr, Sess::Given(sess)).expect("deposit apply survives a mid-upload deposit");
    carol.b = nb;
    carol.r = rc;
    assert_eq!(carol.b, 500_000);
    assert_pending(&env, &carol, &[], 0, 100_000);
    let rc = rand_elems(13);
    let (pr, nb) = prepare_apply(&env, &carol, &[], rc);
    submit_apply(&mut env, &carol, &pr, Sess::Verify).expect("late deposit applies next time");
    carol.b = nb;
    carol.r = rc;
    assert_eq!(carol.b, 600_000);
    assert_pending(&env, &carol, &[], 0, 0);

    // ---- the race: Bob's Apply over [t1]; a transfer and a deposit land during its upload ----
    let t1 = send_transfer(&mut env, &mut alice, &bob, 100_000, 100);
    assert_pending(&env, &bob, &[t1.cm], 0, 0);
    let rb = rand_elems(21);
    let (pr, nb) = prepare_apply(&env, &bob, &[(t1.cm, Some(t1.note.clone()))], rb);
    let (sess, _) = env.open_session(buffer_kind::APPLY, &pr.proof, &pr.pubs, &pr.proof);
    let t2 = send_transfer(&mut env, &mut carol, &bob, 50_000, 200); // lands mid-upload
    env.verify_session(&sess, &pr.proof);
    assert_eq!(env.session_status(&sess), Some(2), "Bob's apply session is Verified");
    env.deposit(&bob, 20_000); // lands after the upload, before the final transaction
    assert_pending(&env, &bob, &[t1.cm, t2.cm], 0, 20_000);
    submit_apply(&mut env, &bob, &pr, Sess::Given(sess)).expect("apply survives notes and deposits that land during its upload");
    bob.b = nb;
    bob.r = rb;
    assert_eq!(bob.b, 100_000);
    assert_eq!(env.account(&bob).c, elems_to_bytes(&commit_balance(100_000, &rb)));
    assert_pending(&env, &bob, &[t2.cm], 1, 20_000);
    // The late arrivals apply next time.
    let rb = rand_elems(22);
    let (pr, nb) = prepare_apply(&env, &bob, &[(t2.cm, Some(t2.note.clone()))], rb);
    submit_apply(&mut env, &bob, &pr, Sess::Verify).expect("late arrivals apply next time");
    bob.b = nb;
    bob.r = rb;
    assert_eq!(bob.b, 170_000);
    assert_pending(&env, &bob, &[], 2, 0);

    // ---- negatives with two pending notes [t3, t4] and a pending deposit ----
    let t3 = send_transfer(&mut env, &mut alice, &bob, 10_000, 300);
    let t4 = send_transfer(&mut env, &mut carol, &bob, 20_000, 400);
    env.deposit(&bob, 5_000);
    assert_pending(&env, &bob, &[t3.cm, t4.cm], 2, 5_000);
    let n3 = (t3.cm, Some(t3.note.clone()));
    let n4 = (t4.cm, Some(t4.note.clone()));
    let r = rand_elems(31);
    // Skip: prove only the second note -> the rebuilt public values hold t3 in slot 1.
    let (skip, _) = prepare_apply_dep(&env, &bob, std::slice::from_ref(&n4), r, 5_000);
    expect_err(submit_apply(&mut env, &bob, &skip, Sess::Verify), PqcbError::ProofInvalid);
    // Reorder: [t4, t3].
    let (reorder, _) = prepare_apply_dep(&env, &bob, &[n4.clone(), n3.clone()], r, 5_000);
    expect_err(submit_apply(&mut env, &bob, &reorder, Sess::Verify), PqcbError::ProofInvalid);
    // Forged note: a commitment Bob can open but nobody sent.
    let fake = Note { v: 1_000_000, r: rand_elems(999) };
    let (forged, _) = prepare_apply_dep(&env, &bob, &[(commit_note(fake.v, &fake.r), Some(fake))], r, 5_000);
    expect_err(submit_apply(&mut env, &bob, &forged, Sess::Verify), PqcbError::ProofInvalid);
    // A forged note appended after the real ones (n = 3 > 2 pending) -> PendingMismatch.
    let fake = Note { v: 1_000_000, r: rand_elems(998) };
    let (beyond, _) = prepare_apply_dep(&env, &bob, &[n3.clone(), n4.clone(), (commit_note(fake.v, &fake.r), Some(fake))], r, 5_000);
    expect_err(submit_apply(&mut env, &bob, &beyond, Sess::None), PqcbError::PendingMismatch);
    // Deposit above what is pending -> PendingMismatch.
    let (too_much, _) = prepare_apply_dep(&env, &bob, std::slice::from_ref(&n3), r, 5_001);
    expect_err(submit_apply(&mut env, &bob, &too_much, Sess::None), PqcbError::PendingMismatch);
    // Deposit not bound: the proof folds 5,000 but the instruction claims 0 -> ProofInvalid.
    let (mut dep_lie, _) = prepare_apply_dep(&env, &bob, std::slice::from_ref(&n3), r, 5_000);
    dep_lie.data[1 + 65..1 + 73].copy_from_slice(&0u64.to_le_bytes());
    expect_err(submit_apply(&mut env, &bob, &dep_lie, Sess::Verify), PqcbError::ProofInvalid);
    // Count not bound: proof over [t3], instruction says n = 2 (t4's slot would be removed unpaid).
    let (mut n_lie, _) = prepare_apply_dep(&env, &bob, std::slice::from_ref(&n3), r, 5_000);
    n_lie.data[1 + 64] = 2;
    expect_err(submit_apply(&mut env, &bob, &n_lie, Sess::Verify), PqcbError::ProofInvalid);
    assert_pending(&env, &bob, &[t3.cm, t4.cm], 2, 5_000);

    // Honest prefix: apply only t3 (max = 1) and the deposit; t4 stays pending.
    let (prefix, nb) = prepare_apply_dep(&env, &bob, std::slice::from_ref(&n3), r, 5_000);
    let (prefix_sess, _) = env.verified(buffer_kind::APPLY, &prefix.proof, &prefix.pubs, &prefix.proof);
    let replay_sess = env.verified(buffer_kind::APPLY, &prefix.proof, &prefix.pubs, &prefix.proof).0;
    submit_apply(&mut env, &bob, &prefix, Sess::Given(prefix_sess)).expect("apply a prefix");
    bob.b = nb;
    bob.r = r;
    assert_eq!(bob.b, 185_000);
    assert_pending(&env, &bob, &[t4.cm], 3, 0);
    // Double apply: the same proof again, with a fresh verified session -> StaleCommitment.
    expect_err(submit_apply(&mut env, &bob, &prefix, Sess::Given(replay_sess)), PqcbError::StaleCommitment);
    assert_pending(&env, &bob, &[t4.cm], 3, 0);
    // A note the owner cannot open is consumed as skipped (not credited) and cannot come back.
    let r = rand_elems(32);
    let (skipped, nb) = prepare_apply_dep(&env, &bob, &[(t4.cm, None)], r, 0);
    submit_apply(&mut env, &bob, &skipped, Sess::Verify).expect("apply with a skipped note");
    bob.b = nb;
    bob.r = r;
    assert_eq!(bob.b, 185_000);
    assert_pending(&env, &bob, &[], 4, 0);

    // ---- cap: arrivals during an Apply count against the 8 slots until it lands ----
    let mut sent = Vec::new();
    for i in 0..3 {
        sent.push(send_transfer(&mut env, &mut alice, &bob, 1_000 + i, 500 + 10 * i));
    }
    let r = rand_elems(41);
    let first3: Vec<_> = sent.iter().map(|t| (t.cm, Some(t.note.clone()))).collect();
    let (pr, nb) = prepare_apply(&env, &bob, &first3, r);
    let (sess, _) = env.verified(buffer_kind::APPLY, &pr.proof, &pr.pubs, &pr.proof);
    for i in 3..8 {
        sent.push(send_transfer(&mut env, &mut alice, &bob, 1_000 + i, 500 + 10 * i));
    }
    let ninth = prepare_transfer(&env, &alice, &bob, 9, 600);
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &ninth.pr, Sess::Verify), PqcbError::PendingFull);
    submit_apply(&mut env, &bob, &pr, Sess::Given(sess)).expect("apply with a full queue");
    bob.b = nb;
    bob.r = r;
    let cms: Vec<Digest> = sent[3..].iter().map(|t| t.cm).collect();
    assert_pending(&env, &bob, &cms, 7, 0);
    // Room again: the ninth transfer (same proof, sender state unchanged) now lands.
    submit_transfer(&mut env, &alice, bob.acct, &ninth.pr, Sess::Verify).expect("transfer after the apply freed slots");
    alice.b = ninth.new_b;
    alice.r = ninth.r_new;
    let mut cms = cms;
    cms.push(ninth.cm);
    assert_pending(&env, &bob, &cms, 7, 0);
    assert_eq!(bob.b, 185_000 + 1_000 + 1_001 + 1_002);
    assert_eq!(env.account(&bob).c, elems_to_bytes(&commit_balance(bob.b, &bob.r)));
}

fn b64(b: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut o = String::new();
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for (i, sh) in [18, 12, 6, 0].into_iter().enumerate() {
            o.push(if i <= c.len() { T[(n >> sh & 63) as usize] as char } else { '=' });
        }
    }
    o
}

/// Event attribution (D-046, sdk/src/events.ts). Any program can call `sol_log_data`, so a
/// "Program data:" line that starts with "pqcb" and names real pqcb accounts is easy to forge.
/// Here a second program (programs/test-log-spoof, never deployed) writes a pqcb-formatted
/// ChannelOpened(Alice → Bob) in a transaction that lists Bob's account (so it shows up in Bob's
/// signature history), once alone and once next to a real pqcb Deposit. The transactions succeed;
/// the SDK must ignore the forged lines. With PQCB_WRITE_FIXTURES=1 the real logs are written to
/// sdk/test/fixtures/event-spoof.json, which sdk/test/events.test.mjs parses.
#[test]
fn event_spoof_from_another_program() {
    let mut env = Env::new();
    let spoof = Address::new_unique();
    env.svm
        .add_program_from_file(spoof, concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy-spoof/pqcb_test_log_spoof.so"))
        .expect("build the spoof program first: pnpm build:program");
    env.init_mint(0);
    let alice = env.new_user(301, 1_000_000);
    let bob = env.new_user(302, 0);

    let payload = [vec![2u8], vec![0x5a; 1168]].concat(); // looks like a v2 channel payload
    let fields: [&[u8]; 5] = [b"pqcb", &[util::event::CHANNEL_OPENED], alice.acct.as_ref(), bob.acct.as_ref(), &payload];
    let mut data = Vec::new();
    for f in fields {
        data.extend_from_slice(&(f.len() as u16).to_le_bytes());
        data.extend_from_slice(f);
    }
    let spoof_ix = Instruction { program_id: spoof, accounts: vec![AccountMeta::new_readonly(bob.acct, false)], data };
    let forged_line = format!("Program data: {}", fields.iter().map(|f| b64(f)).collect::<Vec<_>>().join(" "));

    let alone = env.send_logs(std::slice::from_ref(&spoof_ix), &[]);
    let dep = env.deposit_ix(&alice, 1_000);
    let real = env.send_logs(&[dep], &[&alice.kp.insecure_clone()]);
    let dep = env.deposit_ix(&alice, 2_000);
    let mixed = env.send_logs(&[dep, spoof_ix], &[&alice.kp.insecure_clone()]);

    // The forged line is in the logs of both successful spoof transactions, byte for byte what
    // pqcb's own `emit` would write, and it was written while the spoof program ran.
    for logs in [&alone, &mixed] {
        let i = logs.iter().position(|l| *l == forged_line).expect("forged pqcb line in the logs");
        let inv = logs[..i].iter().rposition(|l| l.ends_with(" invoke [1]")).unwrap();
        assert_eq!(logs[inv], format!("Program {spoof} invoke [1]"));
        assert!(logs.iter().any(|l| *l == format!("Program {spoof} success")));
    }
    assert!(real.iter().any(|l| *l == format!("Program {} success", env.program)));
    assert!(mixed.iter().any(|l| *l == format!("Program {} invoke [1]", env.program)));
    println!("spoof logs (alone):\n  {}", alone.join("\n  "));

    if std::env::var("PQCB_WRITE_FIXTURES").is_ok() {
        let j = serde_json::json!({
            "_comment": "Real LiteSVM logs from programs/pqcb/tests/flow.rs event_spoof_from_another_program (PQCB_WRITE_FIXTURES=1). spoofProgram is programs/test-log-spoof.",
            "program": env.program.to_string(),
            "spoofProgram": spoof.to_string(),
            "alice": alice.acct.to_string(),
            "bob": bob.acct.to_string(),
            "logs": { "spoofAlone": alone, "realDeposit": real, "depositAndSpoof": mixed },
        });
        std::fs::write(concat!(env!("CARGO_MANIFEST_DIR"), "/../../sdk/test/fixtures/event-spoof.json"), serde_json::to_string_pretty(&j).unwrap() + "\n").unwrap();
    }
}

/// Verifier instruction error Unauthorized (bench/verifier-cu/streaming/src/processor.rs: 0x5600 + 3).
const SV_UNAUTHORIZED: u32 = 0x5603;

fn expect_missing_signature(r: Result<u64, (Option<u32>, Vec<String>)>) {
    match r {
        Ok(_) => panic!("expected MissingRequiredSignature, got success"),
        Err((code, logs)) => {
            assert_eq!(code, None, "logs: {:#?}", logs);
            assert!(logs.iter().any(|l| l.contains("missing required signature")), "logs: {:#?}", logs);
        }
    }
}

/// Stage 2c (D-048): a per-operation session key is a fresh keypair that pays fees and rent and is
/// the verify-session authority. It runs apply / transfer / withdraw without the owner's signature
/// (spend authority is the proof), and can do nothing else: owner-only instructions, another key's
/// verify session and another payer's proof buffer are refused; it cannot redirect a transfer or a
/// withdraw. The removed OpenChannel tag (3, D-082) is rejected whoever signs.
#[test]
fn session_key_powers() {
    let mut env = Env::new();
    env.init_mint(10_000);
    let mut alice = env.new_user(1, 5_000_000);
    let mut bob = env.new_user(2, 300_000);
    let carol = env.new_user(3, 0);
    env.deposit(&alice, 1_000_000);
    env.deposit(&bob, 100_000);
    let main = env.payer.insecure_clone();
    let (s_a, s_b) = (Keypair::new(), Keypair::new());
    for k in [&s_a, &s_b] {
        env.svm.airdrop(&k.pubkey(), 50_000_000_000).unwrap();
    }
    let sa = s_a.pubkey();

    // 1. Apply: the session key is fee payer and session authority; Alice does not sign.
    env.payer = s_a.insecure_clone();
    let r1 = rand_elems(11);
    let (pr, nb) = prepare_apply(&env, &alice, &[], r1);
    submit_apply(&mut env, &alice, &pr, Sess::Verify).expect("apply signed only by the session key");
    alice.b = nb;
    alice.r = r1;

    // 2. Owner-only instructions with the session key as the signer: Unauthorized.
    let mut dep = env.deposit_ix(&alice, 1);
    dep.accounts[0] = AccountMeta::new_readonly(sa, true);
    expect_err(env.send(&[dep], &[]), PqcbError::Unauthorized);
    let (buf, _) = env.upload(buffer_kind::CHANNEL, &[5u8; 1169]);
    let prog = env.program;
    let open = |owner: Address, signer: bool, payer: Address| {
        Instruction {
            program_id: prog,
            accounts: vec![AccountMeta::new_readonly(owner, signer), AccountMeta::new_readonly(alice.acct, false), AccountMeta::new_readonly(bob.acct, false), AccountMeta::new(buf, false), AccountMeta::new(payer, false)],
            data: vec![tag::REMOVED_OPEN_CHANNEL],
        }
    };
    // Tag 3 (OpenChannel) no longer exists: refused as InvalidInstruction with the session key, the
    // owner or the owner paying; the buffer is untouched.
    let alice_kp = alice.kp.insecure_clone();
    let buf_rent = env.svm.get_account(&buf).unwrap().lamports;
    let (o_sess, o_owner, o_owner_pays) = (open(sa, true, sa), open(alice.kp.pubkey(), true, sa), open(alice.kp.pubkey(), true, main.pubkey()));
    expect_err(env.send(&[o_sess], &[]), PqcbError::InvalidInstruction);
    expect_err(env.send(&[o_owner], &[&alice_kp]), PqcbError::InvalidInstruction);
    expect_err(env.send_as(&alice_kp, &[o_owner_pays], &[]), PqcbError::InvalidInstruction);
    assert_eq!(env.svm.get_account(&buf).unwrap().lamports, buf_rent, "buffer untouched");
    let mut aud = vec![tag::OPEN_AUDITOR_CHANNEL];
    aud.extend_from_slice(&elems_to_bytes(&auditor_key_commitment(&alice.ka)));
    aud.extend_from_slice(&1u32.to_le_bytes());
    let aud_ix = env.ix(aud, vec![AccountMeta::new_readonly(sa, true), AccountMeta::new_readonly(env.mint_cfg, false), AccountMeta::new(alice.acct, false), AccountMeta::new(buf, false), AccountMeta::new(sa, false)]);
    expect_err(env.send(&[aud_ix], &[]), PqcbError::Unauthorized);
    let close = env.ix(vec![tag::CLOSE_ACCOUNT], vec![AccountMeta::new_readonly(sa, true), AccountMeta::new(alice.acct, false), AccountMeta::new(sa, false)]);
    expect_err(env.send(&[close], &[]), PqcbError::Unauthorized);
    // The owner named but not signing: MissingRequiredSignature.
    let close_unsigned = env.ix(vec![tag::CLOSE_ACCOUNT], vec![AccountMeta::new_readonly(alice.kp.pubkey(), false), AccountMeta::new(alice.acct, false), AccountMeta::new(sa, false)]);
    expect_missing_signature(env.send(&[close_unsigned], &[]));
    let credits = env.ix(vec![tag::DISABLE_CONFIDENTIAL_CREDITS], vec![AccountMeta::new_readonly(sa, true), AccountMeta::new(alice.acct, false)]);
    expect_err(env.send(&[credits], &[]), PqcbError::Unauthorized);

    // 3. Another key's verify session: Bob's session key verifies Bob's Apply proof.
    env.payer = s_b.insecure_clone();
    let rb = rand_elems(21);
    let (pr_b, nb_b) = prepare_apply(&env, &bob, &[], rb);
    let (sess_b, _) = env.verified(buffer_kind::APPLY, &pr_b.proof, &pr_b.pubs, &pr_b.proof);
    assert_eq!(env.session_status(&sess_b), Some(session::ST_VERIFIED));
    let (buf_b, _) = env.upload(buffer_kind::CHANNEL, &[6u8; 64]);
    env.payer = s_a.insecure_clone();
    expect_err(submit_apply(&mut env, &bob, &pr_b, Sess::Given(sess_b)), PqcbError::ProofInvalid);
    let mut consume = vec![session::IX_CONSUME, buffer_kind::APPLY];
    consume.extend_from_slice(&((pr_b.pubs.len() / 4) as u16).to_le_bytes());
    consume.extend_from_slice(&pr_b.pubs);
    let mut step = vec![1u8];
    step.extend_from_slice(&0u32.to_le_bytes());
    step.push(255);
    step.extend_from_slice(&SV_BUDGET.to_le_bytes());
    for data in [vec![2u8], consume, step] {
        let ix = env.sv_ix(data, &sess_b);
        let r = env.send(&[ix], &[]);
        assert_eq!(r.as_ref().err().and_then(|e| e.0), Some(SV_UNAUTHORIZED), "verifier must refuse another authority: {:?}", r.err().map(|e| e.1));
    }
    // 4. Another payer's proof buffer: no write, no close.
    let mut wr = vec![tag::WRITE_PROOF_CHUNK];
    wr.extend_from_slice(&0u32.to_le_bytes());
    wr.extend_from_slice(&[0u8; 8]);
    let wr_ix = env.ix(wr, vec![AccountMeta::new_readonly(sa, true), AccountMeta::new(buf_b, false)]);
    expect_err(env.send(&[wr_ix], &[]), PqcbError::Unauthorized);
    let cl_ix = env.ix(vec![tag::CLOSE_PROOF_BUFFER], vec![AccountMeta::new(sa, true), AccountMeta::new(buf_b, false), AccountMeta::new(sa, false)]);
    expect_err(env.send(&[cl_ix], &[]), PqcbError::Unauthorized);
    // Bob's own session key still consumes it.
    env.payer = s_b.insecure_clone();
    submit_apply(&mut env, &bob, &pr_b, Sess::Given(sess_b)).expect("Bob's session key consumes its session");
    bob.b = nb_b;
    bob.r = rb;

    // 5. Transfer via the session key: redirect refused, honest transfer lands; Alice never signs.
    env.payer = s_a.insecure_clone();
    let t = prepare_transfer(&env, &alice, &bob, 200_000, 31);
    let (sess_t, _) = env.verified(buffer_kind::TRANSFER, &t.pr.proof, &t.pr.pubs, &t.pr.proof);
    let redirect = transfer_ix(&env, &alice, carol.acct, &t.pr, sess_t, env.verifier);
    expect_err(env.send(&[redirect], &[]), PqcbError::WrongRecipient);
    submit_transfer(&mut env, &alice, bob.acct, &t.pr, Sess::Given(sess_t)).expect("transfer via the session key");
    alice.b = t.new_b;
    alice.r = t.r_new;

    // 6. Withdraw via the session key: another destination refused (bound in the proof), honest one lands.
    let r2 = rand_elems(41);
    let pw = prepare_withdraw(&env, &alice, 50_000, r2, &alice.token);
    let (sess_w, _) = env.verified(buffer_kind::WITHDRAW, &pw.proof, &pw.pubs, &pw.proof);
    expect_err(submit_withdraw(&mut env, &alice, &pw, &carol.token, Sess::Given(sess_w)), PqcbError::ProofInvalid);
    let t0 = token_amount(&env.svm, &alice.token);
    submit_withdraw(&mut env, &alice, &pw, &alice.token, Sess::Given(sess_w)).expect("withdraw via the session key");
    assert_eq!(token_amount(&env.svm, &alice.token), t0 + 50_000);
    alice.b -= 50_000;
    alice.r = r2;
    assert_eq!(env.account(&alice).c, elems_to_bytes(&commit_balance(alice.b, &alice.r)));
    assert_eq!(env.account(&bob).pending_count, 1);
    env.payer = main;
}

/// Verifier instruction error WrongRefund (processor.rs: 0x5600 + 10, D-050).
const SV_WRONG_REFUND: u32 = 0x560a;
/// Verifier instruction error BadAccount (0x5600 + 2).
const SV_BAD_ACCOUNT: u32 = 0x5602;

fn sv_code(r: &Result<u64, (Option<u32>, Vec<String>)>) -> Option<u32> {
    r.as_ref().err().and_then(|e| e.0)
}

/// D-050: one-click sessions and buffers record the funding wallet as refund address. The wallet
/// may close them (only) and gets every lamport of rent back, also after the session key is lost
/// (page closed). Lamports always go to the refund address, whoever signs.
#[test]
fn one_click_refund_recovery() {
    let mut env = Env::new();
    env.init_mint(10_000);
    let mut alice = env.new_user(1, 5_000_000);
    let bob = env.new_user(2, 0);
    env.deposit(&alice, 1_000_000);
    let main = env.payer.insecure_clone();
    let wallet = alice.kp.insecure_clone();
    let w = wallet.pubkey();
    let s_a = Keypair::new();
    env.svm.airdrop(&s_a.pubkey(), 50_000_000_000).unwrap();
    let sa = s_a.pubkey();
    let mallory = Keypair::new();
    env.svm.airdrop(&mallory.pubkey(), 1_000_000_000).unwrap();
    let (prog, vprog) = (env.program, env.verifier);
    let bal = |env: &Env, a: &Address| env.svm.get_balance(a).unwrap_or(0);
    // `main` pays the fees of transactions signed by the wallet or mallory, so balances show only the rent moves.
    let as_main = |env: &mut Env, ixs: &[Instruction], signers: &[&Keypair]| {
        let saved = std::mem::replace(&mut env.payer, main.insecure_clone());
        let r = env.send(ixs, signers);
        env.payer = saved;
        r
    };

    // The session key pays and uploads; the wallet is the refund address.
    env.payer = s_a.insecure_clone();
    env.refund = Some(w);

    // ---- Proof buffers -------------------------------------------------------------------
    let (buf, _) = env.upload(buffer_kind::CHANNEL, &[5u8; 1169]);
    let d = env.svm.get_account(&buf).unwrap().data;
    assert_eq!(&d[..8], b"pqcbPBF2");
    assert_eq!(&d[pqcb_program::state::BUF_REFUND_OFFSET..BUF_HDR], w.as_ref(), "refund recorded at offset 49");
    let write_by = |signer: Address| {
        let mut wr = vec![tag::WRITE_PROOF_CHUNK];
        wr.extend_from_slice(&0u32.to_le_bytes());
        wr.extend_from_slice(&[0u8; 8]);
        Instruction { program_id: prog, accounts: vec![AccountMeta::new_readonly(signer, true), AccountMeta::new(buf, false)], data: wr }
    };
    let close_buf = |signer: Address, dest: Address, b: Address| Instruction {
        program_id: prog,
        accounts: vec![AccountMeta::new_readonly(signer, true), AccountMeta::new(b, false), AccountMeta::new(dest, false)],
        data: vec![tag::CLOSE_PROOF_BUFFER],
    };
    // The refund key may not write; a third key may not close; nobody may send the rent elsewhere.
    expect_err(as_main(&mut env, &[write_by(w)], &[&wallet]), PqcbError::Unauthorized);
    expect_err(as_main(&mut env, &[close_buf(mallory.pubkey(), w, buf)], &[&mallory]), PqcbError::Unauthorized);
    expect_err(as_main(&mut env, &[close_buf(mallory.pubkey(), mallory.pubkey(), buf)], &[&mallory]), PqcbError::Unauthorized);
    expect_err(env.send(&[close_buf(sa, sa, buf)], &[]), PqcbError::Unauthorized);
    expect_err(as_main(&mut env, &[close_buf(w, mallory.pubkey(), buf)], &[&wallet]), PqcbError::Unauthorized);
    // Missing refund account.
    let mut short = close_buf(w, w, buf);
    short.accounts.truncate(2);
    assert!(as_main(&mut env, &[short], &[&wallet]).is_err());
    // The payer (session key) closes: the rent goes to the wallet, not to the session key.
    let rent = bal(&env, &buf);
    let (wb, sb) = (bal(&env, &w), bal(&env, &sa));
    env.send(&[close_buf(sa, w, buf)], &[]).expect("payer closes, rent to refund");
    assert_eq!(bal(&env, &w), wb + rent);
    assert!(bal(&env, &sa) < sb && sb - bal(&env, &sa) <= 10_000, "the session key pays only its fee");
    // Abandoned buffer (session key lost): the wallet closes it and gets the rent.
    let (buf2, _) = env.upload(buffer_kind::CHANNEL, &[6u8; 1169]);
    let rent2 = bal(&env, &buf2);
    let wb = bal(&env, &w);
    as_main(&mut env, &[close_buf(w, w, buf2)], &[&wallet]).expect("wallet recovers an abandoned buffer");
    assert_eq!(bal(&env, &w), wb + rent2);
    assert!(env.svm.get_account(&buf2).map(|a| a.lamports == 0).unwrap_or(true));

    // Removed OpenChannel tag (D-082): refused whatever the refund address; the buffer stays
    // recoverable by the wallet.
    let (buf3, _) = env.upload(buffer_kind::CHANNEL, &[7u8; 1169]);
    let open = |dest: Address| Instruction {
        program_id: prog,
        accounts: vec![AccountMeta::new_readonly(w, true), AccountMeta::new_readonly(alice.acct, false), AccountMeta::new_readonly(bob.acct, false), AccountMeta::new(buf3, false), AccountMeta::new(dest, false)],
        data: vec![tag::REMOVED_OPEN_CHANNEL],
    };
    expect_err(as_main(&mut env, &[open(sa)], &[&wallet]), PqcbError::InvalidInstruction);
    expect_err(as_main(&mut env, &[open(w)], &[&wallet]), PqcbError::InvalidInstruction);
    let (rent3, wb) = (bal(&env, &buf3), bal(&env, &w));
    as_main(&mut env, &[close_buf(w, w, buf3)], &[&wallet]).expect("wallet recovers the channel buffer");
    assert_eq!(bal(&env, &w), wb + rent3);

    // ConfigureAccount: the KEYS buffer's rent goes to its refund address, which must be the payer.
    let (kbuf, _) = env.upload(buffer_kind::KEYS, &[1u8; 1216]);
    let carol = Keypair::new();
    let (cacct, _) = util::account_pda(&p3(&env.program), &p3(&env.mint_cfg), &p3(&carol.pubkey()));
    let mut cd = vec![tag::CONFIGURE_ACCOUNT];
    cd.extend_from_slice(&elems_to_bytes(&spend_key_commitment(&rand_elems(77))));
    let cfg_ix = env.ix(cd, vec![AccountMeta::new(sa, true), AccountMeta::new_readonly(carol.pubkey(), true), AccountMeta::new_readonly(env.mint_cfg, false), AccountMeta::new(a(&cacct), false), AccountMeta::new(kbuf, false), AccountMeta::new_readonly(SYSTEM, false)]);
    expect_err(env.send(&[cfg_ix], &[&carol]), PqcbError::Unauthorized);
    as_main(&mut env, &[close_buf(w, w, kbuf)], &[&wallet]).expect("wallet recovers the keys buffer");

    // ---- Verify sessions ----------------------------------------------------------------
    // Normal one-click Apply: the session key signs; Consume sends the session rent to the wallet.
    let r1 = rand_elems(11);
    let (pr, nb) = prepare_apply(&env, &alice, &[], r1);
    let (sess, _) = env.verified(buffer_kind::APPLY, &pr.proof, &pr.pubs, &pr.proof);
    assert_eq!(env.session_refund(&sess), w);
    // A wrong refund account in the pqcb instruction is refused before the CPI.
    let mut bad = env.ix(
        pr.data.clone(),
        vec![
            AccountMeta::new_readonly(env.mint_cfg, false),
            AccountMeta::new(alice.acct, false),
            AccountMeta::new(sess, false),
            AccountMeta::new(sa, true),
            AccountMeta::new_readonly(env.verifier, false),
            AccountMeta::new(sa, false),
        ],
    );
    expect_err(env.send(&[bad.clone()], &[]), PqcbError::InvalidAccount);
    bad.accounts.truncate(5);
    assert!(env.send(&[bad], &[]).is_err(), "refund account missing");
    let (srent, wb, sb) = (bal(&env, &sess), bal(&env, &w), bal(&env, &sa));
    submit_apply(&mut env, &alice, &pr, Sess::Given(sess)).expect("one-click apply");
    assert_eq!(bal(&env, &w), wb + srent, "Consume pays the session rent to the wallet");
    assert!(bal(&env, &sa) < sb && sb - bal(&env, &sa) <= 10_000, "the session key pays only its fee");
    alice.b = nb;
    alice.r = r1;

    // Page closed mid-upload: the session key opened a session and landed a few chunks, then was lost.
    let w2 = prepare_withdraw(&env, &alice, 10_000, rand_elems(51), &alice.token);
    let (sess2, _) = env.open_session(buffer_kind::WITHDRAW, &w2.proof, &w2.pubs, &w2.proof);
    let step = |off: usize, bytes: &[u8]| {
        let mut d = vec![1u8];
        d.extend_from_slice(&(off as u32).to_le_bytes());
        d.push(255);
        d.extend_from_slice(&SV_BUDGET.to_le_bytes());
        d.extend_from_slice(bytes);
        d
    };
    for i in 0..3 {
        let [x, y] = Env::cb_ixs();
        let ix = env.sv_ix(step(i * SV_CHUNK, &w2.proof[i * SV_CHUNK..(i + 1) * SV_CHUNK]), &sess2);
        env.send(&[x, y, ix], &[]).expect("chunk");
    }
    let sv = |signer: Address, sess: Address, refund: Address, data: Vec<u8>| Instruction {
        program_id: vprog,
        accounts: vec![AccountMeta::new_readonly(signer, true), AccountMeta::new(sess, false), AccountMeta::new(refund, false)],
        data,
    };
    // The refund key may not write or crank; a third key may not close; the wallet's close may not pay mallory.
    let [x, y] = Env::cb_ixs();
    let wr = sv(w, sess2, w, step(3 * SV_CHUNK, &w2.proof[3 * SV_CHUNK..4 * SV_CHUNK]));
    let wr = Instruction { accounts: wr.accounts[..2].to_vec(), ..wr };
    assert_eq!(sv_code(&as_main(&mut env, &[x, y, wr], &[&wallet])), Some(SV_UNAUTHORIZED), "refund writes");
    assert_eq!(sv_code(&as_main(&mut env, &[sv(mallory.pubkey(), sess2, w, vec![2u8])], &[&mallory])), Some(SV_UNAUTHORIZED));
    assert_eq!(sv_code(&as_main(&mut env, &[sv(w, sess2, mallory.pubkey(), vec![2u8])], &[&wallet])), Some(SV_WRONG_REFUND));
    let (srent2, wb) = (bal(&env, &sess2), bal(&env, &w));
    as_main(&mut env, &[sv(w, sess2, w, vec![2u8])], &[&wallet]).expect("wallet recovers the abandoned session");
    assert_eq!(bal(&env, &w), wb + srent2, "the whole session rent is back in the wallet");
    assert_eq!(env.session_status(&sess2), None);

    // A Verified session the wallet closes can no longer be consumed by the session key.
    let w3 = prepare_withdraw(&env, &alice, 10_000, rand_elems(61), &alice.token);
    let (sess3, _) = env.verified(buffer_kind::WITHDRAW, &w3.proof, &w3.pubs, &w3.proof);
    assert_eq!(env.session_status(&sess3), Some(session::ST_VERIFIED));
    let mut consume = vec![session::IX_CONSUME, buffer_kind::WITHDRAW];
    consume.extend_from_slice(&((w3.pubs.len() / 4) as u16).to_le_bytes());
    consume.extend_from_slice(&w3.pubs);
    assert_eq!(sv_code(&as_main(&mut env, &[sv(w, sess3, w, consume.clone())], &[&wallet])), Some(SV_UNAUTHORIZED), "refund consumes");
    as_main(&mut env, &[sv(w, sess3, w, vec![2u8])], &[&wallet]).expect("wallet cancels a verified session");
    expect_err(submit_withdraw(&mut env, &alice, &w3, &alice.token, Sess::Given(sess3)), PqcbError::InvalidAccount);
    assert_eq!(sv_code(&env.send(&[sv(sa, sess3, w, consume)], &[])), Some(SV_BAD_ACCOUNT));
    env.refund = None;
    env.payer = main;
}

type SendResult = Result<u64, (Option<u32>, Vec<String>)>;

/// Serialized length of a transaction (bincode, as sent on the wire) signed by the payer + `extra`.
fn tx_len(env: &Env, ixs: &[Instruction], extra: &[&Keypair]) -> usize {
    let mut signers: Vec<&Keypair> = vec![&env.payer];
    signers.extend_from_slice(extra);
    let tx = Transaction::new(&signers, Message::new(ixs, Some(&env.payer.pubkey())), env.svm.latest_blockhash());
    bincode_len(&tx)
}

fn bincode_len(tx: &Transaction) -> usize {
    // Legacy wire format: shortvec(signatures) + 64 B each + message bytes.
    let n = tx.signatures.len();
    let sv = if n < 0x80 { 1 } else { 2 };
    sv + 64 * n + tx.message.serialize().len()
}

impl Env {
    /// [create, InitProofBuffer, WriteProofChunk(0, all of `bytes`)] in ONE transaction (D-062).
    /// `writer` signs the write (normally the payer). Returns the buffer and the wire length.
    fn upload_folded(&mut self, kind: u8, bytes: &[u8], writer: Option<&Keypair>) -> (Address, SendResult, usize) {
        let buf = Keypair::new();
        let space = BUF_HDR + bytes.len();
        let lamports = self.svm.minimum_balance_for_rent_exemption(space);
        let create = solana_system_interface_v3::instruction::create_account(&self.payer.pubkey(), &buf.pubkey(), lamports, space as u64, &self.program);
        let mut init = vec![tag::INIT_PROOF_BUFFER, kind];
        init.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        init.extend_from_slice(self.refund_addr().as_ref());
        let init_ix = self.ix(init, vec![AccountMeta::new(self.payer.pubkey(), true), AccountMeta::new(buf.pubkey(), false)]);
        let mut d = vec![tag::WRITE_PROOF_CHUNK];
        d.extend_from_slice(&0u32.to_le_bytes());
        d.extend_from_slice(bytes);
        let w = writer.map(|k| k.pubkey()).unwrap_or(self.payer.pubkey());
        let write_ix = self.ix(d, vec![AccountMeta::new_readonly(w, true), AccountMeta::new(buf.pubkey(), false)]);
        let ixs = [create, init_ix, write_ix];
        let mut extra: Vec<&Keypair> = vec![&buf];
        if let Some(k) = writer {
            extra.push(k);
        }
        let len = tx_len(self, &ixs, &extra);
        let r = self.send(&ixs, &extra);
        (buf.pubkey(), r, len)
    }

    fn configure_ix(&self, owner: &Keypair, acct: &Address, keys_buf: Address, sk: &Rand) -> Instruction {
        let mut d = vec![tag::CONFIGURE_ACCOUNT];
        d.extend_from_slice(&elems_to_bytes(&spend_key_commitment(sk)));
        self.ix(
            d,
            vec![
                AccountMeta::new(self.payer.pubkey(), true),
                AccountMeta::new_readonly(owner.pubkey(), true),
                AccountMeta::new_readonly(self.mint_cfg, false),
                AccountMeta::new(*acct, false),
                AccountMeta::new(keys_buf, false),
                AccountMeta::new_readonly(SYSTEM, false),
            ],
        )
    }

    fn auditor_ix(&self, owner: &Address, acct: &Address, buf: Address, ka: &Rand, epoch: u32) -> Instruction {
        let mut d = vec![tag::OPEN_AUDITOR_CHANNEL];
        d.extend_from_slice(&elems_to_bytes(&auditor_key_commitment(ka)));
        d.extend_from_slice(&epoch.to_le_bytes());
        self.ix(
            d,
            vec![
                AccountMeta::new_readonly(*owner, true),
                AccountMeta::new_readonly(self.mint_cfg, false),
                AccountMeta::new(*acct, false),
                AccountMeta::new(buf, false),
                AccountMeta::new(self.payer.pubkey(), false),
            ],
        )
    }
}

/// Stage 3a (D-062, D-063), no program change: the client folds create + InitProofBuffer +
/// WriteProofChunk (the whole small payload) into one transaction, and ConfigureAccount +
/// OpenAuditorChannel into one owner-signed transaction; the program accepts both. Negative cases
/// fail atomically (nothing is created).
#[test]
fn folded_uploads_and_configure() {
    let mut env = Env::new();
    env.init_mint(500);
    let epoch = env.mint().auditor_epoch;

    let owner = Keypair::new();
    env.svm.airdrop(&owner.pubkey(), 10_000_000_000).unwrap();
    let (acct, _) = util::account_pda(&p3(&env.program), &p3(&env.mint_cfg), &p3(&owner.pubkey()));
    let acct = a(&acct);
    let sk = rand_elems(501);
    let ka = rand_elems(502);

    // 1. Folded uploads: the X-Wing key (1,216 B) and the auditor payload (1,120 B), one tx each.
    let keys: Vec<u8> = (0..1216).map(|i| (i * 7) as u8).collect();
    let (kbuf, r, klen) = env.upload_folded(buffer_kind::KEYS, &keys, None);
    let cu_up = r.expect("folded keys upload");
    let (abuf, r, alen) = env.upload_folded(buffer_kind::CHANNEL, &[9u8; 1120], None);
    r.expect("folded auditor-channel upload");
    let kd = env.svm.get_account(&kbuf).unwrap().data;
    assert_eq!(&kd[BUF_HDR..], &keys[..], "buffer holds every byte after one transaction");
    println!("FOLD keys upload tx {klen} B, {cu_up} CU; auditor upload tx {alen} B");
    assert!(klen <= 4096 && alen <= 4096, "fits a 4,096-byte v1 transaction");
    assert!(klen > 1232, "a legacy (1,232-byte) transaction cannot carry it: the SDK falls back to more transactions");

    // 2. Negative: OpenAuditorChannel with the wrong epoch in the folded configure tx fails and
    //    rolls back the configure too.
    let cfg = env.configure_ix(&owner, &acct, kbuf, &sk);
    let bad_epoch = env.auditor_ix(&owner.pubkey(), &acct, abuf, &ka, epoch + 1);
    expect_err(env.send(&[cfg.clone(), bad_epoch], &[&owner]), PqcbError::EpochMismatch);
    assert!(env.svm.get_account(&acct).map(|x| x.data.is_empty()).unwrap_or(true), "configure rolled back");

    // 3. Negative: OpenAuditorChannel signed by another key (not the account owner) fails.
    let mallory = Keypair::new();
    env.svm.airdrop(&mallory.pubkey(), 1_000_000_000).unwrap();
    let wrong_owner = env.auditor_ix(&mallory.pubkey(), &acct, abuf, &ka, epoch);
    expect_err(env.send(&[cfg.clone(), wrong_owner], &[&owner, &mallory]), PqcbError::Unauthorized);
    assert!(env.svm.get_account(&acct).map(|x| x.data.is_empty()).unwrap_or(true), "configure rolled back");

    // 4. The folded configure: one transaction, owner signs once.
    let aud = env.auditor_ix(&owner.pubkey(), &acct, abuf, &ka, epoch);
    let clen = tx_len(&env, &[cfg.clone(), aud.clone()], &[&owner]);
    let cu = env.send(&[cfg, aud], &[&owner]).expect("ConfigureAccount + OpenAuditorChannel in one transaction");
    println!("FOLD configure+auditor tx {clen} B, {cu} CU");
    assert!(clen <= 1232, "fits even a legacy transaction ({clen} B)");
    let st = ConfidentialAccount::load(&env.svm.get_account(&acct).unwrap().data).unwrap();
    assert_eq!(a(&st.owner), owner.pubkey());
    assert_eq!(st.a, elems_to_bytes(&auditor_key_commitment(&ka)));
    assert_eq!(st.auditor_epoch, epoch);
    assert_eq!(st.viewing_key_hash, solana_program::keccak::hash(&keys).to_bytes());
    assert!(env.svm.get_account(&kbuf).map(|x| x.lamports == 0).unwrap_or(true), "keys buffer closed");
    assert!(env.svm.get_account(&abuf).map(|x| x.lamports == 0).unwrap_or(true), "auditor buffer closed");

    // 5. Negative: a write by a key other than the buffer's payer in the folded upload fails
    //    (Unauthorized) and nothing is created.
    let (nbuf, r, _) = env.upload_folded(buffer_kind::CHANNEL, &[7u8; 1169], Some(&mallory));
    expect_err(r, PqcbError::Unauthorized);
    assert!(env.svm.get_account(&nbuf).is_none_or(|x| x.lamports == 0), "nothing created");

    // 6. Folded upload of the 1,169-byte channel payload (a transfer then carries it, D-082). The
    //    removed owner-signed OpenChannel tag is refused and leaves the buffer open.
    let bob = env.new_user(503, 0);
    let (cbuf, r, clen) = env.upload_folded(buffer_kind::CHANNEL, &[5u8; 1169], None);
    r.expect("folded channel upload");
    println!("FOLD channel upload tx {clen} B");
    assert!(clen <= 4096);
    let payer = env.payer.pubkey();
    let open = env.ix(
        vec![tag::REMOVED_OPEN_CHANNEL],
        vec![AccountMeta::new_readonly(owner.pubkey(), true), AccountMeta::new_readonly(acct, false), AccountMeta::new_readonly(bob.acct, false), AccountMeta::new(cbuf, false), AccountMeta::new(payer, false)],
    );
    expect_err(env.send(&[open], &[&owner]), PqcbError::InvalidInstruction);
    assert!(env.svm.get_account(&cbuf).is_some_and(|x| x.lamports > 0), "channel buffer still open");
}

/// 4.R S1 (D-082): the OpenChannel instruction is removed. Its tag (3) is rejected as
/// InvalidInstruction with any data and accounts, nothing is logged, and the neighbouring tags keep
/// their numbers (2 = ConfigureAccount, 4 = OpenAuditorChannel still dispatch: they fail on their
/// own checks, not as InvalidInstruction).
#[test]
fn removed_open_channel_tag_rejected() {
    let mut env = Env::new();
    env.init_mint(10_000);
    let alice = env.new_user(1, 0);
    let bob = env.new_user(2, 0);
    let (buf, _) = env.upload(buffer_kind::CHANNEL, &[5u8; 1169]);
    let rent = env.svm.get_account(&buf).unwrap().lamports;
    let owner = alice.kp.insecure_clone();
    let payer = env.payer.pubkey();
    assert_eq!(tag::REMOVED_OPEN_CHANNEL, 3);
    let accts = vec![AccountMeta::new_readonly(owner.pubkey(), true), AccountMeta::new_readonly(alice.acct, false), AccountMeta::new_readonly(bob.acct, false), AccountMeta::new(buf, false), AccountMeta::new(payer, false)];
    for data in [vec![3u8], vec![3u8, 0], vec![3u8; 64]] {
        let ix = env.ix(data, accts.clone());
        expect_err(env.send(&[ix], &[&owner]), PqcbError::InvalidInstruction);
    }
    let ix = env.ix(vec![3u8], vec![]);
    expect_err(env.send(&[ix], &[]), PqcbError::InvalidInstruction);
    assert_eq!(env.svm.get_account(&buf).unwrap().lamports, rent, "buffer untouched");
    // Neighbouring tags still route to their handlers: with well-formed data they fail on their own
    // account checks, not as InvalidInstruction.
    for (t, len) in [(tag::CONFIGURE_ACCOUNT, 32), (tag::OPEN_AUDITOR_CHANNEL, 36)] {
        let mut d = vec![t];
        d.resize(1 + len, 0);
        let ix = env.ix(d, accts.clone());
        let r = env.send(&[ix], &[&owner]);
        let code = r.as_ref().err().and_then(|e| e.0);
        assert!(r.is_err() && code != Some(PqcbError::InvalidInstruction as u32), "tag {t} still dispatches: {:?}", r.err());
    }
}
