// One local model at a time for this Studio process; no forced cancellation of another job.
export class LocalSlot {
  private busy = false
  private queue: { signal: AbortSignal; grant: () => void; abort: () => void }[] = []
  acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(Error('Прервано'))
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener('abort', abort)
        if (signal.aborted) {
          reject(Error('Прервано'))
          this.advance()
          return
        }
        this.busy = true
        let released = false
        resolve(() => {
          if (released) return
          released = true
          this.advance()
        })
      }
      const abort = () => {
        const i = this.queue.findIndex((x) => x.grant === grant)
        if (i >= 0) this.queue.splice(i, 1)
        signal.removeEventListener('abort', abort)
        reject(Error('Прервано'))
      }
      if (!this.busy && this.queue.length === 0) grant()
      else {
        this.queue.push({ signal, grant, abort })
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
      }
    })
  }
  private advance() {
    this.busy = false
    const next = this.queue.shift()
    if (next) next.grant()
  }
}
