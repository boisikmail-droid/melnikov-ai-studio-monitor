import { createHash } from 'node:crypto'

type Input = {
  // Same canonical, path-validated project/file used by the fresh reader.
  project: string
  file: string
  // Identify the exact parser/language/check; only checks consuming these bytes may use this cache.
  kind: string
  bytes: Uint8Array
}
type Result = { checked: boolean; failure?: string }
export type StaticCheckResult = Result & { hit: boolean }

// Intentionally process-local: changes of parser, application or Node runtime never reuse
// entries from a previous process. This cache is not suitable for runtime, dependency-,
// config- or environment-dependent tests, model results, or permission/acceptance decisions.
export class StaticCheckCache {
  private entries = new Map<string, number>()
  private readonly maxEntries: number
  private readonly ttlMs: number
  private readonly clock: () => number

  constructor(maxEntries = 512, ttlMs = 10 * 60_000, clock: () => number = () => performance.now()) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1 || !Number.isFinite(ttlMs) || ttlMs <= 0)
      throw new Error('Invalid static check cache limits')
    this.maxEntries = maxEntries
    this.ttlMs = ttlMs
    this.clock = clock
  }

  run(input: Input, check: () => Result): StaticCheckResult {
    const content = createHash('sha256').update(input.bytes).digest('hex')
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          'studio-static-syntax-v1',
          process.versions.node,
          process.versions.v8,
          input.project,
          input.file,
          input.kind,
          content,
        ]),
      )
      .digest('hex')
    const now = this.clock()
    const expires = this.entries.get(key)
    if (expires !== undefined) {
      this.entries.delete(key)
      // Reading an entry does not extend its lifetime.
      if (now < expires) {
        this.entries.set(key, expires)
        return { checked: true, hit: true }
      }
    }
    const result = check()
    // A skipped/failed check (including a parser failure) is deliberately never cached.
    if (result.checked && !result.failure) {
      this.entries.set(key, this.clock() + this.ttlMs)
      while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value!)
    }
    return { ...result, hit: false }
  }
}

export const staticCheckCache = new StaticCheckCache()
