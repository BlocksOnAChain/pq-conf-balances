//! Heap allocator for the measurement program.
//!
//! The default Solana entrypoint allocator is a bump allocator limited to 32 KiB
//! (`solana_program_entrypoint::HEAP_LENGTH`). This one covers the whole heap frame the
//! transaction requested (256 KiB, `request_heap_frame`) and records the peak.
//!
//! Strategy: bump allocation plus O(1) exact-size LIFO free lists for blocks up to 4 KiB and a
//! first-fit list for larger ones, so short-lived Vecs are reused without walking long lists
//! (allocator CU stays small; `allocs` and `large_steps` are reported). Every block carries a
//! 16-byte header with its size. A freed block at the top of the arena returns to the bump.
//!
//! Scratch arena (measurement): the runtime caps the heap frame at 256 KiB
//! (`MAX_HEAP_FRAME_BYTES`, solana-program-runtime 4.3.2), even in LiteSVM. When the caller
//! passes a writable, program-owned scratch account, `set_arena` moves the bump region into that
//! account's data (mapped into the VM like any account). Blocks already on the heap stay valid.
//! `peak_live` (most bytes live at once, headers included) is the memory the verifier needs.

use core::alloc::{GlobalAlloc, Layout};
use core::ptr::null_mut;

pub const HEAP_START: usize = 0x3_0000_0000;
/// Largest heap frame a transaction can request (256 KiB).
pub const HEAP_MAX: usize = 256 * 1024;

const HDR: usize = 16;
/// Blocks up to this size (header included) use exact-size LIFO free lists (O(1)).
const SMALL_MAX: usize = 4096;
const NCLASS: usize = SMALL_MAX / HDR + 1;

struct FreeBlock {
    size: usize, // total bytes including header
    next: *mut FreeBlock,
}

pub struct State {
    pub base: usize,  // start address of the current bump arena
    pub bump: usize,  // offset (from base) of the first never-used byte
    pub limit: usize, // arena length
    pub heap_peak: usize, // high-water offset in the 256 KiB heap frame
    pub arena_peak: usize, // high-water offset in the scratch arena (0 if none)
    pub live: usize,
    pub peak_live: usize,
    pub in_scratch: bool,
    pub allocs: u64,
    pub large_steps: u64, // nodes visited on the large-block list
    /// Probe mode: wrap every alloc/dealloc/realloc in remaining-CU reads.
    pub probe: bool,
    pub probe_ops: u64,
    pub probe_cu_raw: u64,
    large: *mut FreeBlock,
    small: [*mut FreeBlock; NCLASS],
}

/// Zero-sized: SBF programs have no writable statics, so (like the SDK's default bump
/// allocator) the state lives in the first bytes of the heap frame, which the runtime zeroes.
/// The transaction must request the full 256 KiB frame.
pub struct Heap;

/// Bytes reserved at the heap start for `State` (allocations start after it).
pub const STATE_BYTES: usize = 4096;
const _: () = assert!(core::mem::size_of::<State>() <= STATE_BYTES);

impl Heap {
    #[allow(clippy::mut_from_ref)]
    pub fn state(&self) -> &mut State {
        let st = unsafe { &mut *(HEAP_START as *mut State) };
        if st.limit == 0 {
            st.base = HEAP_START;
            st.limit = HEAP_MAX;
            st.bump = STATE_BYTES;
            st.heap_peak = STATE_BYTES;
        }
        st
    }

    /// Continue bump allocation in `[ptr, ptr+len)` (a writable account's data).
    pub fn set_arena(&self, ptr: *mut u8, len: usize) {
        let st = self.state();
        let start = round_up(ptr as usize, HDR);
        st.base = start;
        st.limit = len - (start - ptr as usize);
        st.bump = 0;
        st.in_scratch = true;
    }
}

fn note_peak(st: &mut State) {
    if st.in_scratch {
        st.arena_peak = st.arena_peak.max(st.bump);
    } else {
        st.heap_peak = st.heap_peak.max(st.bump);
    }
}

fn note_live(st: &mut State, add: usize) {
    st.live += add;
    st.peak_live = st.peak_live.max(st.live);
}

fn round_up(x: usize, a: usize) -> usize {
    (x + a - 1) & !(a - 1)
}

impl Heap {
    unsafe fn alloc_i(&self, layout: Layout) -> *mut u8 {
        let st = self.state();
        if layout.align() > HDR {
            return null_mut(); // not needed by the verifier; keep the allocator simple
        }
        st.allocs += 1;
        let need = round_up(layout.size().max(1), HDR) + HDR;
        if need <= SMALL_MAX {
            let head = &mut st.small[need / HDR];
            if !head.is_null() {
                let blk = *head;
                *head = (*blk).next;
                (*blk).size = need;
                note_live(st, need);
                return (blk as usize + HDR) as *mut u8;
            }
        } else {
            let mut prev: *mut *mut FreeBlock = &mut st.large;
            let mut cur = st.large;
            while !cur.is_null() {
                st.large_steps += 1;
                if (*cur).size >= need {
                    *prev = (*cur).next;
                    let sz = (*cur).size;
                    note_live(st, sz);
                    return (cur as usize + HDR) as *mut u8;
                }
                prev = &mut (*cur).next;
                cur = (*cur).next;
            }
        }
        if st.bump + need > st.limit {
            return null_mut();
        }
        let blk = st.base + st.bump;
        st.bump += need;
        note_peak(st);
        *(blk as *mut usize) = need;
        note_live(st, need);
        (blk + HDR) as *mut u8
    }

    unsafe fn dealloc_i(&self, ptr: *mut u8, _layout: Layout) {
        let st = self.state();
        let blk = ptr as usize - HDR;
        let size = *(blk as *mut usize);
        st.live -= size;
        if blk + size == st.base + st.bump {
            st.bump -= size; // top of the arena: give it back to the bump region
            return;
        }
        let node = blk as *mut FreeBlock;
        if size <= SMALL_MAX {
            (*node).next = st.small[size / HDR];
            st.small[size / HDR] = node;
        } else {
            (*node).next = st.large;
            st.large = node;
        }
    }

    unsafe fn realloc_i(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let st = self.state();
        let blk = ptr as usize - HDR;
        let size = *(blk as *mut usize);
        let need = round_up(new_size.max(1), HDR) + HDR;
        if need <= size {
            return ptr;
        }
        // grow in place if this is the top block
        if blk + size == st.base + st.bump && st.bump + (need - size) <= st.limit {
            st.bump += need - size;
            note_peak(st);
            note_live(st, need - size);
            *(blk as *mut usize) = need;
            return ptr;
        }
        let new_layout = Layout::from_size_align_unchecked(new_size, layout.align());
        let new = self.alloc_i(new_layout);
        if !new.is_null() {
            core::ptr::copy_nonoverlapping(ptr, new, layout.size().min(new_size));
            self.dealloc_i(ptr, layout);
        }
        new
    }
}

#[inline(always)]
fn remaining_cu() -> u64 {
    solana_program::compute_units::sol_remaining_compute_units()
}

macro_rules! probed {
    ($self:ident, $e:expr) => {{
        if $self.state().probe {
            let b = remaining_cu();
            let r = $e;
            let a = remaining_cu();
            let st = $self.state();
            st.probe_ops += 1;
            st.probe_cu_raw += b - a;
            r
        } else {
            $e
        }
    }};
}

unsafe impl GlobalAlloc for Heap {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        probed!(self, self.alloc_i(layout))
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        probed!(self, self.dealloc_i(ptr, layout))
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        probed!(self, self.realloc_i(ptr, layout, new_size))
    }
}
