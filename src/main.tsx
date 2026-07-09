import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import { initializeGraphWasm } from './utils/wasmLoader'

// ---------------------------------------------------------------------------
// Phase 6, Sprint 1 — Runtime Enclave Detection
// Phase 6, Sprint 4 — Desktop flag + awaited Wasm confirmation log
//
// Determines whether the app is hosted inside a Tauri native desktop shell
// or a standard web browser, and logs a clean system diagnostic on launch.
//
// When Tauri is detected, sets `window.__ACCESSGRAPH_DESKTOP__ = true` so
// any component can branch between native OS export paths and web Blob
// downloads without needing to re-inspect the Tauri object on every render.
// ---------------------------------------------------------------------------

const detectRuntimeEnclave = (): 'tauri' | 'web' => {
  if (typeof window !== 'undefined' && window.__TAURI__ !== undefined) {
    // ── Desktop context confirmed ───────────────────────────────
    // Set the global runtime flag BEFORE the React tree mounts so that
    // every component reading it during first render sees the correct value.
    window.__ACCESSGRAPH_DESKTOP__ = true

    console.log(
      '%c🖥️  ACCESSGRAPH DESKTOP RUNTIME ENCLAVE DETECTED',
      'color: #a78bfa; font-weight: bold; font-size: 13px; letter-spacing: 0.05em;'
    )
    console.info(
      '[RuntimeEnclave] Tauri IPC bridge is active. ' +
      'Native OS APIs, file system access, and system tray integration are available.'
    )
    console.info('[RuntimeEnclave] window.__ACCESSGRAPH_DESKTOP__ = true')
    return 'tauri'
  }

  // ── Web context ─────────────────────────────────────────────
  // Leave __ACCESSGRAPH_DESKTOP__ undefined so truthiness checks work
  // naturally throughout the component tree.
  console.log(
    '%c🌐  ACCESSGRAPH WEB AGNOSTIC RUNTIME DETECTED',
    'color: #34d399; font-weight: bold; font-size: 13px; letter-spacing: 0.05em;'
  )
  console.info(
    '[RuntimeEnclave] Running in browser context. ' +
    'Web APIs active; native OS integration unavailable.'
  )
  return 'web'
}

// ---------------------------------------------------------------------------
// Boot Sequence
// ---------------------------------------------------------------------------

const bootstrap = async (): Promise<void> => {
  console.group('[AccessGraph] 🚀 Boot Sequence — Phase 6, Sprint 4')

  // ── Step 1: Detect host platform and set runtime flags ─────────
  const runtimeMode = detectRuntimeEnclave()
  console.info(`[AccessGraph] Runtime mode: ${runtimeMode.toUpperCase()}`)

  // ── Step 2: Mount the React tree ───────────────────────────────
  // React renders immediately so the UI shell is responsive while the
  // Wasm binary loads asynchronously in the background.
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
  console.info('[AccessGraph] UI shell mounted.')

  // ── Step 3: Await the Wasm gateway ─────────────────────────────
  // Awaiting here (rather than fire-and-forget .then()) ensures the
  // confirmation log fires exactly once after the gateway promise
  // resolves, and any boot-time error surfaces at the top of the call
  // stack rather than inside an untracked microtask.
  try {
    const gateway = await initializeGraphWasm()
    console.info(
      `[AccessGraph] ✅ Wasm gateway ready — engine: ${gateway.isNative ? 'NATIVE RUST' : 'TS FALLBACK'}`
    )
    if (gateway.isFallback) {
      console.warn(
        '[AccessGraph] Wasm binary not found at /graph_engine.wasm — ' +
        'running TypeScript fallback paths. Run `npm run build:wasm` to compile the Rust engine.'
      )
    }
  } catch (err) {
    // Gateway itself never throws (all errors are caught internally and
    // activate the fallback), but guard here for absolute safety.
    console.error('[AccessGraph] Unexpected Wasm gateway error:', err)
  }

  console.info('[AccessGraph] 🟢 Boot complete — UI shell and performance gateway ready.')
  console.groupEnd()
}

bootstrap()
