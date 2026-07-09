// ============================================================
// AccessGraph — Compliance Matrix Dashboard
// Phase 7, Sprint 2 | Obsidian Void Telemetry Interface
// ============================================================

import React, { useState, useMemo } from 'react'
import { useGraphStore } from '../store/useGraphStore'
import { IDENTITY_COMPLIANCE_RULES } from '../utils/complianceEngine'
import type { IdentityFinding } from '../types/compliance'
import { generateSovereignDossier } from '../utils/reportExporter'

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

// ── Severity styling helpers ─────────────────────────────────
const SEVERITY_METRICS = {
  CRITICAL: { label: 'Critical', color: '#EF4444', glow: 'rgba(239, 68, 68, 0.15)' },
  HIGH:     { label: 'High',     color: '#F97316', glow: 'rgba(249, 115, 22, 0.15)' },
  MEDIUM:   { label: 'Medium',   color: '#FBBF24', glow: 'rgba(251, 191, 36, 0.15)' },
  LOW:      { label: 'Low',      color: '#10B981', glow: 'rgba(16, 185, 129, 0.15)' },
}

export const ComplianceMatrixDashboard: React.FC = () => {
  const { complianceFindings, graphData } = useGraphStore()
  const [searchTerm, setSearchTerm] = useState('')
  const [selectedSeverities, setSelectedSeverities] = useState<Set<string>>(new Set())

  // Compute metrics
  const totalViolations = complianceFindings.length
  const criticalRisks = useMemo(() => {
    return complianceFindings.filter(f => f.riskScore === 100).length
  }, [complianceFindings])

  const highRisks = useMemo(() => {
    return complianceFindings.filter(f => f.riskScore === 70).length
  }, [complianceFindings])

  const cumulativeRiskScore = useMemo(() => {
    return complianceFindings.reduce((sum, f) => sum + f.riskScore, 0)
  }, [complianceFindings])

  // Filter findings
  const filteredFindings = useMemo(() => {
    return complianceFindings.filter(f => {
      const rule = IDENTITY_COMPLIANCE_RULES.find(r => r.control === f.mappedControl)
      const severity = rule?.severity || 'LOW'
      
      const node = graphData.nodes[f.nodeIdx]
      const nodeName = node?.label || node?.id || ''
      const ruleName = rule?.name || ''
      const action = f.toxicAction

      // 1. Severity filter match
      if (selectedSeverities.size > 0 && !selectedSeverities.has(severity)) {
        return false
      }

      // 2. Search query match
      if (searchTerm.trim() !== '') {
        const query = searchTerm.toLowerCase()
        const matchNode = nodeName.toLowerCase().includes(query)
        const matchRule = ruleName.toLowerCase().includes(query)
        const matchAction = action.toLowerCase().includes(query)
        const matchId = rule?.id.toLowerCase().includes(query) || ''
        
        return matchNode || matchRule || matchAction || matchId
      }

      return true
    })
  }, [complianceFindings, graphData, searchTerm, selectedSeverities])

  const toggleSeverityFilter = (severity: string) => {
    setSelectedSeverities(prev => {
      const next = new Set(prev)
      if (next.has(severity)) {
        next.delete(severity)
      } else {
        next.add(severity)
      }
      return next
    })
  }

  const resetFilters = () => {
    setSearchTerm('')
    setSelectedSeverities(new Set())
  }

  const handleExportDossier = async () => {
    const reportText = generateSovereignDossier(
      filteredFindings,
      filteredFindings.reduce((sum, f) => sum + f.riskScore, 0)
    )

    if (window.__ACCESSGRAPH_DESKTOP__ && window.__TAURI__) {
      try {
        const result = await window.__TAURI__.invoke<TauriSaveFileResult>('save_file', {
          payload: reportText,
          filename: 'accessgraph-compliance-report.md',
          mime: 'text/markdown',
        })
        if (result.success) {
          console.info(`[ComplianceMatrixDashboard] Saved to: ${result.savedPath}`)
        } else {
          console.warn('[ComplianceMatrixDashboard] Save cancelled or failed:', result.error)
        }
      } catch (err) {
        console.error('[ComplianceMatrixDashboard] Tauri IPC error:', err)
      }
    } else {
      const blob = new Blob([reportText], { type: 'text/markdown' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.download = 'accessgraph-compliance-report.md'
      link.href = url
      link.click()
      URL.revokeObjectURL(url)
    }
  }

  return (
    <div style={{
      backgroundColor: '#070A11',
      color: 'var(--text-primary)',
      height: '100%',
      width: '100%',
      display: 'flex',
      flexDirection: 'column',
      padding: '24px',
      boxSizing: 'border-box',
      overflow: 'hidden',
      fontFamily: 'var(--font-sans)',
    }}>
      {/* ── Title Area ── */}
      <div style={{ marginBottom: '20px', flexShrink: 0 }}>
        <h2 style={{ fontFamily: 'var(--font-display)', fontSize: '20px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '4px' }}>
          Compliance Risk Matrix
        </h2>
        <p style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
          Real-time compliance tracking against NIST SP 800-53 Rev 5 AC-6 (Least Privilege) controls.
        </p>
      </div>

      {/* ── Top-Level Aggregated Metrics Row ── */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(4, 1fr)',
        gap: '16px',
        marginBottom: '24px',
        flexShrink: 0
      }}>
        {/* Total Violations Card */}
        <div style={{
          background: 'rgba(13, 20, 37, 0.4)',
          border: '1px solid rgba(6, 182, 212, 0.15)',
          borderRadius: 'var(--radius-lg)',
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          boxShadow: '0 4px 20px rgba(0, 0, 0, 0.4), 0 0 10px rgba(6, 182, 212, 0.05)',
        }}>
          <span style={{ fontSize: '10px', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 700 }}>
            Total Violations
          </span>
          <span style={{ fontSize: '28px', fontWeight: 800, color: 'var(--cyan)', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>
            {totalViolations}
          </span>
        </div>

        {/* Critical Risks Card */}
        <div style={{
          background: 'rgba(13, 20, 37, 0.4)',
          border: '1px solid rgba(239, 68, 68, 0.15)',
          borderRadius: 'var(--radius-lg)',
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          boxShadow: '0 4px 20px rgba(0, 0, 0, 0.4), 0 0 10px rgba(239, 68, 68, 0.05)',
        }}>
          <span style={{ fontSize: '10px', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 700 }}>
            Critical Risks
          </span>
          <span style={{ fontSize: '28px', fontWeight: 800, color: '#EF4444', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>
            {criticalRisks}
          </span>
        </div>

        {/* High Risks Card */}
        <div style={{
          background: 'rgba(13, 20, 37, 0.4)',
          border: '1px solid rgba(249, 115, 22, 0.15)',
          borderRadius: 'var(--radius-lg)',
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          boxShadow: '0 4px 20px rgba(0, 0, 0, 0.4), 0 0 10px rgba(249, 115, 22, 0.05)',
        }}>
          <span style={{ fontSize: '10px', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 700 }}>
            High Risks
          </span>
          <span style={{ fontSize: '28px', fontWeight: 800, color: '#F97316', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>
            {highRisks}
          </span>
        </div>

        {/* Cumulative Platform Risk Score Card */}
        <div style={{
          background: 'rgba(13, 20, 37, 0.4)',
          border: '1px solid rgba(139, 92, 246, 0.25)',
          borderRadius: 'var(--radius-lg)',
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          boxShadow: '0 4px 20px rgba(0, 0, 0, 0.4), 0 0 15px rgba(139, 92, 246, 0.08)',
        }}>
          <span style={{ fontSize: '10px', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 700 }}>
            Platform Risk Score
          </span>
          <span style={{ fontSize: '28px', fontWeight: 800, color: 'var(--violet)', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>
            {cumulativeRiskScore}
          </span>
        </div>
      </div>

      {/* ── Toolbar Area ── */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        background: 'rgba(13, 20, 37, 0.25)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-md)',
        padding: '10px 16px',
        marginBottom: '16px',
        gap: '16px',
        flexShrink: 0
      }}>
        {/* Search */}
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', flex: 1 }}>
          <svg style={{ position: 'absolute', left: 10, color: 'var(--text-muted)' }} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <input
            type="text"
            className="input"
            placeholder="Search findings by node label, rule ID, name or toxic action..."
            style={{ paddingLeft: '32px', width: '100%', background: 'rgba(7, 10, 17, 0.4)', border: '1px solid var(--border-default)' }}
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
          />
        </div>

        {/* Severity Filter Badges */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 600 }}>FILTER:</span>
          {(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const).map(sev => {
            const active = selectedSeverities.has(sev)
            const styleInfo = SEVERITY_METRICS[sev]
            return (
              <button
                key={sev}
                onClick={() => toggleSeverityFilter(sev)}
                style={{
                  padding: '4px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: active ? `${styleInfo.color}15` : 'transparent',
                  border: `1px solid ${active ? styleInfo.color + '44' : 'var(--border-subtle)'}`,
                  color: active ? styleInfo.color : 'var(--text-secondary)',
                  fontSize: '10px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  transition: 'all 150ms ease',
                  letterSpacing: '0.04em',
                }}
              >
                {styleInfo.label}
              </button>
            )
          })}

          {(searchTerm || selectedSeverities.size > 0) && (
            <button
              onClick={resetFilters}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--cyan)',
                fontSize: '11px',
                fontWeight: 600,
                cursor: 'pointer',
                padding: '4px 8px',
              }}
            >
              Reset
            </button>
          )}
        </div>

        {/* Export Button */}
        <button
          id="export-dossier-btn"
          onClick={handleExportDossier}
          className="btn btn-sm btn-cyan"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            borderRadius: 'var(--radius-md)',
            boxShadow: '0 0 12px rgba(6, 182, 212, 0.1)',
            flexShrink: 0
          }}
        >
          📥 Export Audit Dossier
        </button>
      </div>

      {/* ── Scrollable Grid of Findings ── */}
      <div style={{
        flex: 1,
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        paddingRight: '4px',
      }}>
        {filteredFindings.length === 0 ? (
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '48px 16px',
            background: 'rgba(13, 20, 37, 0.15)',
            border: '1px dashed var(--border-default)',
            borderRadius: 'var(--radius-lg)',
            textAlign: 'center',
            flex: 1
          }}>
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--emerald)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ marginBottom: '16px', opacity: 0.8 }}>
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>
            </svg>
            <h3 style={{ fontSize: '15px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
              No Compliance Violations Detected
            </h3>
            <p style={{ fontSize: '12px', color: 'var(--text-muted)', maxWidth: '320px' }}>
              All scanned identities are clean. No privilege escalation vulnerabilities detected.
            </p>
          </div>
        ) : (
          filteredFindings.map(finding => (
            <FindingCard key={finding.findingId} finding={finding} graphNodes={graphData.nodes} />
          ))
        )}
      </div>
    </div>
  )
}

// ── Finding Card Component ──
const FindingCard: React.FC<{ finding: IdentityFinding; graphNodes: any[] }> = ({ finding, graphNodes }) => {
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)

  // Find target node and rule
  const node = graphNodes[finding.nodeIdx]
  const rule = IDENTITY_COMPLIANCE_RULES.find(r => r.control === finding.mappedControl)
  const severity = rule?.severity || 'LOW'
  const sevInfo = SEVERITY_METRICS[severity]

  const patchData = CHATGPT_MITIGATION_PATCHES[rule?.id || '']

  const handleCopyCode = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!patchData) return
    navigator.clipboard.writeText(patchData.patch).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  // Cloud provider styling discriminator
  const getProviderBadge = (provider?: string) => {
    const prov = (provider || 'aws').toLowerCase()
    if (prov === 'aws') {
      return <span style={{ padding: '2px 6px', fontSize: '9px', fontWeight: 700, borderRadius: '4px', background: 'rgba(255, 153, 0, 0.12)', color: '#FF9900', border: '1px solid rgba(255, 153, 0, 0.25)' }}>AWS</span>
    }
    if (prov === 'azure') {
      return <span style={{ padding: '2px 6px', fontSize: '9px', fontWeight: 700, borderRadius: '4px', background: 'rgba(0, 164, 239, 0.12)', color: '#00A4EF', border: '1px solid rgba(0, 164, 239, 0.25)' }}>AZURE</span>
    }
    return <span style={{ padding: '2px 6px', fontSize: '9px', fontWeight: 700, borderRadius: '4px', background: 'rgba(50, 108, 229, 0.12)', color: '#326CE5', border: '1px solid rgba(50, 108, 229, 0.25)' }}>K8S</span>
  }

  return (
    <div style={{
      background: 'rgba(13, 20, 37, 0.35)',
      border: `1px solid ${expanded ? 'rgba(139, 92, 246, 0.3)' : 'var(--border-default)'}`,
      borderRadius: 'var(--radius-md)',
      overflow: 'hidden',
      transition: 'border-color 200ms ease, box-shadow 200ms ease',
      boxShadow: expanded ? '0 4px 20px rgba(0,0,0,0.5), 0 0 10px rgba(139, 92, 246, 0.05)' : 'none',
    }}>
      {/* Card Header (clickable to expand) */}
      <div
        onClick={() => setExpanded(e => !e)}
        style={{
          padding: '14px 18px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          cursor: 'pointer',
          userSelect: 'none',
        }}
        onMouseEnter={e => { e.currentTarget.style.background = 'rgba(255,255,255,0.015)' }}
        onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
      >
        {/* Left Section: Target info & vulnerability details */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flex: 1, minWidth: 0 }}>
          {/* Severity indicators */}
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            width: '72px',
            padding: '4px 0',
            borderRadius: '4px',
            background: `${sevInfo.color}10`,
            border: `1px solid ${sevInfo.color}25`,
            flexShrink: 0
          }}>
            <span style={{ fontSize: '10px', fontWeight: 800, color: sevInfo.color, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
              {sevInfo.label}
            </span>
            <span style={{ fontSize: '9px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
              Score: {finding.riskScore}
            </span>
          </div>

          {/* Finding Core Info */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'var(--font-display)', fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)' }}>
                {rule?.name || 'Vulnerability Finding'}
              </span>
              <span style={{ fontSize: '10px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                {rule?.id} · NIST AC-6
              </span>
            </div>
            
            {/* Target Node */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', color: 'var(--text-secondary)' }}>
              {getProviderBadge(node?.provider)}
              <span style={{ padding: '1px 5px', borderRadius: '3px', background: 'rgba(255,255,255,0.04)', fontSize: '10px', textTransform: 'uppercase' }}>
                {node?.type || 'identity'}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>target:</span>
              <span className="truncate" style={{ color: 'var(--text-primary)', fontWeight: 600, maxWidth: '280px' }} title={node?.id}>
                {node?.label || node?.id || `Node #${finding.nodeIdx}`}
              </span>
            </div>
          </div>
        </div>

        {/* Right Section: Toxic action indicator + expand toggle */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginLeft: '16px', flexShrink: 0 }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
            <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>TOXIC ACTION</span>
            <code style={{
              fontFamily: 'var(--font-mono)',
              fontSize: '11px',
              color: 'var(--text-code)',
              background: 'rgba(7, 10, 17, 0.5)',
              padding: '2px 8px',
              borderRadius: '4px',
              border: '1px solid var(--border-subtle)',
              fontWeight: 500
            }}>
              {finding.toxicAction}
            </code>
          </div>

          {/* Arrow signifier */}
          <div style={{
            color: 'var(--text-muted)',
            display: 'flex',
            alignItems: 'center',
            transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 200ms ease',
          }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="6 9 12 15 18 9"/>
            </svg>
          </div>
        </div>
      </div>

      {/* Expanded Remediation Drawer */}
      {expanded && (
        <div style={{
          borderTop: '1px solid var(--border-subtle)',
          background: 'rgba(7, 10, 17, 0.4)',
          padding: '16px 18px 18px',
          animation: 'fadeIn 150ms ease forwards',
        }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* Standard compiler remediation guidance */}
            <div>
              <div style={{ fontSize: '10px', fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '6px' }}>
                Standard Mitigation Rule
              </div>
              <p style={{ fontSize: '12px', lineHeight: 1.5, color: 'var(--text-secondary)' }}>
                {rule?.remediation}
              </p>
            </div>

            {/* Divider */}
            <div className="divider" style={{ margin: '2px 0' }} />

            {/* ChatGPT Explicit Remediation Guidance Patch */}
            {patchData ? (
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    <span style={{ fontSize: '10px', fontWeight: 700, color: 'var(--cyan)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
                      🤖 ChatGPT Explicit Remediation Guidance
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      {patchData.desc}
                    </span>
                  </div>
                  <button
                    onClick={handleCopyCode}
                    className="btn btn-ghost btn-sm"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '4px 8px',
                      background: copied ? 'rgba(16, 185, 129, 0.1)' : 'rgba(255,255,255,0.02)',
                      border: `1px solid ${copied ? 'rgba(16, 185, 129, 0.3)' : 'var(--border-subtle)'}`,
                      color: copied ? 'var(--emerald)' : 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: '10px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {copied ? (
                      <>
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12"/>
                        </svg>
                        Copied!
                      </>
                    ) : (
                      <>
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                        </svg>
                        Copy Policy Patch
                      </>
                    )}
                  </button>
                </div>

                {/* Code block */}
                <pre style={{
                  margin: 0,
                  padding: '12px 14px',
                  background: 'rgba(5, 7, 12, 0.95)',
                  border: '1px solid rgba(139, 92, 246, 0.15)',
                  borderRadius: 'var(--radius-md)',
                  overflowX: 'auto',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '11px',
                  color: '#A5F3FC',
                  lineHeight: '1.5',
                  maxHeight: '220px',
                }}>
                  <code>{patchData.patch}</code>
                </pre>
              </div>
            ) : (
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                No automated policy patch available for this rule.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
