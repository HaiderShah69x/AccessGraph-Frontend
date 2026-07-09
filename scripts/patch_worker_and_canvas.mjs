/**
 * patch_worker_and_canvas.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Applies three targeted fixes:
 *
 *  Fix 1 – parserWorker.ts § 7: INGESTION_ARRAY_KEYS + getIngestionArrayKey
 *    Adds 'userMatrix', 'serviceAccounts', 'clusterRoles', 'pods' and common
 *    deep-nested aliases to the recognised key set so the SAX tokenizer
 *    unrolls inner entity arrays instead of stopping at the parent block.
 *
 *  Fix 2 – parserWorker.ts § 8 buildFromStreamedEntities:
 *    Adds a `federatedCredentials` OIDC bridge extraction pass and a broader
 *    STS AssumeRolePolicyDocument edge mapping that covers the camelCase
 *    `assumeRolePolicyDocument` field as well as the PascalCase variant.
 *    Also adds a generic K8s resource block handler that reads 'kind',
 *    'serviceName', and 'accountName' field aliases so nodes like
 *    'svc-jenkins-ci' and 'k8s-cluster-dev-sa' are emitted as distinct vertices.
 *
 *  Fix 3 – GraphCanvas.tsx filteredData update effect:
 *    After graphData is set, injects a baseline forceManyBody repulsion charge
 *    (strength −20 * max(nodeCount, 1)) and a forceCollide radius (10) when
 *    the total edge count is 0, preventing middle-canvas layout flattening.
 */

import { readFileSync, writeFileSync } from 'fs'

// ── Helper ────────────────────────────────────────────────────────────────────
function patch(filePath, description, oldStr, newStr) {
  let content = readFileSync(filePath, 'utf8')
  if (!content.includes(oldStr)) {
    console.error(`[FAIL] ${description}: marker not found in ${filePath}`)
    process.exit(1)
  }
  content = content.replace(oldStr, newStr)
  writeFileSync(filePath, content, 'utf8')
  console.log(`[OK]   ${description}`)
}

const WORKER = 'd:/AccessGraph/src/workers/parserWorker.ts'
const CANVAS = 'd:/AccessGraph/src/components/GraphCanvas.tsx'

// ══════════════════════════════════════════════════════════════════════════════
// FIX 1 — Expand INGESTION_ARRAY_KEYS + getIngestionArrayKey
// ══════════════════════════════════════════════════════════════════════════════

patch(
  WORKER,
  'Fix 1a: Expand INGESTION_ARRAY_KEYS with deep-nested aliases',
  `// Root array keys emitted by cloud/k8s providers
const INGESTION_ARRAY_KEYS = new Set([
  'UserDetailList', 'RoleDetailList', 'GroupDetailList',
  'ManagedPolicies', 'LocalManagedPolicies', 'AWSManagedPolicies',
  'Users', 'Roles', 'Groups', 'Policies',
  // Azure
  'AzurePrincipalList', 'azurePrincipals',
  'AzureRoleAssignmentList', 'azureRoleAssignments',
  'AzureSubscriptionList', 'azureSubscriptions',
  // Kubernetes
  'K8sServiceAccountList', 'k8sServiceAccounts',
  'K8sClusterRoleList', 'k8sClusterRoles',
  'K8sPodList', 'k8sPods',
])`,
  `// Root array keys emitted by cloud/k8s providers.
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
])`
)

patch(
  WORKER,
  'Fix 1b: Expand getIngestionArrayKey with deep-path routing',
  `function getIngestionArrayKey(path: string[], currentKey: string): string | null {
  const fullPath = [...path.filter(p => p !== ''), currentKey]
  const pathStr = fullPath.join('.')
  
  if (pathStr.includes('aws_iam.users.userMatrix')) {
    return 'UserDetailList'
  }
  if (pathStr.includes('azure_rbac.resourceGroups') || pathStr === 'AzureResourceList' || pathStr.startsWith('AzureResourceList')) {
    return 'AzurePrincipalList'
  }
  if (pathStr.includes('kubernetes.resources') || pathStr === 'KubernetesResourceList' || pathStr.startsWith('KubernetesResourceList')) {
    return 'K8sServiceAccountList'
  }
  
  // Legacy / Flat matching fallback
  if (INGESTION_ARRAY_KEYS.has(currentKey)) {
    return currentKey
  }
  
  return null
}`,
  `function getIngestionArrayKey(path: string[], currentKey: string): string | null {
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
}`
)

// ══════════════════════════════════════════════════════════════════════════════
// FIX 2 — Broader entity extraction in buildFromStreamedEntities
// ══════════════════════════════════════════════════════════════════════════════

// 2a: Widen K8sServiceAccountList to handle 'kind'-based resources and
//     field aliases ('serviceName', 'accountName', 'uid') so nodes like
//     'svc-jenkins-ci' and 'k8s-cluster-dev-sa' become discrete vertices.
patch(
  WORKER,
  'Fix 2a: Widen K8sServiceAccountList entity extraction',
  `  // ── K8s Service Accounts (K8sServiceAccountList / k8sServiceAccounts) ──
  // Tokenized stream isolation: each K8s entity is wrapped in try/catch.
  // Accepts both camelCase and PascalCase field names as a defensive fallback
  // (e.g. 'roleRef' instead of 'RoleRef' in ClusterRoleBinding payloads).
  for (const e of (byKey.get('K8sServiceAccountList') ?? byKey.get('k8sServiceAccounts') ?? [])) {
    try {
      const obj = safeSmallParse(e.raw)
      if (!obj) { warnings.push(\`[K8sServiceAccountList] Skipped malformed object in \${e.fileName}\`); continue }
      const meta  = (obj['metadata'] as Record<string, unknown> | undefined)
      const id    = (obj['id']       as string | undefined)
                 ?? (meta?.uid       as string | undefined)
                 ?? \`k8s-service-account-\${nodes.length}\`
      const label = (obj['name']     as string | undefined)
                 ?? (meta?.name      as string | undefined)
                 ?? id
      if (!nodeSet.has(id)) {
        nodeSet.add(id)
        nodes.push({ id, label, type: 'K8S_SERVICE_ACCOUNT', provider: 'k8s', riskLevel: 'none', metadata: obj })
      }
    } catch (k8sSAErr) {
      warnings.push(
        \`[K8sServiceAccountList] Entity skipped — layout constraint failure in \${e.fileName}: \${
          k8sSAErr instanceof Error ? k8sSAErr.message : String(k8sSAErr)
        }\`
      )
    }
  }`,
  `  // ── K8s Service Accounts / generic resources ──────────────────────────────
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
      if (!obj) { warnings.push(\`[K8sServiceAccountList] Skipped malformed object in \${e.fileName}\`); continue }

      const meta  = (obj['metadata'] as Record<string, unknown> | undefined)
      const spec  = (obj['spec']     as Record<string, unknown> | undefined)

      // ID resolution: prefer stable unique identifiers in order of specificity
      const id = (obj['id']                  as string | undefined)
              ?? (meta?.['uid']              as string | undefined)
              ?? (obj['uid']                 as string | undefined)
              ?? (obj['serviceAccountName']  as string | undefined)
              ?? (obj['accountName']         as string | undefined)
              ?? (obj['serviceName']         as string | undefined)
              ?? \`k8s-service-account-\${nodes.length}\`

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
      const stableId = (meta?.['name'] as string | undefined)
        ? \`k8s-\${nsName}-\${meta['name'] as string}\`
        : id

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
            const azId = \`azure-principal-\${azureClientId}\`
            if (!nodeSet.has(azId)) {
              nodeSet.add(azId)
              nodes.push({
                id: azId, label: \`Azure SP (\${azureClientId})\`, type: 'AZURE_PRINCIPAL',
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
        \`[K8sServiceAccountList] Entity skipped — layout constraint failure in \${e.fileName}: \${
          k8sSAErr instanceof Error ? k8sSAErr.message : String(k8sSAErr)
        }\`
      )
    }
  }`
)

// 2b: Widen STS AssumeRolePolicyDocument extraction to cover camelCase
//     variant 'assumeRolePolicyDocument' emitted by some enterprise schemas.
patch(
  WORKER,
  'Fix 2b: Accept camelCase assumeRolePolicyDocument in role trust extraction',
  `    // Trust policy → principal nodes + assume edges
    const trustDoc = obj['AssumeRolePolicyDocument'] as {
      Statement?: Array<{ Principal?: { Service?: string | string[]; AWS?: string | string[] } }>
    } | undefined`,
  `    // Trust policy → principal nodes + assume edges.
    // Accepts both PascalCase ('AssumeRolePolicyDocument') and camelCase
    // ('assumeRolePolicyDocument') field names — the latter is emitted by
    // some enterprise multi-cloud schema normalisation pipelines.
    const trustDoc = (
      obj['AssumeRolePolicyDocument'] ??
      obj['assumeRolePolicyDocument']
    ) as {
      Statement?: Array<{ Principal?: { Service?: string | string[]; AWS?: string | string[]; Federated?: string | string[] } }>
    } | undefined`
)

// 2c: Also extract Federated principals from STS trust statements so
//     OIDC providers (e.g. EKS OIDC URLs) get emitted as nodes + edges.
patch(
  WORKER,
  'Fix 2c: Extract Federated STS principals from trust documents',
  `        const principals: string[] = []
        if (typeof p.Service === 'string') principals.push(p.Service)
        else if (Array.isArray(p.Service)) principals.push(...p.Service)
        if (typeof p.AWS === 'string') principals.push(p.AWS)
        else if (Array.isArray(p.AWS)) principals.push(...p.AWS)`,
  `        const principals: string[] = []
        if (typeof p.Service === 'string') principals.push(p.Service)
        else if (Array.isArray(p.Service)) principals.push(...p.Service)
        if (typeof p.AWS === 'string') principals.push(p.AWS)
        else if (Array.isArray(p.AWS)) principals.push(...p.AWS)
        // Federated principals — OIDC providers / identity pool ARNs
        if (typeof p.Federated === 'string') principals.push(p.Federated)
        else if (Array.isArray(p.Federated)) principals.push(...p.Federated)`
)

// ══════════════════════════════════════════════════════════════════════════════
// FIX 3 — GraphCanvas.tsx: inject fallback force separation on 0-edge graphs
// ══════════════════════════════════════════════════════════════════════════════

patch(
  CANVAS,
  'Fix 3: Inject baseline forceManyBody + forceCollide when edge count is 0',
  `  // Update graph data when filtered data changes
  useEffect(() => {
    if (!graphRef.current) return
    graphRef.current.graphData(filteredData as any)

    const linkForce = graphRef.current.d3Force('link')
    if (linkForce) {
      (linkForce as any).id((d: any) => d.index)
    }

    // Re-anchor centering force using the 3d-force-graph native API signature:
    graphRef.current.d3Force('center', d3.forceCenter(0, 0, 0))
  }, [filteredData])`,
  `  // Update graph data when filtered data changes
  useEffect(() => {
    if (!graphRef.current) return
    graphRef.current.graphData(filteredData as any)

    const linkForce = graphRef.current.d3Force('link')
    if (linkForce) {
      (linkForce as any).id((d: any) => d.index)
    }

    // Re-anchor centering force using the 3d-force-graph native API signature.
    graphRef.current.d3Force('center', d3.forceCenter(0, 0, 0))

    // ── Baseline friction / layout-separation fallback ─────────────────────
    // When the total edge count evaluates to 0 (sparse provider dump, initial
    // ingestion of user arrays with no policy edges yet compiled, or a pure
    // node-only payload), d3-force performs no link-force work. Without an
    // explicit repulsion charge, nodes collapse at the centroid and the canvas
    // displays a flat single-point cluster.
    //
    // Fix: inject a forceManyBody repulsion strength of −20 × max(N, 1) and a
    // forceCollide radius of 10 so that even edge-free graphs distribute their
    // nodes evenly across all three coordinate dimensions.
    const nodeCount = filteredData.nodes.length
    const edgeCount = filteredData.links.length

    if (edgeCount === 0 && nodeCount > 0) {
      // Edge-free graph: apply strong separation to prevent centroid collapse
      const forceStrength = -20 * Math.max(nodeCount, 1)
      graphRef.current.d3Force('charge', d3.forceManyBody().strength(forceStrength))
      graphRef.current.d3Force('collide', d3.forceCollide(10))
    } else {
      // Normal graph: use a moderate charge that scales inversely with density
      // to avoid excessive orbital distortion on large connected graphs.
      const density = nodeCount > 1 ? edgeCount / nodeCount : 1
      const charge  = density < 0.5 ? -120 : density < 2 ? -80 : -40
      graphRef.current.d3Force('charge', d3.forceManyBody().strength(charge))
      graphRef.current.d3Force('collide', d3.forceCollide(6))
    }
  }, [filteredData])`
)

console.log('\nAll patches applied successfully.')
