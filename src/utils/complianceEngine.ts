// ============================================================
// AccessGraph — Compliance Knowledge Compiler
// Phase 7, Sprint 1 | NIST 800-53 AC-6 Privilege Escalation Matrix
//
// Design goals:
//   • Zero network calls — all rule knowledge is statically compiled
//   • Deterministic output — same input always produces same findings
//   • Pure function — no module-level mutable state
//   • O(n·m) evaluation where n = actions, m = rules (both small)
// ============================================================

import type { ComplianceRule, IdentityFinding } from '../types/compliance'
import { SEVERITY_BASE_SCORE } from '../types/compliance'

// ════════════════════════════════════════════════════════════════
// IDENTITY_COMPLIANCE_RULES
//
// Static, zero-network knowledge matrix mapping privileged IAM
// actions to NIST 800-53 Rev 5 AC-6 (Least Privilege) controls.
//
// AC-6 Least Privilege: Organizations employ the principle of least
// privilege, allowing only authorised accesses for users (or processes
// acting on behalf of users) which are necessary to accomplish assigned
// organisational tasks.
//
// Adding a new rule:
//   1. Append an entry to this array.
//   2. Increment the numeric suffix in `id` sequentially.
//   3. Run `npm run build` / `npx tsc --noEmit` to verify type safety.
// ════════════════════════════════════════════════════════════════

export const IDENTITY_COMPLIANCE_RULES: readonly ComplianceRule[] = Object.freeze([
  // ── AC-6(1) — Security Functions ─────────────────────────────
  //
  // NIST AC-6(1) restricts access to security-relevant IAM write
  // operations to the minimal set of privileged accounts.
  // `iam:CreatePolicyVersion` allows an actor to silently replace
  // an existing policy with an escalated version, bypassing any
  // approval workflow. This is the #1 most common AWS privilege
  // escalation technique catalogued in the Rhino Security Labs research.
  {
    id:          'AC6-001',
    name:        'IAM Policy Version Escalation',
    control:     'iam:CreatePolicyVersion',
    framework:   'NIST 800-53 Rev 5',
    severity:    'CRITICAL',
    remediation: 'Remove iam:CreatePolicyVersion from non-break-glass identities. ' +
                 'Enforce IAM permission boundaries restricting policy write scope. ' +
                 'Enable CloudTrail alerting on iam:CreatePolicyVersion API calls. ' +
                 'Ref: NIST SP 800-53 Rev 5 AC-6(1) — Least Privilege: Security Functions.',
  },

  // ── AC-6(5) — Privileged Accounts ────────────────────────────
  //
  // NIST AC-6(5) limits privileged access to security functions to
  // a subset of explicitly authorised privileged accounts.
  // `iam:PassRole` allows an actor to delegate a role to an AWS service,
  // enabling privilege escalation by attaching a highly-privileged role
  // to an EC2 instance, Lambda function, or ECS task they control.
  {
    id:          'AC6-002',
    name:        'IAM Role Pass-Through Abuse',
    control:     'iam:PassRole',
    framework:   'NIST 800-53 Rev 5',
    severity:    'HIGH',
    remediation: 'Constrain iam:PassRole with an iam:PassedToService condition key ' +
                 'limiting the set of eligible services. ' +
                 'Require MFA for all iam:PassRole calls in high-privilege accounts. ' +
                 'Audit all iam:PassRole grants quarterly against the least-privilege baseline. ' +
                 'Ref: NIST SP 800-53 Rev 5 AC-6(5) — Least Privilege: Privileged Accounts.',
  },

  // ── AC-6(9) — Log Use of Privileged Functions ────────────────
  //
  // `iam:PutRolePolicy` attaches an inline policy directly to a role,
  // bypassing managed policy governance and approval workflows.
  // Inline policies are invisible in the managed policy console view.
  {
    id:          'AC6-003',
    name:        'Inline Policy Injection',
    control:     'iam:PutRolePolicy',
    framework:   'NIST 800-53 Rev 5',
    severity:    'HIGH',
    remediation: 'Prohibit iam:PutRolePolicy via an explicit Deny in the SCP (Service Control Policy). ' +
                 'Enforce managed-policy-only governance via IAM permission boundaries. ' +
                 'Ref: NIST SP 800-53 Rev 5 AC-6(9) — Log Use of Privileged Functions.',
  },

  // ── AC-6(1) — Security Functions (attach variant) ────────────
  //
  // `iam:AttachRolePolicy` allows attaching an AWS-managed or
  // customer-managed policy with elevated permissions to any role,
  // potentially granting AdministratorAccess without setting a policy version.
  {
    id:          'AC6-004',
    name:        'Privilege Escalation via Policy Attachment',
    control:     'iam:AttachRolePolicy',
    framework:   'NIST 800-53 Rev 5',
    severity:    'HIGH',
    remediation: 'Restrict iam:AttachRolePolicy to break-glass accounts only. ' +
                 'Use SCPs to prevent attachment of AWS-managed AdministratorAccess. ' +
                 'Require peer-review approval via AWS IAM Access Analyzer findings. ' +
                 'Ref: NIST SP 800-53 Rev 5 AC-6(1) — Least Privilege: Security Functions.',
  },

  // ── AC-6(2) — Non-Privileged Access for Non-Security Functions ─
  //
  // `iam:CreateAccessKey` on another user's account creates persistent,
  // long-lived credentials that bypass MFA — a classic persistence technique.
  {
    id:          'AC6-005',
    name:        'Persistent Credential Creation',
    control:     'iam:CreateAccessKey',
    framework:   'NIST 800-53 Rev 5',
    severity:    'MEDIUM',
    remediation: 'Restrict iam:CreateAccessKey to the calling user only via ' +
                 'a condition: aws:RequestedRegion / iam:ResourceTag. ' +
                 'Prefer OIDC / IRSA short-lived credentials over access keys. ' +
                 'Ref: NIST SP 800-53 Rev 5 AC-6(2) — Non-Privileged Access.',
  },

  // ── AC-6(5) — Privileged Accounts (Kubernetes Exec) ──────────
  //
  // `pods/exec` allows command execution inside Kubernetes pods, bypassing
  // service boundaries and accessing container secrets directly.
  {
    id:          'K8S-001',
    name:        'Kubernetes Pod Exec Privilege Escalation',
    control:     'pods/exec',
    framework:   'NIST 800-53 Rev 5',
    severity:    'CRITICAL',
    remediation: 'Restrict exec capabilities via Kubernetes RBAC cluster roles. ' +
                 'Avoid granting exec permissions to developers in production namespaces. ' +
                 'Audit exec logs continuously to capture unauthorized shell sessions. ' +
                 'Ref: NIST SP 800-53 Rev 5 AC-6(5) — Least Privilege: Privileged Accounts.',
  },

  // ── AC-6(1) — Security Functions (Azure RBAC Write) ──────────
  //
  // Writing role assignments allows an actor to elevate their privileges
  // or grant arbitrary access, compromising subscription control.
  {
    id:          'AZURE-001',
    name:        'Azure Role Assignment Mutation',
    control:     'Microsoft.Authorization/roleAssignments/write',
    framework:   'NIST 800-53 Rev 5',
    severity:    'CRITICAL',
    remediation: 'Enforce strict PIM (Privileged Identity Management) lifecycle triggers on Azure Entra roles. ' +
                 'Do not grant permanent Microsoft.Authorization/roleAssignments/write access. ' +
                 'Monitor role allocation changes via Azure Activity Logs and Defender for Cloud. ' +
                 'Ref: NIST SP 800-53 Rev 5 AC-6(1) — Least Privilege: Security Functions.',
  },
]) satisfies readonly ComplianceRule[]

// ════════════════════════════════════════════════════════════════
// evaluateNodeCompliance
//
// Compiler pass: evaluates an array of IAM permission strings against
// IDENTITY_COMPLIANCE_RULES and returns a typed finding per match.
//
// Algorithm:
//   For each rule R in the matrix:
//     For each action A in allowedActions:
//       If A is a wildcard ('*' or '<service>:*') OR
//          A case-insensitively equals R.control:
//         Emit an IdentityFinding with a deterministic findingId.
//
// Wildcards:
//   • '*' matches every rule
//   • 'iam:*' matches every rule whose control starts with 'iam:'
//   • 'iam:Create*' is NOT expanded (wildcard suffix not evaluated here)
//     — only exact-match and full-service wildcards are supported in v1.
//
// Complexity: O(n·m) where n = allowedActions.length, m = RULES.length.
// Both are bounded in practice (n < 300 per policy, m < 20 rules).
// ════════════════════════════════════════════════════════════════

/**
 * Evaluate a node's effective IAM actions against the compliance rule matrix.
 *
 * @param nodeIdx        - CSR-aligned index of the node being evaluated.
 * @param allowedActions - Array of IAM action strings granted to this node.
 *                         May include wildcards ('*', 'iam:*').
 * @returns Array of `IdentityFinding` (empty if the node is clean).
 */
export function evaluateNodeCompliance(
  nodeIdx: number,
  allowedActions: readonly string[],
): IdentityFinding[] {
  if (allowedActions.length === 0) return []

  const findings: IdentityFinding[] = []

  // Normalise to lowercase once — all comparisons are case-insensitive
  const normalisedActions = allowedActions.map((a) => a.toLowerCase().trim())

  const hasGlobalWildcard = normalisedActions.includes('*')

  for (const rule of IDENTITY_COMPLIANCE_RULES) {
    const ruleActionLower = rule.control.toLowerCase()

    let matched     = false
    let toxicAction = rule.control  // the specific action that triggered the match

    if (hasGlobalWildcard) {
      // Global '*' grants all permissions — every rule fires
      matched     = true
      toxicAction = '*'
    } else {
      for (const norm of normalisedActions) {
        if (norm === ruleActionLower) {
          // Exact match
          matched     = true
          toxicAction = allowedActions[normalisedActions.indexOf(norm)] ?? rule.control
          break
        }
        if (norm.endsWith('*')) {
          // Generalized wildcard prefix match (e.g. 'iam:*' matches all 'iam:', 'Microsoft.Authorization/*' matches category write)
          const prefix = norm.slice(0, -1)
          if (ruleActionLower.startsWith(prefix)) {
            matched     = true
            toxicAction = allowedActions[normalisedActions.indexOf(norm)] ?? norm
            break
          }
        }
      }
    }

    if (!matched) continue

    const findingId = `${rule.id}:${nodeIdx}:${toxicAction}`

    findings.push({
      findingId,
      nodeIdx,
      toxicAction,
      mappedControl: rule.control,   // re-use control field as the NIST reference label
      riskScore:     SEVERITY_BASE_SCORE[rule.severity],
    })
  }

  return findings
}

// ════════════════════════════════════════════════════════════════
// runComplianceScan
//
// Orchestration helper called from the background parser worker.
// Collects effective actions per node by scanning the parsed link
// graph, then calls evaluateNodeCompliance for each identity node.
//
// The function is intentionally synchronous and allocation-efficient:
//   • One Map pass to bucket 'allow' links by target node index
//   • One linear scan over all rules per node (O(n·m))
//   • No shared mutable state — safe to call from the worker thread
// ════════════════════════════════════════════════════════════════

/**
 * Minimal structural types shared with parserWorker.ts internal shapes.
 * Using structural typing rather than importing worker-private types
 * keeps this module decoupled from the worker's internal graph state.
 */
interface ScanNode {
  readonly id:   string
  readonly type: string
}

interface ScanLink {
  readonly source:   string
  readonly target:   string
  readonly type:     string
  readonly actions?: readonly string[]
}

/**
 * Run a full compliance scan over a parsed graph dataset.
 *
 * Collects all IAM `allow` actions reachable by each identity node
 * (users, roles, groups — not policies or resources), then calls
 * `evaluateNodeCompliance` per node and aggregates findings.
 *
 * @param nodes   - Parsed node array (must be index-aligned with the CSR).
 * @param links   - Parsed link array with optional `actions` fields.
 * @returns Flat array of all `IdentityFinding` across all nodes.
 *          Empty when the graph is clean.
 */
export function runComplianceScan(
  nodes: readonly ScanNode[],
  links: readonly ScanLink[],
): IdentityFinding[] {
  if (nodes.length === 0) return []

  // ── Step 1: Build nodeId → nodeIndex map ───────────────────────
  const nodeIdxMap = new Map<string, number>()
  nodes.forEach((n, idx) => nodeIdxMap.set(n.id, idx))

  // ── Step 2: Collect allowed actions per target node ─────────────
  // An 'allow' link from a policy node to a resource node carries
  // the actions array that the policy grants. We accumulate all
  // such actions across every identity/policy node.
  //
  // Identity node types that can hold effective permissions:
  const IDENTITY_TYPES = new Set([
    'user',
    'role',
    'group',
    'AZURE_PRINCIPAL',
    'K8S_SERVICE_ACCOUNT',
  ])

  // Map: nodeIdx → Set of granted action strings
  const actionsByNode = new Map<number, Set<string>>()

  for (const link of links) {
    if (link.type !== 'allow' || !link.actions || link.actions.length === 0) continue

    const srcIdx = nodeIdxMap.get(link.source) ?? -1
    if (srcIdx >= 0) {
      let set = actionsByNode.get(srcIdx)
      if (!set) { set = new Set(); actionsByNode.set(srcIdx, set) }
      for (const a of link.actions) set.add(a)
    }
  }

  // ── Step 3: Evaluate compliance for each policy node exactly once and cache findings
  const cachedPolicyFindings = new Map<number, IdentityFinding[]>()

  for (const [nodeIdx, actionSet] of actionsByNode) {
    const node = nodes[nodeIdx]
    if (node && !IDENTITY_TYPES.has(node.type)) {
      // It's a policy/non-identity node. Evaluate actions exactly once.
      const actionsArray = Array.from(actionSet)
      const findings = evaluateNodeCompliance(nodeIdx, actionsArray)
      cachedPolicyFindings.set(nodeIdx, findings)
    }
  }

  // ── Step 4: Fan out cached findings to attached identities and evaluate direct actions
  const allFindings: IdentityFinding[] = []
  const uniqueFindingsMap = new Map<string, IdentityFinding>()

  // A. Direct actions on identities
  for (const [nodeIdx, actionSet] of actionsByNode) {
    const node = nodes[nodeIdx]
    if (node && IDENTITY_TYPES.has(node.type)) {
      const actionsArray = Array.from(actionSet)
      const directFindings = evaluateNodeCompliance(nodeIdx, actionsArray)
      for (const f of directFindings) {
        uniqueFindingsMap.set(f.findingId, f)
      }
    }
  }

  // B. Fan out attached policy findings
  for (const link of links) {
    if (link.type !== 'attach') continue
    const policyIdx    = nodeIdxMap.get(link.target) ?? -1
    const identityIdx  = nodeIdxMap.get(link.source) ?? -1
    if (policyIdx < 0 || identityIdx < 0) continue

    const policyFindings = cachedPolicyFindings.get(policyIdx)
    if (!policyFindings || policyFindings.length === 0) continue

    const identityNode = nodes[identityIdx]
    if (!identityNode || !IDENTITY_TYPES.has(identityNode.type)) continue

    for (const finding of policyFindings) {
      const ruleId = finding.findingId.split(':')[0]
      const fannedFindingId = `${ruleId}:${identityIdx}:${finding.toxicAction}`
      
      const fanFinding: IdentityFinding = {
        findingId: fannedFindingId,
        nodeIdx: identityIdx,
        toxicAction: finding.toxicAction,
        mappedControl: finding.mappedControl,
        riskScore: finding.riskScore
      }
      uniqueFindingsMap.set(fannedFindingId, fanFinding)
    }
  }

  // Collect all unique findings
  for (const f of uniqueFindingsMap.values()) {
    allFindings.push(f)
    // Telemetry log — visible in the worker DevTools console
    console.info(
      `[ComplianceEngine] Node ${f.nodeIdx} (${nodes[f.nodeIdx]?.id}) — ` +
      `Finding: ${f.findingId} [score:${f.riskScore}]`
    )
  }

  if (allFindings.length > 0) {
    const highestRiskScore = allFindings.reduce((max, f) => Math.max(max, f.riskScore), 0)
    console.warn(
      `[ComplianceEngine] Scan complete — ${allFindings.length} total findings across ` +
      `${nodes.length} nodes. Highest risk score: ${highestRiskScore}`
    )
  } else {
    console.info(`[ComplianceEngine] Scan complete — no findings across ${nodes.length} nodes.`)
  }

  return allFindings
}
