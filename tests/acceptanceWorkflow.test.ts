import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import type { Job, StudioRole, AcceptanceTestResult, AcceptanceRun, Stage } from '../shared.ts'
import {
  makeAcceptance,
  authorStage,
  acceptanceDevelopers,
  assertFrozenTests,
  testDigest,
  acceptanceRetryBlock,
  acceptanceProgressBlock,
  validAcceptanceResult,
  resetAcceptanceDevelopers,
  acceptanceContext,
} from '../server/acceptanceWorkflow.ts'
import { managedTestPath, isAcceptanceTestPath } from '../server/acceptanceScope.ts'
import { acceptanceTestPath } from '../server/testRunnerScope.ts'
import { parseStudioCommand } from '../server/studioCommands.ts'
import { openCodeConfiguration } from '../server/opencodePolicy.ts'
const tester: StudioRole = {
  id: 'agent:test',
  roleId: 'qa',
  name: 'QA',
  instruction: 'QA only read',
  write: false,
  provider: 'opencode',
  preferredModel: 'kimi-code-plan-global/k3.1-pro',
}
const dev: StudioRole = {
  id: 'agent:dev',
  roleId: 'dev',
  name: 'Dev',
  instruction: 'product',
  write: true,
  provider: 'opencode',
  preferredModel: 'kimi-code-plan-global/k3.1-pro',
}
const acceptance = () => makeAcceptance({ profile: 'html-js-v1', testerId: tester.id }, tester)
function task(): Job {
  return {
    id: 'MS-12345678',
    project: 'p',
    title: 'task',
    description: 'product',
    created: '',
    updated: '',
    status: 'В работе',
    index: 0,
    steps: [
      authorStage(acceptance()),
      ...acceptanceDevelopers([{ ...dev, status: 'В очереди', attempt: 0 }], false),
    ],
    acceptance: acceptance(),
  }
}
const fail = (fingerprint = 'a'.repeat(64)): AcceptanceTestResult => ({
  status: 'failed',
  checks: [{ id: 'start', status: 'failed', message: 'wrong' }],
  summary: 'failure',
  durationMs: 1,
  fingerprint,
})
test('M71 explicit profile contract, independent QA temporary exact target; only developer stages, shifted planned dependencies', () => {
  const request = {
    action: 'create',
    project: 'p',
    title: 'x',
    description: 'y',
    roles: [dev.id],
    acceptance: { profile: 'html-js-v1', testerId: tester.id },
  }
  assert.deepEqual((parseStudioCommand(request) as any).acceptance, request.acceptance)
  assert.throws(() =>
    parseStudioCommand({ ...request, acceptance: { ...request.acceptance, maxAttempts: 99 } }),
  )
  assert.throws(() => makeAcceptance(request.acceptance as any, { ...tester, write: true }))
  const a = acceptance(),
    s = authorStage(a)
  assert.equal(tester.write, false)
  assert.equal(s.write, true)
  assert.equal(s.targetFile, managedTestPath)
  assert.equal(managedTestPath, acceptanceTestPath)
  assert.throws(() => acceptanceDevelopers([{ ...tester, status: 'В очереди', attempt: 0 }], false))
  const steps = acceptanceDevelopers(
    [
      { ...dev, status: 'В очереди', attempt: 0, after: [] },
      { ...dev, status: 'В очереди', attempt: 0, after: [1] },
    ],
    true,
  )
  assert.deepEqual(
    steps.map((s) => s.after),
    [[1], [1, 2]],
  )
  const j = task()
  assert.match(acceptanceContext(j, 0), /JSON/)
  assert.match(acceptanceContext(j, 1), /Не изменяй/)
})
test('M71 native author exact target and developer deny policy, read permitted, no ordinary task policy change', () => {
  const model = 'kimi-code-plan-global/k3.1-pro',
    author = openCodeConfiguration(model, true, managedTestPath, true),
    writer = openCodeConfiguration(model, true, undefined, true, true),
    normal = openCodeConfiguration(model, true, undefined, true)
  assert.ok(
    author.policies.some(
      (r) => r.action === 'tool.use' && r.resource === 'edit:' + managedTestPath && r.effect === 'allow',
    ),
  )
  for (const path of ['tests/*', 'TeStS/*']) {
    assert.ok(
      writer.permissions.some((r) => r.action === 'edit' && r.resource === path && r.effect === 'deny'),
    )
    assert.ok(
      writer.policies.some(
        (r) => r.action === 'tool.use' && r.resource === 'edit:' + path && r.effect === 'deny',
      ),
    )
  }
  assert.ok(
    writer.policies.some((r) => r.action === 'tool.use' && r.resource === 'read:*' && r.effect === 'allow'),
  )
  assert.ok(!normal.policies.some((r) => r.resource === 'edit:tests/*'))
  assert.ok(isAcceptanceTestPath('TeStS/studio-acceptance.json'))
  assert.ok(!isAcceptanceTestPath('app.js'))
})
test('M71 real frozen test byte witness detects changes/removal and other protected tests, excludes product', (t) => {
  const parent = fs.realpathSync(tmpdir()),
    root = fs.realpathSync(fs.mkdtempSync(join(parent, 'studio-m71-proof-')))
  t.after(() => {
    if (dirname(root) === parent && basename(root).startsWith('studio-m71-proof-'))
      fs.rmSync(root, { recursive: true, force: true })
  })
  fs.mkdirSync(join(root, 'tests'))
  fs.writeFileSync(join(root, managedTestPath), 'test')
  fs.writeFileSync(join(root, 'tests', 'other.test.js'), 'before')
  fs.writeFileSync(join(root, 'app.js'), 'old')
  const j = task(),
    a = j.acceptance!
  a.sha256 = createHash('sha256').update('test').digest('hex')
  a.testDigest = testDigest(root)
  fs.writeFileSync(join(root, 'app.js'), 'new')
  assert.doesNotThrow(() => assertFrozenTests(j, root))
  const others = testDigest(root, true)
  fs.writeFileSync(join(root, managedTestPath), 'different')
  assert.equal(testDigest(root, true), others)
  assert.throws(() => assertFrozenTests(j, root))
  fs.writeFileSync(join(root, managedTestPath), 'test')
  fs.writeFileSync(join(root, 'tests', 'other.test.js'), 'changed')
  assert.throws(() => assertFrozenTests(j, root))
  fs.unlinkSync(join(root, 'tests', 'other.test.js'))
  assert.throws(() => assertFrozenTests(j, root))
})
test('M71 retry guard stops no product progress, repeated actual failure and fifth verification; previous stage/tokens retained', () => {
  const j = task(),
    a = j.acceptance!
  a.attempts = 1
  a.productDigest = 'old'
  a.count = 1
  assert.match(acceptanceProgressBlock(acceptance(), 'new') || '', /Нет подтверждённых/)
  assert.match(acceptanceProgressBlock(a, 'old') || '', /Нет подтверждённых/)
  assert.equal(acceptanceProgressBlock(a, 'changed'), undefined)
  assert.equal(acceptanceRetryBlock(a, 'changed', fail()), undefined)
  assert.match(acceptanceRetryBlock(a, 'old', fail()) || '', /Нет подтверждённых/)
  const prev: AcceptanceRun = { ...fail(), phase: 'verification', attempt: 1 }
  assert.match(acceptanceRetryBlock(a, 'different', fail(), prev) || '', /Повторилась/)
  a.attempts = 5
  assert.match(acceptanceRetryBlock(a, 'different', fail('b'.repeat(64))) || '', /предел/)
  assert.equal(validAcceptanceResult(a, fail()), true)
  assert.equal(validAcceptanceResult(a, { ...fail(), fingerprint: 'bad' }), false)
  assert.equal(validAcceptanceResult(a, { ...fail(), status: 'passed', checks: [] }), false)
  assert.equal(
    validAcceptanceResult(a, {
      ...fail(),
      status: 'passed',
      checks: [{ id: 'start', status: 'passed', message: 'ok' }],
    }),
    true,
  )
  const author = j.steps[0]
  author.status = 'Завершён'
  author.attempt = 1
  author.tokens = 130
  j.steps[1].status = 'Завершён'
  j.steps[1].attempt = 1
  j.steps[1].tokens = 260
  resetAcceptanceDevelopers(j)
  assert.deepEqual(
    j.steps.map((s) => [s.status, s.attempt, s.tokens]),
    [
      ['Завершён', 1, 130],
      ['В очереди', 1, 260],
    ],
  )
  assert.equal(j.index, 1)
  assert.equal(a.attempts, 5)
})
