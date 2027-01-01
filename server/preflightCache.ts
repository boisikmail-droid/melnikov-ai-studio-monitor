// Only safe validated metadata; callers still verify native policy, authorization and local alias afresh.
export class PreflightCache {
  private entries = new Map<string, { expires: number }>()
  private pending = new Map<string, Promise<void>>()
  private readonly ttl: number
  private readonly max: number
  private readonly now: () => number
  constructor(ttl = 60_000, max = 64, now = () => performance.now()) {
    if (!Number.isFinite(ttl) || ttl <= 0 || !Number.isInteger(max) || max < 1)
      throw Error('Invalid metadata cache limits')
    this.ttl = ttl
    this.max = max
    this.now = now
  }
  invalidate(key?: string) {
    if (key === undefined) {
      this.entries.clear()
      this.pending.clear()
    } else {
      this.entries.delete(key)
      this.pending.delete(key)
    }
  }
  async get(
    key: string,
    load: () => Promise<void>,
    signal: AbortSignal,
  ): Promise<{ cache: 'hit' | 'miss'; coalesced?: boolean }> {
    if (signal.aborted) throw Error('Прервано')
    const cached = this.entries.get(key)
    if (cached && cached.expires > this.now()) {
      this.entries.delete(key)
      this.entries.set(key, cached)
      return { cache: 'hit' }
    }
    this.entries.delete(key)
    let p = this.pending.get(key),
      coalesced = !!p
    if (!p) {
      if (this.pending.size >= this.max) throw Error('OpenCode: слишком много проверок каталога.')
      // Independent of individual caller cancellations; load is bounded metadata-only.
      const task = Promise.resolve()
        .then(load)
        .then(() => {
          if (this.pending.get(key) === task) {
            this.entries.set(key, { expires: this.now() + this.ttl })
            while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!)
          }
        })
        .finally(() => {
          if (this.pending.get(key) === task) this.pending.delete(key)
        })
      this.pending.set(key, task)
      p = task
    }
    let abort: () => void = () => {}
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(Error('Прервано'))
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
    try {
      await Promise.race([p, cancelled])
      return { cache: 'miss', ...(coalesced ? { coalesced: true } : {}) }
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
}
export const preflightMetadata = new PreflightCache()
