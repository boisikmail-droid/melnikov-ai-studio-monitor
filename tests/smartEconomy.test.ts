import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PreflightCache } from '../server/preflightCache.ts'
import { LocalSlot } from '../server/localSlot.ts'
import { buildPrompt } from '../server/economy.ts'
import type { Job, Stage } from '../shared.ts'

test('M59 metadata cache: exact key, bounded TTL/LRU, shared load and invalidation never resurrect stale metadata', async () => {
  let now = 0,
    calls = 0
  const cache = new PreflightCache(100, 2, () => now),
    signal = new AbortController().signal
  let finish!: () => void
  const loader = () => {
    calls++
    return new Promise<void>((r) => (finish = r))
  }
  const cancel = new AbortController()
  const a = cache.get('one', loader, cancel.signal),
    b = cache.get('one', loader, signal)
  await Promise.resolve()
  assert.equal(calls, 1)
  cancel.abort()
  await assert.rejects(a, /Прервано/)
  finish()
  assert.deepEqual(await b, { cache: 'miss', coalesced: true })
  assert.deepEqual(
    await cache.get(
      'one',
      async () => {
        assert.fail('hit loaded')
      },
      signal,
    ),
    { cache: 'hit' },
  )
  now = 101
  await cache.get(
    'one',
    async () => {
      calls++
    },
    signal,
  )
  assert.equal(calls, 2)
  await cache.get('two', async () => {}, signal)
  await cache.get('three', async () => {}, signal)
  assert.equal(
    (
      await cache.get(
        'one',
        async () => {
          calls++
        },
        signal,
      )
    ).cache,
    'miss',
  )
  const stale = cache.get('four', loader, signal)
  await Promise.resolve()
  cache.invalidate('four')
  finish()
  await stale
  assert.equal((await cache.get('four', async () => {}, signal)).cache, 'miss')
  await assert.rejects(
    cache.get(
      'error',
      async () => {
        throw Error('catalog unavailable')
      },
      signal,
    ),
    /unavailable/,
  )
  assert.equal((await cache.get('error', async () => {}, signal)).cache, 'miss')
})

test('M59 local FIFO: cancel only waiting job, no concurrent grants, release idempotent', async () => {
  const slot = new LocalSlot(),
    a = new AbortController(),
    b = new AbortController(),
    c = new AbortController()
  const release = await slot.acquire(a.signal)
  let granted = false
  const cancelled = slot.acquire(b.signal)
  const next = slot.acquire(c.signal).then((r) => {
    granted = true
    return r
  })
  await Promise.resolve()
  assert.equal(granted, false)
  b.abort()
  await assert.rejects(cancelled, /Прервано/)
  assert.equal(granted, false)
  release()
  release()
  const nextRelease = await next
  assert.equal(granted, true)
  nextRelease()
})

test('M59 ECO stable prefix: changing job, time and correction does not change policy prefix; planner JSON and full code intact', () => {
  const role: Stage = {
    id: 'agent:owner',
    name: 'Worker',
    roleId: 'dev',
    instruction: 'Do the assigned work.',
    write: true,
    provider: 'opencode',
    preferredModel: 'openai/alternate',
    attempt: 1,
    status: 'В работе',
  }
  const draft: Job = {
    id: 'a',
    project: 'p',
    title: 'first',
    description: 'first task',
    created: 'today',
    updated: 'today',
    steps: [role],
    index: 0,
    status: 'В работе',
    mode: 'ECO',
    provider: 'opencode',
  }
  const context = { text: '', files: 0, hits: 0, tools: [] }
  const a = buildPrompt(draft, 0, context).prompt,
    b = buildPrompt(
      {
        ...draft,
        id: 'b',
        title: 'second',
        description: 'different task',
        updated: 'tomorrow',
        note: 'targeted correction',
        steps: [{ ...role, attempt: 2, reworkContext: 'Файлы: app.js · Проверки: проверено' }],
      },
      0,
      context,
    ).prompt
  const delim = '--- Текущее поручение и данные этапа ---'
  assert.equal(a.split(delim)[0], b.split(delim)[0])
  assert.match(a, /80–150 токенов/)
  assert.match(a, /не ограничение кода/)
  assert.match(b, /Контрольная точка прошлого выполнения этого же этапа/)
  assert.match(b, /не повторяй уже выполненные записи/)
  assert.match(b, /targeted correction/)
  assert.doesNotMatch(buildPrompt({ ...draft, mode: 'MAX' }, 0, context).prompt, /80–150 токенов/)
  const planner = buildPrompt(
    { ...draft, plan: { pool: [role] }, steps: [{ ...role, roleId: 'lead', write: false }] },
    0,
    context,
  ).prompt
  assert.match(planner, /только JSON/)
  assert.doesNotMatch(planner, /80–150 токенов/)
})
