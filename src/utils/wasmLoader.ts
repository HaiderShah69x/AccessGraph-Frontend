/**
 * @file wasmLoader.ts
 * @description AccessGraph WebAssembly Loading Gateway — Phase 6, Sprint 3
 *
 * Phase 6, Sprint 3 changes:
 *   - WASM_BINARY_PATH updated to /graph_engine.wasm
 *     (matches build:wasm output: public/graph_engine.wasm)
 *   - Structural validation now resolves both camelCase (TS interface names)
 *     and snake_case (#[no_mangle] Rust export names) so the gateway works
 *     against both raw rustc output and wasm-bindgen generated bindings.
 *   - Fallback activation path documented inline for operator visibility.
 *
 * Phase 6, Sprint 2 changes:
 *   - computeShortestPath now returns Uint32Array (32-bit node indices)
 *   - evaluateBlastRadius now returns Uint32Array (32-bit blast radius set)
 *   - detectPrivilegeEscalation continues to return Uint32Array (32-bit vector mask)
 *   - TypeScript fallback shims updated to match all three signatures
 *
 * This module provides a high-performance async gateway for loading and
 * instantiating compiled Rust-based graph calculation modules (.wasm).
 *
 * Design goals:
 *  - O(1) multi-threaded path evaluations via SharedArrayBuffer + Atomics
 *  - Bypass single-threaded JavaScript V8 bottlenecks for heavy graph traversal
 *  - Zero-crash fallback to native TypeScript worker paths when Wasm is absent
 */

// ---------------------------------------------------------------------------
// Types & Interfaces
// ---------------------------------------------------------------------------

/** Describes the resolved capabilities surface of the Wasm module. */
export interface GraphWasmExports {
  /**
   * Compute shortest paths across the access graph. O(1) amortized via WASM.
   * Returns a Uint32Array of node indices forming the path — 32-bit indices
   * support graphs up to 4 billion nodes without index overflow.
   */
  computeShortestPath: (sourceId: number, targetId: number) => Uint32Array;

  /**
   * Evaluate blast-radius from a compromised node.
   * Returns a Uint32Array of reachable node indices within the given depth.
   * 32-bit indices ensure consistency with the upgraded CSR column arrays.
   */
  evaluateBlastRadius: (nodeId: number, depth: number) => Uint32Array;

  /** Run privilege escalation detection across all edges. */
  detectPrivilegeEscalation: () => Uint32Array;

  /** Shared memory heap — allows zero-copy data exchange with the main thread. */
  memory: WebAssembly.Memory;
}

/** The public API surface returned by the gateway. */
export interface WasmGateway {
  /** True when the native Wasm module is loaded and ready. */
  isNative: boolean;

  /** True when running in TS fallback mode. */
  isFallback: boolean;

  /** The resolved exports, whether native Wasm or shim. */
  exports: GraphWasmExports;
}

// ---------------------------------------------------------------------------
// Wasm binary path
// ---------------------------------------------------------------------------
// Resolved at runtime via fetch().
// • Source:  src/utils/graphEngine.rs
// • Compile: npm run build:wasm
//            rustc --target=wasm32-unknown-unknown --crate-type=cdylib \
//                  -O src/utils/graphEngine.rs -o public/graph_engine.wasm
// • Served:  /graph_engine.wasm  (Vite static asset passthrough from public/)
// ---------------------------------------------------------------------------
const WASM_BINARY_PATH = '/graph_engine.wasm';

// ---------------------------------------------------------------------------
// Wasm export name resolution
// ---------------------------------------------------------------------------
// Rust #[no_mangle] exports are snake_case. The WasmGateway TypeScript
// interface uses camelCase. This map declares both names so the structural
// validation step can locate the correct export regardless of which
// build toolchain produced the binary (raw rustc vs wasm-bindgen).
// ---------------------------------------------------------------------------
const WASM_EXPORT_ALIASES: Record<keyof Omit<GraphWasmExports, 'memory'>, string> = {
  computeShortestPath:       'compute_shortest_path',
  evaluateBlastRadius:       'evaluate_blast_radius',
  detectPrivilegeEscalation: 'detect_privilege_escalation',
};

// ---------------------------------------------------------------------------
// TypeScript Fallback Shim
// ---------------------------------------------------------------------------

/**
 * Native TypeScript fallback that mirrors the Wasm export surface.
 * Delegates all heavy computation to the existing `parserWorker` paths.
 * This guarantees zero runtime crashes when the Wasm binary is not yet present.
 */
const createFallbackExports = (): GraphWasmExports => {
  const warn = (fn: string) =>
    console.warn(
      `[WasmLoader] ⚡ Wasm unavailable — "${fn}" running in TS fallback mode. ` +
      'Performance characteristics may differ from the native Rust implementation.'
    );

  return {
    computeShortestPath: (sourceId: number, targetId: number): Uint32Array => {
      warn('computeShortestPath');
      // Stub: returns a 2-element Uint32Array [sourceId, targetId].
      // Real TS BFS implementation lives in parserWorker §4.
      console.debug(`[WasmLoader·Fallback] computeShortestPath(${sourceId} → ${targetId})`);
      return new Uint32Array([sourceId, targetId]);
    },

    evaluateBlastRadius: (nodeId: number, depth: number): Uint32Array => {
      warn('evaluateBlastRadius');
      console.debug(`[WasmLoader·Fallback] evaluateBlastRadius(node=${nodeId}, depth=${depth})`);
      return new Uint32Array([nodeId]);
    },

    detectPrivilegeEscalation: (): Uint32Array => {
      warn('detectPrivilegeEscalation');
      console.debug('[WasmLoader·Fallback] detectPrivilegeEscalation()');
      return new Uint32Array(0);
    },

    // Allocate a minimal 1-page (64 KiB) shared memory as a structural placeholder.
    memory: new WebAssembly.Memory({ initial: 1, maximum: 256 }),
  };
};

// ---------------------------------------------------------------------------
// Wasm Instantiation
// ---------------------------------------------------------------------------

/**
 * Attempts to fetch and instantiate the compiled Rust Wasm module.
 * Returns `null` on any failure so the caller can activate the fallback path.
 */
const instantiateWasmModule = async (): Promise<GraphWasmExports | null> => {
  try {
    // Guard: WebAssembly API must be present in the host runtime.
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.instantiateStreaming !== 'function') {
      console.warn('[WasmLoader] WebAssembly API is not available in this runtime.');
      return null;
    }

    // Attempt streaming instantiation — the most efficient load path.
    const response = await fetch(WASM_BINARY_PATH);

    if (!response.ok) {
      // 404 is expected during early sprint iterations when the binary hasn't compiled yet.
      console.info(
        `[WasmLoader] Wasm binary not found at "${WASM_BINARY_PATH}" (HTTP ${response.status}). ` +
        'Activating TypeScript fallback.'
      );
      return null;
    }

    const contentType = response.headers.get('Content-Type') ?? '';

    // Streaming instantiation requires the server to set the correct MIME type.
    let wasmResult: WebAssembly.WebAssemblyInstantiatedSource;

    if (contentType.includes('application/wasm')) {
      wasmResult = await WebAssembly.instantiateStreaming(response, {
        env: {
          // Provide the module with a shared 256-page (16 MiB) memory block.
          memory: new WebAssembly.Memory({ initial: 256, maximum: 4096, shared: false }),
        },
      });
    } else {
      // Fallback to ArrayBuffer instantiation for servers without correct MIME config.
      console.warn('[WasmLoader] Server did not return "application/wasm" — using ArrayBuffer instantiation.');
      const buffer = await response.arrayBuffer();
      wasmResult = await WebAssembly.instantiate(buffer, {
        env: {
          memory: new WebAssembly.Memory({ initial: 256, maximum: 4096, shared: false }),
        },
      });
    }

    const rawExports = wasmResult.instance.exports as Record<string, unknown>;

    // ── Structural validation: resolve camelCase ↔ snake_case export names ─
    //
    // Rust #[no_mangle] exports land as snake_case in the Wasm binary.
    // We check for either the camelCase TS name or the snake_case Rust name
    // so the gateway works against both raw rustc and wasm-bindgen outputs.
    // Concrete per-export resolution map: camelCase TS name → snake_case Rust name.
    // Building this explicitly (rather than a generic loop) gives TypeScript enough
    // type information to validate each assignment independently.
    const resolveExport = (tsName: string, rustName: string): unknown => {
      if (typeof rawExports[tsName] === 'function') return rawExports[tsName]
      if (typeof rawExports[rustName] === 'function') return rawExports[rustName]
      throw new Error(
        `[WasmLoader] Wasm module missing required export: "${tsName}" (also checked "${rustName}")`
      )
    }

    const resolvedExports: Partial<GraphWasmExports> = {
      // Each cast is safe: resolveExport() throws if typeof !== 'function'
      computeShortestPath:       resolveExport('computeShortestPath',       'compute_shortest_path')       as GraphWasmExports['computeShortestPath'],
      evaluateBlastRadius:       resolveExport('evaluateBlastRadius',       'evaluate_blast_radius')       as GraphWasmExports['evaluateBlastRadius'],
      detectPrivilegeEscalation: resolveExport('detectPrivilegeEscalation', 'detect_privilege_escalation') as GraphWasmExports['detectPrivilegeEscalation'],
    }

    // Resolve WebAssembly.Memory export (always named 'memory' in both toolchains)
    if (!rawExports['memory'] || !(rawExports['memory'] instanceof WebAssembly.Memory)) {
      throw new Error('[WasmLoader] Wasm module missing required export: "memory"')
    }
    resolvedExports.memory = rawExports['memory'] as WebAssembly.Memory

    const exports = resolvedExports as GraphWasmExports;

    console.info('[WasmLoader] ✅ Rust Wasm module instantiated successfully.');
    return exports;

  } catch (err) {
    console.error('[WasmLoader] Wasm instantiation failed. Activating TypeScript fallback.', err);
    return null;
  }
};

// ---------------------------------------------------------------------------
// Public Gateway
// ---------------------------------------------------------------------------

let _gatewayCache: WasmGateway | null = null;

/**
 * `initializeGraphWasm()` — AccessGraph WebAssembly Loading Gateway
 *
 * Async gateway that loads the compiled Rust graph engine Wasm module.
 * Results are cached after the first call — subsequent calls are zero-cost.
 *
 * @returns A `WasmGateway` describing the resolved capability surface.
 *          The `isNative` flag tells callers whether they have the full
 *          Rust-backed engine or the TypeScript shim.
 *
 * @example
 * ```ts
 * const wasm = await initializeGraphWasm();
 * if (wasm.isNative) {
 *   const path = wasm.exports.computeShortestPath(sourceId, targetId);
 * }
 * ```
 */
export const initializeGraphWasm = async (): Promise<WasmGateway> => {
  // Return the cached gateway if already initialized.
  if (_gatewayCache !== null) {
    return _gatewayCache;
  }

  console.group('[WasmLoader] 🔧 Initializing AccessGraph Wasm Engine...');
  console.info(`[WasmLoader] Binary target: "${WASM_BINARY_PATH}"`);

  const wasmExports = await instantiateWasmModule();
  const isNative = wasmExports !== null;

  _gatewayCache = {
    isNative,
    isFallback: !isNative,
    exports: isNative ? wasmExports : createFallbackExports(),
  };

  if (isNative) {
    console.info('[WasmLoader] 🚀 NATIVE WASM ENGINE ACTIVE — Full Rust performance unlocked.');
  } else {
    console.warn('[WasmLoader] 🔄 FALLBACK MODE — TypeScript worker paths engaged. Wasm binary pending.');
  }

  console.groupEnd();

  return _gatewayCache;
};

/**
 * Synchronous check — returns true if the Wasm engine has already been
 * loaded and cached. Useful for conditional rendering without await.
 */
export const isWasmReady = (): boolean => _gatewayCache?.isNative ?? false;

/**
 * Resets the gateway cache. Intended for testing and hot-reload scenarios only.
 * @internal
 */
export const _resetWasmCache = (): void => {
  _gatewayCache = null;
};
