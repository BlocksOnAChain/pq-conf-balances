#![doc = include_str!("../README.md")]
#![no_std]

extern crate alloc;

/// pqcb Stage 3c (D-076, devnet demo only): this copy overrides
/// `UnivariateStarkPcs::commit_with_randomization` in `HidingFriPcs` (P2, `R` in the trace tree).
pub const PQCB_R_WITH_TRACE: bool = true;

/// pqcb negative tests only (feature `pqcb-negative-tests`, Stage 3c.3, D-076): when set, the
/// prover adds one to the first claimed value of round 0, matrix 1 (R at zeta under P2) before
/// binding it, so a verifier that leaves R's columns out of the FRI batch combination would
/// accept the proof. Never enabled in the SBF program or the WASM.
#[cfg(feature = "pqcb-negative-tests")]
pub static PQCB_NEG_SKEW_ROUND0_MATRIX1: core::sync::atomic::AtomicBool =
    core::sync::atomic::AtomicBool::new(false);

// Only the transcript's unwind test reaches for `std`, and only where unwinding exists.
#[cfg(all(test, panic = "unwind"))]
extern crate std;

mod config;
mod hiding_pcs;
mod pcs_transcript;
mod periodic;
mod proof;
pub mod prover;
mod transcript;
mod two_adic_pcs;
pub mod verifier;

pub use config::*;
pub use hiding_pcs::*;
pub use pcs_transcript::{
    PcsProverTranscript, PcsShape, PcsTranscriptFailure, PcsVerifierTranscript,
};
pub use periodic::*;
pub use proof::*;
pub use transcript::{FriShape, ProverTranscript, TranscriptFailure, VerifierTranscript};
pub use two_adic_pcs::*;
