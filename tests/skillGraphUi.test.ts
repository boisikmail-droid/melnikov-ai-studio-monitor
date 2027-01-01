import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { StudioSkillSummary, GraphifyContextSummary, GraphifyRefresh, Project } from '../shared.ts'
import { skillKey, skillRef, skillSelection, selectSkill } from '../client/skillsUi.ts'
import {
  contextMatches,
  graphAttachmentId,
  validGraphBudget,
  graphBusyReason,
  graphRefreshing,
  graphRefreshKey,
  graphRefreshLabel,
} from '../client/graphifyUi.ts'
const item = (id: string, version: string, chars: number): StudioSkillSummary => ({
  id,
  version,
  hash: (id + version).repeat(10),
  name: id,
  description: id,
  chars,
  builtin: false,
})
const a = item('a', '1', 600),
  newer = item('a', '2', 700),
  b = item('b', '1', 900),
  c = item('c', '1', 1100),
  large = item('d', '1', 1801)
const all = [a, newer, b, c, large]
test('M63 skill selection binds exact id/version/hash and bounds body/total/count; never silently substitutes', () => {
  assert.equal(skillSelection([], all).error, '')
  assert.equal(skillSelection([skillRef(a), skillRef(b)], all).chars, 1500)
  assert.ok(skillSelection([skillRef(a), skillRef(b), skillRef(c)], all).error)
  assert.ok(skillSelection([skillRef(large)], all).error)
  assert.ok(skillSelection([skillRef(a), skillRef(newer)], all).error)
  assert.ok(skillSelection([{ ...skillRef(a), hash: 'wrong' }], all).error)
  assert.deepEqual(selectSkill([skillRef(a)], newer), [skillRef(newer)])
  assert.deepEqual(selectSkill([skillRef(a)], a), [])
  assert.notEqual(skillKey(a), skillKey(newer))
})
const graph: GraphifyContextSummary = {
  id: 'q',
  indexDigest: 'abc',
  version: '1',
  query: 'fixture',
  chars: 100,
  created: '2026-12-30T00:00:00Z',
}
test('M63 graph attachment is scoped to project and exact query/verified current index; stale cannot be sent', () => {
  const status = { enabled: true, state: 'ready', indexDigest: 'abc', context: graph }
  assert.ok(contextMatches(graph, status))
  for (const bad of [
    { ...status, state: 'stale' },
    { ...status, indexDigest: 'next' },
    { ...status, enabled: false },
    { ...status, context: { ...graph, id: 'next' } },
  ])
    assert.equal(contextMatches(graph, bad), false)
  assert.equal(graphAttachmentId({ ...graph, project: 'p' }, 'p'), 'q')
  assert.equal(graphAttachmentId({ ...graph, project: 'p' }, 'other'), undefined)
  assert.equal(graphAttachmentId({ ...graph, project: 'p', stale: true }, 'p'), undefined)
  assert.ok(validGraphBudget('500'))
  assert.ok(validGraphBudget('1500'))
  assert.equal(validGraphBudget('499'), false)
  assert.equal(validGraphBudget('1501'), false)
  assert.equal(validGraphBudget('1e3'), false)
})

test('M64 passive refresh state locks only queued/building operations and changes Git refresh key without model status', () => {
  const project = (refresh?: GraphifyRefresh) =>
    ({ id: 'local', graphify: { enabled: true, autoRefresh: true, refresh } }) as Project
  const queued: GraphifyRefresh = {
    state: 'queued',
    cause: 'task',
    task: 'MS-1',
    queuedAt: '2026-12-30T00:00:00Z',
  }
  const building: GraphifyRefresh = { ...queued, state: 'building', startedAt: '2026-12-30T00:00:01Z' }
  const done: GraphifyRefresh = {
    ...building,
    state: 'ready',
    outcome: 'unchanged',
    finishedAt: '2026-12-30T00:00:02Z',
  }
  const failure: GraphifyRefresh = { ...done, state: 'error', outcome: 'error', error: 'fixture failure' }
  const cancelled: GraphifyRefresh = { ...queued, state: 'idle', outcome: 'cancelled' }
  assert.ok(graphRefreshing(queued) && graphRefreshing(building))
  assert.ok(graphBusyReason(project(queued)))
  assert.ok(graphBusyReason(project(building)))
  assert.equal(graphBusyReason(project(done)), '')
  assert.equal(graphBusyReason(project(failure)), '')
  assert.equal(graphBusyReason(project(cancelled)), '')
  assert.equal(graphBusyReason(undefined), '')
  assert.notEqual(graphRefreshKey(project(queued)), graphRefreshKey(project(building)))
  assert.notEqual(graphRefreshKey(project(building)), graphRefreshKey(project(done)))
  assert.match(graphRefreshLabel(done), /перестроение пропущено/)
  assert.match(graphRefreshLabel(failure), /Не удалось/)
  assert.match(graphRefreshLabel(cancelled), /отменено/)
})
