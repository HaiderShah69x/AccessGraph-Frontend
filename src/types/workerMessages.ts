// ============================================================
// AccessGraph — Main Thread ↔ Web Worker Message Contract
// Phase 6, Sprint 1 | Headless Ingestion Pipeline
//
// This file is the single source of truth for all cross-thread
// message shapes. Both the main thread (store) and the worker
// must import exclusively from here — no inline ad-hoc types.
//
// Serialization contract:
//   • All values crossing structured-clone must be JSON-safe primitives.
//   • No class instances, Maps, Sets, or Symbols in message payloads.
//   • The `payload` field always carries a raw JSON string — the worker
//     is responsible for validating and parsing it.
// ============================================================
import type { IdentityFinding } from './compliance'

// ── Cloud Provider target discriminator ──────────────────────

/** Supported cloud targets for headless ingestion dispatches. */
export type IngestCloudTarget = 'AWS' | 'AZURE' | 'K8S'

// ── Action Enum ──────────────────────────────────────────────

/**
 * Explicit string enum governing all cross-thread message actions.
 *
 * Using a string enum (rather than a const enum) ensures the values
 * survive module boundaries and are visible at runtime for debugging.
 */
export enum WorkerAction {
  /** Main → Worker: dispatch a raw JSON string payload for ingestion. */
  INGEST_RAW_PAYLOAD = 'INGEST_RAW_PAYLOAD',

  /** Worker → Main: successful parse result crossing back to the main thread. */
  INGEST_SUCCESS = 'INGEST_SUCCESS',

  /** Worker → Main: ingestion failure with a human-readable error detail. */
  INGEST_ERROR = 'INGEST_ERROR',

  /** Main → Worker: flush the worker-side ingestion accumulator state. */
  RESET_BUFFER = 'RESET_BUFFER',
}

// ── Request (Main → Worker) ──────────────────────────────────

/**
 * Typed message dispatched from the main thread to the worker.
 *
 * `payload` carries a raw JSON string. The worker validates and
 * parses it synchronously before constructing a `ParsedGraphResult`.
 */
export interface WorkerRequestMessage {
  /** Discriminating action — matched in the worker switch-case. */
  readonly action: WorkerAction

  /**
   * Raw JSON string to be ingested.
   * Empty string is valid for `RESET_BUFFER` — ignored by the worker.
   */
  readonly payload: string

  /**
   * The cloud provider context for this ingestion run.
   * Used by the worker to route to the correct parser sub-path.
   */
  readonly targetCloud: IngestCloudTarget
}

// ── Parsed Result (Worker → Main) ────────────────────────────

/**
 * Clean, serialized graph data returned from the worker to the main thread
 * after a successful `INGEST_RAW_PAYLOAD` parse run.
 *
 * Intentionally flat — no nested class instances so structured-clone
 * can transfer this across the thread boundary with zero overhead.
 */
export interface ParsedGraphResult {
  /**
   * Parsed node descriptors extracted from the raw payload.
   * Each entry carries the four fields required by the graph renderer.
   */
  readonly nodes: ReadonlyArray<{
    readonly id:    string
    readonly type:  string
    readonly cloud: string
    readonly name:  string
  }>

  /**
   * Parsed edge descriptors extracted from the raw payload.
   * `source` and `target` reference node `id` values.
   */
  readonly links: ReadonlyArray<{
    readonly source: string
    readonly target: string
    readonly type:   string
  }>
}

// ── Response (Worker → Main) ─────────────────────────────────

/** Success response posted from the worker after a clean parse run. */
export interface WorkerSuccessResponse {
  readonly action:  WorkerAction.INGEST_SUCCESS
  readonly result:  ParsedGraphResult
  /** ISO-8601 timestamp recorded inside the worker at post time. */
  readonly parsedAt: string
  readonly complianceFindings?: IdentityFinding[]
}

/** Error response posted from the worker when ingestion fails. */
export interface WorkerErrorResponse {
  readonly action:  WorkerAction.INGEST_ERROR
  /** Human-readable description of the failure. Safe to display in UI. */
  readonly error:   string
  /** Original action that triggered the failure — useful for retry logic. */
  readonly triggeredBy: WorkerAction
}

/** Union of all possible worker → main response shapes. */
export type WorkerResponseMessage = WorkerSuccessResponse | WorkerErrorResponse
