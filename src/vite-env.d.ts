/// <reference types="vite/client" />

// ---------------------------------------------------------------------------
// Tauri Desktop Shell — Global Type Declarations
// Phase 6, Sprint 1: Tauri Desktop Shell Scaffold
// Phase 6, Sprint 4: __ACCESSGRAPH_DESKTOP__ runtime flag + save_file IPC
//
// Declares the `window.__TAURI__` sentinel injected by the Tauri runtime
// when the application is hosted inside a native desktop window container.
// When running in a standard browser this property is `undefined`.
// ---------------------------------------------------------------------------

/** Result shape returned by the Tauri `save_file` IPC command. */
interface TauriSaveFileResult {
  /** Absolute path the file was written to, or null if the user cancelled. */
  readonly savedPath: string | null
  /** True when the write completed without error. */
  readonly success: boolean
  /** Human-readable error message when success is false. */
  readonly error?: string
}

interface TauriInternals {
  /** Tauri IPC bridge — invoke Rust commands from the frontend. */
  readonly invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>

  /** Tauri event system for cross-process pub/sub. */
  readonly event: {
    listen: <T>(event: string, handler: (evt: { payload: T }) => void) => Promise<() => void>
    emit: (event: string, payload?: unknown) => Promise<void>
  }

  /** Access to the Tauri app metadata. */
  readonly app: {
    getVersion: () => Promise<string>
    getName: () => Promise<string>
  }

  /** Native window controls. */
  readonly window: {
    getCurrent: () => unknown
  }

  // Extensible — additional Tauri plugin namespaces are added here as the
  // native integration surface expands in future sprints.
  [key: string]: unknown
}

// Augment the Window interface directly (script-context .d.ts — no export needed).
interface Window {
  /**
   * Injected by the Tauri runtime when running inside a desktop container.
   * Undefined in standard browser environments.
   *
   * @see https://tauri.app/reference/javascript/api/
   */
  __TAURI__?: TauriInternals

  /**
   * Set to `true` by the AccessGraph boot sequence (`main.tsx`) when
   * `detectRuntimeEnclave()` confirms a Tauri desktop context.
   *
   * Components read this flag to branch between native OS export paths
   * (Tauri IPC `save_file` command) and standard web Blob download triggers.
   *
   * Intentionally separate from `__TAURI__` so feature-level code does not
   * need to re-check the Tauri object shape on every render.
   */
  __ACCESSGRAPH_DESKTOP__?: boolean
}
