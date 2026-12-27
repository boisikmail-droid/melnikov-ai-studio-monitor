import { test } from 'node:test'
import assert from 'node:assert/strict'
import { syncHistory } from '../client/historySync.ts'
import type { Row, State } from '../shared.ts'

function row(id: number, project = 'p', time = id) {
  return { id, project, time: new Date(time).toISOString() } as Row
}
function snapshot(
  events: Row[],
  count = events.length,
  cutoff = 0,
  high = events[0]?.id ?? 0,
  generation = 'session',
  projectIds = ['p'],
) {
  return {
    events,
    count,
    history: { generation, cutoff, high },
    projects: projectIds.map((id) => ({ id }) as State['projects'][number]),
  }
}
const unexpected = async () => {
  throw Error('Запрещена лишняя загрузка истории')
}
test('История: срок хранения и удаление проекта не требуют полной загрузки', async () => {
  const previous = snapshot([row(4), row(3, 'removed'), row(2), row(1)], 4, 0, 4, 'session', ['p', 'removed'])
  const next = snapshot([row(5)], 2, 4, 5)
  assert.deepEqual(
    (await syncHistory(previous, next, 4, unexpected)).map((r) => r.id),
    [5, 4],
  )
})
test('История: большой прирост загружает только недостающий диапазон', async () => {
  const previous = snapshot(Array.from({ length: 50000 }, (_, i) => row(50000 - i)))
  const delta = Array.from({ length: 2000 }, (_, i) => row(52500 - i))
  let calls = 0
  const result = await syncHistory(
    previous,
    snapshot(delta, 52500, 0, 52500),
    50000,
    async (before, after) => {
      calls++
      assert.equal(before, 50501)
      assert.equal(after, 50000)
      return Array.from({ length: 500 }, (_, i) => row(50500 - i))
    },
  )
  assert.equal(calls, 1)
  assert.equal(result.length, 52500)
  assert.equal(new Set(result.map((r) => r.id)).size, 52500)
})
test('История: очистка и перезапуск не смешивают поколения', async () => {
  const previous = snapshot([row(100), row(99)])
  const next = snapshot([], 1, 0, 1, 'restart')
  assert.deepEqual(
    (
      await syncHistory(previous, next, 100, async (before, after) => {
        assert.equal(before, 2)
        assert.equal(after, 0)
        return [row(1)]
      })
    ).map((r) => r.id),
    [1],
  )
})
test('История: неизменившийся снимок сохраняет массив', async () => {
  const previous = snapshot([row(1)])
  assert.equal(await syncHistory(previous, snapshot([], 1, 0, 1), 1, unexpected), previous.events)
})
