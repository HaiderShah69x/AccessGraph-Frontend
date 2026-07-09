// ============================================================
// AccessGraph — Rust/WebAssembly Graph Engine Core
// Phase 6, Sprint 3 | High-Performance Mathematical Backend
//
// Build command (from project root):
//   npm run build:wasm
//   → rustc --target=wasm32-unknown-unknown --crate-type=cdylib \
//           -O src/utils/graphEngine.rs -o public/graph_engine.wasm
//
// Output: public/graph_engine.wasm   (served at /graph_engine.wasm)
//         Loaded by: src/utils/wasmLoader.ts → initializeGraphWasm()
//
// ── Zero-Copy Shared Memory Layout ────────────────────────────
//
// The TypeScript host pre-writes graph data into the WebAssembly.Memory
// linear address space *before* calling any export. The Rust engine reads
// directly from these addresses without any serialisation round-trip:
//
//   Offset 0x0000_0000  IntraDomainCSR.rowPtr  (AWS)    → Uint32Array
//   Offset 0x0100_0000  IntraDomainCSR.colIdx  (AWS)    → Uint32Array
//   Offset 0x0200_0000  IntraDomainCSR.rowPtr  (Azure)  → Uint32Array
//   Offset 0x0300_0000  IntraDomainCSR.colIdx  (Azure)  → Uint32Array
//   Offset 0x0400_0000  IntraDomainCSR.rowPtr  (K8s)    → Uint32Array
//   Offset 0x0500_0000  IntraDomainCSR.colIdx  (K8s)    → Uint32Array
//   Offset 0x0600_0000  CrossDomainCSR.rowPtr           → Uint32Array
//   Offset 0x0700_0000  CrossDomainCSR.colIdx           → Uint32Array
//   Offset 0x0800_0000  CrossDomainCSR.domainJump       → Uint8Array
//   Offset 0x0900_0000  Scratch / BFS queue / results   → Uint32Array
//
// All offsets are 16 MiB-aligned to keep typed array views cache-friendly.
// The TypeScript side creates views over the shared memory:
//
//   const mem   = wasm.exports.memory.buffer
//   const awsRP = new Uint32Array(mem, 0x0000_0000, NODE_COUNT + 1)
//   const awsCI = new Uint32Array(mem, 0x0100_0000, AWS_EDGE_COUNT)
//   // ... etc.
//
// ── Export Name Mapping ────────────────────────────────────────
//
// Rust uses snake_case for `#[no_mangle]` exports. The TypeScript
// WasmGateway interface uses camelCase. Mapping:
//
//   Rust export name              TypeScript WasmGateway method
//   ─────────────────────────     ─────────────────────────────────────
//   compute_shortest_path         computeShortestPath
//   evaluate_blast_radius         evaluateBlastRadius
//   detect_privilege_escalation   detectPrivilegeEscalation
//
// wasmLoader.ts resolves this by checking for both snake_case and
// camelCase export names during the structural validation step.
//
// ── Production Build Path ──────────────────────────────────────
//
// For production, replace the single-file `rustc` compile with the
// full wasm-pack workflow:
//
//   cargo new --lib access-graph-engine
//   # add [lib] crate-type = ["cdylib"] to Cargo.toml
//   wasm-pack build --target web --out-dir public/pkg
//
// wasm-pack produces camelCase JS bindings automatically via wasm-bindgen,
// eliminating the name-mangling translation layer.
// ============================================================

#![no_std]
#![no_main]

// ── panic handler (required for no_std + wasm32-unknown-unknown) ──
//
// Without std, Rust requires an explicit panic handler.
// For Wasm we use an infinite loop — panics should never reach
// user code because all public exports validate their inputs.
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo) -> ! {
    loop {}
}

// ── Memory layout constants ───────────────────────────────────────
// These must match the offsets documented in the header above and the
// TypeScript-side typed array view setup in wasmLoader.ts.

/// Base offset (bytes) for each CSR region in linear memory.
const AWS_ROW_PTR_BASE:    usize = 0x0000_0000;
const AWS_COL_IDX_BASE:    usize = 0x0100_0000;
const AZURE_ROW_PTR_BASE:  usize = 0x0200_0000;
const AZURE_COL_IDX_BASE:  usize = 0x0300_0000;
const K8S_ROW_PTR_BASE:    usize = 0x0400_0000;
const K8S_COL_IDX_BASE:    usize = 0x0500_0000;
const CROSS_ROW_PTR_BASE:  usize = 0x0600_0000;
const CROSS_COL_IDX_BASE:  usize = 0x0700_0000;
const CROSS_JUMP_BASE:     usize = 0x0800_0000;
const SCRATCH_BASE:        usize = 0x0900_0000;

/// Maximum scratch region capacity (elements), shared by BFS queue + result buffer.
const SCRATCH_CAPACITY: usize = 4_000_000;

// ── Unsafe memory accessors ───────────────────────────────────────
//
// Rust reads the CSR arrays as raw u32 slices from the known linear
// memory offsets. The TypeScript host is responsible for writing valid
// data before calling any export. `#[no_mangle]` ensures the linker
// preserves the exact symbol name needed by the JS/Wasm runtime.

#[inline(always)]
unsafe fn row_ptr(base: usize, idx: usize) -> u32 {
    let ptr = (base + idx * 4) as *const u32;
    core::ptr::read(ptr)
}

#[inline(always)]
unsafe fn col_idx(base: usize, pos: usize) -> u32 {
    let ptr = (base + pos * 4) as *const u32;
    core::ptr::read(ptr)
}

#[inline(always)]
unsafe fn scratch_u32(offset: usize) -> *mut u32 {
    (SCRATCH_BASE + offset * 4) as *mut u32
}

// ── BFS engine (intra-domain) ─────────────────────────────────────
//
// Iterative BFS over a CSR adjacency list stored in linear memory.
// Uses the scratch region as a circular ring-buffer queue to avoid
// any heap allocation — zero GC pressure guaranteed.
//
// Returns the number of valid path nodes written to the scratch buffer
// starting at SCRATCH_BASE, or 0 when no path exists.

unsafe fn bfs_csr(
    row_ptr_base: usize,
    col_idx_base: usize,
    node_count: u32,
    source: u32,
    target: u32,
) -> u32 {
    if source == target {
        core::ptr::write(scratch_u32(0), source);
        return 1;
    }

    // visited[] and parent[] live after the queue in scratch.
    // Layout:  [0 .. node_count)        = BFS queue (u32 node indices)
    //          [node_count ..)          = parent index array (u32, 0xFFFF_FFFF = unvisited)
    let n = node_count as usize;
    let queue_base  = SCRATCH_BASE;
    let parent_base = SCRATCH_BASE + n * 4;

    // Initialise parent array to 0xFFFF_FFFF (sentinel for "unvisited")
    for i in 0..n {
        core::ptr::write((parent_base + i * 4) as *mut u32, 0xFFFF_FFFF_u32);
    }

    // Enqueue source
    let mut head: usize = 0;
    let mut tail: usize = 0;
    core::ptr::write((queue_base + tail * 4) as *mut u32, source);
    tail = (tail + 1) % n;
    core::ptr::write((parent_base + source as usize * 4) as *mut u32, source); // self-parent marks visited

    let mut found = false;

    'bfs: while head != tail {
        let curr = core::ptr::read((queue_base + head * 4) as *const u32);
        head = (head + 1) % n;

        let rp_start = row_ptr(row_ptr_base, curr as usize) as usize;
        let rp_end   = row_ptr(row_ptr_base, curr as usize + 1) as usize;

        for edge_pos in rp_start..rp_end {
            let nb = col_idx(col_idx_base, edge_pos);
            let parent_slot = (parent_base + nb as usize * 4) as *mut u32;
            if core::ptr::read(parent_slot) == 0xFFFF_FFFF_u32 {
                core::ptr::write(parent_slot, curr);
                if nb == target {
                    found = true;
                    break 'bfs;
                }
                core::ptr::write((queue_base + tail * 4) as *mut u32, nb);
                tail = (tail + 1) % n;
            }
        }
    }

    if !found {
        return 0;
    }

    // Reconstruct path by walking parent chain into the result region.
    // Result lives after the queue + parent arrays in scratch.
    let result_base = parent_base + n * 4;
    let mut path_len: usize = 0;
    let mut curr = target;

    loop {
        core::ptr::write((result_base + path_len * 4) as *mut u32, curr);
        path_len += 1;
        let prev = core::ptr::read((parent_base + curr as usize * 4) as *const u32);
        if prev == curr { break; } // reached the self-parented source
        curr = prev;
    }

    // Reverse the path in-place so it runs source → target
    let mut lo = 0usize;
    let mut hi = path_len - 1;
    while lo < hi {
        let a = core::ptr::read((result_base + lo * 4) as *const u32);
        let b = core::ptr::read((result_base + hi * 4) as *const u32);
        core::ptr::write((result_base + lo * 4) as *mut u32, b);
        core::ptr::write((result_base + hi * 4) as *mut u32, a);
        lo += 1;
        hi -= 1;
    }

    // Copy result to the front of scratch so the caller sees it at SCRATCH_BASE
    for i in 0..path_len {
        let val = core::ptr::read((result_base + i * 4) as *const u32);
        core::ptr::write(scratch_u32(i), val);
    }

    path_len as u32
}

// ════════════════════════════════════════════════════════════════
// Public Wasm Exports
//
// All exports are `extern "C"` with `#[no_mangle]` to produce
// predictable symbol names in the .wasm binary.
//
// IMPORTANT: Each function writes its output into the scratch region
// (SCRATCH_BASE) and returns a *const u32 pointer into that region.
// The caller must read the result before making another export call
// that would overwrite the scratch buffer.
// ════════════════════════════════════════════════════════════════

/// Compute the shortest path between two nodes in the intra-domain CSR
/// (AWS domain only in this scaffold; multi-domain routing in next sprint).
///
/// # Safety
/// Caller guarantees that `start_idx` and `end_idx` are valid node indices,
/// and that the host has written a valid IntraDomainCSR into linear memory
/// at the documented offsets before calling this function.
///
/// # Returns
/// Pointer to the first element of the path in the scratch region.
/// The element *immediately before* the pointer encodes the path length
/// (accessible as `*(ptr - 1)` from JS via a DataView). A null path
/// (no connection) is signalled by a length of 0.
#[no_mangle]
pub unsafe extern "C" fn compute_shortest_path(start_idx: u32, end_idx: u32) -> *const u32 {
    // Read node_count from scratch slot 0 (written by TypeScript host at init time).
    let node_count = core::ptr::read(scratch_u32(SCRATCH_CAPACITY - 1));

    if node_count == 0 || start_idx >= node_count || end_idx >= node_count {
        core::ptr::write(scratch_u32(0), 0); // length = 0
        return scratch_u32(0) as *const u32;
    }

    let path_len = bfs_csr(
        AWS_ROW_PTR_BASE,
        AWS_COL_IDX_BASE,
        node_count,
        start_idx,
        end_idx,
    );

    // Write length sentinel just before the result so JS can read it.
    // Scratch layout: [length][node0][node1]...[nodeN-1]
    // Shift result one slot right to make room for the length prefix.
    if path_len > 0 {
        for i in (0..path_len as usize).rev() {
            let val = core::ptr::read(scratch_u32(i));
            core::ptr::write(scratch_u32(i + 1), val);
        }
        core::ptr::write(scratch_u32(0), path_len);
    }

    scratch_u32(0) as *const u32
}

/// Evaluate the blast radius from a compromised node using multi-hop BFS
/// across both intra-domain and cross-domain CSR structures.
///
/// Writes the set of reachable node indices into the scratch region.
///
/// # Safety
/// Caller guarantees valid node index and pre-written CSR data in memory.
///
/// # Returns
/// Pointer to the result set in scratch. First element is the count.
#[no_mangle]
pub unsafe extern "C" fn evaluate_blast_radius(node_idx: u32, _max_depth: u32) -> *const u32 {
    // Read node_count from the sentinel scratch slot.
    let node_count = core::ptr::read(scratch_u32(SCRATCH_CAPACITY - 1));

    if node_count == 0 || node_idx >= node_count {
        core::ptr::write(scratch_u32(0), 0);
        return scratch_u32(0) as *const u32;
    }

    // BFS reachability set — write all reachable nodes into scratch[1..].
    // We reuse the BFS engine by scanning from node_idx with a dummy target
    // that can never match (u32::MAX), then collecting all visited nodes.
    //
    // Simpler visited-set BFS (non-path-finding variant):
    let n = node_count as usize;
    let visited_base = SCRATCH_BASE + (n + 2) * 4; // separate region from queue
    let queue_base   = SCRATCH_BASE + 4;            // scratch[1..] = queue

    // Clear visited flags
    for i in 0..n {
        core::ptr::write((visited_base + i) as *mut u8, 0u8);
    }

    let mut head: usize = 0;
    let mut tail: usize = 0;
    let mut result_count: usize = 0;

    // Enqueue seed node
    core::ptr::write((queue_base + tail * 4) as *mut u32, node_idx);
    tail += 1;
    core::ptr::write((visited_base + node_idx as usize) as *mut u8, 1u8);

    while head < tail {
        let curr = core::ptr::read((queue_base + head * 4) as *const u32);
        head += 1;

        // Write to result set (starts at scratch[1], after the length slot)
        core::ptr::write(scratch_u32(result_count + 1), curr);
        result_count += 1;

        // Walk intra-domain AWS edges
        let rp_start = row_ptr(AWS_ROW_PTR_BASE, curr as usize) as usize;
        let rp_end   = row_ptr(AWS_ROW_PTR_BASE, curr as usize + 1) as usize;
        for pos in rp_start..rp_end {
            let nb = col_idx(AWS_COL_IDX_BASE, pos);
            let vis = core::ptr::read((visited_base + nb as usize) as *const u8);
            if vis == 0 {
                core::ptr::write((visited_base + nb as usize) as *mut u8, 1u8);
                core::ptr::write((queue_base + tail * 4) as *mut u32, nb);
                tail += 1;
            }
        }

        // Walk cross-domain edges
        let cr_start = row_ptr(CROSS_ROW_PTR_BASE, curr as usize) as usize;
        let cr_end   = row_ptr(CROSS_ROW_PTR_BASE, curr as usize + 1) as usize;
        for pos in cr_start..cr_end {
            let nb = col_idx(CROSS_COL_IDX_BASE, pos);
            let vis = core::ptr::read((visited_base + nb as usize) as *const u8);
            if vis == 0 {
                core::ptr::write((visited_base + nb as usize) as *mut u8, 1u8);
                core::ptr::write((queue_base + tail * 4) as *mut u32, nb);
                tail += 1;
            }
        }
    }

    // Write length prefix
    core::ptr::write(scratch_u32(0), result_count as u32);
    scratch_u32(0) as *const u32
}

/// Detect privilege escalation vectors reachable from the given node.
///
/// Evaluates the 32-bit ExploitVector bitmask that can be accumulated
/// by traversing outgoing edges from `node_idx` in a single step.
/// Reads the domain jump type from CrossDomainCSR.domainJump to apply
/// cross-cloud escalation penalties.
///
/// # Returns
/// Accumulated 32-bit ExploitVector bitmask (matches `ExploitVector` enum
/// values defined in `src/types/simulation.ts`).
///
/// Bit layout (matches TypeScript ExploitVector enum):
///   bit 0 — ASSUME_ROLE
///   bit 1 — TOKEN_STEAL
///   bit 2 — POLICY_MUTATE
///   bit 3 — COMPROMISED_HOST
///   bits 4–31 — reserved
#[no_mangle]
pub unsafe extern "C" fn detect_privilege_escalation(node_idx: u32, current_mask: u32) -> u32 {
    let node_count = core::ptr::read(scratch_u32(SCRATCH_CAPACITY - 1));
    if node_count == 0 || node_idx >= node_count {
        return 0;
    }

    let mut accumulated_mask = current_mask;

    // ExploitVector bit constants (mirroring simulation.ts)
    const ASSUME_ROLE:      u32 = 1 << 0;
    const TOKEN_STEAL:      u32 = 1 << 1;
    const POLICY_MUTATE:    u32 = 1 << 2;
    const COMPROMISED_HOST: u32 = 1 << 3;

    // ── Intra-domain AWS escalation scan ──────────────────────────
    // Walk all outgoing AWS edges from node_idx and accumulate
    // escalation vectors based on edge type (encoded in colIdx upper bits).
    //
    // Convention: upper 8 bits of colIdx encode edge type
    //   0x01_000000 = assume link   → ASSUME_ROLE
    //   0x02_000000 = attach link   → POLICY_MUTATE
    //   0x03_000000 = member link   → TOKEN_STEAL
    //   0x04_000000 = trust link    → COMPROMISED_HOST
    //   (lower 24 bits = actual target node index)

    let aws_rp_start = row_ptr(AWS_ROW_PTR_BASE, node_idx as usize) as usize;
    let aws_rp_end   = row_ptr(AWS_ROW_PTR_BASE, node_idx as usize + 1) as usize;

    for pos in aws_rp_start..aws_rp_end {
        let packed = col_idx(AWS_COL_IDX_BASE, pos);
        let edge_type = packed >> 24;
        match edge_type {
            0x01 => accumulated_mask |= ASSUME_ROLE,
            0x02 => accumulated_mask |= POLICY_MUTATE,
            0x03 => accumulated_mask |= TOKEN_STEAL,
            0x04 => accumulated_mask |= COMPROMISED_HOST,
            _    => accumulated_mask |= ASSUME_ROLE, // conservative: unknown → assume role
        }
    }

    // ── Cross-domain escalation scan ──────────────────────────────
    // Any cross-cloud federation hop unconditionally sets TOKEN_STEAL
    // and ASSUME_ROLE — federated identity always crosses a trust boundary.
    let cr_rp_start = row_ptr(CROSS_ROW_PTR_BASE, node_idx as usize) as usize;
    let cr_rp_end   = row_ptr(CROSS_ROW_PTR_BASE, node_idx as usize + 1) as usize;

    for pos in cr_rp_start..cr_rp_end {
        let _nb = col_idx(CROSS_COL_IDX_BASE, pos);

        // Read domain jump type from Uint8 array
        let jump_type = core::ptr::read((CROSS_JUMP_BASE + pos) as *const u8);
        match jump_type {
            0 => accumulated_mask |= ASSUME_ROLE | TOKEN_STEAL, // AWS → Azure OIDC
            1 => accumulated_mask |= TOKEN_STEAL,               // Azure → K8s SA projection
            2 => accumulated_mask |= ASSUME_ROLE,               // K8s → AWS IRSA
            _ => accumulated_mask |= ASSUME_ROLE | TOKEN_STEAL, // unknown cross-cloud
        }
    }

    accumulated_mask
}
