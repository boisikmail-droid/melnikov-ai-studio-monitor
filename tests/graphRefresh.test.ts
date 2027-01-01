import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createGraphRefreshQueue } from '../server/graphRefresh.ts'
import {
  initProjectGraph,
  graphSettings,
  setGraphEnabled,
  setGraphAutoRefresh,
} from '../server/projectGraph.ts'
import type { createGraphify } from '../server/graphify.ts'
import type { GraphifyIndexStatus } from '../shared.ts'
async function until(fn: () => boolean) {
  for (let i = 0; i < 1000; i++) {
    if (fn()) return
    await delay(5)
  }
  assert.fail('Queue condition timeout')
}

test('M64 queue coalesces, reserves only pinned roots, serializes build, allows opt-out and continues after reporting failure', async () => {
  const db = new DatabaseSync(':memory:')
  const ids = ['a', 'b', 'c', 'd', 'moved']
  db.exec('CREATE TABLE projects(id TEXT PRIMARY KEY)')
  initProjectGraph(db)
  for (const id of ids) {
    db.prepare('INSERT INTO projects VALUES(?)').run(id)
    setGraphEnabled(db, id, true)
  }
  const roots = new Map(ids.map((id) => [id, join(tmpdir(), 'studio-m64-queue-' + id)]))
  const lock = new Map<string, string>()
  const calls: string[] = []
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  let active = 0,
    peak = 0,
    closed = false
  const index = (id: string): GraphifyIndexStatus => ({
    available: true,
    state: 'ready',
    version: '0.9.138',
    indexDigest: id.repeat(64).slice(0, 64),
    builtAt: '2026-01-01T00:00:00Z',
    files: 1,
    nodes: 1,
    edges: 0,
  })
  const graphify = {
    async refreshIfChanged(id: string) {
      calls.push(id)
      active++
      peak = Math.max(peak, active)
      try {
        if (id === 'a') await gate
        return { outcome: 'built' as const, index: index(id) }
      } finally {
        active--
      }
    },
    async build(id: string) {
      calls.push('manual-' + id)
      return index(id)
    },
  } as unknown as ReturnType<typeof createGraphify>
  const queue = createGraphRefreshQueue({
    db,
    graphify,
    root: (id) => roots.get(id)!,
    busy: () => false,
    locks: lock,
    isClosed: () => closed,
    changed: () => {},
    notify: () => {},
    event(id, value) {
      // Emitting/building status and subsequent error event fail for B. No
      // unhandled rejection, no lock leak; D is still processed.
      if (id === 'b' && value.state !== 'queued') throw Error('Synthetic event persistence failure')
    },
  })
  try {
    for (const id of ids) queue.enqueue(id, roots.get(id)!, 'task', 'MS-' + id)
    queue.enqueue('a', roots.get('a')!, 'task', 'duplicate')
    assert.equal(queue.queued(), 5)
    assert.equal(queue.reserved(join(roots.get('a')!, 'src')), true)
    assert.equal(queue.reserved(join(tmpdir(), 'unrelated')), false)
    await until(() => graphSettings(db, 'a').refresh?.state === 'building')
    assert.equal(lock.size, 1)
    await assert.rejects(queue.manual('d', roots.get('d')!), /занят/)
    setGraphAutoRefresh(db, 'c', false)
    queue.cancel('c')
    assert.equal(graphSettings(db, 'c').refresh?.outcome, 'cancelled')
    roots.set('moved', join(tmpdir(), 'studio-m64-changed-root'))
    release()
    await until(() => queue.queued() === 0 && lock.size === 0 && !queue.building())
    assert.deepEqual(calls, ['a', 'd'])
    assert.equal(peak, 1)
    assert.equal(graphSettings(db, 'a').refresh?.state, 'ready')
    assert.equal(graphSettings(db, 'a').refresh?.task, 'MS-a')
    assert.equal(graphSettings(db, 'b').refresh?.state, 'error')
    assert.equal(graphSettings(db, 'd').refresh?.state, 'ready')
    assert.match(graphSettings(db, 'moved').refresh?.error || '', /Папка проекта изменилась/)
    assert.equal(queue.reserved(roots.get('d')!), false)
    assert.equal((await queue.manual('d', roots.get('d')!)).state, 'ready')
    assert.equal(graphSettings(db, 'd').refresh?.cause, 'manual')
    assert.deepEqual(calls, ['a', 'd', 'manual-d'])
  } finally {
    release()
    closed = true
    await until(() => !queue.building())
    db.close()
  }
})
