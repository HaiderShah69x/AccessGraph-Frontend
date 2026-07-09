// ============================================================
// AccessGraph — Page-Segmented Slab Memory Allocator
// TC-MECH-003 | High-performance non-contiguous typed array slab
// ============================================================

export const PAGE_SHIFT = 20
export const PAGE_SIZE = 1 << PAGE_SHIFT // 1,048,576 slots (4MB per Uint32Array page)
export const PAGE_MASK = PAGE_SIZE - 1 // 0xFFFFF (1,048,575)

export class PageSegmentedArray {
  private pages: Uint32Array[] = []
  private _length = 0
  private _reallocationCopies = 0

  constructor(initialPages = 0) {
    for (let i = 0; i < initialPages; i++) {
      this.pages.push(new Uint32Array(PAGE_SIZE))
    }
  }

  public get length(): number {
    return this._length
  }

  public get pageCount(): number {
    return this.pages.length
  }

  public get reallocationCopies(): number {
    return this._reallocationCopies
  }

  /**
   * High-speed bitwise set operation.
   * Target Page: index >> 20
   * Offset Pointer: index & 0xFFFFF
   */
  public set(index: number, value: number): void {
    const p = index >> PAGE_SHIFT
    let page = this.pages[p]
    if (!page) {
      this.pages[p] = page = new Uint32Array(PAGE_SIZE)
    }
    page[index & PAGE_MASK] = value
    if (index >= this._length) {
      this._length = index + 1
    }
  }

  /**
   * Fast batch set or direct buffer store for optimal engine throughput.
   */
  public setDirect(index: number, value: number): void {
    this.pages[index >> PAGE_SHIFT][index & PAGE_MASK] = value
  }

  /**
   * High-speed bitwise get operation.
   * Target Page: index >> 20
   * Offset Pointer: index & 0xFFFFF
   */
  public get(index: number): number {
    return this.pages[index >> PAGE_SHIFT][index & PAGE_MASK]
  }

  /**
   * Ensure backing page capacity for up to maxIndex elements.
   */
  public ensureCapacity(capacity: number): void {
    const requiredPages = Math.ceil(capacity / PAGE_SIZE)
    while (this.pages.length < requiredPages) {
      this.pages.push(new Uint32Array(PAGE_SIZE))
    }
  }

  /**
   * Fast append operation without array copying.
   */
  public push(value: number): void {
    this.set(this._length, value)
  }

  /**
   * Total allocated memory footprint in bytes across all active pages.
   */
  public get byteLength(): number {
    return this.pages.length * PAGE_SIZE * 4
  }
}
