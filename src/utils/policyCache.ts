// ============================================================
// AccessGraph — Single-Pass Policy Cache Utility
// ============================================================

import { PolicyAST, compilePolicyDocument } from '../workers/parserWorker'

export interface CachedPolicy {
  readonly id: string
  readonly ast: PolicyAST
  refCount: number
}

/**
 * PolicyCache provides a single-pass policy pointer index mapping.
 * When a heavy entitlement policy (like AdministratorAccess) is attached
 * to thousands of users/roles, the compiled AST structure is instanced
 * exactly once in the cache Map. All identities store a light pointer string
 * referring to this shared compiled memory index, preserving memory.
 */
export class PolicyCache {
  private cache = new Map<string, CachedPolicy>()
  private identityMappings = new Map<string, string>() // identityId -> policyId pointer

  /**
   * Clears the cache and all identity mappings.
   */
  clear(): void {
    this.cache.clear()
    this.identityMappings.clear()
  }

  /**
   * Compiles and caches a policy document if it does not already exist.
   * Returns the policy ID pointer.
   */
  getOrCreatePolicy(policyId: string, doc: Record<string, unknown>): string {
    let cached = this.cache.get(policyId)
    if (!cached) {
      const ast = compilePolicyDocument(doc)
      if (!ast) {
        throw new Error(`Failed to compile policy document for ${policyId}`)
      }
      cached = {
        id: policyId,
        ast,
        refCount: 0,
      }
      this.cache.set(policyId, cached)
    }
    return policyId
  }

  /**
   * Attaches a policy to an identity using a cached pointer index.
   */
  attachPolicy(identityId: string, policyId: string, doc: Record<string, unknown>): void {
    const pointer = this.getOrCreatePolicy(policyId, doc)
    this.identityMappings.set(identityId, pointer)
    const cached = this.cache.get(pointer)
    if (cached) {
      cached.refCount++
    }
  }

  /**
   * Retrieves the policy pointer for an identity.
   */
  getPolicyPointer(identityId: string): string | undefined {
    return this.identityMappings.get(identityId)
  }

  /**
   * Retrieves the compiled PolicyAST for a policy ID.
   */
  getCompiledAST(policyId: string): PolicyAST | undefined {
    return this.cache.get(policyId)?.ast
  }

  /**
   * Returns the count of distinct compiled policy structures in the cache.
   */
  getUniqueCacheSize(): number {
    return this.cache.size
  }

  /**
   * Returns the reference count (attachment count) of a policy.
   */
  getPolicyRefCount(policyId: string): number {
    return this.cache.get(policyId)?.refCount ?? 0
  }
}
