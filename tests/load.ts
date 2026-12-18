// Standalone benchmark. The collector, SQLite and all 100 projects use a disposable root.
import { createStore } from '../server/store.ts'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir, cpus } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'asm-load-')))
const home = (process.env.MONITOR_HOME = join(root, 'store'))
const codex = (process.env.CODEX_HOME = join(root, 'codex'))
const sessions = join(codex, 'sessions')
const round = (v: number) => Math.round(v * 100) / 100
const interval = (v: number[]) => {
  const sorted = v.slice().sort((a, b) => a - b)
  return {
    n: v.length,
    min: round(sorted[0]),
    median: round(sorted[Math.floor(v.length / 2)]),
    max: round(sorted[sorted.length - 1]),
  }
}
let store: ReturnType<typeof createStore> | undefined
try {
  mkdirSync(home)
  mkdirSync(sessions, { recursive: true })
  const roots = Array.from({ length: 100 }, (_, i) => join(root, 'project-' + i))
  const start = Date.now() - 1_000_000
  roots.forEach((cwd, i) => {
    mkdirSync(cwd)
    const id = 'test-' + i
    const lines = Array.from({ length: 500 }, (_, j) =>
      JSON.stringify({
        timestamp: new Date(start + j * 1000 + i).toISOString(),
        type: j ? 'token_usage_record' : 'session_meta',
        payload: j
          ? {
              thread_id: id,
              response_id: 'response-' + j,
              usage: { input_tokens: 95, cached_input_tokens: 75, output_tokens: 5, total_tokens: 100 },
            }
          : { id, cwd },
      }),
    )
    writeFileSync(join(sessions, 'rollout-' + i + '.jsonl'), lines.join('\n') + '\n')
  })
  const t0 = performance.now()
  const s = (store = createStore(home, () => {}))
  for (const path of roots) s.add(path)
  const t1 = performance.now()
  const cpu = process.cpuUsage()
  await s.tick()
  const t2 = performance.now()
  const delta = process.cpuUsage(cpu)
  const cold: number[] = [],
    warm: number[] = [],
    strings: number[] = []
  let bytes = 0
  for (let i = 0; i < 5; i++) {
    const first = [...s.projects.keys()][0]
    s.update(first, { favorite: Boolean(i % 2) })
    const before = performance.now()
    const state = s.state()
    cold.push(performance.now() - before)
    assert.equal(state.count, 50000)
    assert.equal(state.projects.length, 100)
    const begin = performance.now()
    const cached = s.state()
    warm.push(performance.now() - begin)
    const serialize = performance.now()
    bytes = Buffer.byteLength(JSON.stringify(cached))
    strings.push(performance.now() - serialize)
  }
  let cursor = Number.MAX_SAFE_INTEGER,
    count = 0,
    total = 0
  for (;;) {
    const rows = s.history(cursor)
    if (!rows.length) break
    count += rows.length
    for (const e of rows) total += e.usage?.total ?? 0
    cursor = rows.at(-1)!.id
  }
  assert.equal(count, 50000)
  assert.equal(total, 4990000)
  const idleCpu = process.cpuUsage(),
    idleStart = performance.now()
  await delay(3500)
  const use = process.cpuUsage(idleCpu)
  console.log(
    JSON.stringify({
      version: process.version,
      platform: process.platform,
      cores: cpus().length,
      projects: 100,
      count,
      total,
      addMs: round(t1 - t0),
      scanMs: round(t2 - t1),
      scanCpuMs: round((delta.user + delta.system) / 1000),
      idleOneCorePct: round((use.user + use.system) / (performance.now() - idleStart) / 10),
      rssMiB: round(process.memoryUsage().rss / 1048576),
      rowsInState: s.state().events.length,
      stateBytes: bytes,
      uncachedMs: interval(cold),
      cachedMs: interval(warm),
      jsonMs: interval(strings),
    }),
  )
} finally {
  store?.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
