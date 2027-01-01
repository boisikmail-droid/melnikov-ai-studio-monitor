import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Row } from '../shared.ts'
import {
  addUsage,
  usageTotals,
  usageTotalLabel,
  msLabel,
  median,
  timingTotals,
  usageText,
  hitShare,
} from '../client/economyMetrics.ts'

test('Economy preserves native buckets, zero vs unknown and lower bound', () => {
  const d = usageTotals()
  assert.equal(usageTotalLabel(d, 'total'), '—')
  addUsage(d, { input: 120, output: 10, total: 130, freshInput: 100, cached: 20, write: 0, reasoning: 3 })
  assert.equal(usageTotalLabel(d, 'write'), '0')
  assert.equal(usageTotalLabel(d, 'freshInput'), '100')
  addUsage(d, { input: 12, total: 12, output: 0 })
  assert.equal(usageTotalLabel(d, 'freshInput'), '≥ 100')
  assert.equal(usageTotalLabel(d, 'write'), '≥ 0')
  assert.equal(usageTotalLabel(d, 'total'), '142')
  addUsage(d, {})
  assert.equal(usageTotalLabel(d, 'total'), '≥ 142')
  assert.equal(usageText({ input: 10, output: 0 }), 'Вход 10 · Выход 0')
  assert.equal(msLabel(undefined), '—')
  assert.equal(msLabel(0), '0 мс')
  assert.equal(hitShare(240, 40), '16,7%')
  assert.equal(hitShare(0, 0), '—')
  assert.equal(hitShare(100, 0), '0%')
  assert.equal(hitShare(10, undefined), '—')
  assert.equal(median([0, 5, 100, NaN]), 5)
})
test('Economy only aggregates actual timing events in period; explicit misses differ from unknown', () => {
  const now = Date.now()
  let id = 0
  const row = (timing: NonNullable<Row['timing']>, time = now): Row => ({
    id: ++id,
    key: String(id),
    time: new Date(time).toISOString(),
    session: 'ses',
    project: 'p',
    task: 't',
    title: 'timing',
    type: 'timing',
    timing,
  })
  const a = timingTotals(
    [
      row({ phase: 'prepare', ms: 30, preflightMs: 20, cache: 'miss' }),
      row({ phase: 'prepare', ms: 4, preflightMs: 1, cache: 'hit' }),
      row({ phase: 'prepare', ms: 4, preflightMs: 1, cache: 'miss', coalesced: true }),
      row({ phase: 'queue', ms: 0 }),
      row({ phase: 'first-event', ms: 5 }),
      row({ phase: 'first-visible', ms: 100 }),
      row({ phase: 'turn', ms: 20, tools: 1, usageKnown: true }),
      row({ phase: 'turn', ms: 40, tools: 0, usageKnown: false }),
      row({ phase: 'turn', ms: 80 }),
      row({ phase: 'check', ms: 8, outcome: 'checked', cache: 'miss' }),
      row({ phase: 'check', ms: 2, outcome: 'checked', cache: 'hit' }),
      row({ phase: 'check', ms: 1, outcome: 'failed', cache: 'miss' }),
      row({ phase: 'check', ms: 1, outcome: 'skipped' }),
      row({ phase: 'complete', ms: 200 }),
      row({ phase: 'complete', ms: 9999 }, now - 100000),
    ],
    now - 100,
  )
  assert.deepEqual(a.preflight, { hits: 1, misses: 2, coalesced: 1, times: [20, 1, 1] })
  assert.deepEqual(a.queue, [0])
  assert.deepEqual(a.checks, { hits: 1, misses: 1, skipped: 1, failed: 1, times: [8, 2, 1, 1] })
  assert.equal(a.turns, 3)
  assert.equal(a.missingUsageTurns, 1)
  assert.equal(a.knownUsageTurns, 1)
  assert.deepEqual(a.complete, [200])
})
