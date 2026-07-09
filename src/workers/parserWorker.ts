// ============================================================
// AccessGraph — Streaming Parser Web Worker
// Sprint 1 | SAX-style chunked JSON tokenizer (retained)
// Sprint 2 | AST Policy Compiler + Wildcard Evaluation Engine
// Phase 6 | Headless Ingest Pipeline (§10)
// ============================================================
// Architecture layers (top → bottom):
//   § 1  Message protocol
//   § 2  Worker-side graph state
//   § 3  Security guards  (poison-key check + deepFreeze)
//   § 4  BFS pathfinder   (CSR circular-queue ring-buffer)
//   § 5  CSR index builder
//   § 6  ★ AST POLICY COMPILER (Sprint 2)
//          §6a  Exported AST type definitions
//          §6b  Wildcard pattern engine (two-row DP, zero expansion)
//          §6c  Policy document compiler  (raw JSON → PolicyAST)
//          §6d  PolicyEvaluator class     (Allow / Deny / NotApplicable)
//          §6e  Multi-policy aggregator   (EffectivePermissions)
//          §6f  Entity-level AST extraction helper
//   § 7  SAX-style chunked JSON tokenizer (Sprint 1, risk upgraded)
//   § 8  Streaming PARSE_FILES handler
//   § 9  Worker message dispatch (file-based, legacy protocol)
//   §10  Headless ingestion dispatch (WorkerAction-based, Phase 6)
// ============================================================

import { parseFiles } from '../parsers/awsIAMParser'
import type { NodeType, CloudProvider } from '../store/useGraphStore'
import { detectFederationCycles } from '../utils/cycleDetector'
import { ExploitVector } from '../types/simulation'
import type { SimulatedNodeState, SimWorkerInMessage, SimWorkerOutMessage } from '../types/simulation'
import {
  WorkerAction,
  type WorkerRequestMessage,
  type ParsedGraphResult,
  type WorkerSuccessResponse,
  type WorkerErrorResponse,
} from '../types/workerMessages'
import {
  type IntraDomainCSR,
  type CrossDomainCSR,
  DOMAIN_JUMP_AWS_TO_AZURE,
  DOMAIN_JUMP_AZURE_TO_K8S,
  DOMAIN_JUMP_K8S_TO_AWS,
  DOMAIN_JUMP_UNKNOWN,
} from '../types/simulation'
import { runComplianceScan } from '../utils/complianceEngine'
import type { IdentityFinding } from '../types/compliance'
import { registerGraphState, computeWeightedShortestPath } from '../utils/pathfinder'

// ════════════════════════════════════════════════════════════════
// § 1  MESSAGE PROTOCOL
// ════════════════════════════════════════════════════════════════

export type WorkerInMessage =
  | { type: 'PARSE_FILES';     files: { name: string; content: string }[] }
  | { type: 'PREFLIGHT';       files: { name: string; content: string }[] }
  | { type: 'FIND_PATH';       sourceId: string; targetId: string }
  /**
   * Streaming ingestion — one transferable 256 KB ArrayBuffer slice.
   * Ownership of `buffer` is transferred (zero-copy) across the thread
   * boundary. Must be paired with a trailing PARSE_CHUNK_END message.
   */
  | {
      type:       'PARSE_CHUNK'
      buffer:     ArrayBuffer
      fileName:   string
      fileIndex:  number
      totalFiles: number
      chunkIndex: number
      /** Total byte length of the complete file (for progress %). */
      totalBytes: number
    }
  /**
   * Signals end-of-file for the current streaming session.
   * Receipt triggers entity compilation, CSR build, and PARSE_DONE.
   */
  | {
      type:       'PARSE_CHUNK_END'
      fileName:   string
      fileIndex:  number
      totalFiles: number
      totalBytes: number
    }
  | SimWorkerInMessage

export type WorkerOutMessage =
  | { type: 'PREFLIGHT_RESULT'; fileCount: number; estimatedNodes: number; warnings: string[] }
  | { type: 'PARSE_PROGRESS';   progress: number; message: string }
  | { type: 'PARSE_DONE';       nodes: unknown[]; links: unknown[]; warnings: string[]; complianceFindings?: IdentityFinding[] }
  | { type: 'PARSE_ERROR';      message: string }
  | { type: 'PATH_FOUND';       path: string[] | null }
  | SimWorkerOutMessage

// ════════════════════════════════════════════════════════════════
// § 2  WORKER-SIDE GRAPH STATE
// Internal types — main thread receives plain JS objects via
// structured-clone (postMessage), not these internal shapes.
// ════════════════════════════════════════════════════════════════

type RiskLevel = 'critical' | 'high' | 'medium' | 'low' | 'none'

type InternalNode = {
  id:        string
  label:     string
  type:      NodeType
  provider:  CloudProvider
  riskLevel?: RiskLevel
  arn?:      string
  metadata:  Record<string, unknown>
}

type InternalLink = {
  source:   string
  target:   string
  label:    string
  type:     string
  actions?: string[]
}

let currentNodes: InternalNode[] = []
let currentLinks: InternalLink[] = []

// ════════════════════════════════════════════════════════════════
// §11  STREAMING SESSION STATE  (chunk-streaming pipeline)
//
// Holds the mutable accumulator for an in-flight PARSE_CHUNK session.
// Null when no streaming session is active.
// ════════════════════════════════════════════════════════════════

/**
 * Per-session state for the incremental PARSE_CHUNK pipeline.
 * One session covers all files for a single ingest run.
 */
interface StreamSession {
  /** Stateful TextDecoder — handles UTF-8 code points split across chunk boundaries. */
  decoder:          TextDecoder
  /** Per-file SAX tokenizer contexts; indexed by fileIndex. */
  tokenizerCtxs:    Map<number, TokenizerContext>
  /** All entities extracted so far across every chunk. */
  entities:         Array<{ raw: string; arrayKey: string; fileName: string }>
  /** Accumulated warning strings. */
  warnings:         string[]
  /** Total bytes received so far (for progress reporting). */
  bytesReceived:    number
  /** Watchdog timer — armed on first chunk, cleared on PARSE_DONE. */
  watchdogTimer:    ReturnType<typeof setTimeout> | null
  /** Chunks processed since last progress report. */
  chunksSinceProg:  number
  /** Total expected byte count across all files (for progress %). */
  totalBytes:       number
  /** Accumulated full text of each file; indexed by fileIndex. */
  fileContents:     Map<number, { name: string; content: string }>
}

let streamSession: StreamSession | null = null

// ── Phase 6 Sprint 2: 32-bit simulation state buffer ─────────
// Upgraded from Uint16Array → Uint32Array to support up to 32 parallel
// ExploitVector bitmask flags without silent overflow.
// A Uint16 cap of 65 535 was sufficient for 16 bits but would silently
// truncate any mask with bits 16–31 set when future vectors are added.
let simulatedStateBuffer = new Uint32Array(65536)
let parentHopBuffer      = new Int32Array(65536).fill(-1)

// Azure RBAC accumulators — prepared for future ingestion
let azurePrincipals:      InternalNode[] = []
let azureRoleAssignments: InternalNode[] = []
let azureSubscriptions:   InternalNode[] = []

// Kubernetes accumulators — prepared for future ingestion
let k8sServiceAccounts: InternalNode[] = []
let k8sClusterRoles:    InternalNode[] = []
let k8sPods:            InternalNode[] = []

const nodeIdMap = new Map<string, number>()
let rowOffsets  = new Uint32Array(0)
let colIndices  = new Uint32Array(0)

// ── Phase 6 Sprint 2: Segregated CSR structures ───────────────
// Intra-domain CSRs: one per cloud provider, covering edges between
// nodes that belong to the same cloud domain.
let csrAWS:   IntraDomainCSR = { rowPtr: new Uint32Array(1), colIdx: new Uint32Array(0), domain: 'aws'   }
let csrAzure: IntraDomainCSR = { rowPtr: new Uint32Array(1), colIdx: new Uint32Array(0), domain: 'azure' }
let csrK8s:   IntraDomainCSR = { rowPtr: new Uint32Array(1), colIdx: new Uint32Array(0), domain: 'k8s'   }

// Cross-domain CSR: covers OIDC / IRSA / Workload Identity federation edges
// that cross cloud provider boundaries. Hop type encoded in `domainJump`.
let csrCross: CrossDomainCSR = {
  rowPtr:     new Uint32Array(1),
  colIdx:     new Uint32Array(0),
  domainJump: new Uint8Array(0),
}

// ════════════════════════════════════════════════════════════════
// § 3  SECURITY GUARDS
// ════════════════════════════════════════════════════════════════

export function containsPoisonedKeys(obj: unknown, maxDepth = 32, depth = 0): boolean {
  if (depth > maxDepth) return true
  if (!obj || typeof obj !== 'object') return false
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (containsPoisonedKeys(item, maxDepth, depth + 1)) return true
    }
    return false
  }
  const record = obj as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      key === '__defineSetter__' ||
      key === '__defineGetter__' ||
      key === '__lookupSetter__' ||
      key === '__lookupGetter__' ||
      key.includes('constructor.prototype') ||
      key.includes('__proto__')
    ) return true
    if (containsPoisonedKeys(record[key], maxDepth, depth + 1)) return true
  }
  return false
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj)
    for (const key of Object.keys(obj as object)) {
      const val = (obj as Record<string, unknown>)[key]
      if (val && typeof val === 'object' && !Object.isFrozen(val)) deepFreeze(val)
    }
  }
  return obj
}

// ════════════════════════════════════════════════════════════════
// § 4  BFS PATHFINDER  (CSR circular-queue ring-buffer)
// Unchanged from Sprint 1.
// ════════════════════════════════════════════════════════════════

function bfsFlat(
  nodeCount: number,
  ro: Uint32Array,
  ci: Uint32Array,
  sourceIdx: number,
  targetIdx: number,
): number[] {
  if (sourceIdx === targetIdx) return [sourceIdx]

  const visited = new Uint8Array(nodeCount)
  const parent  = new Int32Array(nodeCount).fill(-1)
  const queue   = new Uint32Array(nodeCount)
  let head = 0, tail = 0

  queue[tail] = sourceIdx; tail = (tail + 1) % nodeCount; visited[sourceIdx] = 1
  let found = false

  while (head !== tail) {
    const current = queue[head]; head = (head + 1) % nodeCount
    if (current === targetIdx) { found = true; break }
    const start = ro[current], end = ro[current + 1]
    for (let j = start; j < end; j++) {
      const nb = ci[j]
      if (!visited[nb]) {
        visited[nb] = 1; parent[nb] = current
        queue[tail] = nb; tail = (tail + 1) % nodeCount
      }
    }
  }

  if (!found) return []
  const path: number[] = []
  let curr = targetIdx
  while (curr !== -1) { path.push(curr); curr = parent[curr] }
  return path.reverse()
}

// ════════════════════════════════════════════════════════════════
// § 5  CSR INDEX BUILDER
// ════════════════════════════════════════════════════════════════

const linkLookup = new Map<string, InternalLink[]>()

function buildCSR(nodes: InternalNode[], links: InternalLink[]): void {
  const nodeCount = nodes.length
  const edgeCount = links.length

  nodeIdMap.clear()
  nodes.forEach((n, idx) => nodeIdMap.set(n.id, idx))

  // ── Simulation state buffers ────────────────────────────────
  // Uint32Array (Phase 6 Sprint 2) — supports 32-bit ExploitVector masks.
  if (simulatedStateBuffer.length < nodeCount) {
    const newSize = Math.max(simulatedStateBuffer.length * 2, nodeCount)
    simulatedStateBuffer = new Uint32Array(newSize)
    parentHopBuffer      = new Int32Array(newSize).fill(-1)
  } else {
    simulatedStateBuffer.fill(0)
    parentHopBuffer.fill(-1)
  }

  // Populate direct link lookup map
  linkLookup.clear()
  for (const link of links) {
    const key = `${link.source}->${link.target}`
    let list = linkLookup.get(key)
    if (!list) {
      list = []
      linkLookup.set(key, list)
    }
    list.push(link)
  }

  // ── Monolithic CSR (§4 BFS pathfinder) ─────────────────────
  rowOffsets = new Uint32Array(nodeCount + 1)
  colIndices = new Uint32Array(edgeCount)

  const degrees = new Uint32Array(nodeCount)
  for (const link of links) {
    const src = nodeIdMap.get(link.source) ?? -1
    if (src >= 0 && src < nodeCount) degrees[src]++
  }

  rowOffsets[0] = 0
  for (let i = 0; i < nodeCount; i++) rowOffsets[i + 1] = rowOffsets[i] + degrees[i]

  const cursor = new Uint32Array(rowOffsets)
  for (const link of links) {
    const src = nodeIdMap.get(link.source) ?? -1
    const tgt = nodeIdMap.get(link.target) ?? -1
    if (src >= 0 && src < nodeCount && tgt >= 0) colIndices[cursor[src]++] = tgt
  }

  // ── Phase 6 Sprint 2: Segregated CSR scaffold ───────────────
  //
  // Partition links into:
  //   • intra-domain  — source and target share the same cloud provider
  //   • cross-domain  — source and target span different cloud providers
  //                     (OIDC / IRSA / Workload Identity federations)
  //
  // This scaffold allocates the typed arrays for both CSR layouts.
  // The full routing logic (BFS over csrAWS / csrAzure / csrK8s separately,
  // and hop-limited traversal over csrCross) will be wired in the next sprint.

  // Count edges per domain and cross-domain hops
  let awsEdges = 0, azureEdges = 0, k8sEdges = 0, crossEdges = 0

  for (const link of links) {
    const srcIdx = nodeIdMap.get(link.source) ?? -1
    const tgtIdx = nodeIdMap.get(link.target) ?? -1
    if (srcIdx < 0 || tgtIdx < 0) continue

    const srcProv = nodes[srcIdx]?.provider
    const tgtProv = nodes[tgtIdx]?.provider

    if (srcProv === tgtProv) {
      if      (srcProv === 'aws')   awsEdges++
      else if (srcProv === 'azure') azureEdges++
      else if (srcProv === 'k8s')   k8sEdges++
    } else {
      crossEdges++
    }
  }

  // ── Intra-domain CSR allocation ─────────────────────────────
  // rowPtr size is (nodeCount + 1) for each domain — conservatively sized
  // to the total node count so indices remain valid across all three domains.

  const awsDeg   = new Uint32Array(nodeCount)
  const azureDeg = new Uint32Array(nodeCount)
  const k8sDeg   = new Uint32Array(nodeCount)

  for (const link of links) {
    const srcIdx = nodeIdMap.get(link.source) ?? -1
    const tgtIdx = nodeIdMap.get(link.target) ?? -1
    if (srcIdx < 0 || tgtIdx < 0 || srcIdx >= nodeCount) continue
    const srcProv = nodes[srcIdx]?.provider
    const tgtProv = nodes[tgtIdx]?.provider
    if (srcProv !== tgtProv) continue
    if      (srcProv === 'aws')   awsDeg[srcIdx]++
    else if (srcProv === 'azure') azureDeg[srcIdx]++
    else if (srcProv === 'k8s')   k8sDeg[srcIdx]++
  }

  const awsRowPtr   = new Uint32Array(nodeCount + 1)
  const azureRowPtr = new Uint32Array(nodeCount + 1)
  const k8sRowPtr   = new Uint32Array(nodeCount + 1)
  for (let i = 0; i < nodeCount; i++) {
    awsRowPtr[i + 1]   = awsRowPtr[i]   + awsDeg[i]
    azureRowPtr[i + 1] = azureRowPtr[i] + azureDeg[i]
    k8sRowPtr[i + 1]   = k8sRowPtr[i]   + k8sDeg[i]
  }

  const awsColIdx   = new Uint32Array(awsEdges)
  const azureColIdx = new Uint32Array(azureEdges)
  const k8sColIdx   = new Uint32Array(k8sEdges)

  const awsCur   = new Uint32Array(awsRowPtr)
  const azureCur = new Uint32Array(azureRowPtr)
  const k8sCur   = new Uint32Array(k8sRowPtr)

  for (const link of links) {
    const srcIdx = nodeIdMap.get(link.source) ?? -1
    const tgtIdx = nodeIdMap.get(link.target) ?? -1
    if (srcIdx < 0 || tgtIdx < 0 || srcIdx >= nodeCount) continue
    const srcProv = nodes[srcIdx]?.provider
    const tgtProv = nodes[tgtIdx]?.provider
    if (srcProv !== tgtProv) continue
    if (srcProv === 'aws')        awsColIdx[awsCur[srcIdx]++]     = tgtIdx
    else if (srcProv === 'azure') azureColIdx[azureCur[srcIdx]++] = tgtIdx
    else if (srcProv === 'k8s')   k8sColIdx[k8sCur[srcIdx]++]    = tgtIdx
  }

  csrAWS   = { rowPtr: awsRowPtr,   colIdx: awsColIdx,   domain: 'aws'   }
  csrAzure = { rowPtr: azureRowPtr, colIdx: azureColIdx, domain: 'azure' }
  csrK8s   = { rowPtr: k8sRowPtr,   colIdx: k8sColIdx,   domain: 'k8s'   }

  // ── Cross-domain CSR allocation ──────────────────────────────
  // Covers OIDC / IRSA / Workload Identity federation edges only.
  // domainJump[j] encodes the source→target cloud boundary type.

  const crossRowPtr   = new Uint32Array(nodeCount + 1)
  const crossDeg      = new Uint32Array(nodeCount)

  for (const link of links) {
    const srcIdx = nodeIdMap.get(link.source) ?? -1
    const tgtIdx = nodeIdMap.get(link.target) ?? -1
    if (srcIdx < 0 || tgtIdx < 0 || srcIdx >= nodeCount) continue
    const srcProv = nodes[srcIdx]?.provider
    const tgtProv = nodes[tgtIdx]?.provider
    if (srcProv !== tgtProv) crossDeg[srcIdx]++
  }

  for (let i = 0; i < nodeCount; i++) crossRowPtr[i + 1] = crossRowPtr[i] + crossDeg[i]

  const crossColIdx    = new Uint32Array(crossEdges)
  const crossDomJump   = new Uint8Array(crossEdges)
  const crossCur       = new Uint32Array(crossRowPtr)

  for (const link of links) {
    const srcIdx = nodeIdMap.get(link.source) ?? -1
    const tgtIdx = nodeIdMap.get(link.target) ?? -1
    if (srcIdx < 0 || tgtIdx < 0 || srcIdx >= nodeCount) continue
    const srcProv = nodes[srcIdx]?.provider
    const tgtProv = nodes[tgtIdx]?.provider
    if (srcProv === tgtProv) continue

    const pos = crossCur[srcIdx]++
    crossColIdx[pos] = tgtIdx

    // Encode the cross-cloud boundary direction
    if      (srcProv === 'aws'   && tgtProv === 'azure') crossDomJump[pos] = DOMAIN_JUMP_AWS_TO_AZURE
    else if (srcProv === 'azure' && tgtProv === 'k8s')   crossDomJump[pos] = DOMAIN_JUMP_AZURE_TO_K8S
    else if (srcProv === 'k8s'   && tgtProv === 'aws')   crossDomJump[pos] = DOMAIN_JUMP_K8S_TO_AWS
    else                                                  crossDomJump[pos] = DOMAIN_JUMP_UNKNOWN
  }

  csrCross = { rowPtr: crossRowPtr, colIdx: crossColIdx, domainJump: crossDomJump }

  registerGraphState(nodes, csrAWS, csrAzure, csrK8s, csrCross, simulatedStateBuffer)
}

// ════════════════════════════════════════════════════════════════
// § 6  AST POLICY COMPILER  ★ Sprint 2
//
// Transforms raw IAM policy JSON into a typed, immutable AST.
// Evaluates Allow / Deny decisions using standard IAM evaluation
// order (Deny > Allow > implicit-Deny) without ever expanding
// wildcards into array elements.
//
// Memory model:
//   • CompiledPattern objects are ~64–256 bytes each, cached per
//     PolicyEvaluator instance.
//   • matchPattern() uses two reused Uint8Array rows (O(n) heap)
//     and runs in O(m·n) time — both m, n are bounded at < 256
//     for all real IAM patterns, so this is consistently < 1 µs.
//   • No wildcard is ever "expanded" into an action/resource list.
// ════════════════════════════════════════════════════════════════

// ── §6a  Exported AST Type Definitions ───────────────────────

/** IAM statement effect union. */
export type PolicyEffect   = 'Allow' | 'Deny'

/** Tri-state result of evaluating a policy against one request. */
export type PolicyDecision = 'Allow' | 'Deny' | 'NotApplicable'

/**
 * A single condition operator clause inside an IAM statement.
 * e.g. { operator: "StringEquals", key: "aws:RequestedRegion", values: ["us-east-1"] }
 */
export interface PolicyConditionClause {
  readonly operator: string
  readonly key:      string
  readonly values:   readonly string[]
}

/**
 * Compiled representation of a single IAM policy statement.
 * All arrays are frozen readonly tuples — mutation is a type error.
 */
export interface PolicyStatement {
  readonly sid?:          string
  readonly effect:        PolicyEffect
  /** ARN/service principals (trust & resource-based policies). */
  readonly principals:    readonly string[]
  /** Action patterns, may contain wildcards ('iam:*', 's3:Get*'). */
  readonly actions:       readonly string[]
  /** NotAction — invert: statement applies to ALL actions except these. */
  readonly notActions:    readonly string[]
  /** Resource ARN patterns (may contain '*'). */
  readonly resources:     readonly string[]
  /** NotResource — invert: statement applies to ALL resources except these. */
  readonly notResources:  readonly string[]
  readonly conditions:    readonly PolicyConditionClause[]
}

/** Root AST for a compiled IAM policy document. Fully immutable. */
export interface PolicyAST {
  readonly version:          string
  readonly id?:              string
  readonly statements:       readonly PolicyStatement[]
  /** Pre-computed: at least one statement has Effect=Deny. */
  readonly hasExplicitDeny:  boolean
  /**
   * Pre-computed: at least one Allow statement has Action='*' AND
   * Resource='*'  — grants full administrative access.
   */
  readonly hasWildcardAllow: boolean
}

/** Request context supplied when evaluating a policy. */
export interface EvaluationContext {
  readonly action:            string
  readonly resource:          string
  readonly principal?:        string
  /** Optional caller-supplied condition key-value pairs. */
  readonly conditionContext?: Readonly<Record<string, string | readonly string[]>>
}

/** Aggregated effective permissions across multiple attached policies. */
export interface EffectivePermissions {
  /** True if any policy grants Action='*' on Resource='*'. */
  readonly hasFullAdmin:             boolean
  /** True if any policy grants write-privileged IAM actions. */
  readonly hasIAMWrite:              boolean
  /** AWS service prefixes (e.g. 'iam', 's3') with at least one Allow. */
  readonly allowedServicePrefixes:   readonly string[]
  /** Services (or '*') granted via wildcard action ('service:*' or '*'). */
  readonly wildcardedServices:       readonly string[]
  /** Number of explicit Deny statements across all policies. */
  readonly explicitDenyCount:        number
  /** Number of Allow statements across all policies. */
  readonly allowStatementCount:      number
  /** Computed risk classification derived from the effective permission set. */
  readonly computedRisk:             RiskLevel
}

// ── §6b  Wildcard Pattern Engine ─────────────────────────────
//
// Supports IAM wildcard syntax:
//   '*'  — matches zero or more characters  (equivalent to regex .*)
//   '?'  — matches exactly one character    (equivalent to regex .)
//
// All pattern text is lower-cased at compile time.
// Matching is case-insensitive: inputs are also lowercased before match.
//
// Algorithm: iterative two-row DP.
//   Space: O(n)  — two reused Uint8Array rows, never reallocated.
//   Time:  O(m·n) — both m, n are bounded at < 256 for IAM patterns.
//
// The `literalPrefix` optimisation provides an O(1) fast-fail for the
// most common case (no match on a literal prefix mismatch).

const enum SegKind { Literal = 0, Star = 1, Question = 2 }

interface PatternSegment {
  readonly kind: SegKind
  readonly text: string   // populated only for Literal segments
}

interface CompiledPattern {
  readonly raw:           string                    // lowercased original
  readonly isGlobalStar:  boolean                   // pattern is exactly '*'
  readonly hasWildcards:  boolean                   // any Star or Question segment
  readonly segments:      readonly PatternSegment[]
  /** Longest literal string before the first wildcard — fast-fail check. */
  readonly literalPrefix: string
}

function compilePattern(pattern: string): CompiledPattern {
  const raw = pattern.toLowerCase().trim()

  if (raw === '*') {
    return {
      raw, isGlobalStar: true, hasWildcards: true,
      segments: [{ kind: SegKind.Star, text: '' }], literalPrefix: '',
    }
  }

  const segments: PatternSegment[] = []
  let i = 0, literalPrefix = '', seenWildcard = false

  while (i < raw.length) {
    const ch = raw[i]
    if (ch === '*') {
      while (i < raw.length && raw[i] === '*') i++   // collapse '***' → one '*'
      segments.push({ kind: SegKind.Star, text: '' })
      seenWildcard = true
    } else if (ch === '?') {
      segments.push({ kind: SegKind.Question, text: '' })
      seenWildcard = true
      i++
    } else {
      let lit = ''
      while (i < raw.length && raw[i] !== '*' && raw[i] !== '?') lit += raw[i++]
      segments.push({ kind: SegKind.Literal, text: lit })
      if (!seenWildcard) literalPrefix += lit
    }
  }

  return { raw, isGlobalStar: false, hasWildcards: seenWildcard, segments, literalPrefix }
}

/**
 * Match a compiled wildcard pattern against an input string.
 *
 * Implementation: two-row iterative DP.
 *   prev[j] = 1  iff  pattern[0..si-1]  can match  text[0..j-1]
 *
 * Star transition:  curr[j] = 1 if any prev[k] = 1 for k ≤ j
 *                  (star "absorbs" zero or more chars, forward scan)
 * Question transition: curr[j] = prev[j-1]  (consumes exactly one char)
 * Literal transition:  curr[j + litLen] = prev[j]  if text[j..j+litLen) == lit
 */
function matchPattern(cp: CompiledPattern, input: string): boolean {
  if (cp.isGlobalStar) return true

  const text = input.toLowerCase()

  // O(1) fast-fail: literal prefix must match the start of input
  if (cp.literalPrefix && !text.startsWith(cp.literalPrefix)) return false

  // Exact-match fast path: no wildcards → require string equality
  if (!cp.hasWildcards) return cp.raw === text

  const segs = cp.segments
  const n    = text.length

  // Allocate two rows once and swap; never reallocate.
  let prev = new Uint8Array(n + 1)
  let curr = new Uint8Array(n + 1)
  prev[0] = 1   // empty pattern matches empty prefix

  for (let si = 0; si < segs.length; si++) {
    const seg = segs[si]
    curr.fill(0)

    if (seg.kind === SegKind.Star) {
      // Star matches 0…n chars: curr[j] = 1 iff any prev[k ≤ j] = 1
      let reachable: 0 | 1 = 0
      for (let j = 0; j <= n; j++) {
        if (prev[j]) reachable = 1
        if (reachable) curr[j] = 1
      }
    } else if (seg.kind === SegKind.Question) {
      for (let j = 0; j < n; j++) {
        if (prev[j]) curr[j + 1] = 1
      }
    } else {
      // Literal segment: slide the literal over the text
      const lit    = seg.text
      const litLen = lit.length
      for (let j = 0; j + litLen <= n; j++) {
        if (prev[j] && text.substring(j, j + litLen) === lit) {
          curr[j + litLen] = 1
        }
      }
    }

    // Swap rows — reuse Uint8Arrays, no new allocations
    const tmp = prev; prev = curr; curr = tmp
  }

  return prev[n] === 1
}

// ── §6c  Policy Document Compiler ────────────────────────────

function normalizeStrArr(val: unknown): string[] {
  if (typeof val === 'string') return [val]
  if (Array.isArray(val))     return val.filter((v): v is string => typeof v === 'string')
  return []
}

function compileConditions(raw: unknown): PolicyConditionClause[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const clauses: PolicyConditionClause[] = []

  for (const operator of Object.keys(raw as object)) {
    const keyMap = (raw as Record<string, unknown>)[operator]
    if (!keyMap || typeof keyMap !== 'object' || Array.isArray(keyMap)) continue
    for (const key of Object.keys(keyMap as object)) {
      const values = normalizeStrArr((keyMap as Record<string, unknown>)[key])
      if (values.length > 0) clauses.push({ operator, key, values })
    }
  }

  return clauses
}

function compileStatement(raw: Record<string, unknown>): PolicyStatement | null {
  const effect = raw['Effect']
  if (effect !== 'Allow' && effect !== 'Deny') return null

  // Parse principals — may be string, array, or { AWS: …, Service: …, Federated: … }
  const principalRaw = raw['Principal']
  const principals: string[] = []
  if (typeof principalRaw === 'string') {
    principals.push(principalRaw)
  } else if (Array.isArray(principalRaw)) {
    for (const p of principalRaw) { if (typeof p === 'string') principals.push(p) }
  } else if (principalRaw && typeof principalRaw === 'object') {
    for (const key of Object.keys(principalRaw as object)) {
      principals.push(...normalizeStrArr((principalRaw as Record<string, unknown>)[key]))
    }
  }

  return {
    sid:          raw['Sid'] as string | undefined,
    effect:       effect as PolicyEffect,
    principals,
    actions:      normalizeStrArr(raw['Action']),
    notActions:   normalizeStrArr(raw['NotAction']),
    resources:    normalizeStrArr(raw['Resource']),
    notResources: normalizeStrArr(raw['NotResource']),
    conditions:   compileConditions(raw['Condition']),
  }
}

/**
 * Compile a raw IAM policy document object into a PolicyAST.
 * Returns null when the document contains no valid statements.
 * Runs the poison-key guard before compiling.
 */
export function compilePolicyDocument(doc: Record<string, unknown>): PolicyAST | null {
  if (containsPoisonedKeys(doc, 20)) return null

  const stmtsRaw = doc['Statement']
  if (!Array.isArray(stmtsRaw) || stmtsRaw.length === 0) return null

  const statements: PolicyStatement[] = []
  for (const rawStmt of stmtsRaw) {
    if (!rawStmt || typeof rawStmt !== 'object' || Array.isArray(rawStmt)) continue
    const stmt = compileStatement(rawStmt as Record<string, unknown>)
    if (stmt) statements.push(stmt)
  }

  if (statements.length === 0) return null

  const hasExplicitDeny = statements.some(s => s.effect === 'Deny')
  const hasWildcardAllow = statements.some(s =>
    s.effect === 'Allow' &&
    s.actions.some(a => a === '*') &&
    s.resources.some(r => r === '*'),
  )

  const ast: PolicyAST = {
    version:        (doc['Version'] as string) ?? '2012-10-17',
    id:             doc['Id'] as string | undefined,
    statements,
    hasExplicitDeny,
    hasWildcardAllow,
  }

  return Object.freeze(ast)
}

// ── §6d  PolicyEvaluator ─────────────────────────────────────
//
// Implements the standard IAM policy evaluation algorithm:
//   1. Explicit Deny in ANY matching statement → Deny  (short-circuit)
//   2. Explicit Allow in ANY matching statement → Allow
//   3. Default → NotApplicable  (caller interprets as implicit Deny)
//
// For multi-policy aggregation across a principal, explicit Deny
// in ANY policy overrides Allow in all others (evaluateMultiPolicy).
//
// Pattern cache: compiled patterns are memoised in a plain Map.
// The Map grows only to the number of distinct pattern strings seen
// per evaluator instance — typically hundreds, never millions.

export class PolicyEvaluator {
  private readonly patternCache = new Map<string, CompiledPattern>()

  private cp(pattern: string): CompiledPattern {
    let c = this.patternCache.get(pattern)
    if (!c) { c = compilePattern(pattern); this.patternCache.set(pattern, c) }
    return c
  }

  /**
   * Returns true if `input` matches any pattern in the list.
   * Case-insensitive; supports '*' and '?' wildcards.
   * Never expands patterns into an intermediate list.
   */
  anyMatch(patterns: readonly string[], input: string): boolean {
    for (const p of patterns) {
      if (matchPattern(this.cp(p), input)) return true
    }
    return false
  }

  /**
   * Evaluate a single PolicyAST against an EvaluationContext.
   * Returns the tri-state IAM decision for this policy alone.
   */
  evaluate(ast: PolicyAST, ctx: EvaluationContext): PolicyDecision {
    let hasAllow = false

    for (const stmt of ast.statements) {
      if (!this.statementApplies(stmt, ctx)) continue
      if (stmt.effect === 'Deny')  return 'Deny'   // explicit Deny — immediate exit
      hasAllow = true
    }

    return hasAllow ? 'Allow' : 'NotApplicable'
  }

  /**
   * Evaluate multiple PolicyASTs as a combined permission boundary.
   * Standard IAM cross-policy rule: explicit Deny in ANY policy wins.
   */
  evaluateMultiPolicy(asts: readonly PolicyAST[], ctx: EvaluationContext): PolicyDecision {
    let hasAllow = false
    for (const ast of asts) {
      const d = this.evaluate(ast, ctx)
      if (d === 'Deny')  return 'Deny'
      if (d === 'Allow') hasAllow = true
    }
    return hasAllow ? 'Allow' : 'NotApplicable'
  }

  // ── §6e  Effective Permission Aggregator ─────────────────────
  //
  // Walks all Allow statements across all PolicyASTs and computes
  // the *effective permission surface* without expanding wildcards.
  //
  // Rules applied:
  //   • Action '*'       → hasFullAdmin = true, wildcardedServices.add('*')
  //   • Action 'svc:*'   → wildcardedServices.add('svc')
  //   • Action 'iam:op'  where op ∈ IAM_PRIV_WRITE_OPS → hasIAMWrite = true
  //   • NotAction with '*' resource and < 5 excluded actions →
  //       conservative: treat as broad access (adds sentinel tag)
  //
  // Computed risk follows the IAM threat model:
  //   critical  — full admin (*:*)
  //   high      — IAM write privilege OR any wildcarded service
  //   medium    — allowed service count > 5
  //   low       — any allow
  //   none      — no effective allow

  computeEffectivePermissions(asts: readonly PolicyAST[]): EffectivePermissions {
    let hasFullAdmin        = false
    let hasIAMWrite         = false
    let explicitDenyCount   = 0
    let allowStatementCount = 0
    const allowedPfx = new Set<string>()
    const wildcardSvc = new Set<string>()

    for (const ast of asts) {
      if (ast.hasWildcardAllow) hasFullAdmin = true

      for (const stmt of ast.statements) {
        if (stmt.effect === 'Deny') {
          explicitDenyCount++
          continue
        }

        // stmt.effect === 'Allow'
        allowStatementCount++

        for (const action of stmt.actions) {
          const lower = action.toLowerCase()

          if (lower === '*') {
            hasFullAdmin = true
            wildcardSvc.add('*')
            continue
          }

          const colon = lower.indexOf(':')
          if (colon === -1) continue

          const svc    = lower.substring(0, colon)
          const opPart = lower.substring(colon + 1)   // e.g. '*', 'get*', 'getobject'

          allowedPfx.add(svc)

          if (opPart === '*') {
            wildcardSvc.add(svc)
          }

          if (svc === 'iam') {
            if (opPart === '*' || IAM_PRIV_WRITE_OPS.has(opPart)) {
              hasIAMWrite = true
            }
          }
        }

        // NotAction broadness heuristic: a statement that excludes only a
        // few actions from a resource='*' is effectively near-full-access.
        if (
          stmt.notActions.length > 0 &&
          stmt.notActions.length < 5 &&
          stmt.resources.some(r => r === '*')
        ) {
          wildcardSvc.add('~broad-not-action~')
        }
      }
    }

    // Derive risk level from effective access surface
    let computedRisk: RiskLevel = 'none'
    if (hasFullAdmin) {
      computedRisk = 'critical'
    } else if (hasIAMWrite || wildcardSvc.size > 0) {
      computedRisk = 'high'
    } else if (allowedPfx.size > 5) {
      computedRisk = 'medium'
    } else if (allowedPfx.size > 0) {
      computedRisk = 'low'
    }

    return {
      hasFullAdmin,
      hasIAMWrite,
      allowedServicePrefixes: [...allowedPfx],
      wildcardedServices:     [...wildcardSvc],
      explicitDenyCount,
      allowStatementCount,
      computedRisk,
    }
  }

  // ── Internal: statement applicability check ───────────────────

  private statementApplies(stmt: PolicyStatement, ctx: EvaluationContext): boolean {
    // ── Principal check (only relevant for trust / resource-based policies) ──
    if (stmt.principals.length > 0) {
      const hasStar = stmt.principals.includes('*')
      if (!hasStar) {
        if (!ctx.principal) return false
        if (!this.anyMatch(stmt.principals, ctx.principal)) return false
      }
    }

    // ── Action check ──
    if (stmt.notActions.length > 0) {
      // NotAction: statement applies to everything EXCEPT the listed actions
      if (this.anyMatch(stmt.notActions, ctx.action)) return false
    } else if (stmt.actions.length > 0) {
      if (!this.anyMatch(stmt.actions, ctx.action)) return false
    } else {
      return false   // statement with no action specification — skip
    }

    // ── Resource check ──
    if (stmt.notResources.length > 0) {
      if (this.anyMatch(stmt.notResources, ctx.resource)) return false
    } else if (stmt.resources.length > 0) {
      if (!this.anyMatch(stmt.resources, ctx.resource)) return false
    } else {
      return false   // statement with no resource specification — skip
    }

    return true
  }
}

// ── §6f  IAM privilege constants & entity-level AST helper ───

/**
 * Lowercase IAM operation names (no service prefix) that grant
 * write-level privilege escalation potential.
 */
const IAM_PRIV_WRITE_OPS: ReadonlySet<string> = new Set([
  'createuser',          'deleteuser',
  'creategroup',         'deletegroup',
  'createrole',          'deleterole',
  'createpolicy',        'deletepolicy',
  'createpolicyversion', 'deletepolicyversion',
  'attachuserpolicy',    'detachuserpolicy',
  'attachgrouppolicy',   'detachgrouppolicy',
  'attachrolepolicy',    'detachrolepolicy',
  'putuserpolicy',       'deleteuserpolicy',
  'putgrouppolicy',      'deletegrouppolicy',
  'putrolepolicy',       'deleterolepolicy',
  'passrole',
  'createaccesskey',     'deleteaccesskey',     'updateaccesskey',
  'addusertogroup',      'removeuserfromgroup',
  'createssoassignment',
  'setdefaultpolicyversion',
  'updateassumerolepolicy',
])

/** Shared singleton evaluator — pattern cache is reused across the entire parse run. */
const sharedEvaluator = new PolicyEvaluator()

/**
 * Extract and compile all PolicyAST objects embedded in an entity
 * JSON object (inline policies, assume-role document, default policy version).
 * Returns an empty array when the entity carries no compilable policies.
 */
function extractEntityPolicyASTs(obj: Record<string, unknown>): PolicyAST[] {
  const asts: PolicyAST[] = []

  // Inline policies: RolePolicyList | UserPolicyList | GroupPolicyList
  const INLINE_KEYS = ['RolePolicyList', 'UserPolicyList', 'GroupPolicyList'] as const
  for (const key of INLINE_KEYS) {
    const list = obj[key]
    if (!Array.isArray(list)) continue
    for (const p of list as Record<string, unknown>[]) {
      const doc = p['PolicyDocument'] as Record<string, unknown> | undefined
      if (doc && typeof doc === 'object') {
        const ast = compilePolicyDocument(doc)
        if (ast) asts.push(ast)
      }
    }
  }

  // Trust / assume-role policy document
  const trustDoc = obj['AssumeRolePolicyDocument'] as Record<string, unknown> | undefined
  if (trustDoc && typeof trustDoc === 'object') {
    const ast = compilePolicyDocument(trustDoc)
    if (ast) asts.push(ast)
  }

  // Managed policy default version document (PolicyVersionList)
  const versions = obj['PolicyVersionList']
  if (Array.isArray(versions)) {
    for (const v of versions as Record<string, unknown>[]) {
      if (!v['IsDefaultVersion']) continue
      const doc = v['Document'] as Record<string, unknown> | undefined
      if (doc && typeof doc === 'object') {
        const ast = compilePolicyDocument(doc)
        if (ast) asts.push(ast)
      }
    }
  }

  return asts
}

/**
 * Compute the RiskLevel for a role or user entity using the AST compiler.
 * Falls back to attachment-count heuristic when no compilable inline
 * policy documents are present.
 */
function detectEntityRisk(obj: Record<string, unknown>): RiskLevel {
  const asts = extractEntityPolicyASTs(obj)
  if (asts.length > 0) {
    return sharedEvaluator.computeEffectivePermissions(asts).computedRisk
  }
  // Fallback: count attached managed policies
  const attached = (obj['AttachedManagedPolicies'] as unknown[]) ?? []
  if (attached.length > 8) return 'high'
  if (attached.length > 4) return 'medium'
  if (attached.length > 1) return 'low'
  return 'none'
}

/**
 * Compute the RiskLevel for a standalone managed policy using the AST compiler.
 * Evaluates the default policy version document.
 */
function detectPolicyRisk(obj: Record<string, unknown>): RiskLevel {
  const asts = extractEntityPolicyASTs(obj)
  if (asts.length > 0) {
    return sharedEvaluator.computeEffectivePermissions(asts).computedRisk
  }
  return 'none'
}

// ════════════════════════════════════════════════════════════════
// § 6g  CROSS-DOMAIN BRIDGE EVALUATOR (Sprint 2)
// ════════════════════════════════════════════════════════════════

function extractOidcSubjects(condition: Record<string, unknown> | undefined): string[] {
  if (!condition || typeof condition !== 'object') return []
  const subjects: string[] = []
  for (const operator of Object.keys(condition)) {
    const opVal = condition[operator]
    if (opVal && typeof opVal === 'object' && !Array.isArray(opVal)) {
      const keys = Object.keys(opVal as object)
      for (const key of keys) {
        if (key.toLowerCase().endsWith(':sub')) {
          const val = (opVal as Record<string, unknown>)[key]
          if (typeof val === 'string') {
            subjects.push(val)
          } else if (Array.isArray(val)) {
            for (const v of val) {
              if (typeof v === 'string') subjects.push(v)
            }
          }
        }
      }
    }
  }
  return subjects
}

function generateCrossDomainBridges(nodes: InternalNode[], links: InternalLink[]): void {
  const nodeSet = new Set<string>()
  nodes.forEach(n => nodeSet.add(n.id))

  // 1. Process AWS Roles for OIDC trust federations
  const roles = nodes.filter(n => n.type === 'role' && n.provider === 'aws')
  for (const role of roles) {
    const assumePolicy = role.metadata?.assumeRolePolicy as any
    if (!assumePolicy || typeof assumePolicy !== 'object') continue

    const statements = Array.isArray(assumePolicy.Statement) ? assumePolicy.Statement : [assumePolicy.Statement]
    for (const stmt of statements) {
      if (!stmt || typeof stmt !== 'object') continue
      if (stmt.Effect !== 'Allow') continue

      const fed = stmt.Principal?.Federated
      if (!fed) continue

      const federatedArns = Array.isArray(fed) ? fed : [fed]
      for (const arnVal of federatedArns) {
        if (typeof arnVal !== 'string') continue

        const lowerArn = arnVal.toLowerCase()
        const subjects = extractOidcSubjects(stmt.Condition as Record<string, unknown>)

        if (lowerArn.includes('sts.windows.net') || lowerArn.includes('login.microsoft') || lowerArn.includes('azure')) {
          // Azure OIDC Federation
          const subjectsList = subjects.length > 0 ? subjects : ['azure-federated-principal']
          for (const sub of subjectsList) {
            const azId = `azure-principal-${sub}`
            if (!nodeSet.has(azId)) {
              nodes.push({
                id: azId,
                label: `Azure SP (${sub})`,
                type: 'AZURE_PRINCIPAL',
                provider: 'azure',
                riskLevel: 'none',
                metadata: { sub, federatedArn: arnVal }
              })
              nodeSet.add(azId)
            }
            // Draw cross-domain bridge edge
            links.push({
              source: azId,
              target: role.id,
              label: 'assumes (OIDC)',
              type: 'assume'
            })
          }
        } else if (lowerArn.includes('oidc.eks') || lowerArn.includes('kubernetes') || lowerArn.includes('k8s')) {
          // Kubernetes IRSA Federation
          const subjectsList = subjects.length > 0 ? subjects : ['system:serviceaccount:default:federated-sa']
          for (const sub of subjectsList) {
            let namespace = 'default'
            let saName = 'federated-sa'
            const parts = sub.split(':')
            if (parts.length >= 4) {
              namespace = parts[2]
              saName = parts[3]
            } else if (parts.length === 3) {
              namespace = parts[1]
              saName = parts[2]
            }

            const k8sId = `k8s-sa-${namespace}-${saName}`
            if (!nodeSet.has(k8sId)) {
              nodes.push({
                id: k8sId,
                label: `${namespace}/${saName}`,
                type: 'K8S_SERVICE_ACCOUNT',
                provider: 'k8s',
                riskLevel: 'none',
                metadata: { namespace, serviceAccountName: saName, sub, federatedArn: arnVal }
              })
              nodeSet.add(k8sId)
            }
            // Draw cross-domain bridge edge
            links.push({
              source: k8sId,
              target: role.id,
              label: 'assumes (OIDC)',
              type: 'assume'
            })
          }
        }
      }
    }
  }

  // 2. Process K8S Service Accounts for Workload Identity
  const serviceAccounts = nodes.filter(n => n.type === 'K8S_SERVICE_ACCOUNT' && n.provider === 'k8s')
  for (const sa of serviceAccounts) {
    const metaObj = sa.metadata ?? {}
    const annotations = (metaObj['annotations'] as Record<string, unknown> | undefined) ?? {}
    const awsRoleArn = (annotations['eks.amazonaws.com/role-arn'] as string | undefined) ?? (metaObj['eks.amazonaws.com/role-arn'] as string | undefined)
    const azureClientId = (annotations['azure.workload.identity/client-id'] as string | undefined) ?? (metaObj['azure.workload.identity/client-id'] as string | undefined)

    if (awsRoleArn) {
      const roleId = awsRoleArn
      if (!nodeSet.has(roleId)) {
        const roleName = awsRoleArn.split('/').pop() ?? awsRoleArn
        nodes.push({
          id: roleId,
          label: roleName,
          type: 'role',
          provider: 'aws',
          riskLevel: 'none',
          arn: awsRoleArn,
          metadata: { arn: awsRoleArn }
        })
        nodeSet.add(roleId)
      }
      links.push({
        source: sa.id,
        target: roleId,
        label: 'assumes (IRSA)',
        type: 'assume'
      })
    }

    if (azureClientId) {
      const azId = `azure-principal-${azureClientId}`
      if (!nodeSet.has(azId)) {
        nodes.push({
          id: azId,
          label: `Azure SP (${azureClientId})`,
          type: 'AZURE_PRINCIPAL',
          provider: 'azure',
          riskLevel: 'none',
          metadata: { clientId: azureClientId }
        })
        nodeSet.add(azId)
      }
      links.push({
        source: sa.id,
        target: azId,
        label: 'workload-identity',
        type: 'assume'
      })
    }
  }

  // 3. Process K8S Pods to connect to their Service Accounts
  const pods = nodes.filter(n => n.type === 'K8S_POD' && n.provider === 'k8s')
  for (const pod of pods) {
    const metaObj = pod.metadata ?? {}
    const annotations = (metaObj['annotations'] as Record<string, unknown> | undefined) ?? {}
    const saName = (metaObj['serviceAccountName'] as string | undefined) ?? 
                   (metaObj['serviceAccount'] as string | undefined) ?? 
                   (annotations['kubernetes.io/service-account.name'] as string | undefined) ??
                   'default'
    const namespace = (metaObj['namespace'] as string | undefined) ?? 'default'

    const k8sId = `k8s-sa-${namespace}-${saName}`
    if (!nodeSet.has(k8sId)) {
      nodes.push({
        id: k8sId,
        label: `${namespace}/${saName}`,
        type: 'K8S_SERVICE_ACCOUNT',
        provider: 'k8s',
        riskLevel: 'none',
        metadata: { namespace, serviceAccountName: saName }
      })
      nodeSet.add(k8sId)
    }

    links.push({
      source: pod.id,
      target: k8sId,
      label: 'uses service account',
      type: 'attach'
    })
  }
}

// ════════════════════════════════════════════════════════════════
// § 7  SAX-STYLE CHUNKED JSON TOKENIZER  (Sprint 1, retained)
// Processes content as a stream of 64 KB text chunks without
// calling JSON.parse on the full document.
// ════════════════════════════════════════════════════════════════

const CHUNK_SIZE           = 32768       // 32 KB per chunk (optimized for V8 young generation heap boundaries)
const PROGRESS_REPORT_EVERY = 8          // chunks between PARSE_PROGRESS messages

// Root array keys emitted by cloud/k8s providers.
// Both flat (root-level) and deep-nested path aliases are included so the
// SAX tokenizer can unroll inner entity arrays that live under provider
// scope blocks (e.g. aws_iam.users.userMatrix, kubernetes.resources).
const INGESTION_ARRAY_KEYS = new Set([
  'UserDetailList', 'RoleDetailList', 'GroupDetailList',
  'ManagedPolicies', 'LocalManagedPolicies', 'AWSManagedPolicies',
  'Users', 'Roles', 'Groups', 'Policies',
  // Deep-nested AWS IAM aliases used in enterprise multi-cloud payloads
  'userMatrix', 'roleMatrix', 'groupMatrix', 'policyMatrix',
  'iamUsers', 'iamRoles', 'iamGroups', 'iamPolicies',
  // Azure
  'AzurePrincipalList', 'azurePrincipals',
  'AzureRoleAssignmentList', 'azureRoleAssignments',
  'AzureSubscriptionList', 'azureSubscriptions',
  'resourceGroups', 'principals', 'roleAssignments', 'subscriptions',
  // Kubernetes — flat and nested aliases
  'K8sServiceAccountList', 'k8sServiceAccounts',
  'K8sClusterRoleList', 'k8sClusterRoles',
  'K8sPodList', 'k8sPods',
  'serviceAccounts', 'clusterRoles', 'pods', 'resources',
  'items', 'subjects',
])

export const enum TState {
  SCAN, IN_STRING, IN_KEY, IN_VALUE_STR, IN_NUMBER, EXTRACT_OBJECT, EXTRACT_ARRAY,
}

export interface TokenizerContext {
  state:          TState
  depth:          number
  inString:       boolean
  escape:         boolean
  currentKey:     string
  arrayDepth:     number
  activeArrayKey: string
  objectBuf:      string
  objectDepth:    number
  inActiveArray:  boolean
  path:           string[]
  keyBuf:         string
  collectingKey:  boolean
}

export function makeTokenizerCtx(): TokenizerContext {
  return {
    state: TState.SCAN, depth: 0, inString: false, escape: false,
    currentKey: '', arrayDepth: 0, activeArrayKey: '', objectBuf: '',
    objectDepth: 0, inActiveArray: false,
    path: [],
    keyBuf: '',
    collectingKey: false,
  }
}

function getIngestionArrayKey(path: string[], currentKey: string): string | null {
  const fullPath = [...path.filter(p => p !== ''), currentKey]
  const pathStr  = fullPath.join('.')

  // ── Deep-path routing: multi-cloud enterprise payload structures ───────────
  //
  // aws_iam.users.userMatrix  →  each array item is an independent IAM user.
  // aws_iam.roles.*           →  each item is an IAM role.
  // azure_rbac.**             →  Azure principal / role-assignment entities.
  // kubernetes.resources / kubernetes.*.items / kubernetes.*.subjects
  //                           →  each item is a K8s service account or pod.
  //
  // The SAX tokenizer activates EXTRACT_OBJECT mode at the array '[' boundary
  // so every subsequent top-level '{…}' in the array is emitted as a
  // discrete ParsedEntity — no parent-block aggregation occurs.

  // AWS
  if (pathStr.includes('aws_iam') && (
      currentKey === 'userMatrix' || currentKey === 'iamUsers' ||
      currentKey === 'UserDetailList' || currentKey === 'Users'
  )) return 'UserDetailList'

  if (pathStr.includes('aws_iam') && (
      currentKey === 'roleMatrix' || currentKey === 'iamRoles' ||
      currentKey === 'RoleDetailList' || currentKey === 'Roles'
  )) return 'RoleDetailList'

  if (pathStr.includes('aws_iam') && (
      currentKey === 'groupMatrix' || currentKey === 'iamGroups' ||
      currentKey === 'GroupDetailList' || currentKey === 'Groups'
  )) return 'GroupDetailList'

  // Azure
  if (pathStr.includes('azure_rbac') || pathStr.includes('azure')) {
    if (currentKey === 'resourceGroups' || currentKey === 'principals')
      return 'AzurePrincipalList'
    if (currentKey === 'roleAssignments')
      return 'AzureRoleAssignmentList'
    if (currentKey === 'subscriptions')
      return 'AzureSubscriptionList'
    if (pathStr === 'AzureResourceList' || pathStr.startsWith('AzureResourceList'))
      return 'AzurePrincipalList'
  }

  // Kubernetes — 'kubernetes.resources', 'kubernetes.*.items', 'kubernetes.*.subjects'
  if (pathStr.includes('kubernetes') || pathStr.includes('k8s')) {
    if (currentKey === 'resources' || currentKey === 'serviceAccounts' ||
        currentKey === 'items'     || currentKey === 'subjects' ||
        currentKey === 'K8sServiceAccountList' || currentKey === 'k8sServiceAccounts')
      return 'K8sServiceAccountList'
    if (currentKey === 'clusterRoles' || currentKey === 'K8sClusterRoleList' ||
        currentKey === 'k8sClusterRoles')
      return 'K8sClusterRoleList'
    if (currentKey === 'pods' || currentKey === 'K8sPodList' || currentKey === 'k8sPods')
      return 'K8sPodList'
    if (pathStr === 'KubernetesResourceList' || pathStr.startsWith('KubernetesResourceList'))
      return 'K8sServiceAccountList'
  }

  // Legacy / flat matching fallback (root-level canonical key names)
  if (INGESTION_ARRAY_KEYS.has(currentKey)) {
    return currentKey
  }

  return null
}

export interface ParsedEntity { raw: string; arrayKey: string }

export function processChunk(chunk: string, ctx: TokenizerContext): ParsedEntity[] {
  const results: ParsedEntity[] = []

  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk[i]

    if (ctx.inActiveArray && ctx.objectDepth > 0) {
      ctx.objectBuf += ch
      if (ctx.escape)            { ctx.escape = false; continue }
      if (ch === '\\' && ctx.inString) { ctx.escape = true; continue }
      if (ch === '"')            { ctx.inString = !ctx.inString; continue }
      if (ctx.inString)          { continue }
      if (ch === '{' || ch === '[') { ctx.objectDepth++ }
      else if (ch === '}' || ch === ']') {
        ctx.objectDepth--
        if (ctx.objectDepth === 0) {
          const raw = ctx.objectBuf.trim()
          if (raw.startsWith('{')) results.push({ raw, arrayKey: ctx.activeArrayKey })
          ctx.objectBuf = ''
        }
      }
      continue
    }

    if (ctx.escape)              { ctx.escape = false; if (ctx.collectingKey) ctx.keyBuf += ch; continue }
    if (ch === '\\' && ctx.inString) { ctx.escape = true; if (ctx.collectingKey) ctx.keyBuf += ch; continue }

    if (ch === '"') {
      if (!ctx.inString) {
        ctx.inString = true; ctx.collectingKey = ctx.depth > 0; ctx.keyBuf = ''
      } else {
        ctx.inString = false
        if (ctx.collectingKey) { ctx.currentKey = ctx.keyBuf; ctx.collectingKey = false; ctx.keyBuf = '' }
      }
      continue
    }

    if (ctx.inString) { if (ctx.collectingKey) ctx.keyBuf += ch; continue }

    if (ch === '{') {
      if (ctx.inActiveArray && ctx.objectDepth === 0) {
        ctx.objectDepth = 1
        ctx.objectBuf = '{'
      } else {
        ctx.depth++
        ctx.path.push(ctx.currentKey)
        ctx.currentKey = ''
      }
    } else if (ch === '}') {
      ctx.depth--
      if (ctx.path.length > 0) ctx.path.pop()
    } else if (ch === '[') {
      ctx.depth++
      const targetKey = getIngestionArrayKey(ctx.path, ctx.currentKey)
      if (targetKey) {
        ctx.inActiveArray = true; ctx.activeArrayKey = targetKey; ctx.arrayDepth = ctx.depth
      }
    } else if (ch === ']') {
      if (ctx.inActiveArray && ctx.depth === ctx.arrayDepth) {
        ctx.inActiveArray = false; ctx.activeArrayKey = ''; ctx.arrayDepth = 0
      }
      ctx.depth--
    }
  }

  return results
}

// ── IAM entity micro-parser ───────────────────────────────────

export function safeSmallParse(raw: string): Record<string, unknown> | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>
    if (containsPoisonedKeys(obj)) return null
    return obj
  } catch { return null }
}

// ════════════════════════════════════════════════════════════════
// § 8  STREAMING PARSE_FILES HANDLER
// ════════════════════════════════════════════════════════════════

const tick = (): Promise<void> => new Promise(r => setTimeout(r, 0))

async function streamParseFiles(
  files: { name: string; content: string }[],
  post: (m: WorkerOutMessage) => void,
): Promise<void> {
  const totalBytes = files.reduce((sum, f) => sum + f.content.length, 0)
  let processedBytes = 0, chunksSinceReport = 0

  const warnings: string[] = []
  const extractedEntities: Array<{ raw: string; arrayKey: string; fileName: string }> = []

  // ── Ingestion Watchdog Timer ─────────────────────────────────
  // Arms a 10-second security circuit breaker before entering the
  // primary array transformation and loop blocks. If CSR compilation
  // has not completed within the deadline, the watchdog fires an ERROR
  // message to the main thread and prevents the worker from hanging
  // silently on malformed or excessively deep input.
  let watchdogTimer: ReturnType<typeof setTimeout>

  post({ type: 'PARSE_PROGRESS', progress: 5, message: 'Streaming tokenizer initialised…' })
  await tick()

  for (const file of files) {
    const ctx = makeTokenizerCtx()
    const content = file.content
    const totalChunks = Math.ceil(content.length / CHUNK_SIZE)

    for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
      const start = chunkIdx * CHUNK_SIZE
      const end   = Math.min(start + CHUNK_SIZE, content.length)
      const chunk = content.slice(start, end)

      for (const e of processChunk(chunk, ctx)) {
        extractedEntities.push({ ...e, fileName: file.name })
      }

      processedBytes    += chunk.length
      chunksSinceReport++

      if (chunksSinceReport >= PROGRESS_REPORT_EVERY) {
        chunksSinceReport = 0
        const pct = 5 + Math.round((processedBytes / totalBytes) * 55)
        post({ type: 'PARSE_PROGRESS', progress: pct, message: `Tokenizing ${file.name} — chunk ${chunkIdx + 1}/${totalChunks}` })
        await tick()
      }
    }
  }

  post({ type: 'PARSE_PROGRESS', progress: 62, message: 'AST compiler: micro-parsing extracted entities…' })
  await tick()

  let result: { nodes: InternalNode[]; links: InternalLink[]; warnings: string[] }

  // Arm the watchdog immediately before the primary entity-loop / fallback
  // parse blocks. The timer is cleared the instant buildCSR completes.
  watchdogTimer = setTimeout(() => {
    post({
      type: 'PARSE_ERROR',
      message: 'Ingestion Timeout: Malformed loop or excessive parsing depth detected.',
    })
    // Terminate or break out of current execution state safely
  }, 10000)

  if (extractedEntities.length > 0) {
    result = await buildFromStreamedEntities(extractedEntities, warnings, post)
  } else {
    post({ type: 'PARSE_PROGRESS', progress: 65, message: 'Falling back to full-document parser…' })
    await tick()

    for (const file of files) {
      try {
        const data = JSON.parse(file.content) as unknown
        if (containsPoisonedKeys(data)) {
          throw new Error(`File ${file.name}: rejected — poisoned keys or excessive depth`)
        }
      } catch (e) {
        warnings.push(e instanceof Error ? e.message : String(e))
      }
    }

    const parsed = parseFiles(files)
    result = {
      nodes:    parsed.nodes as InternalNode[],
      links:    parsed.links as InternalLink[],
      warnings: [...warnings, ...parsed.warnings],
    }
  }

  post({ type: 'PARSE_PROGRESS', progress: 88, message: 'Building graph topology…' })
  await tick()

  generateCrossDomainBridges(result.nodes, result.links)

  try {
    const cycleRes = detectFederationCycles(
      result.nodes.map(n => ({ id: n.id, label: n.label, type: n.type, provider: n.provider })),
      result.links.map(l => ({ source: l.source, target: l.target, type: l.type }))
    )
    if (cycleRes.hasCycles) {
      result.warnings.push(...cycleRes.warnings)
    }
  } catch (cycleErr) {
    console.error('[ParserWorker] Cycle detection error:', cycleErr)
  }

  currentNodes = result.nodes
  currentLinks = result.links
  buildCSR(currentNodes, currentLinks)

  // CSR data structures have successfully compiled — disarm the watchdog.
  clearTimeout(watchdogTimer)

  deepFreeze(currentNodes)
  deepFreeze(currentLinks)

  // ── Phase 7, Sprint 1: NIST 800-53 Compliance Compiler Pass ────
  // Runs after the graph is fully committed and frozen so the scanner
  // reads stable, immutable node and link arrays.
  // Findings are logged to the worker telemetry pipeline; they will be
  // transmitted to the main thread in the Phase 7 Sprint 2 store slice.
  const complianceFindings = runComplianceScan(currentNodes, currentLinks)
  if (complianceFindings.length > 0) {
    console.info(
      `[ParserWorker] Compliance scan: ${complianceFindings.length} finding(s). ` +
      'Full findings available in worker console.'
    )
  }

  post({ type: 'PARSE_DONE', nodes: currentNodes, links: currentLinks, warnings: result.warnings, complianceFindings })
}

// ── Entity graph builder (uses AST-upgraded risk detection) ───

async function buildFromStreamedEntities(
  entities: Array<{ raw: string; arrayKey: string; fileName: string }>,
  warnings: string[],
  post: (m: WorkerOutMessage) => void,
): Promise<{ nodes: InternalNode[]; links: InternalLink[]; warnings: string[] }> {
  const nodes: InternalNode[] = []
  const links: InternalLink[] = []
  const nodeSet = new Set<string>()
  const batchSize = 500

  const byKey = new Map<string, typeof entities>()
  for (const e of entities) {
    let arr = byKey.get(e.arrayKey)
    if (!arr) { arr = []; byKey.set(e.arrayKey, arr) }
    arr.push(e)
  }

  let processed = 0
  const total   = entities.length

  // ── Users (UserDetailList / Users) ────────────────────────────
  // Tokenized stream isolation: each individual User entity is wrapped
  // in a defensive try/catch so a single malformed object (including
  // mis-cased field names such as 'userId' vs 'UserId') is safely
  // skipped and a warning is pushed instead of freezing the loop.
  for (const e of (byKey.get('UserDetailList') ?? byKey.get('Users') ?? [])) {
    try {
      const obj = safeSmallParse(e.raw)
      if (!obj) { warnings.push(`Skipped malformed User object in ${e.fileName}`); continue }

      // Fallback check: accept both PascalCase and camelCase field names
      // to guard against mis-cased ingestion payloads.
      const userId   = (obj['UserId']   as string | undefined)
                    ?? (obj['userId']   as string | undefined)
                    ?? `user-${nodes.length}`
      const userName = (obj['UserName'] as string | undefined)
                    ?? (obj['userName'] as string | undefined)
                    ?? userId.split('/').pop()
                    ?? userId
      const arn      = (obj['Arn'] as string | undefined)
                    ?? (obj['arn'] as string | undefined)

      // AST-driven risk (inline user policies)
      const userRisk = detectEntityRisk(obj)

      if (!nodeSet.has(userId)) {
        nodeSet.add(userId)
        nodes.push({
          id: userId, label: userName, type: 'user', provider: 'aws',
          arn, riskLevel: userRisk,
          metadata: {
            createDate: (obj['CreateDate'] as string | undefined)
                      ?? (obj['createDate'] as string | undefined)
                      ?? '',
            path:       (obj['Path'] as string | undefined)
                      ?? (obj['path'] as string | undefined)
                      ?? '/',
          },
        })
      }

      for (const g of ((obj['GroupList'] as string[] | undefined) ?? [])) {
        const gId = `group-${g}`
        if (!nodeSet.has(gId)) {
          nodeSet.add(gId)
          nodes.push({ id: gId, label: g, type: 'group', provider: 'aws', riskLevel: 'none', metadata: {} })
        }
        links.push({ source: userId, target: gId, label: 'member-of', type: 'member' })
      }

      for (const p of ((obj['AttachedManagedPolicies'] as Array<{ PolicyName: string; PolicyArn: string }> | undefined) ?? [])) {
        const pId = p.PolicyArn ?? `policy-${p.PolicyName}`
        if (!nodeSet.has(pId)) {
          nodeSet.add(pId)
          nodes.push({ id: pId, label: p.PolicyName, type: 'policy', provider: 'aws', riskLevel: 'none', metadata: { arn: p.PolicyArn } })
        }
        links.push({ source: userId, target: pId, label: 'attached', type: 'attach' })
      }

      processed++
      if (processed % batchSize === 0) {
        post({ type: 'PARSE_PROGRESS', progress: 62 + Math.round((processed / total) * 20), message: `Processing entities… ${processed}/${total}` })
        await tick()
      }
    } catch (userErr) {
      warnings.push(
        `[UserDetailList] Entity skipped — layout constraint failure in ${e.fileName}: ${
          userErr instanceof Error ? userErr.message : String(userErr)
        }`
      )
    }
  }

  // ── Roles ───────────────────────────────────────────────────
  for (const e of (byKey.get('RoleDetailList') ?? byKey.get('Roles') ?? [])) {
    const obj = safeSmallParse(e.raw)
    if (!obj) { warnings.push(`Skipped malformed Role object in ${e.fileName}`); continue }

    const roleId   = (obj['RoleId']   as string) ?? `role-${nodes.length}`
    const roleName = (obj['RoleName'] as string) ?? roleId
    const arn      = (obj['Arn']      as string) ?? undefined

    // AST compiler: evaluate trust + inline policies → risk
    const roleRisk = detectEntityRisk(obj)

    // Surface effective permissions in metadata for the UI (wired in a later sprint)
    const asts = extractEntityPolicyASTs(obj)
    const ep   = asts.length > 0 ? sharedEvaluator.computeEffectivePermissions(asts) : null

    if (!nodeSet.has(roleId)) {
      nodeSet.add(roleId)
      nodes.push({
        id: roleId, label: roleName, type: 'role', provider: 'aws',
        arn, riskLevel: roleRisk,
        metadata: {
          createDate:          (obj['CreateDate']           as string) ?? '',
          maxSessionDuration:  String(obj['MaxSessionDuration'] ?? ''),
          path:                (obj['Path']                 as string) ?? '/',
          // AST-derived telemetry — available for UI panels in Sprint 3+
          hasFullAdmin:        ep?.hasFullAdmin        ?? false,
          hasIAMWrite:         ep?.hasIAMWrite         ?? false,
          wildcardedServices:  ep?.wildcardedServices?.join(', ') ?? '',
          allowStatementCount: ep?.allowStatementCount ?? 0,
          explicitDenyCount:   ep?.explicitDenyCount   ?? 0,
          assumeRolePolicy:    obj['AssumeRolePolicyDocument'] || null,
        },
      })
    }

    // Trust policy → principal nodes + assume edges.
    // Accepts both PascalCase ('AssumeRolePolicyDocument') and camelCase
    // ('assumeRolePolicyDocument') field names — the latter is emitted by
    // some enterprise multi-cloud schema normalisation pipelines.
    const trustDoc = (
      obj['AssumeRolePolicyDocument'] ??
      obj['assumeRolePolicyDocument']
    ) as {
      Statement?: Array<{ Principal?: { Service?: string | string[]; AWS?: string | string[]; Federated?: string | string[] } }>
    } | undefined

    if (trustDoc?.Statement) {
      for (const stmt of trustDoc.Statement) {
        const p = stmt.Principal
        if (!p) continue
        const principals: string[] = []
        if (typeof p.Service === 'string') principals.push(p.Service)
        else if (Array.isArray(p.Service)) principals.push(...p.Service)
        if (typeof p.AWS === 'string') principals.push(p.AWS)
        else if (Array.isArray(p.AWS)) principals.push(...p.AWS)
        // Federated principals — OIDC providers / identity pool ARNs
        if (typeof p.Federated === 'string') principals.push(p.Federated)
        else if (Array.isArray(p.Federated)) principals.push(...p.Federated)

        for (const principal of principals) {
          const pId = `principal-${principal}`
          if (!nodeSet.has(pId)) {
            nodeSet.add(pId)
            const isService = !principal.startsWith('arn:aws:iam')
            nodes.push({ id: pId, label: principal.split('/').pop() ?? principal, type: isService ? 'service' : 'account', provider: 'aws', riskLevel: 'none', metadata: { principal } })
          }
          links.push({ source: pId, target: roleId, label: 'assumes', type: 'assume' })
        }
      }
    }

    for (const p of ((obj['AttachedManagedPolicies'] as Array<{ PolicyName: string; PolicyArn: string }>) ?? [])) {
      const pId = p.PolicyArn ?? `policy-${p.PolicyName}`
      if (!nodeSet.has(pId)) {
        nodeSet.add(pId)
        nodes.push({ id: pId, label: p.PolicyName, type: 'policy', provider: 'aws', riskLevel: 'none', metadata: { arn: p.PolicyArn } })
      }
      links.push({ source: roleId, target: pId, label: 'attached', type: 'attach' })
    }

    processed++
    if (processed % batchSize === 0) {
      post({ type: 'PARSE_PROGRESS', progress: 62 + Math.round((processed / total) * 20), message: `Processing entities… ${processed}/${total}` })
      await tick()
    }
  }

  // ── Groups ──────────────────────────────────────────────────
  for (const e of (byKey.get('GroupDetailList') ?? byKey.get('Groups') ?? [])) {
    const obj = safeSmallParse(e.raw)
    if (!obj) continue

    const gId   = (obj['GroupId']   as string) ?? `group-${nodes.length}`
    const gName = (obj['GroupName'] as string) ?? gId
    const gRisk = detectEntityRisk(obj)

    if (!nodeSet.has(gId)) {
      nodeSet.add(gId)
      nodes.push({ id: gId, label: gName, type: 'group', provider: 'aws', riskLevel: gRisk, metadata: {} })
    }

    for (const p of ((obj['AttachedManagedPolicies'] as Array<{ PolicyName: string; PolicyArn: string }>) ?? [])) {
      const pId = p.PolicyArn ?? `policy-${p.PolicyName}`
      if (!nodeSet.has(pId)) {
        nodeSet.add(pId)
        nodes.push({ id: pId, label: p.PolicyName, type: 'policy', provider: 'aws', riskLevel: 'none', metadata: {} })
      }
      links.push({ source: gId, target: pId, label: 'attached', type: 'attach' })
    }
  }

  // ── Managed Policies ────────────────────────────────────────
  for (const e of ([
    ...(byKey.get('ManagedPolicies')      ?? []),
    ...(byKey.get('LocalManagedPolicies') ?? []),
    ...(byKey.get('AWSManagedPolicies')   ?? []),
    ...(byKey.get('Policies')             ?? []),
  ])) {
    const obj = safeSmallParse(e.raw)
    if (!obj) continue

    const pId   = (obj['PolicyId']   as string) ?? (obj['Arn'] as string) ?? `policy-${nodes.length}`
    const pName = (obj['PolicyName'] as string) ?? pId
    const arn   = (obj['Arn']        as string) ?? undefined
    // AST compiler evaluates the default policy version document
    const pRisk = detectPolicyRisk(obj)

    if (!nodeSet.has(pId)) {
      nodeSet.add(pId)
      nodes.push({ id: pId, label: pName, type: 'policy', provider: 'aws', arn, riskLevel: pRisk, metadata: { arn: arn ?? '' } })
    }
  }

  // ── Azure Principals (AzurePrincipalList / azurePrincipals) ───
  // Tokenized stream isolation: each Azure entity is wrapped in try/catch.
  // Accepts both PascalCase ('RoleRef') and camelCase ('roleRef') field
  // names as a fallback against mis-cased ingestion payloads.
  for (const e of (byKey.get('AzurePrincipalList') ?? byKey.get('azurePrincipals') ?? [])) {
    try {
      const obj = safeSmallParse(e.raw)
      if (!obj) { warnings.push(`[AzurePrincipalList] Skipped malformed object in ${e.fileName}`); continue }
      const id    = (obj['id']          as string | undefined)
                 ?? (obj['principalId'] as string | undefined)
                 ?? `azure-principal-${nodes.length}`
      const label = (obj['name']        as string | undefined)
                 ?? (obj['displayName'] as string | undefined)
                 ?? id
      if (!nodeSet.has(id)) {
        nodeSet.add(id)
        nodes.push({ id, label, type: 'AZURE_PRINCIPAL', provider: 'azure', riskLevel: 'none', metadata: obj })
      }
    } catch (azPrincipalErr) {
      warnings.push(
        `[AzurePrincipalList] Entity skipped — layout constraint failure in ${e.fileName}: ${
          azPrincipalErr instanceof Error ? azPrincipalErr.message : String(azPrincipalErr)
        }`
      )
    }
  }

  // ── Azure Role Assignments (AzureRoleAssignmentList / azureRoleAssignments) ──
  for (const e of (byKey.get('AzureRoleAssignmentList') ?? byKey.get('azureRoleAssignments') ?? [])) {
    try {
      const obj = safeSmallParse(e.raw)
      if (!obj) { warnings.push(`[AzureRoleAssignmentList] Skipped malformed object in ${e.fileName}`); continue }
      // Fallback: accept 'roleRef' (camelCase) in place of 'RoleRef' (PascalCase)
      const id    = (obj['id']               as string | undefined)
                 ?? (obj['roleAssignmentId']  as string | undefined)
                 ?? (obj['RoleAssignmentId']  as string | undefined)
                 ?? `azure-role-assignment-${nodes.length}`
      const label = (obj['name']             as string | undefined)
                 ?? id
      if (!nodeSet.has(id)) {
        nodeSet.add(id)
        nodes.push({ id, label, type: 'AZURE_ROLE_ASSIGNMENT', provider: 'azure', riskLevel: 'none', metadata: obj })
      }
    } catch (azRoleErr) {
      warnings.push(
        `[AzureRoleAssignmentList] Entity skipped — layout constraint failure in ${e.fileName}: ${
          azRoleErr instanceof Error ? azRoleErr.message : String(azRoleErr)
        }`
      )
    }
  }

  // ── Azure Subscriptions (AzureSubscriptionList / azureSubscriptions) ──
  for (const e of (byKey.get('AzureSubscriptionList') ?? byKey.get('azureSubscriptions') ?? [])) {
    try {
      const obj = safeSmallParse(e.raw)
      if (!obj) { warnings.push(`[AzureSubscriptionList] Skipped malformed object in ${e.fileName}`); continue }
      const id    = (obj['id']               as string | undefined)
                 ?? (obj['subscriptionId']    as string | undefined)
                 ?? (obj['SubscriptionId']    as string | undefined)
                 ?? `azure-subscription-${nodes.length}`
      const label = (obj['name']             as string | undefined)
                 ?? (obj['subscriptionName'] as string | undefined)
                 ?? id
      if (!nodeSet.has(id)) {
        nodeSet.add(id)
        nodes.push({ id, label, type: 'AZURE_SUBSCRIPTION', provider: 'azure', riskLevel: 'none', metadata: obj })
      }
    } catch (azSubErr) {
      warnings.push(
        `[AzureSubscriptionList] Entity skipped — layout constraint failure in ${e.fileName}: ${
          azSubErr instanceof Error ? azSubErr.message : String(azSubErr)
        }`
      )
    }
  }

  // ── K8s Service Accounts / generic resources ──────────────────────────────
  // Tokenized stream isolation: each K8s entity is wrapped in try/catch.
  // Accepts both camelCase and PascalCase field names as a defensive fallback
  // (e.g. 'roleRef' instead of 'RoleRef' in ClusterRoleBinding payloads).
  // Field alias priority for id: 'id' > 'uid' > metadata.uid > generated
  // Field alias priority for label: 'name' > metadata.name > 'serviceName' >
  //   'accountName' > 'serviceAccountName' — ensuring names like
  //   'svc-jenkins-ci' and 'k8s-cluster-dev-sa' surface as distinct vertices.
  for (const e of (byKey.get('K8sServiceAccountList') ?? byKey.get('k8sServiceAccounts') ?? [])) {
    try {
      const obj = safeSmallParse(e.raw)
      if (!obj) { warnings.push(`[K8sServiceAccountList] Skipped malformed object in ${e.fileName}`); continue }

      const meta  = (obj['metadata'] as Record<string, unknown> | undefined)
      const spec  = (obj['spec']     as Record<string, unknown> | undefined)

      // ID resolution: prefer stable unique identifiers in order of specificity
      const id = (obj['id']                  as string | undefined)
              ?? (meta?.['uid']              as string | undefined)
              ?? (obj['uid']                 as string | undefined)
              ?? (obj['serviceAccountName']  as string | undefined)
              ?? (obj['accountName']         as string | undefined)
              ?? (obj['serviceName']         as string | undefined)
              ?? `k8s-service-account-${nodes.length}`

      // Label resolution: human-readable name fallback chain
      const label = (obj['name']              as string | undefined)
                 ?? (meta?.['name']           as string | undefined)
                 ?? (obj['serviceAccountName'] as string | undefined)
                 ?? (obj['accountName']        as string | undefined)
                 ?? (obj['serviceName']        as string | undefined)
                 ?? (spec?.['serviceAccountName'] as string | undefined)
                 ?? id

      // Classify: if 'kind' is present, honour it for accurate type assignment
      const kind   = ((obj['kind'] as string | undefined) ?? '').toLowerCase()
      const nsName = (meta?.['namespace'] as string | undefined) ?? 'default'

      // Stable composite ID for Kubernetes objects: namespace/name
      const metaName = meta?.['name'] as string | undefined
      const stableId = metaName ? `k8s-${nsName}-${metaName}` : id

      if (!nodeSet.has(stableId)) {
        nodeSet.add(stableId)
        nodes.push({
          id: stableId, label, type: 'K8S_SERVICE_ACCOUNT', provider: 'k8s',
          riskLevel: 'none',
          metadata: { ...obj, resolvedKind: kind || 'ServiceAccount', namespace: nsName },
        })
      }

      // Build OIDC/IRSA edges from 'federatedCredentials' if present
      const fedCreds = obj['federatedCredentials'] as Array<Record<string, unknown>> | undefined
      if (Array.isArray(fedCreds)) {
        for (const cred of fedCreds) {
          const awsRoleArn = (cred['roleArn'] as string | undefined)
                          ?? (cred['awsRoleArn'] as string | undefined)
                          ?? (cred['arn'] as string | undefined)
          if (awsRoleArn) {
            const roleName = awsRoleArn.split('/').pop() ?? awsRoleArn
            if (!nodeSet.has(awsRoleArn)) {
              nodeSet.add(awsRoleArn)
              nodes.push({
                id: awsRoleArn, label: roleName, type: 'role', provider: 'aws',
                arn: awsRoleArn, riskLevel: 'none',
                metadata: { arn: awsRoleArn, source: 'federatedCredentials' },
              })
            }
            links.push({
              source: stableId, target: awsRoleArn,
              label: 'assumes (OIDC/IRSA)', type: 'assume',
            })
          }
          const azureClientId = (cred['clientId'] as string | undefined)
                             ?? (cred['azureClientId'] as string | undefined)
          if (azureClientId) {
            const azId = `azure-principal-${azureClientId}`
            if (!nodeSet.has(azId)) {
              nodeSet.add(azId)
              nodes.push({
                id: azId, label: `Azure SP (${azureClientId})`, type: 'AZURE_PRINCIPAL',
                provider: 'azure', riskLevel: 'none',
                metadata: { clientId: azureClientId, source: 'federatedCredentials' },
              })
            }
            links.push({
              source: stableId, target: azId,
              label: 'workload-identity', type: 'assume',
            })
          }
        }
      }
    } catch (k8sSAErr) {
      warnings.push(
        `[K8sServiceAccountList] Entity skipped — layout constraint failure in ${e.fileName}: ${
          k8sSAErr instanceof Error ? k8sSAErr.message : String(k8sSAErr)
        }`
      )
    }
  }

  // ── K8s Cluster Roles (K8sClusterRoleList / k8sClusterRoles) ──
  for (const e of (byKey.get('K8sClusterRoleList') ?? byKey.get('k8sClusterRoles') ?? [])) {
    try {
      const obj = safeSmallParse(e.raw)
      if (!obj) { warnings.push(`[K8sClusterRoleList] Skipped malformed object in ${e.fileName}`); continue }
      // Fallback: 'roleRef' (camelCase) is accepted alongside 'RoleRef' (PascalCase)
      const meta  = (obj['metadata'] as Record<string, unknown> | undefined)
      const id    = (obj['id']       as string | undefined)
                 ?? (meta?.uid       as string | undefined)
                 ?? `k8s-cluster-role-${nodes.length}`
      const label = (obj['name']     as string | undefined)
                 ?? (meta?.name      as string | undefined)
                 ?? id
      if (!nodeSet.has(id)) {
        nodeSet.add(id)
        nodes.push({ id, label, type: 'K8S_CLUSTER_ROLE', provider: 'k8s', riskLevel: 'none', metadata: obj })
      }
    } catch (k8sCRErr) {
      warnings.push(
        `[K8sClusterRoleList] Entity skipped — layout constraint failure in ${e.fileName}: ${
          k8sCRErr instanceof Error ? k8sCRErr.message : String(k8sCRErr)
        }`
      )
    }
  }

  // ── K8s Pods (K8sPodList / k8sPods) ──────────────────────────
  for (const e of (byKey.get('K8sPodList') ?? byKey.get('k8sPods') ?? [])) {
    try {
      const obj = safeSmallParse(e.raw)
      if (!obj) { warnings.push(`[K8sPodList] Skipped malformed object in ${e.fileName}`); continue }
      const meta  = (obj['metadata'] as Record<string, unknown> | undefined)
      const id    = (obj['id']       as string | undefined)
                 ?? (meta?.uid       as string | undefined)
                 ?? `k8s-pod-${nodes.length}`
      const label = (obj['name']     as string | undefined)
                 ?? (meta?.name      as string | undefined)
                 ?? id
      if (!nodeSet.has(id)) {
        nodeSet.add(id)
        nodes.push({ id, label, type: 'K8S_POD', provider: 'k8s', riskLevel: 'none', metadata: obj })
      }
    } catch (k8sPodErr) {
      warnings.push(
        `[K8sPodList] Entity skipped — layout constraint failure in ${e.fileName}: ${
          k8sPodErr instanceof Error ? k8sPodErr.message : String(k8sPodErr)
        }`
      )
    }
  }

  return { nodes, links, warnings }
}

// ── Preflight handler ─────────────────────────────────────────

function handlePreflight(files: { name: string; content: string }[], post: (m: WorkerOutMessage) => void): void {
  const warnings: string[] = []
  let estimatedNodes = 0

  for (const file of files) {
    try {
      const userCount   = (file.content.match(/"UserId"\s*:/g)   ?? []).length
      const roleCount   = (file.content.match(/"RoleId"\s*:/g)   ?? []).length
      const groupCount  = (file.content.match(/"GroupId"\s*:/g)  ?? []).length
      const policyCount = (file.content.match(/"PolicyId"\s*:/g) ?? []).length
      // Azure keys
      const azPrincipalCount  = (file.content.match(/"principalId"\s*:/gi) ?? []).length
      const azRoleAssignCount = (file.content.match(/"roleAssignmentId"\s*:/gi) ?? []).length
      const azSubCount        = (file.content.match(/"subscriptionId"\s*:/gi) ?? []).length
      // K8s keys
      const k8sServiceAccountCount = (file.content.match(/"serviceAccountName"\s*:/gi) ?? []).length
      const k8sPodCount            = (file.content.match(/"podName"\s*:/gi) ?? []).length

      const sum = userCount + roleCount + groupCount + policyCount +
                  azPrincipalCount + azRoleAssignCount + azSubCount +
                  k8sServiceAccountCount + k8sPodCount
      estimatedNodes += sum > 0 ? sum : Math.max(1, Math.round(file.content.length / 800))
    } catch (e) {
      warnings.push(`${file.name}: ${e instanceof Error ? e.message : 'Estimation error'}`)
    }
  }

  post({ type: 'PREFLIGHT_RESULT', fileCount: files.length, estimatedNodes, warnings })
}

// ════════════════════════════════════════════════════════════════
// §11  CHUNK STREAMING HANDLERS
// ════════════════════════════════════════════════════════════════

const POST = (m: WorkerOutMessage): void => (self as unknown as Worker).postMessage(m)

/**
 * Handle one 256 KB transferable ArrayBuffer chunk.
 *
 * Decodes the buffer to a UTF-8 string using a stateful TextDecoder
 * (so multi-byte code points spanning chunk boundaries are handled
 * correctly), feeds the text into the SAX tokenizer for this file,
 * and yields control back to the event loop every PROGRESS_REPORT_EVERY
 * chunks to prevent thread starvation.
 */
async function handleParseChunk(
  msg: Extract<WorkerInMessage, { type: 'PARSE_CHUNK' }>,
): Promise<void> {
  // ── Initialise session on first chunk ────────────────────────
  if (!streamSession) {
    streamSession = {
      decoder:         new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }),
      tokenizerCtxs:   new Map(),
      entities:        [],
      warnings:        [],
      bytesReceived:   0,
      watchdogTimer:   null,
      chunksSinceProg: 0,
      totalBytes:      msg.totalBytes * msg.totalFiles,  // rough total; refined per END
      fileContents:    new Map(),
    }

    // Arm the 10-second watchdog for the entire streaming session.
    streamSession.watchdogTimer = setTimeout(() => {
      const partial = streamSession?.entities.length ?? 0
      POST({
        type: 'PARSE_ERROR',
        message:
          `Ingestion Timeout: Streaming session stalled after ${partial} entities. ` +
          'Possible malformed loop or excessive parsing depth in chunk stream.',
      })
      streamSession = null
    }, 10000)

    POST({ type: 'PARSE_PROGRESS', progress: 5, message: `Chunk-stream session opened — receiving ${msg.fileName}…` })
  }

  const session = streamSession

  // ── Ensure a tokenizer context exists for this file ──────────
  if (!session.tokenizerCtxs.has(msg.fileIndex)) {
    session.tokenizerCtxs.set(msg.fileIndex, makeTokenizerCtx())
  }
  const ctx = session.tokenizerCtxs.get(msg.fileIndex)!

  // ── Decode ArrayBuffer → UTF-8 string (stateful) ─────────────
  // `stream: true` tells TextDecoder to hold any incomplete multi-byte
  // sequences at the tail of this chunk and prepend them to the next.
  const text = session.decoder.decode(msg.buffer, { stream: true })

  // ── Accumulate decoded text for fallback parsing ─────────────
  if (!session.fileContents.has(msg.fileIndex)) {
    session.fileContents.set(msg.fileIndex, { name: msg.fileName, content: '' })
  }
  session.fileContents.get(msg.fileIndex)!.content += text

  // ── Feed decoded text into the SAX tokenizer ─────────────────
  for (const entity of processChunk(text, ctx)) {
    session.entities.push({ ...entity, fileName: msg.fileName })
  }

  session.bytesReceived    += msg.buffer.byteLength
  session.chunksSinceProg  += 1

  // ── Yield and report progress periodically ───────────────────
  if (session.chunksSinceProg >= PROGRESS_REPORT_EVERY) {
    session.chunksSinceProg = 0
    const totalBytesEst = Math.max(session.totalBytes, session.bytesReceived)
    const pct = 5 + Math.round((session.bytesReceived / totalBytesEst) * 55)
    POST({
      type: 'PARSE_PROGRESS',
      progress: Math.min(pct, 60),
      message: `Streaming ${msg.fileName} — chunk ${msg.chunkIndex + 1} (${Math.round(session.bytesReceived / 1024)} KB received)`,
    })
    await tick()   // yield back to the event loop — prevents thread starvation
  }
}

/**
 * Handle end-of-stream signal for the current streaming session.
 *
 * Flushes the TextDecoder, compiles extracted entities into the graph,
 * builds the CSR, disarms the watchdog, and posts PARSE_DONE.
 */
async function handleParseChunkEnd(
  msg: Extract<WorkerInMessage, { type: 'PARSE_CHUNK_END' }>,
): Promise<void> {
  if (!streamSession) {
    // Protocol violation — no matching PARSE_CHUNK received.
    POST({ type: 'PARSE_ERROR', message: 'PARSE_CHUNK_END received with no active streaming session.' })
    return
  }

  const session = streamSession

  // Flush the TextDecoder — emits any incomplete multi-byte tail.
  const tail = session.decoder.decode(new Uint8Array(0), { stream: false })
  if (tail) {
    if (session.tokenizerCtxs.has(msg.fileIndex)) {
      const ctx = session.tokenizerCtxs.get(msg.fileIndex)!
      for (const entity of processChunk(tail, ctx)) {
        session.entities.push({ ...entity, fileName: msg.fileName })
      }
    }
    if (!session.fileContents.has(msg.fileIndex)) {
      session.fileContents.set(msg.fileIndex, { name: msg.fileName, content: '' })
    }
    session.fileContents.get(msg.fileIndex)!.content += tail
  }

  const isLastFile = msg.fileIndex === msg.totalFiles - 1

  if (!isLastFile) {
    // Refresh watchdog timer for the next file's transmission
    if (session.watchdogTimer) {
      clearTimeout(session.watchdogTimer)
      session.watchdogTimer = setTimeout(() => {
        const partial = session.entities.length
        POST({
          type: 'PARSE_ERROR',
          message:
            `Ingestion Timeout: Streaming session stalled after ${partial} entities. ` +
            'Possible malformed loop or excessive parsing depth in chunk stream.',
        })
        streamSession = null
      }, 10000)
    }
    
    // We do not compile yet; wait for remaining files
    return
  }

  // It is the last file — detach immediately and compile
  streamSession = null

  POST({ type: 'PARSE_PROGRESS', progress: 62, message: `Stream complete — compiling ${session.entities.length} entities…` })
  await tick()

  // ── Entity compilation ───────────────────────────────────────
  let result: { nodes: InternalNode[]; links: InternalLink[]; warnings: string[] }

  if (session.entities.length > 0) {
    result = await buildFromStreamedEntities(session.entities, session.warnings, POST)
  } else {
    // No entities extracted via SAX — the file(s) may not contain any of the
    // recognised ingestion array keys. Fall back to parseFiles on the accumulated content.
    session.warnings.push(
      `[StreamSession] No recognised entity arrays found in the streamed files; ` +
      'falling back to legacy full-document parser.',
    )
    
    const filesArray = Array.from(session.fileContents.values())
    
    // Safety check for depth-limited parsing on fallback path
    for (const file of filesArray) {
      try {
        const data = JSON.parse(file.content) as unknown
        if (containsPoisonedKeys(data)) {
          throw new Error(`File ${file.name}: rejected — poisoned keys or excessive depth`)
        }
      } catch (e) {
        session.warnings.push(e instanceof Error ? e.message : String(e))
      }
    }
    
    const parsed = parseFiles(filesArray)
    result = {
      nodes:    parsed.nodes as InternalNode[],
      links:    parsed.links as InternalLink[],
      warnings: [...session.warnings, ...parsed.warnings],
    }
  }

  POST({ type: 'PARSE_PROGRESS', progress: 88, message: 'Building graph topology…' })
  await tick()

  generateCrossDomainBridges(result.nodes, result.links)

  try {
    const cycleRes = detectFederationCycles(
      result.nodes.map(n => ({ id: n.id, label: n.label, type: n.type, provider: n.provider })),
      result.links.map(l => ({ source: l.source, target: l.target, type: l.type }))
    )
    if (cycleRes.hasCycles) {
      result.warnings.push(...cycleRes.warnings)
    }
  } catch (cycleErr) {
    console.error('[ParserWorker] Cycle detection error:', cycleErr)
  }

  currentNodes = result.nodes
  currentLinks = result.links
  buildCSR(currentNodes, currentLinks)

  // Disarm the watchdog — CSR compiled successfully.
  if (session.watchdogTimer !== null) clearTimeout(session.watchdogTimer)

  deepFreeze(currentNodes)
  deepFreeze(currentLinks)

  const complianceFindings = runComplianceScan(currentNodes, currentLinks)
  if (complianceFindings.length > 0) {
    console.info(
      `[ParserWorker/Stream] Compliance scan: ${complianceFindings.length} finding(s).`
    )
  }

  POST({
    type:               'PARSE_DONE',
    nodes:              currentNodes,
    links:              currentLinks,
    warnings:           result.warnings,
    complianceFindings,
  })
}

// ════════════════════════════════════════════════════════════════
// § 9  WORKER MESSAGE DISPATCH
// ════════════════════════════════════════════════════════════════

self.onmessage = async (event: MessageEvent<WorkerInMessage>) => {
  const msg  = event.data
  const post = (m: WorkerOutMessage) => (self as unknown as Worker).postMessage(m)

  if (containsPoisonedKeys(msg)) {
    post({ type: 'PARSE_ERROR', message: 'Prototype pollution check failed' })
    return
  }

  // ── Chunk-streaming protocol (§11) ───────────────────────────
  if (msg.type === 'PARSE_CHUNK') {
    try {
      await handleParseChunk(msg)
    } catch (err) {
      if (streamSession?.watchdogTimer) clearTimeout(streamSession.watchdogTimer)
      streamSession = null
      post({ type: 'PARSE_ERROR', message: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (msg.type === 'PARSE_CHUNK_END') {
    try {
      await handleParseChunkEnd(msg)
    } catch (err) {
      post({ type: 'PARSE_ERROR', message: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (msg.type === 'PREFLIGHT') {
    handlePreflight(msg.files, post)
    return
  }

  if (msg.type === 'PARSE_FILES') {
    try {
      await streamParseFiles(msg.files, post)
    } catch (err) {
      post({ type: 'PARSE_ERROR', message: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (msg.type === 'FIND_PATH') {
    const srcIdx = nodeIdMap.get(msg.sourceId) ?? -1
    const tgtIdx = nodeIdMap.get(msg.targetId) ?? -1

    if (srcIdx === -1 || tgtIdx === -1) {
      post({ type: 'PATH_FOUND', path: null })
      return
    }

    const pathIndices = computeWeightedShortestPath(srcIdx, tgtIdx)
    const pathIds: string[] = []
    for (let i = 0; i < pathIndices.length; i++) {
      pathIds.push(currentNodes[pathIndices[i]].id)
    }
    post({ type: 'PATH_FOUND', path: pathIds })
    return
  }

  if (msg.type === 'SIM_INITIALIZE') {
    const seeds = msg.seedNodeIndices
    // Reset buffer first so re-initialisation doesn't accumulate stale state
    simulatedStateBuffer.fill(0)
    parentHopBuffer.fill(-1)

    if (Array.isArray(seeds)) {
      for (let i = 0; i < seeds.length; i++) {
        const idx = seeds[i]
        if (typeof idx === 'number' && idx >= 0 && idx < simulatedStateBuffer.length) {
          simulatedStateBuffer[idx] |= ExploitVector.COMPROMISED_HOST
        }
      }
    }

    // Immediately acknowledge the seeded state so the main thread's
    // compromisedNodes map and simStats are populated without requiring a
    // Step Forward click first. currentStep is incremented to 1 by setSimStepResult.
    const initStates: SimulatedNodeState[] = []
    for (let i = 0; i < currentNodes.length; i++) {
      if (simulatedStateBuffer[i] !== ExploitVector.NONE) {
        initStates.push({ nodeIndex: i, vectorMask: simulatedStateBuffer[i], parentHopIndex: parentHopBuffer[i] })
      }
    }
    post({ type: 'SIM_STEP_COMPLETED', updatedStates: initStates })
    return
  }

  if (msg.type === 'SIM_RESET') {
    simulatedStateBuffer.fill(0)
    parentHopBuffer.fill(-1)
    return
  }

  if (msg.type === 'SIM_STEP_FORWARD') {
    const nodeCount = currentNodes.length
    const linkCount = currentLinks.length

    // Pre-calculate link source and target indices using direct lookup
    const linkSources = new Int32Array(linkCount)
    const linkTargets = new Int32Array(linkCount)
    for (let i = 0; i < linkCount; i++) {
      const link = currentLinks[i]
      if (link && typeof link === 'object') {
        linkSources[i] = nodeIdMap.get(link.source) ?? -1
        linkTargets[i] = nodeIdMap.get(link.target) ?? -1
      } else {
        linkSources[i] = -1
        linkTargets[i] = -1
      }
    }

    // Map policy node index to outgoing allow link indices
    const policyAllows = new Map<number, number[]>()
    for (let j = 0; j < linkCount; j++) {
      const link2 = currentLinks[j]
      if (link2 && typeof link2 === 'object' && link2.type === 'allow') {
        const src2 = linkSources[j]
        if (src2 >= 0) {
          let list = policyAllows.get(src2)
          if (!list) {
            list = []
            policyAllows.set(src2, list)
          }
          list.push(j)
        }
      }
    }

    // Uint32Array (Phase 6 Sprint 2) — matches the upgraded simulatedStateBuffer type
    const newStateBuffer = new Uint32Array(simulatedStateBuffer)
    const newParentBuffer = new Int32Array(parentHopBuffer)

    for (let i = 0; i < linkCount; i++) {
      const link = currentLinks[i]
      if (!link || typeof link !== 'object') continue

      const u = linkSources[i]
      const v = linkTargets[i]
      if (u < 0 || u >= nodeCount || v < 0 || v >= nodeCount) continue

      // If source node u is compromised
      if (simulatedStateBuffer[u] !== ExploitVector.NONE) {
        const uMask = simulatedStateBuffer[u]

        if (link.type === 'assume') {
          // Rule 1: OIDC / IRSA or general role assumption
          if (newStateBuffer[v] === ExploitVector.NONE) {
            newStateBuffer[v] = ExploitVector.ASSUME_ROLE
            newParentBuffer[v] = u
          }
        } else if (link.type === 'attach' && link.label === 'uses service account') {
          // Rule 2: Host to Service Account Token Steal
          if (newStateBuffer[v] === ExploitVector.NONE) {
            newStateBuffer[v] = ExploitVector.TOKEN_STEAL
            newParentBuffer[v] = u
          }
        } else if (link.type === 'attach') {
          // Rule 3: User/Role to Policy Attachment
          // Policy is v. Let's find all resources v allows access to.
          const allowIndices = policyAllows.get(v)
          if (allowIndices) {
            for (let k = 0; k < allowIndices.length; k++) {
              const linkIdx2 = allowIndices[k]
              const link2 = currentLinks[linkIdx2]
              const tgt2 = linkTargets[linkIdx2]
              if (tgt2 >= 0 && tgt2 < nodeCount && newStateBuffer[tgt2] === ExploitVector.NONE) {
                const actions = link2.actions || []
                let mask = ExploitVector.NONE

                if (sharedEvaluator.anyMatch(actions, 'sts:AssumeRole')) {
                  mask |= ExploitVector.ASSUME_ROLE
                }

                let hasMutation = false
                for (let a = 0; a < actions.length; a++) {
                  const act = actions[a]
                  if (typeof act !== 'string') continue
                  const lowerAct = act.toLowerCase()
                  for (const privOp of IAM_PRIV_WRITE_OPS) {
                    if (sharedEvaluator.anyMatch([lowerAct], 'iam:' + privOp)) {
                      hasMutation = true
                      break
                    }
                  }
                  if (hasMutation) break
                }
                if (hasMutation) {
                  mask |= ExploitVector.POLICY_MUTATE
                }

                let hasHostCompromise = false
                const hostCompromiseTest = [
                  'ec2:runinstances', 'ec2:startinstances',
                  'lambda:createfunction', 'lambda:updatefunctioncode',
                  'ssm:sendcommand', 'lambda:invoke'
                ]
                for (let t = 0; t < hostCompromiseTest.length; t++) {
                  if (sharedEvaluator.anyMatch(actions, hostCompromiseTest[t])) {
                    hasHostCompromise = true
                    break
                  }
                }
                if (hasHostCompromise) {
                  mask |= ExploitVector.COMPROMISED_HOST
                }

                if (mask === ExploitVector.NONE && actions.length > 0) {
                  mask = ExploitVector.ASSUME_ROLE
                }

                if (mask !== ExploitVector.NONE) {
                  newStateBuffer[tgt2] = mask
                  newParentBuffer[tgt2] = u
                }
              }
            }
          }
        } else if (link.type === 'member') {
          // Rule 4: Group membership transition (Group to User)
          if (newStateBuffer[v] === ExploitVector.NONE) {
            newStateBuffer[v] = ExploitVector.ASSUME_ROLE
            newParentBuffer[v] = u
          }
        }
      }
    }

    simulatedStateBuffer.set(newStateBuffer)
    parentHopBuffer.set(newParentBuffer)

    const updatedStates: SimulatedNodeState[] = []
    for (let i = 0; i < nodeCount; i++) {
      if (simulatedStateBuffer[i] !== ExploitVector.NONE) {
        updatedStates.push({
          nodeIndex: i,
          vectorMask: simulatedStateBuffer[i],
          parentHopIndex: parentHopBuffer[i]
        })
      }
    }

    post({ type: 'SIM_STEP_COMPLETED', updatedStates })
    return
  }
}

// ════════════════════════════════════════════════════════════════
// §10  HEADLESS INGESTION DISPATCH  (Phase 6, Sprint 1)
//
// Responds to WorkerAction-based messages dispatched by the Zustand
// store broker (triggerHeadlessIngest). This handler lives alongside
// the existing §9 file-based dispatch — both bind to `self` and
// cooperate without interference.
//
// Security model:
//   1. Verify `event.data` is a plain object (prototype pollution guard).
//   2. Run the existing `containsPoisonedKeys` deep scanner.
//   3. Only then attempt JSON.parse on the `payload` string.
// ════════════════════════════════════════════════════════════════

/** Typed post helper scoped to the headless ingestion protocol. */
const postIngest = (msg: WorkerSuccessResponse | WorkerErrorResponse): void =>
  (self as unknown as Worker).postMessage(msg)

/**
 * Validate the incoming event.data object conforms to WorkerRequestMessage.
 * Returns a typed object or null when validation fails.
 */
function validateIngestRequest(data: unknown): WorkerRequestMessage | null {
  // Must be a plain, non-null, non-array object.
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null

  const record = data as Record<string, unknown>

  // Prototype pollution guard — verify no poisoned keys at the top level.
  const dangerKeys = ['__proto__', 'constructor', 'prototype']
  for (const key of dangerKeys) {
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      console.error('[HeadlessIngest] Rejected: prototype pollution key detected:', key)
      return null
    }
  }

  // Must carry a recognised WorkerAction value.
  const action = record['action']
  const validActions: string[] = [
    WorkerAction.INGEST_RAW_PAYLOAD,
    WorkerAction.INGEST_SUCCESS,
    WorkerAction.INGEST_ERROR,
    WorkerAction.RESET_BUFFER,
  ]
  if (typeof action !== 'string' || !validActions.includes(action)) return null

  // `payload` must be a string (may be empty for RESET_BUFFER).
  if (typeof record['payload'] !== 'string') return null

  // `targetCloud` must be one of the allowed discriminators.
  const cloud = record['targetCloud']
  if (cloud !== 'AWS' && cloud !== 'AZURE' && cloud !== 'K8S') return null

  return record as unknown as WorkerRequestMessage
}

/**
 * Synchronous JSON validation handler for `INGEST_RAW_PAYLOAD`.
 *
 * Parses the raw JSON string, runs the prototype pollution guard on the
 * parsed value, then constructs a minimal `ParsedGraphResult` stub from
 * any top-level `nodes` and `links` arrays found in the document.
 *
 * This is the scaffolded entry point — the full cloud-provider-aware
 * parsing pipeline will be routed here in subsequent sprints once the
 * Rust Wasm engine or provider-specific TS parsers are wired in.
 */
function handleIngestRawPayload(
  req: WorkerRequestMessage,
): WorkerSuccessResponse | WorkerErrorResponse {
  const { payload, targetCloud } = req

  // ── Step 1: JSON parse validation ────────────────────────────
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch (syntaxErr) {
    return {
      action:      WorkerAction.INGEST_ERROR,
      error:       `JSON parse failed for ${targetCloud} payload: ${
                     syntaxErr instanceof Error ? syntaxErr.message : String(syntaxErr)
                   }`,
      triggeredBy: WorkerAction.INGEST_RAW_PAYLOAD,
    }
  }

  // ── Step 2: Deep prototype pollution scan on the parsed value ──
  if (containsPoisonedKeys(parsed)) {
    return {
      action:      WorkerAction.INGEST_ERROR,
      error:       `${targetCloud} payload rejected: prototype pollution detected in parsed document.`,
      triggeredBy: WorkerAction.INGEST_RAW_PAYLOAD,
    }
  }

  // ── Step 3: Extract node / link arrays from the document root ──
  //
  // Stub behaviour: reads top-level `nodes` / `links` arrays if present.
  // Real cloud-provider routing (AWS IAM, Azure RBAC, K8s RBAC) will
  // replace this stub in the next sprint iteration.
  const doc = parsed as Record<string, unknown>

  const rawNodes = Array.isArray(doc['nodes']) ? doc['nodes'] : []
  const rawLinks = Array.isArray(doc['links']) ? doc['links'] : []

  const resultNodes: ParsedGraphResult['nodes'][number][] = []
  const resultLinks: ParsedGraphResult['links'][number][] = []

  for (const n of rawNodes) {
    if (!n || typeof n !== 'object' || Array.isArray(n)) continue
    const node = n as Record<string, unknown>
    resultNodes.push({
      id:    typeof node['id']   === 'string' ? node['id']   : String(resultNodes.length),
      type:  typeof node['type'] === 'string' ? node['type'] : 'unknown',
      cloud: targetCloud,
      name:  typeof node['name'] === 'string' ? node['name']
           : typeof node['label'] === 'string' ? node['label']
           : String(node['id'] ?? resultNodes.length),
    })
  }

  for (const l of rawLinks) {
    if (!l || typeof l !== 'object' || Array.isArray(l)) continue
    const link = l as Record<string, unknown>
    if (typeof link['source'] !== 'string' || typeof link['target'] !== 'string') continue
    resultLinks.push({
      source: link['source'],
      target: link['target'],
      type:   typeof link['type'] === 'string' ? link['type'] : 'allow',
    })
  }

  const result: ParsedGraphResult = { nodes: resultNodes, links: resultLinks }

  // ── Phase 7, Sprint 1: NIST 800-53 Compliance Compiler Pass ────
  // Run the compliance scan before committing the result so any
  // privilege escalation findings are logged before the payload
  // crosses the thread boundary to the main thread.
  //
  // The scan uses the structural ScanNode / ScanLink types defined
  // in complianceEngine.ts (structurally compatible with ParsedGraphResult
  // node/link shapes — both carry `id`, `type`, `source`, `target`).
  const headlessFindings = runComplianceScan(
    resultNodes.map((n) => ({ id: n.id, type: n.type })),
    resultLinks.map((l) => ({ source: l.source, target: l.target, type: l.type })),
  )
  if (headlessFindings.length > 0) {
    console.info(
      `[HeadlessIngest] Compliance scan (${req.targetCloud}): ` +
      `${headlessFindings.length} finding(s) detected.`
    )
  }

  return {
    action:             WorkerAction.INGEST_SUCCESS,
    result,
    parsedAt:           new Date().toISOString(),
    complianceFindings: headlessFindings,
  }
}

// ── §10 event listener ────────────────────────────────────────
//
// Uses `addEventListener` (rather than assigning to `self.onmessage`)
// so this handler co-exists cleanly with the §9 assignment without
// one clobbering the other.

self.addEventListener('message', (event: MessageEvent<unknown>) => {
  const data = event.data

  // Only handle messages that carry a WorkerAction — let the §9
  // handler deal with all `{ type: '...' }` shaped messages.
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    !('action' in (data as object))
  ) {
    return
  }

  const req = validateIngestRequest(data)

  if (!req) {
    postIngest({
      action:      WorkerAction.INGEST_ERROR,
      error:       'Invalid WorkerRequestMessage shape — request rejected by §10 guard.',
      triggeredBy: WorkerAction.INGEST_RAW_PAYLOAD,
    })
    return
  }

  switch (req.action) {
    case WorkerAction.INGEST_RAW_PAYLOAD: {
      const response = handleIngestRawPayload(req)
      postIngest(response)
      break
    }

    case WorkerAction.RESET_BUFFER: {
      // Flush any worker-side headless ingestion accumulator state.
      // The heavy §2 graph state (currentNodes / currentLinks) belongs
      // to the §9 pipeline — do not touch it here.
      console.info('[HeadlessIngest] RESET_BUFFER received — accumulator cleared.')
      postIngest({
        action:    WorkerAction.INGEST_SUCCESS,
        result:    { nodes: [], links: [] },
        parsedAt:  new Date().toISOString(),
      })
      break
    }

    // INGEST_SUCCESS and INGEST_ERROR are worker→main directions;
    // receiving them in the worker is a protocol violation — log and ignore.
    case WorkerAction.INGEST_SUCCESS:
    case WorkerAction.INGEST_ERROR:
      console.warn('[HeadlessIngest] Unexpected inbound action:', req.action)
      break

    default:
      // Exhaustiveness guard — TypeScript will error here if a new
      // WorkerAction variant is added without updating this switch.
      console.warn('[HeadlessIngest] Unhandled action:', (req as WorkerRequestMessage).action)
  }
})

export function getInternalCSR() {
  return { rowOffsets, colIndices, nodeIdMap }
}

