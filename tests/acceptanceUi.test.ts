import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { JobAcceptance, StudioRole } from '../shared.ts'
import {
  acceptanceDeveloper,
  acceptanceTester,
  acceptanceConfirmed,
  acceptanceLabel,
} from '../client/acceptanceUi.ts'

const role: StudioRole = {
  id: 'agent:qa',
  name: 'QA',
  person: 'Fixture QA',
  roleId: 'qa',
  instruction: 'fixture',
  write: false,
  provider: 'opencode',
  preferredModel: 'openai/gpt-6.3-astra',
}
const passed: JobAcceptance = {
  profile: 'html-js-v1',
  tester: role,
  testerId: role.id,
  testPath: 'tests/studio-acceptance.json',
  maxAttempts: 5,
  attempts: 2,
  status: 'passed',
  sha256: 'a'.repeat(64),
  count: 2,
  runs: [
    {
      phase: 'baseline',
      attempt: 0,
      status: 'failed',
      summary: 'baseline failed',
      durationMs: 200,
      checks: [{ id: 'start', status: 'failed', message: 'not started' }],
    },
    {
      phase: 'verification',
      attempt: 1,
      status: 'failed',
      summary: 'first fail',
      durationMs: 100,
      checks: [{ id: 'start', status: 'failed', message: 'wrong text' }],
    },
    {
      phase: 'verification',
      attempt: 2,
      status: 'passed',
      summary: 'actual pass',
      durationMs: 100,
      checks: [
        { id: 'start', status: 'passed', message: 'matched' },
        { id: 'end', status: 'passed', message: 'matched' },
      ],
    },
  ],
}

test('M71 opt-in requires separate read-only QA and appropriate developer writers, no legacy role shortcut', () => {
  assert.ok(acceptanceTester(role))
  assert.equal(acceptanceTester({ ...role, write: true }), false)
  assert.equal(acceptanceDeveloper(role), false)
  for (const roleId of ['dev', 'fullstack', 'frontend', 'backend'])
    assert.ok(acceptanceDeveloper({ ...role, roleId, write: true }))
  for (const roleId of ['qa', 'lead', 'review', 'docs'])
    assert.equal(acceptanceDeveloper({ ...role, roleId, write: true }), false)
})

test('M71 only completed verification matching frozen suite and current cycle confirms functional pass', () => {
  assert.equal(acceptanceConfirmed({ acceptance: passed }), true)
  assert.equal(acceptanceLabel({ acceptance: passed }), 'Проверка пройдена')
  const latest = passed.runs.at(-1)!
  for (const a of [
    { ...passed, status: 'testing' as const },
    { ...passed, sha256: undefined },
    { ...passed, sha256: 'bogus' },
    { ...passed, runs: [] },
    { ...passed, runs: [{ ...latest, phase: 'baseline' as const }] },
    { ...passed, runs: [{ ...latest, attempt: 1 }] },
    { ...passed, runs: [{ ...latest, status: 'unavailable' as const }] },
    { ...passed, runs: [{ ...latest, checks: [] }] },
    { ...passed, runs: [{ ...latest, checks: [...latest.checks.slice(0, 1), latest.checks[0]] }] },
    {
      ...passed,
      runs: [
        { ...latest, checks: [{ ...latest.checks[0], status: 'unverified' as const }, latest.checks[1]] },
      ],
    },
  ])
    assert.equal(acceptanceConfirmed({ acceptance: a }), false)
  assert.equal(acceptanceLabel({ acceptance: { ...passed, runs: [] } }), 'Результат не подтверждён журналом')
  assert.equal(acceptanceLabel({}), '')
})

test('M71 paused/interrupted job never claims active runner', () => {
  assert.equal(
    acceptanceLabel({ acceptance: { ...passed, status: 'testing' }, status: 'Прервано' }),
    'Цикл приостановлен',
  )
  assert.equal(
    acceptanceLabel({ acceptance: { ...passed, status: 'implementing' }, status: 'Ожидает ответа' }),
    'Ожидает ответа пользователя',
  )
  assert.equal(
    acceptanceLabel({ acceptance: { ...passed, status: 'implementing' }, status: 'Лимит токенов' }),
    'Цикл приостановлен по бюджету',
  )
})
