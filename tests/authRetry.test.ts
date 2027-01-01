import test from 'node:test'
import assert from 'node:assert/strict'
import { retryableAuthStage, type Job } from '../shared.ts'
import { parseStudioCommand } from '../server/studioCommands.ts'
import { existingJobCommand } from '../server/studioJobs.ts'

function blocked(): Job {
  return {
    id: 'MS-auth-fixture',
    project: 'fixture',
    title: 'fixture',
    description: 'fixture',
    created: '2026-01-01T00:00:00.000Z',
    updated: '2026-01-01T00:00:00.000Z',
    provider: 'opencode',
    status: 'Заблокировано',
    index: 1,
    budget: 1000,
    steps: [
      {
        id: 'lead',
        name: 'lead',
        instruction: 'plan',
        write: false,
        status: 'Завершён',
        attempt: 1,
        tokens: 100,
      },
      {
        id: 'writer',
        name: 'writer',
        instruction: 'write',
        provider: 'opencode',
        preferredModel: 'openai/gpt-6.2-sol',
        model: 'openai/gpt-6.2-sol',
        write: true,
        assignment: 'Write the file',
        status: 'Заблокировано',
        attempt: 2,
        economy: { usageEvents: 0, missingUsageEvents: 0 },
        authFailure: { provider: 'openai', reason: 'timeout', message: 'bounded native failure' },
        checkpoint: { status: 'Заблокировано', summary: 'auth', files: [], checks: [] },
        after: [],
      },
    ],
    plan: { approved: true, pool: [], revision: 'fixed' },
  } as Job
}
test('M68: only exact, explicit, no-progress auth attempt is retryable', () => {
  const j = blocked()
  assert.equal(retryableAuthStage(j), true)
  const invalid = [
    { files: ['app.js'] },
    { economy: { usageEvents: 1, missingUsageEvents: 0 } },
    { economy: { usageEvents: 0, missingUsageEvents: 1 } },
    { economy: { usageEvents: 0, missingUsageEvents: 0, firstVisibleMs: 0 } },
    {
      economy: {
        usageEvents: 0,
        missingUsageEvents: 0,
        turns: [{ stepId: 'x', elapsedMs: 1, outcome: 'tool', tools: 1 }],
      },
    },
    { economy: undefined },
    { checkpoint: { status: 'Заблокировано', summary: 'partial', files: ['app.js'], checks: [] } },
    { model: 'kimi-code-plan-global/kimi-for-coding' },
    { authFailure: undefined },
  ]
  for (const patch of invalid) {
    const other = blocked()
    Object.assign(other.steps[1], patch)
    assert.equal(retryableAuthStage(other), false, JSON.stringify(patch))
  }
  assert.throws(() => parseStudioCommand({ action: 'retryAuth', id: j.id, confirm: true }))
  for (const extra of [{ model: 'other' }, { budget: 2000 }, { note: 'different task' }])
    assert.throws(
      () =>
        parseStudioCommand({
          action: 'retryAuth',
          id: j.id,
          stepIndex: 1,
          attempt: 2,
          confirm: true,
          ...extra,
        }),
      /не меняет/,
    )
})
test('M68: retryAuth starts same job/stage without mutating approved plan and rejects stale/unconfirmed/budget', () => {
  const j = blocked()
  const original = JSON.stringify(j)
  const started: Job[] = []
  const ctx = {
    jobs: new Map([[j.id, j]]),
    active: new Map(),
    project: () => ({ path: 'fixture' }),
    checkGroup: (jobs: Job[]) => assert.deepEqual(jobs, [j]),
    start: (job: Job) => started.push(job),
    spent: () => 100,
    openCodeOnly: false,
  } as unknown as Parameters<typeof existingJobCommand>[1]
  const command = { action: 'retryAuth' as const, id: j.id, stepIndex: 1, attempt: 2, confirm: true }
  for (const patch of [{ confirm: false }, { attempt: 1 }, { stepIndex: 0 }])
    assert.throws(() => existingJobCommand({ ...command, ...patch }, ctx))
  assert.throws(() => existingJobCommand(command, { ...ctx, spent: () => 1000 }), /бюджет/)
  assert.equal(started.length, 0)
  assert.deepEqual(existingJobCommand(command, ctx), { ok: true })
  assert.deepEqual(started, [j])
  assert.equal(JSON.stringify(j), original)
})
