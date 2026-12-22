//! exp/streaming-verifier (step 1): streaming on-chain verifier for the pqcb withdraw STARK.
//! Prototype, not deployed. Proposal · devnet demo · not audited.
//!
//! Each upload transaction writes one proof chunk into the session account and then runs the
//! verification units whose inputs have landed (see `units` and `state`).

#![allow(deprecated)]
extern crate alloc;

pub mod config;
pub mod sections;
pub mod wire;
pub mod state;
pub mod units;
pub mod processor;
#[cfg(not(target_os = "solana"))]
pub mod testkit;
#[cfg(target_os = "solana")]
pub mod heap;

#[cfg(all(target_os = "solana", not(feature = "no-entrypoint")))]
#[global_allocator]
static A: heap::Heap = heap::Heap;

use processor::process;
#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process);
