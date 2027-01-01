import test from 'node:test'
import assert from 'node:assert/strict'
import type { Job } from '../shared.ts'
import { authPending, authReason, authStatus, jobAuthIssue } from '../client/opencodeAuthUi.ts'

test('M66 auth UI accepts only the matching provider and bounded redacted metadata; state never carries credentials', () => {
  const raw = {
    provider: 'kimi-code-plan-global',
    configured: true,
    connection: 'key',
    state: 'ready',
    savedKey: true,
    canConnect: false,
    reason: 'Ключ подписки обнаружен локально.',
    rawKey: 'fake-test-secret',
    url: 'https://example.invalid/',
    token: 'fixture-token',
  }
  const checked = authStatus(raw, 'kimi-code-plan-global')!
  assert.deepEqual(checked, {
    provider: 'kimi-code-plan-global',
    configured: true,
    connection: 'key',
    state: 'ready',
    savedKey: true,
    canConnect: false,
    reason: 'Ключ подписки обнаружен локально.',
  })
  assert.equal(authStatus(raw, 'openai'), undefined)
  assert.equal(authStatus({ ...raw, state: 'approved' }, 'kimi-code-plan-global'), undefined)
  assert.equal(authStatus({ ...raw, configured: 'yes' }, 'kimi-code-plan-global'), undefined)
  assert.equal(authReason('https://example.invalid/?token=fixture'), undefined)
  assert.equal(authReason('refresh_token=fixture'), undefined)
  assert.equal(authReason('Bearer abcdefghijklmnopqrstuvwxyz'), undefined)
  assert.equal(authReason('a'.repeat(701)), undefined)
  assert.equal(authReason('ChatGPT sign-in expired or revoked'), 'ChatGPT sign-in expired or revoked')
  assert.equal(authPending(checked), false)
  assert.ok(authPending({ ...checked, state: 'connecting' }))
})
const blocked = (
  model = 'openai/gpt-fixture',
  result = 'БЛОКИРОВКА. OpenCode: CLI сообщил ошибку провайдера или выполнения. Проверьте уже записанные файлы перед повтором.',
) =>
  ({
    id: 'fixture',
    project: 'test',
    title: 'fixture',
    description: 'fixture',
    created: '',
    updated: '',
    index: 0,
    status: 'Заблокировано',
    provider: 'opencode',
    steps: [
      {
        id: 'agent:test',
        name: 'fixture',
        instruction: 'fixture',
        write: true,
        status: 'Заблокировано',
        attempt: 1,
        model,
        result,
      },
    ],
  }) as Job

test('M66 blocked job reconnect is provider-specific, historical generic failures never assert expired credentials', () => {
  const legacy = blocked()
  assert.equal(jobAuthIssue(legacy)?.provider, 'openai')
  assert.equal(jobAuthIssue(legacy)?.confirmed, false)
  assert.match(jobAuthIssue(legacy)?.message || '', /Причина не уточнена/)
  const kimi = blocked('kimi-code-plan-global/kimi-for-coding')
  assert.equal(jobAuthIssue(kimi)?.provider, 'kimi-code-plan-global')
  assert.equal(jobAuthIssue(blocked('ollama/local')), undefined)
  assert.equal(jobAuthIssue(blocked('openai/gpt-fixture', 'generic timeout')), undefined)
  assert.equal(jobAuthIssue({ ...legacy, status: 'Готово' }), undefined)
  const exact = blocked('openai/gpt-fixture', 'ChatGPT sign-in expired or revoked')
  assert.equal(jobAuthIssue(exact)?.confirmed, true)
  const failure = {
    ...legacy,
    steps: [
      {
        ...legacy.steps[0],
        authFailure: { provider: 'openai', reason: 'expired', message: 'Срок входа ChatGPT истёк.' },
      },
    ],
  } as Job
  assert.equal(jobAuthIssue(failure)?.message, 'Срок входа ChatGPT истёк.')
  assert.equal(jobAuthIssue(failure)?.confirmed, true)
  assert.equal(
    jobAuthIssue({ ...failure, status: 'Ошибка', steps: [{ ...failure.steps[0], status: 'Ошибка' }] })
      ?.confirmed,
    true,
  )
  assert.equal(jobAuthIssue({ ...legacy, status: 'Ошибка' }), undefined)
})

test('M68 typed timeout supersedes historical reconnect guidance without claiming expiry', () => {
  const j = blocked()
  j.steps[0].authFailure = {
    provider: 'openai',
    reason: 'timeout',
    message:
      'ChatGPT · авторизация не ответила за 30 с. Проверьте подключение и при необходимости войдите заново.',
  }
  const issue = jobAuthIssue(j)!
  assert.equal(issue.reason, 'timeout')
  assert.match(issue.message, /30 с/)
  assert.match(issue.message, /не означает, что срок входа истёк/)
  assert.match(issue.message, /без нового входа/)
  assert.doesNotMatch(issue.message, /войдите заново/)
  assert.equal(jobAuthIssue(blocked('openai/gpt-fixture', 'generic timeout')), undefined)
})
