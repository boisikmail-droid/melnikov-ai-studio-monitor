import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createCollector, normalizeCodexLimits } from '../server/codex.ts'
import type { Event } from '../shared.ts'

const line = (type: string, payload: object) =>
  JSON.stringify({ timestamp: '2026-01-02T03:04:05.123Z', type, payload }) + '\n'
const msg = (type: string, data = {}) => line('event_msg', { type, ...data })
test('Codex limits: normalize current and compatible rate limit shapes', () => {
  assert.deepEqual(
    normalizeCodexLimits({
      rate_limits: {
        primary: { used_percent: 8, window_minutes: 300, resets_at: 1 },
        secondary: { used_percent: 2, window_minutes: 10080, resets_at: 2 },
      },
    }),
    {
      plan_type: undefined,
      primary: { used_percent: 8, window_minutes: 300, resets_at: 1 },
      secondary: { used_percent: 2, window_minutes: 10080, resets_at: 2 },
      credits: undefined,
    },
  )
  assert.equal(
    normalizeCodexLimits({
      info: { rateLimits: { primary: { usedPercent: 4, windowMinutes: 300, resetsAt: 3 } } },
    })?.primary?.used_percent,
    4,
  )
})
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'monitor-codex-'))
  const dir = join(home, 'sessions', '2026', '01', '02')
  const file = join(dir, 'rollout-child.jsonl')
  const project = { id: 'one', path: join(home, 'example') }
  const db = new DatabaseSync(':memory:')
  const events = new Map<string, Event>()
  let deliveries = 0
  const connect = () =>
    createCollector(
      db,
      (p, event) => {
        assert.equal(p, project.id)
        deliveries++
        events.set(event.key, event)
      },
      (s) => s.replaceAll('SENSITIVE', '***'),
      home,
    )
  let collector = connect()
  t.after(() => {
    collector.close()
    db.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  return {
    dir,
    file,
    project,
    db,
    header: (fields = {}) => line('session_meta', { id: 'child', cwd: project.path, ...fields }),
    scan: () => collector.scan([project]),
    restart() {
      collector.close()
      collector = connect()
    },
    get events() {
      return [...events.values()]
    },
    get deliveries() {
      return deliveries
    },
  }
}

test('Desktop: isolate projects, skip inherited history and approval reviews, retain only public output', async (t) => {
  const f = fixture(t)
  mkdirSync(f.dir, { recursive: true })
  const record = line('token_usage_record', {
    thread_id: 'child',
    response_id: 'r1',
    usage: {
      input_tokens: 90,
      cached_input_tokens: 50,
      output_tokens: 10,
      reasoning_output_tokens: 1,
      total_tokens: 100,
    },
  })
  writeFileSync(
    f.file,
    f.header({ parent_thread_id: 'root', subagent_history_start_ordinal: 4, agent_role: 'tester' }) +
      f.header({ id: 'root' }) +
      msg('turn_aborted') +
      msg('user_message', { message: 'INHERITED' }) +
      msg('task_started', { model_context_window: 500 }) +
      line('turn_context', { model: 'model-a', effort: 'medium' }) +
      line('response_item', {
        type: 'agent_message',
        content: [{ text: 'Message Type: NEW_TASK\nPayload:\nM-03 SENSITIVE' }],
      }) +
      line('response_item', { type: 'reasoning', text: 'HIDDEN' }) +
      line('token_usage_record', { thread_id: 'root', response_id: 'wrong', usage: { total_tokens: 500 } }) +
      record +
      record +
      msg('token_count', {
        info: { total_token_usage: { total_tokens: 125 } },
        rate_limits: { primary: { used_percent: 5 }, secret: 'FORBIDDEN' },
      }) +
      msg('item_completed', {
        item: { type: 'AgentMessage', phase: 'final_answer', content: [{ text: 'Готово' }] },
      }) +
      msg('task_complete'),
  )
  writeFileSync(
    join(f.dir, 'rollout-review.jsonl'),
    f.header({ id: 'review', thread_source: 'guardian_review' }) + msg('task_started'),
  )
  writeFileSync(
    join(f.dir, 'rollout-excluded.jsonl'),
    f.header({ id: 'other', cwd: f.project.path + '-other' }) + msg('task_started'),
  )
  assert.equal(await f.scan(), '')
  assert.deepEqual(
    f.events.map((e) => e.type),
    ['session', 'start', 'assignment', 'usage', 'limits', 'reply', 'finish'],
  )
  const u = f.events.find((e) => e.type === 'usage')!
  assert.deepEqual(
    [u.session, u.parent, u.role, u.model, u.effort, u.task],
    ['child', 'root', 'tester', 'model-a', 'medium', 'M-03'],
  )
  assert.deepEqual(u.usage, {
    input: 90,
    cached: 50,
    output: 10,
    reasoning: 1,
    total: 100,
    write: undefined,
    context: 90,
    window: 500,
  })
  assert.equal(f.events[2].text, 'M-03 ***')
  assert.doesNotMatch(
    JSON.stringify([f.events, f.db.prepare('select * from codex_cursor').all()]),
    /SENSITIVE|HIDDEN|FORBIDDEN|INHERITED/,
  )
  const before = f.deliveries
  f.restart()
  assert.equal(await f.scan(), '')
  assert.equal(f.deliveries, before)
})

test('source recovery, long lines, partial UTF-8, live append and restart', async (t) => {
  const f = fixture(t)
  assert.match(await f.scan(), /недоступен/)
  mkdirSync(f.dir, { recursive: true })
  const tail = Buffer.from(msg('user_message', { message: 'вопрос' }))
  const cut = tail.indexOf('вопрос') + 1
  writeFileSync(f.file, f.header() + line('world_state', { text: 'x'.repeat(650_000) }) + 'invalid\n')
  appendFileSync(f.file, tail.subarray(0, cut))
  assert.equal(await f.scan(), '')
  assert.equal(f.deliveries, 1)
  appendFileSync(f.file, tail.subarray(cut))
  for (let i = 0; i < 20 && f.deliveries < 2; i++) {
    await delay(25)
    assert.equal(await f.scan(), '')
  }
  assert.equal(f.events.at(-1)?.text, 'вопрос')
  f.restart()
  appendFileSync(f.file, msg('turn_aborted'))
  assert.equal(await f.scan(), '')
  assert.equal(f.deliveries, 3)
  assert.equal(f.events.at(-1)?.type, 'stop')
})

test('legacy counters: ignore repeats and regressions, never add subsets to total', async (t) => {
  const f = fixture(t)
  mkdirSync(f.dir, { recursive: true })
  const counter = (n: number) =>
    msg('token_count', {
      info: {
        total_token_usage: {
          total_tokens: n,
          input_tokens: n - 5,
          cached_input_tokens: n - 6,
          output_tokens: 5,
        },
      },
    })
  writeFileSync(f.file, f.header() + counter(100) + counter(100) + counter(40) + counter(125))
  assert.equal(await f.scan(), '')
  const usages = f.events.filter((e) => e.type === 'usage')
  assert.deepEqual(
    usages.map((e) => e.usage?.total),
    [100, 25],
  )
  assert.equal(usages[1].usage?.reasoning, undefined)
})
