// ============================================================
// AccessGraph — Compliance Data Structures
// Phase 7, Sprint 1 | NIST 800-53 AC-6 Compliance Mapping
// ============================================================

// ── Severity ──────────────────────────────────────────────────

/**
 * Deterministic severity levels aligned with NIST 800-53 Rev 5
 * impact ratings and CVSS base score bands.
 *
 *   CRITICAL  → CVSS 9.0–10.0  / NIST HIGH impact (Confidentiality + Integrity + Availability)
 *   HIGH      → CVSS 7.0–8.9   / NIST HIGH impact (one or two components)
 *   MEDIUM    → CVSS 4.0–6.9   / NIST MODERATE impact
 *   LOW       → CVSS 0.1–3.9   / NIST LOW impact
 */
export type ComplianceSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'

// ── Risk score mapping ─────────────────────────────────────────

/**
 * Deterministic base risk score per severity level.
 * Used by `evaluateNodeCompliance` to assign `riskScore` to each finding.
 * Values are additive — a node with two HIGH findings accumulates 140 points.
 */
export const SEVERITY_BASE_SCORE: Record<ComplianceSeverity, number> = {
  CRITICAL: 100,
  HIGH:      70,
  MEDIUM:    40,
  LOW:       10,
} as const

// ── Compliance Rule ────────────────────────────────────────────

/**
 * A single compliance control mapping — one privileged IAM action to
 * one NIST 800-53 Rev 5 control reference.
 *
 * Rules are evaluated by `evaluateNodeCompliance` against the list of
 * IAM actions currently granted to an identity node.
 */
export interface ComplianceRule {
  /** Unique rule identifier, e.g. 'AC6-001'. */
  id: string

  /** Human-readable rule name for display in the UI findings panel. */
  name: string

  /**
   * The exact IAM action string that triggers this rule.
   * Comparison is case-insensitive in the compiler pass.
   * Wildcards (`*`, `iam:*`) are treated as matching ALL rules.
   */
  control: string

  /**
   * The NIST 800-53 framework revision this rule maps to.
   * Typed as a string literal to allow the framework list to grow
   * in subsequent sprints (SOC2, CIS AWS, PCI-DSS) without breaking
   * the current type contract.
   */
  framework: 'NIST 800-53 Rev 5'

  /** Severity of this finding if the control action is detected. */
  severity: ComplianceSeverity

  /**
   * Actionable remediation guidance surfaced in the UI findings panel
   * and written to the compliance telemetry log.
   */
  remediation: string
}

// ── Identity Finding ───────────────────────────────────────────

/**
 * A compiled vulnerability finding produced by `evaluateNodeCompliance`.
 *
 * One `IdentityFinding` is emitted per node/rule pair where the node
 * holds a permission that matches a `ComplianceRule.control` action.
 *
 * Findings are posted to the main thread as part of the compliance
 * telemetry payload and stored in the Zustand compliance findings slice
 * (wired in Phase 7, Sprint 2).
 */
export interface IdentityFinding {
  /**
   * Deterministic finding identifier formed as `<ruleId>:<nodeIdx>:<toxicAction>`.
   * Stable across re-parses of the same dataset — safe to use as a React key.
   */
  findingId: string

  /** Index of the affected node in the `currentNodes` array (CSR-aligned). */
  nodeIdx: number

  /**
   * The specific IAM action string that triggered this finding.
   * May be the literal action (e.g. 'iam:CreatePolicyVersion') or '*'
   * when a wildcard grant matched.
   */
  toxicAction: string

  /**
   * The NIST 800-53 control reference for this finding,
   * e.g. 'AC-6(1)' for Least Privilege — Security Functions.
   */
  mappedControl: string

  /**
   * Deterministic numeric risk score for ranking findings.
   * Derived from `SEVERITY_BASE_SCORE[rule.severity]`.
   * Consumers may add secondary scoring factors (blast radius, hop count)
   * in subsequent sprints.
   */
  riskScore: number
}
