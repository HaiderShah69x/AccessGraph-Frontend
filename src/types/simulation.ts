// ============================================================
// AccessGraph — Simulation Data Contract
// Phase 6, Sprint 2 | 32-bit buffers + Segregated CSR
// ============================================================

import type { NodeType, CloudProvider } from '../store/useGraphStore'

// ── Exploit Vector Bitmask ────────────────────────────────────
//
// Stored as a Uint32Array element (32 bits).
// Supports up to 32 parallel privilege escalation vectors
// with zero silent overflow (Uint16 max was 4 vectors / 16 bits).

export enum ExploitVector {
  NONE             = 0,
  ASSUME_ROLE      = 1 << 0,   // bit 0  — IAM role assumption / OIDC federation
  TOKEN_STEAL      = 1 << 1,   // bit 1  — service account token theft
  POLICY_MUTATE    = 1 << 2,   // bit 2  — IAM write privilege escalation
  COMPROMISED_HOST = 1 << 3,   // bit 3  — compute host compromise (EC2/Lambda/Pod)
  // bits 4–31 reserved for future vectors (cross-cloud lateral movement, etc.)
}

// ── Simulation Node State ─────────────────────────────────────

export interface SimulatedNodeState {
  nodeIndex:      number
  /**
   * 32-bit bitmask of active ExploitVector flags on this node.
   * Upgraded from 16-bit to eliminate silent overflow when more
   * than 16 parallel escalation vectors are tracked.
   */
  vectorMask:     number
  parentHopIndex: number
}

// ── Worker Message Protocol ───────────────────────────────────

export type SimWorkerInMessage =
  | { type: 'SIM_INITIALIZE'; seedNodeIndices: number[] }
  | { type: 'SIM_STEP_FORWARD' }
  | { type: 'SIM_RESET' }

export type SimWorkerOutMessage =
  | { type: 'SIM_STEP_COMPLETED'; updatedStates: SimulatedNodeState[] }

// ── Internal Graph Entity Types ───────────────────────────────
// Used only inside the worker. The main thread never sees these shapes
// directly — it receives plain objects via structured-clone.

export interface InternalNode {
  id:       string
  label:    string
  type:     NodeType
  provider: CloudProvider
  riskLevel?: 'critical' | 'high' | 'medium' | 'low' | 'none'
  arn?:     string
  metadata: Record<string, unknown>
}

export interface InternalLink {
  source:   string
  target:   string
  label:    string
  type:     any
  actions?: string[]
}

// ── Simulation Snapshot Ledger ────────────────────────────────

export interface SimulationSnapshot {
  label:            string
  timestamp:        string
  nodes:            InternalNode[]
  links:            InternalLink[]
  compromisedNodes: [number, number][]
  currentStep:      number
}

// ════════════════════════════════════════════════════════════════
// Phase 6, Sprint 2 — Segregated CSR Structures
//
// Separates intra-cloud adjacency (tight routing loops within a
// single cloud provider domain) from cross-cloud federation jumps
// (OIDC, IRSA, Azure Workload Identity, K8s ServiceAccount bindings).
//
// Motivation:
//   • Intra-domain BFS can skip the `domainJump` sentinel check,
//     reducing per-edge branch overhead on large same-cloud graphs.
//   • Cross-domain hops need an explicit hop-limit guard to prevent
//     unbounded lateral movement chains across cloud boundaries.
// ════════════════════════════════════════════════════════════════

/**
 * Compressed Sparse Row structure for intra-cloud edges.
 *
 * Tracks standard graph adjacency for nodes within the same cloud
 * provider domain. Both arrays are Uint32 to support up to 4 billion
 * nodes/edges without index overflow.
 *
 * @example
 * // Iterate all neighbours of node `i` in the AWS intra-domain CSR:
 * for (let j = csr.rowPtr[i]; j < csr.rowPtr[i + 1]; j++) {
 *   const neighbour = csr.colIdx[j]
 * }
 */
export interface IntraDomainCSR {
  /**
   * Row pointer array (size = nodeCount + 1).
   * `rowPtr[i]` is the start index in `colIdx` for node `i`'s adjacency list.
   * `rowPtr[i + 1] - rowPtr[i]` gives the out-degree of node `i`.
   */
  rowPtr: Uint32Array

  /**
   * Column index array (size = intra-domain edge count for this domain).
   * Contains the target node indices for each outgoing edge, packed
   * in order by source node.
   */
  colIdx: Uint32Array

  /**
   * The cloud provider domain this CSR covers.
   * Used to route BFS calls to the correct structure without iteration overhead.
   */
  domain: 'aws' | 'azure' | 'k8s'
}

/**
 * Compressed Sparse Row structure for cross-cloud federation edges.
 *
 * Indexes only edges that cross cloud provider boundaries — OIDC federations,
 * IRSA bindings, Azure Workload Identity trust, K8s service account projections.
 * The `domainJump` sentinel array encodes the transition type to enforce
 * per-hop limits during blast-radius evaluation.
 *
 * @example
 * // Inspect a cross-domain edge:
 * const jumpType = crossCsr.domainJump[j]
 * // jumpType === 0 → AWS → Azure
 * // jumpType === 1 → Azure → K8s
 * // jumpType === 2 → K8s → AWS
 * // jumpType === 255 → unknown / multi-hop
 */
export interface CrossDomainCSR {
  /**
   * Row pointer array (size = total node count + 1).
   * Indexes into `colIdx` for cross-domain outgoing edges per node.
   */
  rowPtr: Uint32Array

  /**
   * Column index array (size = cross-domain edge count).
   * Contains target node indices for federation/trust edges only.
   */
  colIdx: Uint32Array

  /**
   * Domain jump type sentinel (size = cross-domain edge count, parallel to `colIdx`).
   *
   * Encodes the source→target cloud boundary for each edge:
   *   0 → AWS → Azure
   *   1 → Azure → K8s
   *   2 → K8s → AWS
   * 255 → Unknown / multi-hop (treated as max-risk in blast-radius eval)
   *
   * Stored as Uint8 (1 byte per edge) since the type space is ≤ 255 variants.
   * This minimises cache pressure when scanning the cross-domain CSR.
   */
  domainJump: Uint8Array
}

// ── Domain jump type constants ────────────────────────────────

/** AWS → Azure OIDC/Workload Identity federation jump. */
export const DOMAIN_JUMP_AWS_TO_AZURE: number = 0

/** Azure → Kubernetes service account projection jump. */
export const DOMAIN_JUMP_AZURE_TO_K8S: number = 1

/** Kubernetes → AWS IRSA (IAM Roles for Service Accounts) jump. */
export const DOMAIN_JUMP_K8S_TO_AWS: number = 2

/** Sentinel for unknown or multi-hop cross-cloud transitions. */
export const DOMAIN_JUMP_UNKNOWN: number = 255
