//! LiteSVM environment for the streaming verifier program (SBPF v3 .so), devnet feature set.
//! Measurement and tests only. Proposal · devnet demo · not audited.

use std::collections::HashMap;

use agave_feature_set::FeatureSet;
use litesvm::LiteSVM;
use pqcb_circuits::F;
use pqcb_stream_verifier::processor::{IX_CLOSE, IX_CONSUME, IX_WRITE_STEP};
use pqcb_stream_verifier::sections::{self, Layout};
use pqcb_stream_verifier::state::*;
use pqcb_stream_verifier::testkit::{init_payload_for, init_tag, step_payload, INIT_TAIL_BUDGET};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::v1::{Message as V1Message, TransactionConfig};
use solana_message::VersionedMessage;
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

pub const CU_LIMIT: u32 = 1_400_000;
pub const HEAP: u32 = 256 * 1024;
pub const V1_MAX_DEFAULT: usize = 4096;
/// SV_TX_MAX overrides the per-transaction size the grid fills (default 4,096 =
/// SIMD-0385). Used to try 8,192 (SIMD-0742, Draft).
pub fn v1_max() -> usize {
    std::env::var("SV_TX_MAX").ok().and_then(|v| v.parse().ok()).unwrap_or(V1_MAX_DEFAULT)
}
/// v1 transactions default this limit to 0 (solana-message 4.6.0 v1/config.rs), so it is set.
pub const LOADED_DATA_LIMIT: u32 = 1 << 20;

pub fn root() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

pub fn so_path() -> std::path::PathBuf {
    std::env::var("SV_SO")
        .map(Into::into)
        .unwrap_or_else(|_| root().join("target/deploy-sv-v3/pqcb_stream_verifier.so"))
}

/// Feature set = exactly the features active on devnet in the read-only snapshot
/// exp-results/devnet-features.json (agave-feature-set 4.3.2 ids).
pub fn devnet_feature_set() -> (FeatureSet, u64) {
    let j: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(root().join("exp-results/devnet-features.json")).unwrap()).unwrap();
    let mut fs = FeatureSet::default();
    for (id, v) in j["features"].as_object().unwrap() {
        if v["active"].as_bool().unwrap() {
            let a: Address = id.parse().unwrap();
            fs.activate(&a, v["slot"].as_u64().unwrap());
        }
    }
    (fs, j["slot"].as_u64().unwrap())
}

#[derive(Debug, Clone)]
pub struct TxOut {
    pub ok: bool,
    pub cu: u64,
    pub size: usize,
    pub logs: Vec<String>,
    pub err: Option<String>,
    pub ran: u32,
    pub heap_peak: Option<u64>,
}

impl TxOut {
    pub fn custom_err(&self) -> Option<u32> {
        let e = self.err.as_ref()?;
        e.split("Custom(").nth(1)?.split(')').next()?.parse().ok()
    }
}

pub struct Env {
    pub svm: LiteSVM,
    pub program: Address,
    pub payer: Keypair,
}

impl Env {
    pub fn new() -> Self {
        Self::with_budget_override(None)
    }

    /// `cu_override`: measurement only (raise the per-transaction CU cap to see a unit's raw
    /// cost). None = real limits from the transaction's own config (1.4M, 256 KiB heap).
    pub fn with_budget_override(cu_override: Option<u64>) -> Self {
        Self::build(cu_override, None)
    }

    /// `prof`: collect an instruction-index histogram of every SBF instruction executed
    /// (register tracing), for `symbolize.py`. Measurement only.
    pub fn build(cu_override: Option<u64>, prof: Option<std::sync::Arc<Profiler>>) -> Self {
        let (fs, _) = devnet_feature_set();
        let base = if prof.is_some() { LiteSVM::new_debuggable(true) } else { LiteSVM::default() };
        let mut svm = base
            .with_feature_set(fs)
            .with_builtins()
            .with_lamports(1_000_000u64 * 1_000_000_000)
            .with_sysvars()
            .with_feature_accounts()
            .with_default_programs()
            .with_sigverify(true)
            .with_blockhash_check(true);
        if let Some(cu) = cu_override {
            let mut cb = solana_compute_budget::compute_budget::ComputeBudget::new_with_defaults(true);
            cb.compute_unit_limit = cu;
            cb.heap_size = HEAP;
            svm = svm.with_compute_budget(cb);
        }
        if let Some(p) = prof {
            svm.set_invocation_inspect_callback(ProfCb(p));
        }
        let program = Address::new_unique();
        svm.add_program(program, &std::fs::read(so_path()).expect("build the .so first (see run-stream.sh)")).unwrap();
        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 100_000_000_000_000).unwrap();
        Env { svm, program, payer }
    }

    pub fn new_signer(&mut self) -> Keypair {
        let k = Keypair::new();
        self.svm.airdrop(&k.pubkey(), 1_000_000_000_000).unwrap();
        k
    }

    /// Send a v1 transaction (SIMD-0385 format: compute limit and heap in the message config).
    fn build_tx(&self, ixs: &[Instruction], signers: &[&Keypair]) -> VersionedTransaction {
        let cfg = TransactionConfig::empty()
            .with_compute_unit_limit(CU_LIMIT)
            .with_heap_size(HEAP)
            .with_loaded_accounts_data_size_limit(LOADED_DATA_LIMIT);
        let msg = V1Message::try_compile_with_config(&signers[0].pubkey(), ixs, self.svm.latest_blockhash(), cfg).unwrap();
        VersionedTransaction::try_new(VersionedMessage::V1(msg), signers).unwrap()
    }

    /// Serialized size of a transaction without sending it.
    pub fn tx_size(&self, ixs: &[Instruction], signers: &[&Keypair]) -> usize {
        wincode::serialize(&self.build_tx(ixs, signers)).unwrap().len()
    }

    /// Largest grid for `proof` that keeps every transaction within V1_MAX: chunk 0 fills the
    /// Init transaction's free space, the other chunks fill a WriteStep transaction. Sizes are
    /// measured by serializing the real transactions.
    pub fn max_grid(&self, proof: &[u8], pubs: &[F], qpf: u8) -> Grid {
        let auth = Keypair::new();
        let session = Keypair::new();
        let wsize = |n: usize| {
            let ix = self.ix(IX_WRITE_STEP, &auth.pubkey(), &session.pubkey(), false, &step_payload(0, 255, 0, &proof[..n]));
            self.tx_size(&[ix], &[&auth])
        };
        let mut cs = 1;
        while cs < proof.len() && wsize(cs + 1) <= v1_max() {
            cs += 1;
        }
        let isize = |first: usize| {
            let g = Grid { first, cs, len: proof.len(), short: SHORT_LAST, tail: 0 };
            let (ixs, _) = self.init_ixs(&auth, &session, proof, pubs, g, qpf);
            self.tx_size(&ixs, &[&auth, &session])
        };
        let mut first = 1;
        while first + 1 < proof.len() && isize(first + 1) <= v1_max() {
            first += 1;
        }
        Grid { first, cs, len: proof.len(), short: SHORT_LAST, tail: 0 }
    }

    /// Send a v1 transaction (SIMD-0385 format: compute limit and heap in the message config).
    pub fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> TxOut {
        let tx = self.build_tx(ixs, signers);
        let size = wincode::serialize(&tx).unwrap().len();
        let r = self.svm.send_transaction(tx);
        self.svm.expire_blockhash();
        let (ok, cu, logs, err) = match r {
            Ok(m) => (true, m.compute_units_consumed, m.logs, None),
            Err(e) => (false, e.meta.compute_units_consumed, e.meta.logs, Some(format!("{:?}", e.err))),
        };
        let mut ran = 0;
        let mut heap_peak = None;
        for l in &logs {
            if let Some(rest) = l.strip_prefix("Program log: sv ") {
                for tok in rest.split(' ') {
                    if let Some(v) = tok.strip_prefix("ran=0x") {
                        ran = u32::from_str_radix(v, 16).unwrap_or(0);
                    }
                    if let Some(v) = tok.strip_prefix("heap_peak=") {
                        heap_peak = v.parse().ok();
                    }
                }
            }
        }
        TxOut { ok, cu, size, logs, err, ran, heap_peak }
    }

    pub fn ix(&self, tag: u8, authority: &Address, session: &Address, auth_writable: bool, rest: &[u8]) -> Instruction {
        let mut data = vec![tag];
        data.extend_from_slice(rest);
        let mut accounts = vec![
            if auth_writable { AccountMeta::new(*authority, true) } else { AccountMeta::new_readonly(*authority, true) },
            AccountMeta::new(*session, false),
        ];
        // Close and Consume name the refund account (D-050): the session's recorded one.
        if tag == IX_CLOSE || tag == IX_CONSUME {
            accounts.push(AccountMeta::new(self.refund_of(session).unwrap_or(*authority), false));
        }
        Instruction { program_id: self.program, accounts, data }
    }

    /// The refund address recorded in a session (D-050), if the account is a session.
    pub fn refund_of(&self, session: &Address) -> Option<Address> {
        let a = self.svm.get_account(session)?;
        (a.data.len() >= DATA_OFF && a.data[..8] == MAGIC).then(|| Address::new_from_array(a.data[O_REFUND..O_REFUND + 32].try_into().unwrap()))
    }

    /// Close or Consume with an explicit signer and refund account (D-050 tests).
    pub fn ix_with_refund(&self, tag: u8, signer: &Address, session: &Address, refund: &Address, rest: &[u8]) -> Instruction {
        let mut data = vec![tag];
        data.extend_from_slice(rest);
        Instruction {
            program_id: self.program,
            accounts: vec![AccountMeta::new_readonly(*signer, true), AccountMeta::new(*session, false), AccountMeta::new(*refund, false)],
            data,
        }
    }

    pub fn session_space(proof_len: usize) -> usize {
        DATA_OFF + proof_len
    }

    /// Init transaction: SystemProgram.createAccount + Init (one transaction).
    fn init_ixs(&self, auth: &Keypair, session: &Keypair, proof: &[u8], pubs: &[F], grid: Grid, qpf: u8) -> (Vec<Instruction>, ()) {
        let (layout, tbl) = sections::compute_offsets(proof).unwrap();
        self.init_ixs_with(auth, session, proof, pubs, (layout, tbl), grid, qpf)
    }

    fn init_ixs_with(&self, auth: &Keypair, session: &Keypair, proof: &[u8], pubs: &[F], table: (Layout, Vec<u32>), grid: Grid, qpf: u8) -> (Vec<Instruction>, ()) {
        self.init_ixs_refund(auth, &auth.pubkey(), session, proof, pubs, table, grid, qpf)
    }

    /// As `init_ixs_with`, with an explicit refund address (default: the authority, D-050).
    #[allow(clippy::too_many_arguments)]
    fn init_ixs_refund(&self, auth: &Keypair, refund: &Address, session: &Keypair, proof: &[u8], pubs: &[F], table: (Layout, Vec<u32>), grid: Grid, qpf: u8) -> (Vec<Instruction>, ()) {
        let mut ixs = self.create_init_ixs(auth, refund, session, proof, pubs, table, grid, qpf);
        if grid.tail > 0 {
            ixs.push(self.tail_step_ix(auth, &session.pubkey(), proof, grid, INIT_TAIL_BUDGET));
        }
        (ixs, ())
    }

    /// [create, Init] (or InitTail when the grid has a tail chunk, D-071), without the tail step.
    #[allow(clippy::too_many_arguments)]
    pub fn create_init_ixs(&self, auth: &Keypair, refund: &Address, session: &Keypair, proof: &[u8], pubs: &[F], table: (Layout, Vec<u32>), grid: Grid, qpf: u8) -> Vec<Instruction> {
        let (layout, tbl) = table;
        let space = Self::session_space(proof.len());
        let lamports = self.svm.minimum_balance_for_rent_exemption(space);
        let create = solana_system_interface::instruction::create_account(&auth.pubkey(), &session.pubkey(), lamports, space as u64, &self.program);
        let init = self.ix(init_tag(grid), &auth.pubkey(), &session.pubkey(), false, &init_payload_for(&refund.to_bytes(), proof, pubs, layout, &tbl, grid, qpf));
        vec![create, init]
    }

    /// The WriteStep that lands the tail chunk (D-071), sent in Init's transaction.
    pub fn tail_step_ix(&self, auth: &Keypair, session: &Address, proof: &[u8], grid: Grid, budget: u32) -> Instruction {
        let (a, b) = grid.bounds(grid.tail_index().expect("a tail chunk"));
        self.ix(IX_WRITE_STEP, &auth.pubkey(), session, false, &step_payload(a, 255, budget, &proof[a..b]))
    }

    /// Grid for Init + tail (D-071): the chunk size of `max_grid`, a tail chunk holding exactly
    /// the proof's tail section, and chunk 0 as large as the first transaction
    /// [create, InitTail(chunk 0), WriteStep(tail)] allows. None if not even an empty chunk 0 fits.
    pub fn init_tail_grid(&self, proof: &[u8], pubs: &[F], qpf: u8) -> Option<Grid> {
        let g = self.max_grid(proof, pubs, qpf);
        let (layout, tbl) = sections::compute_offsets(proof).unwrap();
        let tail = proof.len() - tbl[layout.tail()] as usize;
        let auth = Keypair::new();
        let session = Keypair::new();
        let fits = |first: usize| {
            let cand = Grid { first, cs: g.cs, len: proof.len(), short: SHORT_LAST, tail };
            if !cand.valid() {
                return None;
            }
            let (ixs, _) = self.init_ixs_refund(&auth, &auth.pubkey(), &session, proof, pubs, (layout, tbl.clone()), cand, qpf);
            (self.tx_size(&ixs, &[&auth, &session]) <= v1_max()).then_some(cand)
        };
        let mut first = g.first.min(proof.len().saturating_sub(tail + 1));
        loop {
            if let Some(c) = fits(first) {
                return Some(c);
            }
            if first == 0 {
                return None;
            }
            first -= 1;
        }
    }

    pub fn init_tx(&mut self, auth: &Keypair, session: &Keypair, proof: &[u8], pubs: &[F], table: Option<(Layout, Vec<u32>)>, grid: Grid, qpf: u8) -> TxOut {
        let table = table.unwrap_or_else(|| sections::compute_offsets(proof).unwrap());
        let (ixs, _) = self.init_ixs_with(auth, session, proof, pubs, table, grid, qpf);
        self.send(&ixs, &[auth, session])
    }

    /// Init with a refund address other than the authority (one-click: the funding wallet, D-050).
    #[allow(clippy::too_many_arguments)]
    pub fn init_tx_refund(&mut self, auth: &Keypair, refund: &Address, session: &Keypair, proof: &[u8], pubs: &[F], grid: Grid, qpf: u8) -> TxOut {
        let table = sections::compute_offsets(proof).unwrap();
        let (ixs, _) = self.init_ixs_refund(auth, refund, session, proof, pubs, table, grid, qpf);
        self.send(&ixs, &[auth, session])
    }

    pub fn write_step(&mut self, auth: &Keypair, session: &Address, offset: usize, max_units: u8, budget: u32, bytes: &[u8]) -> TxOut {
        let ix = self.ix(IX_WRITE_STEP, &auth.pubkey(), session, false, &step_payload(offset, max_units, budget, bytes));
        self.send(&[ix], &[auth])
    }

    pub fn close(&mut self, auth: &Keypair, session: &Address) -> TxOut {
        let ix = self.ix(IX_CLOSE, &auth.pubkey(), session, true, &[]);
        self.send(&[ix], &[auth])
    }

    pub fn consume(&mut self, auth: &Keypair, session: &Address, pubs: &[u32]) -> TxOut {
        let mut d = vec![KIND_WITHDRAW];
        d.extend_from_slice(&(pubs.len() as u16).to_le_bytes());
        for p in pubs {
            d.extend_from_slice(&p.to_le_bytes());
        }
        let ix = self.ix(IX_CONSUME, &auth.pubkey(), session, true, &d);
        self.send(&[ix], &[auth])
    }

    pub fn status(&self, session: &Address) -> Option<u8> {
        self.svm.get_account(session).filter(|a| a.data.len() > O_STATUS && a.lamports > 0).map(|a| a.data[O_STATUS])
    }

    pub fn account(&self, a: &Address) -> Option<Account> {
        self.svm.get_account(a)
    }
}

impl Default for Env {
    fn default() -> Self {
        Self::new()
    }
}

/// A full upload + verification flow. `order` = chunk indices in landing order. `budget` = the
/// cu_budget argument of every WriteStep. Cranks (empty WriteSteps) are added until the
/// session leaves Open or stops progressing.
#[derive(Debug, Clone, Default)]
pub struct Flow {
    pub txs: Vec<(String, TxOut)>,
    pub final_status: Option<u8>,
    pub cranks: usize,
    pub wall_ms: u128,
}

pub fn run_flow(env: &mut Env, proof: &[u8], pubs: &[F], order: &[usize], grid: Grid, qpf: u8, budget: u32) -> Flow {
    let f = run_flow_with(env, proof, pubs, None, order, grid, qpf, budget);
    assert!(f.txs[0].1.ok, "init failed: {:?} {:?}", f.txs[0].1.err, f.txs[0].1.logs);
    f
}

/// As `run_flow` with an explicit section table; returns after a failed Init instead of
/// panicking (final_status None).
#[allow(clippy::too_many_arguments)]
pub fn run_flow_with(env: &mut Env, proof: &[u8], pubs: &[F], table: Option<(Layout, Vec<u32>)>, order: &[usize], grid: Grid, qpf: u8, budget: u32) -> Flow {
    let t0 = std::time::Instant::now();
    let auth = env.new_signer();
    let session = Keypair::new();
    let mut f = Flow::default();
    let o = env.init_tx(&auth, &session, proof, pubs, table, grid, qpf);
    let init_ok = o.ok;
    f.txs.push(("init".into(), o));
    if !init_ok {
        return f;
    }
    let ranges = grid.ranges();
    for &i in order {
        let (a, b) = ranges[i];
        let o = env.write_step(&auth, &session.pubkey(), a, 255, budget, &proof[a..b]);
        let ok = o.ok;
        f.txs.push((format!("chunk{i}"), o));
        if !ok {
            break;
        }
    }
    while env.status(&session.pubkey()) == Some(ST_OPEN) {
        let o = env.write_step(&auth, &session.pubkey(), 0, 255, budget, &[]);
        let progressed = o.ok && o.ran != 0;
        f.txs.push(("crank".into(), o));
        f.cranks += 1;
        if !progressed || f.cranks > 40 {
            break;
        }
    }
    f.final_status = env.status(&session.pubkey());
    f.wall_ms = t0.elapsed().as_millis();
    f
}

pub fn unit_name(u: u32) -> String {
    match u {
        U_T => "T".into(),
        U_C => "C".into(),
        U_Z => "Z".into(),
        U_H => "H".into(),
        _ if (U_M0..U_F0).contains(&u) => format!("M{}", u - U_M0),
        _ if (U_F0..U_P0).contains(&u) => format!("F{}", u - U_F0),
        _ if (U_P0..U_H).contains(&u) => format!("P{}", u - U_P0),
        _ if (U_R0..U_R0 + MAX_NB as u32).contains(&u) => format!("R{}", u - U_R0),
        _ => format!("?{u}"),
    }
}

pub fn units_of(mask: u32) -> Vec<String> {
    (0..32).filter(|b| mask & (1 << b) != 0).map(unit_name).collect()
}

pub type Stats = HashMap<String, Vec<u64>>;

/// PC histogram collector (instruction index within .text -> count), toggled by `on`.
#[derive(Default)]
pub struct Profiler {
    pub hist: std::sync::Mutex<Vec<u64>>,
    pub on: std::sync::atomic::AtomicBool,
}

pub struct ProfCb(pub std::sync::Arc<Profiler>);
impl litesvm::InvocationInspectCallback for ProfCb {
    fn before_invocation(
        &self,
        _: &LiteSVM,
        _: &solana_transaction::sanitized::SanitizedTransaction,
        _: &[solana_transaction_context::IndexOfAccount],
        _: &mut solana_program_runtime::invoke_context::InvokeContext,
        _: bool,
    ) {
    }
    fn after_invocation(
        &self,
        _: &LiteSVM,
        _: &solana_transaction::sanitized::SanitizedTransaction,
        _: &[solana_transaction_context::IndexOfAccount],
        ic: &solana_program_runtime::invoke_context::InvokeContext,
        on: bool,
    ) {
        if !on || !self.0.on.load(std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let prof = self.0.clone();
        ic.iterate_vm_traces(&|_ctx, _exe, trace| {
            let mut h = prof.hist.lock().unwrap();
            for regs in trace.iter() {
                let pc = regs[11] as usize;
                if h.len() <= pc {
                    h.resize(pc + 1, 0);
                }
                h[pc] += 1;
            }
        });
    }
}
