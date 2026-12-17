//! Full flow in LiteSVM with real Plonky3 proofs and the attestation verifier:
//! configure -> deposit -> apply -> transfer -> apply -> withdraw, CU per instruction,
//! and the five attack-lab cases. Requires `cargo build-sbf` first (loads target/deploy/*.so).
//!
//! Run: cargo build-sbf --manifest-path programs/pqcb/Cargo.toml && cargo test -p pqcb-program --release

use std::collections::BTreeMap;

use ed25519_dalek::{Signer as _, SigningKey};
use litesvm::LiteSVM;
use p3_field::PrimeCharacteristicRing;
use pqcb_circuits::apply::{ApplyWitness, Note};
use pqcb_circuits::common::*;
use pqcb_circuits::params::DEFAULT_PARAMS;
use pqcb_circuits::transfer::TransferWitness;
use pqcb_circuits::withdraw::WithdrawWitness;
use pqcb_circuits::{apply, prove_kind, transfer, verify_kind, withdraw, Kind, F};
use pqcb_program::error::PqcbError;
use pqcb_program::instructions::tag;
use pqcb_program::state::{buffer_kind, ConfidentialAccount, MintConfig, BUF_HDR};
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
const IX_SYSVAR: Address = Address::from_str_const("Sysvar1nstructions1111111111111111111111111");
const ED25519: Address = Address::from_str_const("Ed25519SigVerify111111111111111111111111111");
/// Max bytes of buffer data per legacy (1232-byte) transaction we use for chunk writes.
const CHUNK: usize = 1000;

struct Env {
    svm: LiteSVM,
    program: Address,
    payer: Keypair,
    authority: Keypair,
    attestor: SigningKey,
    underlying: Address,
    vault: Address,
    mint_cfg: Address,
    vault_auth: Address,
    cu: BTreeMap<String, u64>,
    tx_counts: BTreeMap<String, usize>,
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
            attestor: SigningKey::from_bytes(&[42u8; 32]),
            underlying,
            vault,
            mint_cfg: a(&mint_cfg),
            vault_auth: a(&vault_auth),
            cu: BTreeMap::new(),
            tx_counts: BTreeMap::new(),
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

    /// The off-chain attestation service: verify the proof with the full Plonky3 verifier, sign.
    fn attest(&self, kind: Kind, kind_tag: u8, proof: &[u8], pubs: &[u8]) -> Option<Instruction> {
        let elems: Vec<F> = pubs.chunks(4).map(|w| F::from_u32(u32::from_le_bytes(w.try_into().unwrap()))).collect();
        verify_kind(kind, &DEFAULT_PARAMS, proof, &elems).ok()?;
        let msg = verifier::attestation_message(&p3(&self.program), kind_tag, proof, pubs);
        Some(self.ed25519_ix(&msg))
    }

    fn ed25519_ix(&self, msg: &[u8; 32]) -> Instruction {
        let sig = self.attestor.sign(msg).to_bytes();
        let pk = self.attestor.verifying_key().to_bytes();
        let mut d = vec![1u8, 0];
        let (pk_off, sig_off, msg_off) = (16u16, 48u16, 112u16);
        for v in [sig_off, u16::MAX, pk_off, u16::MAX, msg_off, 32u16, u16::MAX] {
            d.extend_from_slice(&v.to_le_bytes());
        }
        d.extend_from_slice(&pk);
        d.extend_from_slice(&sig);
        d.extend_from_slice(msg);
        Instruction { program_id: ED25519, accounts: vec![], data: d }
    }

    fn init_mint(&mut self, bps: u16) {
        let mut d = vec![tag::INITIALIZE_MINT];
        d.extend_from_slice(&bps.to_le_bytes());
        d.extend_from_slice(&1u32.to_le_bytes()); // auditor epoch
        d.extend_from_slice(&[7u8; 32]); // auditor key hash
        d.extend_from_slice(self.authority.pubkey().as_ref()); // freeze authority
        d.extend_from_slice(&self.attestor.verifying_key().to_bytes());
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
        // Viewing keys (ML-KEM-768 pk 1184 B + X25519 32 B). Real keys come from the SDK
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
        User { kp, acct: a(&acct), token, sk, ka, b: 0, r: [F::ZERO; 8] }
    }

    fn account(&self, u: &User) -> ConfidentialAccount {
        ConfidentialAccount::load(&self.svm.get_account(&u.acct).unwrap().data).unwrap()
    }
    fn mint(&self) -> MintConfig {
        MintConfig::load(&self.svm.get_account(&self.mint_cfg).unwrap().data).unwrap()
    }

    fn ctx(&self, kind: u8, bound: &Address, epoch: u32) -> Digest {
        bytes_to_digest(&verifier::ctx_digest(&p3(&self.program), &p3(&self.underlying), kind, &p3(bound), epoch)).unwrap()
    }

    fn deposit(&mut self, u: &User, amount: u64) -> u64 {
        let mut d = vec![tag::DEPOSIT];
        d.extend_from_slice(&amount.to_le_bytes());
        let ix = self.ix(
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
        );
        let k = u.kp.insecure_clone();
        self.send(&[ix], &[&k]).expect("deposit")
    }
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
    let acc = env.account(u);
    let w = ApplyWitness { sk: u.sk, b: u.b, r: u.r, r_new, notes: notes.to_vec(), deposit: acc.pending_deposits };
    let ctx = env.ctx(buffer_kind::APPLY, &u.acct, 0);
    let (t, p) = apply::honest_trace(&apply::machine(), &w, ctx);
    let proof = prove_kind(Kind::Apply, &DEFAULT_PARAMS, t, &p, pqcb_circuits::config::os_seed());
    let pubs = pubs_bytes(&p);
    let mut d = vec![tag::APPLY_PENDING_BALANCE];
    d.extend_from_slice(&elems_to_bytes(&commit_balance(u.b, &u.r)));
    d.extend_from_slice(&elems_to_bytes(&w.public(ctx).c_new));
    d.push(notes.len() as u8);
    for (cm, _) in notes {
        d.extend_from_slice(&elems_to_bytes(cm));
    }
    (Prepared { proof, pubs, data: d }, w.new_balance())
}

fn submit_apply(env: &mut Env, u: &User, pr: &Prepared, attest_ok: bool) -> Result<u64, (Option<u32>, Vec<String>)> {
    let (buf, txs) = env.upload(buffer_kind::APPLY, &pr.proof);
    env.tx_counts.insert("apply".into(), txs + 1);
    let att = if attest_ok { env.attest(Kind::Apply, buffer_kind::APPLY, &pr.proof, &pr.pubs).expect("attest") } else { env.ed25519_ix(&[0u8; 32]) };
    let ix = env.ix(
        pr.data.clone(),
        vec![
            AccountMeta::new_readonly(env.mint_cfg, false),
            AccountMeta::new(u.acct, false),
            AccountMeta::new(buf, false),
            AccountMeta::new(env.payer.pubkey(), false),
            AccountMeta::new_readonly(IX_SYSVAR, false),
        ],
    );
    env.send(&[att, ix], &[])
}

struct TransferOut {
    pr: Prepared,
    note: Note,
    cm: Digest,
    new_b: u64,
    r_new: Rand,
}

fn prepare_transfer(env: &Env, from: &User, to: &User, v: u64, seed: u64) -> TransferOut {
    let w = TransferWitness { sk: from.sk, b: from.b, r: from.r, v, r_new: rand_elems(seed), r_o: rand_elems(seed + 1), k_a: from.ka };
    let ctx = env.ctx(buffer_kind::TRANSFER, &to.acct, 1);
    let (t, p) = transfer::honest_trace(&transfer::machine(), &w, ctx);
    let proof = prove_kind(Kind::Transfer, &DEFAULT_PARAMS, t, &p, pqcb_circuits::config::os_seed());
    let pubv = w.public(ctx);
    let mut d = vec![tag::TRANSFER];
    d.extend_from_slice(&elems_to_bytes(&pubv.c_old));
    d.extend_from_slice(&elems_to_bytes(&pubv.c_new));
    d.extend_from_slice(&elems_to_bytes(&pubv.cm));
    for x in pubv.ct_aud {
        d.extend_from_slice(&(p3_field::PrimeField64::as_canonical_u64(&x) as u32).to_le_bytes());
    }
    d.extend_from_slice(to.acct.as_ref());
    let payload = [0xABu8; 70]; // recipient AES-GCM payload (real one built by the SDK)
    d.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    d.extend_from_slice(&payload);
    TransferOut { pr: Prepared { proof, pubs: pubs_bytes(&p), data: d }, note: Note { v, r: w.r_o }, cm: pubv.cm, new_b: w.new_balance(), r_new: w.r_new }
}

fn submit_transfer(env: &mut Env, from: &User, to_acct: Address, pr: &Prepared, attest_ok: bool, proof_override: Option<&[u8]>) -> Result<u64, (Option<u32>, Vec<String>)> {
    let uploaded = proof_override.unwrap_or(&pr.proof).to_vec();
    let (buf, txs) = env.upload(buffer_kind::TRANSFER, &uploaded);
    env.tx_counts.insert("transfer".into(), txs + 1);
    let att = if attest_ok { env.attest(Kind::Transfer, buffer_kind::TRANSFER, &pr.proof, &pr.pubs).expect("attest") } else { env.ed25519_ix(&[0u8; 32]) };
    let ix = env.ix(
        pr.data.clone(),
        vec![
            AccountMeta::new_readonly(env.mint_cfg, false),
            AccountMeta::new(from.acct, false),
            AccountMeta::new(to_acct, false),
            AccountMeta::new(buf, false),
            AccountMeta::new(env.payer.pubkey(), false),
            AccountMeta::new_readonly(IX_SYSVAR, false),
        ],
    );
    env.send(&[att, ix], &[])
}

fn prepare_withdraw(env: &Env, u: &User, v: u64, r_new: Rand, dest: &Address) -> Prepared {
    let w = WithdrawWitness { sk: u.sk, b: u.b, r: u.r, v, r_new };
    let ctx = env.ctx(buffer_kind::WITHDRAW, dest, 0);
    let (t, p) = withdraw::honest_trace(&withdraw::machine(), &w, ctx);
    let proof = prove_kind(Kind::Withdraw, &DEFAULT_PARAMS, t, &p, pqcb_circuits::config::os_seed());
    let pubv = w.public(ctx);
    let mut d = vec![tag::WITHDRAW];
    d.extend_from_slice(&elems_to_bytes(&pubv.c_old));
    d.extend_from_slice(&elems_to_bytes(&pubv.c_new));
    d.extend_from_slice(&v.to_le_bytes());
    Prepared { proof, pubs: pubs_bytes(&p), data: d }
}

fn submit_withdraw(env: &mut Env, u: &User, pr: &Prepared, dest: &Address, attest_ok: bool) -> Result<u64, (Option<u32>, Vec<String>)> {
    let (buf, txs) = env.upload(buffer_kind::WITHDRAW, &pr.proof);
    env.tx_counts.insert("withdraw".into(), txs + 1);
    let att = if attest_ok {
        env.attest(Kind::Withdraw, buffer_kind::WITHDRAW, &pr.proof, &pr.pubs).unwrap_or_else(|| env.ed25519_ix(&[0u8; 32]))
    } else {
        env.ed25519_ix(&[0u8; 32])
    };
    let ix = env.ix(
        pr.data.clone(),
        vec![
            AccountMeta::new(env.mint_cfg, false),
            AccountMeta::new(u.acct, false),
            AccountMeta::new(buf, false),
            AccountMeta::new(env.payer.pubkey(), false),
            AccountMeta::new_readonly(IX_SYSVAR, false),
            AccountMeta::new(env.vault, false),
            AccountMeta::new_readonly(env.vault_auth, false),
            AccountMeta::new(*dest, false),
            AccountMeta::new_readonly(env.underlying, false),
            AccountMeta::new_readonly(TOKEN, false),
        ],
    );
    env.send(&[att, ix], &[])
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
    let cu = submit_apply(&mut env, &alice, &pr, true).expect("apply deposit");
    env.cu.insert("ApplyPendingBalance".into(), cu);
    alice.b = nb;
    alice.r = r1;
    assert_eq!(env.account(&alice).c, elems_to_bytes(&commit_balance(1_000_000, &r1)));

    // Transfer 250,000 to Bob.
    let t1 = prepare_transfer(&env, &alice, &bob, 250_000, 100);
    let cu = submit_transfer(&mut env, &alice, bob.acct, &t1.pr, true, None).expect("transfer");
    env.cu.insert("Transfer".into(), cu);

    alice.b = t1.new_b;
    alice.r = t1.r_new;
    assert_eq!(env.account(&bob).pending_count, 1);

    // Bob applies the note.
    let rb = rand_elems(22);
    let (pr, nb) = prepare_apply(&env, &bob, &[(t1.cm, Some(t1.note.clone()))], rb);
    submit_apply(&mut env, &bob, &pr, true).expect("bob apply");
    bob.b = nb;
    bob.r = rb;
    assert_eq!(bob.b, 250_000);
    assert_eq!(env.account(&bob).pending_count, 0);

    // Alice withdraws 40,000 (limit 5% of 1,000,000 = 50,000 per window).
    let rw = rand_elems(33);
    let w1 = prepare_withdraw(&env, &alice, 40_000, rw, &alice.token);
    let cu = submit_withdraw(&mut env, &alice, &w1, &alice.token.clone(), true).expect("withdraw");
    env.cu.insert("Withdraw".into(), cu);
    alice.b -= 40_000;
    alice.r = rw;
    assert_eq!(token_amount(&env.svm, &env.vault), 960_000);
    assert_eq!(env.mint().withdrawals_total, 40_000);

    let honest_tx_counts = env.tx_counts.clone();
    // ---------- attack lab ----------
    // 1. Tampered proof: one flipped byte, attestation for the original -> ProofInvalid.
    let t2 = prepare_transfer(&env, &alice, &bob, 1_000, 200);
    let mut bad = t2.pr.proof.clone();
    let mid = bad.len() / 2;
    bad[mid] ^= 1;
    assert!(env.attest(Kind::Transfer, buffer_kind::TRANSFER, &bad, &t2.pr.pubs).is_none(), "attestor must refuse a tampered proof");
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t2.pr, true, Some(&bad)), PqcbError::ProofInvalid);

    // 2. Replay the first transfer -> StaleCommitment.

    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t1.pr, true, None), PqcbError::StaleCommitment);

    // 3. Redirect a valid proof for Bob to Carol -> WrongRecipient.
    expect_err(submit_transfer(&mut env, &alice, carol.acct, &t2.pr, true, None), PqcbError::WrongRecipient);
    //    ...and if the attacker also rewrites the claimed recipient, the proof no longer matches.
    let mut redirected = Prepared { proof: t2.pr.proof.clone(), pubs: t2.pr.pubs.clone(), data: t2.pr.data.clone() };
    let off = 1 + 32 * 3 + 48;
    redirected.data[off..off + 32].copy_from_slice(carol.acct.as_ref());
    expect_err(submit_transfer(&mut env, &alice, carol.acct, &redirected, true, None), PqcbError::ProofInvalid);

    // 4. Drain beyond deposits (garbage proof, no attestation) -> CapExceeded, before the proof is read.
    let mut drain = prepare_withdraw(&env, &alice, 10, rand_elems(44), &alice.token);
    drain.data[1 + 64..1 + 72].copy_from_slice(&2_000_000u64.to_le_bytes());
    drain.proof = vec![0u8; 64];
    expect_err(submit_withdraw(&mut env, &alice, &drain, &alice.token.clone(), false), PqcbError::CapExceeded);

    // 5. Withdraw too fast: a valid proof for 20,000 but only 8,000 left in this window -> RateLimited.
    let fast = prepare_withdraw(&env, &alice, 20_000, rand_elems(55), &alice.token);
    expect_err(submit_withdraw(&mut env, &alice, &fast, &alice.token.clone(), true), PqcbError::RateLimited);

    // The legitimate second transfer still works after all of that.
    let cu = submit_transfer(&mut env, &alice, bob.acct, &t2.pr, true, None).expect("transfer 2");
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
    expect_err(submit_transfer(&mut env, &alice, bob.acct, &t3.pr, true, None), PqcbError::AccountFrozen);

    // Report.
    let report = serde_json::json!({ "cu_litesvm": env.cu, "tx_count_legacy_1232": honest_tx_counts, "chunk_bytes": CHUNK });
    println!("PQCB_LITESVM_REPORT {}", report);
    // Merge into bench/results.json (the only source of metrics for UI/docs).
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/results.json");
    let mut root: serde_json::Value = std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_else(|| serde_json::json!({}));
    root["onchain"] = serde_json::json!({
        "source": "programs/pqcb/tests/flow.rs (LiteSVM 0.18.4, program built with cargo build-sbf)",
        "verification": "off-chain attestation (demo only): Ed25519 precompile + instructions sysvar",
        "cu": env.cu,
        "tx_count_legacy_1232": honest_tx_counts,
        "chunk_bytes": CHUNK,
    });
    std::fs::write(path, serde_json::to_string_pretty(&root).unwrap() + "\n").unwrap();
}
