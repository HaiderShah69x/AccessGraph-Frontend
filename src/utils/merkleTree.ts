// ============================================================
// AccessGraph — Merkle Tree Audit Trail Validator
// TC-BOUND-003 | Cryptographic Integrity Verification Engine
// ============================================================

declare const require: any

export interface ProofStep {
  hash: string
  position: 'left' | 'right'
}

export function sha256(data: string): string {
  const createHash = typeof require === 'function' ? require('crypto').createHash : null
  if (createHash) {
    return createHash('sha256').update(data).digest('hex')
  }
  return data // fallback for non-node
}

export class MerkleTreeValidator {
  private leaves: string[] = []
  private levels: string[][] = []

  constructor(elements: string[] = []) {
    if (elements.length > 0) {
      this.build(elements)
    }
  }

  public build(elements: string[]): void {
    this.leaves = elements.map(e => sha256(e))
    this.rebuildTree()
  }

  public rebuildTree(): void {
    if (this.leaves.length === 0) {
      this.levels = [['']]
      return
    }

    this.levels = [this.leaves.slice()]
    let currentLevel = this.leaves.slice()

    while (currentLevel.length > 1) {
      const nextLevel: string[] = []
      for (let i = 0; i < currentLevel.length; i += 2) {
        const left = currentLevel[i]
        const right = i + 1 < currentLevel.length ? currentLevel[i + 1] : left
        nextLevel.push(sha256(left + right))
      }
      this.levels.push(nextLevel)
      currentLevel = nextLevel
    }
  }

  public getRoot(): string {
    if (this.levels.length === 0 || this.levels[this.levels.length - 1].length === 0) {
      return ''
    }
    return this.levels[this.levels.length - 1][0]
  }

  public getProof(index: number): ProofStep[] {
    if (index < 0 || index >= this.leaves.length) {
      throw new Error(`Index ${index} out of bounds`)
    }

    const proof: ProofStep[] = []
    let currentIndex = index

    for (let levelIdx = 0; levelIdx < this.levels.length - 1; levelIdx++) {
      const level = this.levels[levelIdx]
      const isEven = currentIndex % 2 === 0
      const siblingIndex = isEven ? currentIndex + 1 : currentIndex - 1

      const siblingHash =
        siblingIndex < level.length ? level[siblingIndex] : level[currentIndex]

      proof.push({
        hash: siblingHash,
        position: isEven ? 'right' : 'left',
      })

      currentIndex = Math.floor(currentIndex / 2)
    }

    return proof
  }

  public static verifyProof(
    leafData: string,
    proof: ProofStep[],
    rootHash: string
  ): boolean {
    let currentHash = sha256(leafData)
    for (const step of proof) {
      if (step.position === 'left') {
        currentHash = sha256(step.hash + currentHash)
      } else {
        currentHash = sha256(currentHash + step.hash)
      }
    }
    return currentHash === rootHash
  }

  /**
   * Incrementally updates a single leaf in O(log N) operations.
   * Returns the number of hash operations performed during the update.
   */
  public updateLeafIncremental(index: number, newData: string): number {
    if (index < 0 || index >= this.leaves.length) {
      throw new Error(`Index ${index} out of bounds`)
    }

    let hashOpsCount = 0
    const newLeafHash = sha256(newData)
    hashOpsCount++

    this.leaves[index] = newLeafHash
    this.levels[0][index] = newLeafHash

    let currentIndex = index

    for (let levelIdx = 0; levelIdx < this.levels.length - 1; levelIdx++) {
      const level = this.levels[levelIdx]
      const isEven = currentIndex % 2 === 0
      const siblingIndex = isEven ? currentIndex + 1 : currentIndex - 1
      const siblingHash =
        siblingIndex < level.length ? level[siblingIndex] : level[currentIndex]

      const left = isEven ? level[currentIndex] : siblingHash
      const right = isEven ? siblingHash : level[currentIndex]

      const parentHash = sha256(left + right)
      hashOpsCount++

      const parentIndex = Math.floor(currentIndex / 2)
      this.levels[levelIdx + 1][parentIndex] = parentHash
      currentIndex = parentIndex
    }

    return hashOpsCount
  }
}
