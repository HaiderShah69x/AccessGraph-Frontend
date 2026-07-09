// ============================================================
// AccessGraph — AWS IAM Policy Parser
// Runs inside a Web Worker — no DOM access
// ============================================================
// Supports:
//   - AWS IAM policy JSON (Identity-based, Resource-based)
//   - AWS IAM authorization details (get-authorization-details CLI output)
//   - Terraform .tfstate (IAM resources)
// ============================================================

import type { GraphNode, GraphEdge, CloudProvider, NodeType } from '../store/useGraphStore'

export interface ParseResult {
  nodes: GraphNode[]
  links: GraphEdge[]
  warnings: string[]
}

export interface MockIAMEntity {
  entityType: 'user' | 'role' | 'group' | 'policy' | 'resource' | 'service' | 'account' | 'unknown'
  entityId: string
  attachedPolicies?: string[]
  groupMemberships?: string[]
  assumeRolePolicyDocument?: {
    Version?: string
    Statement?: Array<{
      Sid?: string
      Effect?: 'Allow' | 'Deny'
      Principal?: Record<string, unknown> | string
      Action?: string | string[]
      Resource?: string | string[]
      Condition?: Record<string, unknown>
    }>
  }
  policyDocument?: {
    Version?: string
    Statement?: Array<{
      Sid?: string
      Effect?: 'Allow' | 'Deny'
      Principal?: Record<string, unknown> | string
      Action?: string | string[]
      Resource?: string | string[]
      Condition?: Record<string, unknown>
    }>
  }
  [key: string]: unknown
}


// ── Helpers ────────────────────────────────────────────────

let _nodeId = 0
function uid(prefix: string): string {
  return `${prefix}_${++_nodeId}_${Date.now()}`
}

const nodeRegistry = new Map<string, GraphNode>()
const linkSet = new Set<string>()
const links: GraphEdge[] = []

function getOrCreateNode(
  id: string,
  label: string,
  type: NodeType,
  provider: CloudProvider = 'aws',
  metadata: Record<string, unknown> = {},
): GraphNode {
  if (!nodeRegistry.has(id)) {
    nodeRegistry.set(id, {
      id,
      label,
      type,
      provider,
      arn: id.startsWith('arn:') ? id : undefined,
      metadata,
      riskLevel: 'none',
    })
  }
  return nodeRegistry.get(id)!
}

function addLink(
  source: string,
  target: string,
  label: string,
  type: GraphEdge['type'],
  actions?: string[],
): void {
  const key = `${source}|${target}|${type}`
  if (!linkSet.has(key)) {
    linkSet.add(key)
    links.push({ source, target, label, type, actions })
  }
}

// ── Risk assessment ────────────────────────────────────────

const HIGH_RISK_ACTIONS = new Set([
  '*', 'iam:*', 'sts:AssumeRole', 'iam:CreateUser', 'iam:AttachUserPolicy',
  'iam:PutUserPolicy', 'iam:CreateAccessKey', 'iam:CreateRole', 'iam:AttachRolePolicy',
  's3:*', 'ec2:*', 'lambda:*', 'kms:*',
])

function assessRisk(actions: string[]): GraphNode['riskLevel'] {
  if (actions.some(a => HIGH_RISK_ACTIONS.has(a))) return 'critical'
  if (actions.some(a => a.endsWith(':*'))) return 'high'
  if (actions.length > 10) return 'medium'
  return 'low'
}

// ── Parser: IAM Authorization Details ─────────────────────

function parseAuthorizationDetails(data: Record<string, unknown>, warnings: string[]): void {
  // Users
  const users = (data.UserDetailList as Record<string, unknown>[]) ?? []
  for (const user of users) {
    const arn = String(user.Arn ?? uid('user'))
    const name = String(user.UserName ?? 'Unknown User')
    const userNode = getOrCreateNode(arn, name, 'user', 'aws', { userName: name, createDate: user.CreateDate })

    // Inline policies
    const inlinePolicies = (user.UserPolicyList as Record<string, unknown>[]) ?? []
    for (const pol of inlinePolicies) {
      const polId = uid(`inline_${name}`)
      const polNode = getOrCreateNode(polId, String(pol.PolicyName ?? 'Inline Policy'), 'policy', 'aws', { inline: true })
      const actions = extractActions(pol.PolicyDocument)
      polNode.riskLevel = assessRisk(actions)
      addLink(userNode.id, polNode.id, 'has inline policy', 'attach', actions)
    }

    // Attached policies
    const attachedPolicies = (user.AttachedManagedPolicies as Record<string, unknown>[]) ?? []
    for (const ap of attachedPolicies) {
      const polArn = String(ap.PolicyArn ?? uid('policy'))
      const polNode = getOrCreateNode(polArn, String(ap.PolicyName ?? polArn), 'policy', 'aws')
      addLink(userNode.id, polNode.id, 'attached policy', 'attach')
    }

    // Groups
    const groups = (user.GroupList as string[]) ?? []
    for (const g of groups) {
      const groupId = `group_${g}`
      getOrCreateNode(groupId, g, 'group', 'aws')
      addLink(groupId, userNode.id, 'member', 'member')
    }
  }

  // Groups
  const groupList = (data.GroupDetailList as Record<string, unknown>[]) ?? []
  for (const grp of groupList) {
    const gid = String(grp.GroupId ?? uid('group'))
    const gArn = String(grp.Arn ?? gid)
    const gName = String(grp.GroupName ?? 'Unknown Group')
    const groupNode = getOrCreateNode(gArn, gName, 'group', 'aws')

    const attachedPolicies = (grp.AttachedManagedPolicies as Record<string, unknown>[]) ?? []
    for (const ap of attachedPolicies) {
      const polArn = String(ap.PolicyArn ?? uid('policy'))
      const polNode = getOrCreateNode(polArn, String(ap.PolicyName ?? polArn), 'policy', 'aws')
      addLink(groupNode.id, polNode.id, 'attached policy', 'attach')
    }
  }

  // Roles
  const roleList = (data.RoleDetailList as Record<string, unknown>[]) ?? []
  for (const role of roleList) {
    const roleArn = String(role.Arn ?? uid('role'))
    const roleName = String(role.RoleName ?? 'Unknown Role')
    const roleNode = getOrCreateNode(roleArn, roleName, 'role', 'aws', { path: role.Path })

    // Trust policy — AssumeRole
    try {
      const trustDoc = role.AssumeRolePolicyDocument as Record<string, unknown> | undefined
      if (trustDoc) {
        const statements = (trustDoc.Statement as Record<string, unknown>[]) ?? []
        for (const stmt of statements) {
          const principals = extractPrincipals(stmt.Principal)
          for (const p of principals) {
            const principalNode = getOrCreateNode(p, p.split('/').pop() ?? p, inferNodeType(p), 'aws')
            addLink(principalNode.id, roleNode.id, 'can assume', 'assume')
          }
        }
      }
    } catch (e) {
      warnings.push(`Could not parse trust policy for role ${roleName}`)
    }

    // Attached policies
    const attachedPolicies = (role.AttachedManagedPolicies as Record<string, unknown>[]) ?? []
    for (const ap of attachedPolicies) {
      const polArn = String(ap.PolicyArn ?? uid('policy'))
      const polNode = getOrCreateNode(polArn, String(ap.PolicyName ?? polArn), 'policy', 'aws')
      addLink(roleNode.id, polNode.id, 'attached policy', 'attach')
    }
  }

  // Policies (managed)
  const policyList = (data.Policies as Record<string, unknown>[]) ?? []
  for (const pol of policyList) {
    const polArn = String(pol.Arn ?? uid('policy'))
    const polName = String(pol.PolicyName ?? polArn)
    const polNode = getOrCreateNode(polArn, polName, 'policy', 'aws', {
      scope: pol.Scope,
      attachmentCount: pol.AttachmentCount,
    })

    // Extract actions from default version document
    const versions = (pol.PolicyVersionList as Record<string, unknown>[]) ?? []
    const defaultVersion = versions.find(v => v.IsDefaultVersion)
    if (defaultVersion) {
      const actions = extractActions(defaultVersion.Document)
      polNode.riskLevel = assessRisk(actions)
    }
  }
}

// ── Parser: Simple IAM Policy Document ────────────────────

function parseSimplePolicyDoc(data: Record<string, unknown>, filename: string): void {
  const polId = uid(`policy_${filename}`)
  const polNode = getOrCreateNode(polId, filename.replace(/\.(json|tfstate)$/, ''), 'policy', 'aws')

  const actions = extractActions(data)
  polNode.riskLevel = assessRisk(actions)

  // Extract resources and create edges
  const statements = (data.Statement as Record<string, unknown>[]) ?? []
  for (const stmt of statements) {
    const effect = String(stmt.Effect ?? 'Allow')
    const stmtActions = normalizeToArray(stmt.Action).filter(Boolean)
    const resources = normalizeToArray(stmt.Resource).filter(r => r !== '*')

    for (const resource of resources) {
      const resNode = getOrCreateNode(resource, resource.split('/').pop() ?? resource, 'resource', 'aws', { arn: resource })
      addLink(polNode.id, resNode.id,
        `${effect}: ${stmtActions.slice(0, 3).join(', ')}${stmtActions.length > 3 ? '…' : ''}`,
        effect === 'Allow' ? 'allow' : 'deny',
        stmtActions,
      )
    }
  }
}

// ── Parser: Terraform State ────────────────────────────────

function parseTerraformState(data: Record<string, unknown>, warnings: string[]): void {
  const resources = (data.resources as Record<string, unknown>[]) ?? []

  for (const resource of resources) {
    const resourceType = String(resource.type ?? '')
    const instances = (resource.instances as Record<string, unknown>[]) ?? []

    for (const instance of instances) {
      const attrs = (instance.attributes as Record<string, unknown>) ?? {}

      if (resourceType === 'aws_iam_user') {
        const arn = String(attrs.arn ?? uid('user'))
        getOrCreateNode(arn, String(attrs.name ?? arn), 'user', 'aws', attrs)
      } else if (resourceType === 'aws_iam_role') {
        const arn = String(attrs.arn ?? uid('role'))
        let parsedPolicy: any = null
        try {
          parsedPolicy = JSON.parse(decodeURIComponent(String(attrs.assume_role_policy ?? '{}')))
        } catch {}
        const meta = { ...attrs, assumeRolePolicy: parsedPolicy }
        const roleNode = getOrCreateNode(arn, String(attrs.name ?? arn), 'role', 'aws', meta)

        if (parsedPolicy) {
          const statements = (parsedPolicy.Statement as Record<string, unknown>[]) ?? []
          for (const stmt of statements) {
            const principals = extractPrincipals(stmt.Principal)
            for (const p of principals) {
              const pNode = getOrCreateNode(p, p.split('/').pop() ?? p, inferNodeType(p), 'aws')
              addLink(pNode.id, roleNode.id, 'can assume', 'assume')
            }
          }
        } else {
          warnings.push(`Could not parse assume_role_policy for ${attrs.name}`)
        }
      } else if (resourceType === 'aws_iam_policy') {
        const arn = String(attrs.arn ?? uid('policy'))
        const polNode = getOrCreateNode(arn, String(attrs.name ?? arn), 'policy', 'aws', attrs)
        try {
          const doc = JSON.parse(decodeURIComponent(String(attrs.policy ?? '{}')))
          const actions = extractActions(doc)
          polNode.riskLevel = assessRisk(actions)
        } catch {
          warnings.push(`Could not parse policy document for ${attrs.name}`)
        }
      } else if (resourceType === 'aws_iam_role_policy_attachment' || resourceType === 'aws_iam_user_policy_attachment') {
        const roleOrUser = String(attrs.role ?? attrs.user ?? '')
        const policyArn = String(attrs.policy_arn ?? '')
        if (roleOrUser && policyArn) {
          const type = resourceType.includes('role') ? 'role' : 'user'
          const subjectNode = getOrCreateNode(roleOrUser, roleOrUser.split('/').pop() ?? roleOrUser, type, 'aws')
          const polNode = getOrCreateNode(policyArn, policyArn.split('/').pop() ?? policyArn, 'policy', 'aws')
          addLink(subjectNode.id, polNode.id, 'attached policy', 'attach')
        }
      }
    }
  }
}

// ── Parser: Mock IAM Entity Format ──────────────────────────

function parseMockEntityFormat(entities: MockIAMEntity[], warnings: string[]): void {
  for (const ent of entities) {
    if (!ent.entityId || !ent.entityType) {
      warnings.push(`Entity skipped due to missing entityId or entityType`)
      continue
    }

    const type = ent.entityType as NodeType
    const id = ent.entityId
    const name = id.split('/').pop() ?? id

    // Create the node
    const metadata: Record<string, unknown> = { ...ent }
    delete metadata.entityId
    delete metadata.entityType
    delete metadata.attachedPolicies
    delete metadata.groupMemberships
    metadata.assumeRolePolicy = ent.assumeRolePolicyDocument || null
    delete metadata.assumeRolePolicyDocument
    delete metadata.policyDocument

    const node = getOrCreateNode(id, name, type, 'aws', metadata)

    // Attached policies
    if (Array.isArray(ent.attachedPolicies)) {
      for (const polArn of ent.attachedPolicies) {
        const polName = polArn.split('/').pop() ?? polArn
        getOrCreateNode(polArn, polName, 'policy', 'aws')
        addLink(id, polArn, 'attached policy', 'attach')
      }
    }

    // Group memberships
    if (Array.isArray(ent.groupMemberships)) {
      for (const groupArn of ent.groupMemberships) {
        const groupName = groupArn.split('/').pop() ?? groupArn
        getOrCreateNode(groupArn, groupName, 'group', 'aws')
        addLink(groupArn, id, 'member', 'member')
      }
    }

    // AssumeRolePolicyDocument (trust policies for roles)
    if (ent.assumeRolePolicyDocument && typeof ent.assumeRolePolicyDocument === 'object') {
      try {
        const statements = ent.assumeRolePolicyDocument.Statement ?? []
        for (const stmt of statements) {
          const principals = extractPrincipals(stmt.Principal)
          for (const p of principals) {
            const principalNode = getOrCreateNode(p, p.split('/').pop() ?? p, inferNodeType(p), 'aws')
            addLink(principalNode.id, id, 'can assume', 'assume')
          }
        }
      } catch (e) {
        warnings.push(`Could not parse assume role policy for role ${id}`)
      }
    }

    // If it's a policy and contains policyDocument, analyze its statement actions for risk assessment
    if (type === 'policy' && ent.policyDocument && typeof ent.policyDocument === 'object') {
      try {
        const actions = extractActions(ent.policyDocument)
        node.riskLevel = assessRisk(actions)

        // Generate resources links if statement defines resource
        const statements = ent.policyDocument.Statement ?? []
        for (const stmt of statements) {
          const effect = String(stmt.Effect ?? 'Allow')
          const stmtActions = normalizeToArray(stmt.Action).filter(Boolean)
          const resources = normalizeToArray(stmt.Resource).filter(r => r !== '*')

          for (const resource of resources) {
            const resNode = getOrCreateNode(resource, resource.split('/').pop() ?? resource, 'resource', 'aws', { arn: resource })
            addLink(id, resNode.id,
              `${effect}: ${stmtActions.slice(0, 3).join(', ')}${stmtActions.length > 3 ? '…' : ''}`,
              effect === 'Allow' ? 'allow' : 'deny',
              stmtActions,
            )
          }
        }
      } catch (e) {
        warnings.push(`Could not parse policy document statements for ${id}`)
      }
    }
  }
}


// ── Utility extractors ─────────────────────────────────────

function extractActions(docOrUnknown: unknown): string[] {
  if (!docOrUnknown || typeof docOrUnknown !== 'object') return []
  const doc = docOrUnknown as Record<string, unknown>
  const statements = (doc.Statement as Record<string, unknown>[]) ?? []
  const actions: string[] = []
  for (const stmt of statements) {
    actions.push(...normalizeToArray(stmt.Action))
  }
  return actions
}

function extractPrincipals(principal: unknown): string[] {
  if (!principal) return []
  if (typeof principal === 'string') return principal === '*' ? ['arn:aws:iam::*:root'] : [principal]
  if (typeof principal === 'object') {
    const p = principal as Record<string, unknown>
    return [
      ...normalizeToArray(p.AWS),
      ...normalizeToArray(p.Service),
      ...normalizeToArray(p.Federated),
    ]
  }
  return []
}

function normalizeToArray(val: unknown): string[] {
  if (!val) return []
  if (Array.isArray(val)) return val.map(String)
  return [String(val)]
}

function inferNodeType(arn: string): NodeType {
  if (arn.includes(':user/')) return 'user'
  if (arn.includes(':role/')) return 'role'
  if (arn.includes(':group/')) return 'group'
  if (arn.includes(':policy/')) return 'policy'
  if (arn.endsWith('.amazonaws.com')) return 'service'
  if (arn.includes(':assumed-role/')) return 'role'
  return 'unknown'
}

// ── Depth-limited JSON parse ───────────────────────────────

export function safeParseJSON(text: string, maxDepth = 64): Record<string, unknown> {
  let depth = 0
  let maxReached = false

  // Quick depth scan using character counting
  for (const ch of text) {
    if (ch === '{' || ch === '[') {
      depth++
      if (depth > maxDepth) { maxReached = true; break }
    } else if (ch === '}' || ch === ']') {
      depth--
    }
  }

  if (maxReached) {
    throw new Error(`JSON nesting depth exceeds limit (${maxDepth}). File may be malformed or adversarial.`)
  }

  return JSON.parse(text)
}

// ── Nested Cloud Wrappers Parser ───────────────────────────

function parseNestedCloudWrappers(data: Record<string, unknown>, warnings: string[]): boolean {
  if (!data || typeof data !== 'object') return false

  if (data.aws_iam && typeof data.aws_iam === 'object') {
    const aws = data.aws_iam as Record<string, any>
    if (aws.users && typeof aws.users === 'object') {
      const arrayKey = Object.keys(aws.users).find(k => k.startsWith('userMatrix'))
      if (arrayKey && Array.isArray(aws.users[arrayKey])) {
        parseAuthorizationDetails({ UserDetailList: aws.users[arrayKey] }, warnings)
        return true
      }
    }
  }
  
  if (data.azure_rbac && typeof data.azure_rbac === 'object') {
    const azure = data.azure_rbac as Record<string, any>
    const arrayKey = Object.keys(azure).find(k => k.startsWith('resourceGroups'))
    if (arrayKey && Array.isArray(azure[arrayKey])) {
      for (const rg of azure[arrayKey]) {
        if (rg && typeof rg === 'object') {
          const id = String(rg.id ?? rg.principalId ?? uid('azure'))
          const name = String(rg.name ?? rg.displayName ?? id)
          getOrCreateNode(id, name, 'AZURE_PRINCIPAL', 'azure', rg)
        }
      }
      return true
    }
  }
  
  if (Array.isArray(data.AzureResourceList)) {
    for (const rg of data.AzureResourceList) {
      if (rg && typeof rg === 'object') {
        const id = String((rg as any).id ?? (rg as any).principalId ?? uid('azure'))
        const name = String((rg as any).name ?? (rg as any).displayName ?? id)
        getOrCreateNode(id, name, 'AZURE_PRINCIPAL', 'azure', rg as any)
      }
    }
    return true
  }
  
  if (data.kubernetes && typeof data.kubernetes === 'object') {
    const k8s = data.kubernetes as Record<string, any>
    const arrayKey = Object.keys(k8s).find(k => k.startsWith('resources'))
    if (arrayKey && Array.isArray(k8s[arrayKey])) {
      for (const res of k8s[arrayKey]) {
        if (res && typeof res === 'object') {
          const meta = (res.metadata as Record<string, unknown>) ?? {}
          const id = String(res.id ?? meta.uid ?? uid('k8s'))
          const name = String(res.name ?? meta.name ?? id)
          const kind = String(res.kind ?? res.type ?? 'K8S_SERVICE_ACCOUNT')
          const nodeType = (kind.toUpperCase().includes('POD') ? 'K8S_POD' 
                           : kind.toUpperCase().includes('ROLE') ? 'K8S_CLUSTER_ROLE'
                           : 'K8S_SERVICE_ACCOUNT') as NodeType
          getOrCreateNode(id, name, nodeType, 'k8s', res)
        }
      }
      return true
    }
  }
  
  if (Array.isArray(data.KubernetesResourceList)) {
    for (const res of data.KubernetesResourceList) {
      if (res && typeof res === 'object') {
        const meta = ((res as any).metadata as Record<string, unknown>) ?? {}
        const id = String((res as any).id ?? meta.uid ?? uid('k8s'))
        const name = String((res as any).name ?? meta.name ?? id)
        const kind = String((res as any).kind ?? (res as any).type ?? 'K8S_SERVICE_ACCOUNT')
        const nodeType = (kind.toUpperCase().includes('POD') ? 'K8S_POD' 
                         : kind.toUpperCase().includes('ROLE') ? 'K8S_CLUSTER_ROLE'
                         : 'K8S_SERVICE_ACCOUNT') as NodeType
        getOrCreateNode(id, name, nodeType, 'k8s', res as any)
      }
    }
    return true
  }
  
  return false
}

// ── Main entry point ───────────────────────────────────────

export function parseFiles(
  files: { name: string; content: string }[],
): ParseResult {
  // Reset registries
  nodeRegistry.clear()
  linkSet.clear()
  links.length = 0
  _nodeId = 0

  const warnings: string[] = []

  for (const file of files) {
    try {
      const data = safeParseJSON(file.content)

      // Detect format by content signature
      if (Array.isArray(data)) {
        if (data.length > 0 && (data[0] as Record<string, unknown>).entityId !== undefined) {
          parseMockEntityFormat(data as MockIAMEntity[], warnings)
        } else {
          warnings.push(`${file.name}: Empty or invalid array format.`)
        }
      } else if (parseNestedCloudWrappers(data, warnings)) {
        // Handled successfully by nested cloud wrapper parser
      } else if (Array.isArray(data.UserDetailList) || Array.isArray(data.RoleDetailList) || Array.isArray(data.GroupDetailList)) {
        // IAM Authorization Details (get-authorization-details)
        parseAuthorizationDetails(data, warnings)
      } else if (data.terraform_version !== undefined || data.resources !== undefined) {
        // Terraform state
        parseTerraformState(data, warnings)
      } else if (data.Statement !== undefined || data.Version !== undefined) {
        // Simple IAM policy document
        parseSimplePolicyDoc(data, file.name)
      } else {
        warnings.push(`${file.name}: Unrecognized format — skipping.`)
      }
    } catch (err) {
      warnings.push(`${file.name}: Parse error — ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return {
    nodes: Array.from(nodeRegistry.values()),
    links,
    warnings,
  }
}
