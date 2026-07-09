import { ExploitVector } from '../types/simulation'

/**
 * Generates client-side static remediation recommendations based on the active exploit vector mask.
 * 
 * @param vectorMask Bitmask of ExploitVector active on the node
 * @param nodeType Node type string
 * @returns Array of mitigation recommendations
 */
export function generateRemediationPlaybook(vectorMask: number, nodeType: string): string[] {
  const playbooks: string[] = []

  if (vectorMask & ExploitVector.ASSUME_ROLE) {
    playbooks.push(
      "Enforce strict IAM Condition blocks (e.g., aws:SourceIp).",
      "Rotate long-lived access keys and enforce short-lived STS tokens."
    )
  }

  if (vectorMask & ExploitVector.TOKEN_STEAL) {
    playbooks.push(
      "Enable Kubernetes NetworkPolicies to isolate Pod communications.",
      "Configure a hard readOnlyRootFilesystem on the pod container spec."
    )
  }

  if (vectorMask & ExploitVector.POLICY_MUTATE) {
    playbooks.push(
      "Implement multi-person approval (MFA/Quorum) for critical IAM modifications.",
      "Apply strict boundary permissions boundaries to service principals."
    )
  }

  if (vectorMask & ExploitVector.COMPROMISED_HOST) {
    playbooks.push(
      "Isolate instance via Security Group / Firewall rules immediately.",
      "Revoke active session tokens and initiate endpoint forensics triage."
    )
  }

  return playbooks
}
