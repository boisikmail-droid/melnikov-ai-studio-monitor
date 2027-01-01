import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Job, Row, Stage } from '../shared.ts'
import {
  currentStageActivity,
  workerAssignments,
  observedStageIndex,
  stageAttempts,
  newestFirst,
  observedDuration,
  observedJobDuration,
} from '../client/jobObservation.ts'
const base = Date.parse('2026-12-30T12:00:00Z')
const at = (s: number) => new Date(base + s * 1000).toISOString()
const stage = (patch: Partial<Stage> = {}): Stage => ({
  id: 'agent:a',
  person: 'Иван',
  name: 'Разработчик',
  provider: 'opencode',
  preferredModel: 'openai/test',
  instruction: 'Снимок',
  write: true,
  status: 'В работе',
  attempt: 2,
  started: at(20),
  session: 'current',
  ...patch,
})
const job = (patch: Partial<Job> = {}): Job => ({
  id: 'MS-1',
  project: 'p',
  title: 'Задача A',
  description: 'fixture',
  created: at(0),
  updated: at(100),
  status: 'В работе',
  index: 0,
  steps: [stage()],
  ...patch,
})
const event = (id: number, time: number, patch: Partial<Row> = {}): Row => ({
  id,
  key: 'e' + id,
  time: at(time),
  project: 'p',
  task: 'MS-1',
  source: 'Студия · OpenCode',
  session: 'current',
  workerId: 'agent:a',
  attempt: 2,
  type: 'tool',
  title: 'Действие ' + id,
  ...patch,
})
test('M67 active assignment uses only exact current worker/task/stage/attempt and observed action, not telemetry or stale events', () => {
  const j = job(),
    es = [
      event(1, 21),
      event(2, 22, { type: 'usage' }),
      event(3, 24, { task: 'MS-other' }),
      event(4, 25, { project: 'other' }),
      event(5, 26, { attempt: 1 }),
      event(6, 19),
      event(7, 28, { workerId: 'agent:b', session: 'different' }),
      event(8, 27, { type: 'timing' }),
    ]
  assert.equal(currentStageActivity(j, 0, es)?.title, 'Действие 1')
  const newer = {
    ...j,
    steps: [
      stage({
        activity: { type: 'file', time: at(29), attempt: 2, title: 'Записан app.js', file: 'app.js' },
      }),
    ],
  }
  assert.equal(currentStageActivity(newer, 0, es)?.title, 'Записан app.js')
  const stale = {
    ...j,
    steps: [stage({ activity: { type: 'tool', time: at(29), attempt: 1, title: 'ПРЕЖНЯЯ ПОПЫТКА' } })],
  }
  assert.equal(currentStageActivity(stale, 0, es)?.title, 'Действие 1')
  const review = { ...j, status: 'На проверке', steps: [stage({ status: 'Завершён', ended: at(30) })] }
  assert.equal(currentStageActivity(review, 0, es), undefined)
  assert.equal(workerAssignments([j, review], es).get('agent:a')?.length, 1)
  assert.equal(workerAssignments([review], es).size, 0)
  assert.equal(currentStageActivity(j, 0, []), undefined)
})
test('M67 stage index is explicit or safe unique fallback; same-worker multiple historical stages remain unknown', () => {
  const j = job({ steps: [stage(), stage({ session: 'second', attempt: 2 })] })
  assert.equal(observedStageIndex(j, event(1, 21, { stageIndex: 1, session: 'second' })), 1)
  assert.equal(observedStageIndex(j, event(1, 21, { stageIndex: 1, workerId: 'other' })), undefined)
  assert.equal(observedStageIndex(j, event(1, 21, { session: 'current' })), 0)
  assert.equal(observedStageIndex(j, event(1, 21, { session: 'old', attempt: 1 })), undefined)
  assert.equal(observedStageIndex(job(), event(1, 21, { session: 'old', attempt: 1 })), 0)
  const order = [event(1, 23), event(2, 21), event(3, 23)].sort(newestFirst)
  assert.deepEqual(
    order.map((e) => e.id),
    [3, 1, 2],
  )
})
test('M67 attempt ledger pairs exact observed timestamps and never invents missing terminal time from card update', () => {
  const j = job({
    status: 'На проверке',
    steps: [
      stage({ status: 'Завершён', ended: at(35) }),
      stage({
        id: 'agent:b',
        status: 'В очереди',
        attempt: 0,
        session: undefined,
        started: undefined,
        ended: undefined,
      }),
    ],
  })
  const es = [
    event(1, 3, { type: 'start', attempt: 1, session: 'old', stageIndex: 0 }),
    event(2, 9, { type: 'blocked', attempt: 1, session: 'old', stageIndex: 0 }),
    event(3, 22, { type: 'start', stageIndex: 0 }),
    event(4, 35, { type: 'finish', stageIndex: 0 }),
    event(5, 80, { type: 'finish', task: 'MS-other', stageIndex: 0 }),
  ]
  const rows = stageAttempts(j, es, base + 100000)
  assert.equal(rows.length, 3)
  assert.deepEqual(
    rows.map((r) => [r.stage, r.attempt, r.status, r.ms]),
    [
      [0, 1, 'Заблокировано', 6000],
      [0, 2, 'Завершён', 15000],
      [1, undefined, 'В очереди', undefined],
    ],
  )
  assert.equal(rows[1].source, 'card')
  assert.equal(observedJobDuration(j, es), 32000)
  const missing = job({
    status: 'Заблокировано',
    steps: [stage({ status: 'Заблокировано', ended: undefined })],
  })
  assert.equal(stageAttempts(missing, [])[0].ms, undefined)
  assert.equal(observedJobDuration(missing, []), undefined)
  assert.equal(observedDuration(undefined), 'Нет данных о длительности')
  assert.equal(observedDuration(1000), '1 с')
  assert.equal(stageAttempts(job(), [], base + 25000)[0].ms, 5000)
  assert.match(observedDuration(5000, true), /идёт/)
  const ambiguous = job({ steps: [stage(), stage({ session: 'second' })] })
  const unknown = stageAttempts(ambiguous, [event(1, 3, { type: 'start', attempt: 1, session: 'old' })])
  assert.equal(unknown.find((r) => r.key === 'event:1')?.stage, undefined)
  assert.equal(unknown.find((r) => r.key === 'event:1')?.ms, undefined)
})
