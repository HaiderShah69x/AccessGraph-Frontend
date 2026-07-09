// ============================================================
// AccessGraph — Sovereign Compliance Report Exporter
// Phase 7, Sprint 4 | 100% Client-Side Markdown Generation
// ============================================================

import { useGraphStore } from '../store/useGraphStore'
import { IDENTITY_COMPLIANCE_RULES } from './complianceEngine'
import type { IdentityFinding } from '../types/compliance'

// ── ChatGPT Explicit Mitigation Policy Patches ────────────────
const CHATGPT_MITIGATION_PATCHES: Record<string, { desc: string; patch: string }> = {
  'AC6-001': {
    desc: 'Restrict access to creating new IAM Policy Versions to prevent privilege escalation bypasses.',
    patch: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "RestrictCreatePolicyVersion",
      "Effect": "Deny",
      "Action": "iam:CreatePolicyVersion",
      "Resource": "*",
      "Condition": {
        "StringNotLike": {
          "aws:PrincipalARN": [
            "arn:aws:iam::*:role/SecurityAdminRole",
            "arn:aws:iam::*:role/BreakGlassRole"
          ]
        }
      }
    }
  ]
}`
  },
  'AC6-002': {
    desc: 'Constrain the PassRole permission to prevent arbitrary role delegation to untrusted service principals.',
    patch: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ConstrainPassRoleToTrustedServices",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::*:role/ECS-Task-Execution-*",
      "Condition": {
        "StringEquals": {
          "iam:PassedToService": "ecs-tasks.amazonaws.com"
        }
      }
    }
  ]
}`
  },
  'AC6-003': {
    desc: 'Disallow direct creation of inline role policies, enforcing governance through managed IAM policies.',
    patch: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyInlinePolicyInjection",
      "Effect": "Deny",
      "Action": [
        "iam:PutUserPolicy",
        "iam:PutRolePolicy",
        "iam:PutGroupPolicy"
      ],
      "Resource": "*"
    }
  ]
}`
  },
  'AC6-004': {
    desc: 'Restrict the attachment of managed policies containing admin access to non-administrative identities.',
    patch: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyAdministratorAccessAttachment",
      "Effect": "Deny",
      "Action": [
        "iam:AttachUserPolicy",
        "iam:AttachRolePolicy",
        "iam:AttachGroupPolicy"
      ],
      "Resource": "*",
      "Condition": {
        "ArnEquals": {
          "iam:PolicyARN": "arn:aws:iam::aws:policy/AdministratorAccess"
        }
      }
    }
  ]
}`
  },
  'AC6-005': {
    desc: 'Deny the generation of long-lived access keys for other users to enforce temporary/OIDC authentication.',
    patch: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "RestrictAccessKeyCreation",
      "Effect": "Deny",
      "Action": "iam:CreateAccessKey",
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "aws:username": "\${aws:PrincipalTag/Owner}"
        }
      }
    }
  ]
}`
  },
  'K8S-001': {
    desc: 'Restrict pod execution capabilities in Kubernetes RBAC by enforcing read-only cluster roles or removing exec verbs on pods.',
    patch: `apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: restrict-pod-exec
rules:
- apiGroups: [""]
  resources: ["pods"]
  verbs: ["get", "list", "watch"] # Allow viewing pods but strictly deny "exec" or "port-forward"`
  },
  'AZURE-001': {
    desc: 'Enforce strict Azure Privileged Identity Management (PIM) request cycles for sensitive role assignments.',
    patch: `{
  "$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",
  "contentVersion": "1.0.0.0",
  "resources": [
    {
      "type": "Microsoft.Authorization/roleEligibilityScheduleRequests",
      "apiVersion": "2020-10-01-preview",
      "name": "[guid(parameters('principalId'), parameters('roleDefinitionId'))]",
      "properties": {
        "principalId": "[parameters('principalId')]",
        "roleDefinitionId": "[parameters('roleDefinitionId')]",
        "requestType": "AdminAssign"
      }
    }
  ]
}`
  }
}

/**
 * Generate a clean, structured Markdown security dossier report
 * consolidating findings details, statistics, and ChatGPT remediations.
 *
 * Runs 100% locally and queries the global Zustand state broker to resolve
 * indices to human-readable target labels and metadata.
 */
export function generateSovereignDossier(findings: IdentityFinding[], riskScore: number): string {
  const nodes = useGraphStore.getState().graphData.nodes
  
  let report = `# AccessGraph Security Compliance Audit Dossier\n\n`
  report += `*Generated: ${new Date().toUTCString()}*\n`
  report += `*Scope: NIST SP 800-53 Rev 5 AC-6 Compliance Mapping*\n\n`
  
  // ── Executive Summary ──────────────────────────────────────
  report += `## 1. Executive Summary\n\n`
  report += `| Compliance Indicator | Evaluated Result |\n`
  report += `| --- | --- |\n`
  report += `| **Cumulative Platform Risk Score** | **${riskScore}** |\n`
  report += `| **Total Compliance Violations** | **${findings.length}** |\n`
  report += `| **Critical Severity Risks (Score 100)** | **${findings.filter(f => f.riskScore === 100).length}** |\n`
  report += `| **High Severity Risks (Score 70)** | **${findings.filter(f => f.riskScore === 70).length}** |\n`
  report += `| **Medium Severity Risks (Score 40)** | **${findings.filter(f => f.riskScore === 40).length}** |\n`
  report += `| **Low Severity Risks (Score 10)** | **${findings.filter(f => f.riskScore === 10).length}** |\n\n`
  
  if (findings.length === 0) {
    report += `### Audit Result: PASS\n`
    report += `No privilege escalation vulnerabilities or identity compliance violations were identified in the audited target scope.\n\n`
    return report
  }
  
  report += `### Audit Result: ATTENTION REQUIRED\n`
  report += `An automated privilege escalation analysis was executed across the loaded multi-cloud authorization graph. The scan detected **${findings.length}** violations that conflict with the least privilege security baseline (NIST 800-53 AC-6).\n\n`

  // Group findings by rule/control code
  const groupedByControl = new Map<string, IdentityFinding[]>()
  for (const finding of findings) {
    const key = finding.mappedControl
    if (!groupedByControl.has(key)) {
      groupedByControl.set(key, [])
    }
    groupedByControl.get(key)!.push(finding)
  }

  // ── Findings breakdown ─────────────────────────────────────
  report += `## 2. Framework Control Violation Details\n\n`
  
  groupedByControl.forEach((controlFindings, controlCode) => {
    // Find the corresponding rule
    const rule = IDENTITY_COMPLIANCE_RULES.find(r => r.control === controlCode)
    const ruleId = rule?.id || 'AC6-XXX'
    const ruleName = rule?.name || 'Unknown Rule'
    const severity = rule?.severity || 'LOW'
    
    report += `### Control Code Reference: ${controlCode} (${ruleName})\n\n`
    report += `- **Rule Identifier:** \`${ruleId}\`\n`
    report += `- **Framework Mapping:** NIST SP 800-53 Rev 5 AC-6\n`
    report += `- **Default Severity:** **${severity}** (Base Score: ${controlFindings[0]?.riskScore ?? 0})\n`
    report += `- **Standard Mitigation:** ${rule?.remediation || 'Remove unnecessary privileges.'}\n\n`
    
    report += `#### Affected Identities (${controlFindings.length} node(s)):\n\n`
    report += `| Node Index | Provider | Node Type | Identity Target Label / ID | Toxic Action |\n`
    report += `| --- | --- | --- | --- | --- |\n`
    for (const f of controlFindings) {
      const node = nodes[f.nodeIdx]
      const provider = (node?.provider || 'unknown').toUpperCase()
      const type = (node?.type || 'unknown').toUpperCase()
      const label = node?.label || node?.id || `Node #${f.nodeIdx}`
      report += `| \`${f.nodeIdx}\` | **${provider}** | \`${type}\` | \`${label}\` | \`${f.toxicAction}\` |\n`
    }
    report += `\n`

    // Remediation patch
    const patchData = CHATGPT_MITIGATION_PATCHES[ruleId]
    if (patchData) {
      report += `#### Local Remediation Policy Patch (ChatGPT Guided):\n`
      report += `*Description: ${patchData.desc}*\n\n`
      
      const isYaml = ruleId === 'K8S-001'
      const lang = isYaml ? 'yaml' : 'json'
      report += `\`\`\`${lang}\n${patchData.patch}\n\`\`\`\n\n`
    }
    
    report += `---\n\n`
  })
  
  return report
}
