import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createNativeAuthDriver, oauthBrowserURL, kimiSubscriptionKey } from '../server/opencodeNativeAuth.ts'
import { createOpenCodeAuthController } from '../server/opencodeAuth.ts'
import { classifyAuthError } from '../server/opencodeAuthErrors.ts'
import { connectionSummary } from '../server/opencodeSubscriptions.ts'
const fixture = fileURLToPath(new URL('./fixture-auth-server.mjs', import.meta.url))
function setup(t: import('node:test').TestContext, scenario = 'ok') {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-auth-fixture-'))),
    trace = join(root, 'trace.jsonl')
  const urls: string[] = []
  const driver = createNativeAuthDriver({
    run: () => ({ cmd: process.execPath, args: [fixture, scenario, trace] }),
    browser: async (u) => {
      urls.push(u)
    },
    pollMs: 10,
    timeoutMs: 2000,
  })
  const entries = () =>
    fs.existsSync(trace)
      ? fs
          .readFileSync(trace, 'utf8')
          .trim()
          .split('\n')
          .map((s) => JSON.parse(s))
      : []
  t.after(() => {
    if (dirname(root) === fs.realpathSync(tmpdir()) && basename(root).startsWith('studio-auth-fixture-'))
      fs.rmSync(root, { recursive: true, force: true })
  })
  return { driver, urls, entries }
}
async function until(fn: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (fn()) return
    await delay(30)
  }
  assert.fail('auth fixture timeout')
}
test('M66 native typed auth error and saved account semantics; no raw secret, generic timeout not auth', () => {
  const model = 'openai/gpt-test'
  const expired = classifyAuthError(model, {
    type: 'provider.auth',
    message: 'This ChatGPT sign-in has expired or was revoked. Connect again.',
  })
  assert.equal(expired?.reason, 'expired')
  assert.match(expired!.message, /Подключитесь заново/)
  const timeout = classifyAuthError(model, {
    type: 'provider.auth',
    message: "Operation timed out after '30s'",
  })
  assert.equal(timeout?.reason, 'timeout')
  assert.match(timeout!.message, /30 с/)
  assert.match(timeout!.message, /не означает, что срок входа истёк/)
  assert.match(timeout!.message, /до 5 минут/)
  assert.match(timeout!.message, /с тем же подключением, без нового входа/)
  assert.doesNotMatch(timeout!.message, /Подключитесь заново|войдите заново|PRIVATE/)
  const nested = classifyAuthError(model, {
    type: 'error',
    data: { type: 'provider.auth', message: "Operation timed out after '30s'" },
  })
  assert.deepEqual(nested, timeout)
  const kimiTimeout = classifyAuthError('kimi-code-plan-global/kimi-for-coding', {
    type: 'provider.auth',
    message: "Operation timed out after '30s'",
  })
  assert.equal(kimiTimeout?.reason, 'timeout')
  assert.match(kimiTimeout!.message, /Не меняйте сохранённый ключ/)
  assert.doesNotMatch(kimiTimeout!.message, /до 5 минут|Подключитесь заново|войдите заново/)
  const generic = classifyAuthError(model, {
    type: 'provider.auth',
    message: 'PRIVATE SECRET',
  })
  assert.equal(generic?.reason, 'provider-auth')
  assert.doesNotMatch(generic!.message, /Подключитесь заново|войдите заново/)
  assert.doesNotMatch(generic!.message, /PRIVATE/)
  assert.equal(
    classifyAuthError(model, {
      type: 'other',
      message: "Operation timed out after '30s'",
    }),
    undefined,
  )
  const oauth = { type: 'credential', method: 'oauth', id: 'active' }
  assert.equal(
    connectionSummary([{ id: 'openai', connections: [oauth, { ...oauth, id: 'old' }] }], 'openai').allowed,
    true,
  )
  assert.equal(
    connectionSummary(
      {
        id: 'openai',
        connections: [oauth, { type: 'credential', method: 'key' }],
      },
      'openai',
    ).connection,
    'ambiguous',
  )
  assert.equal(
    connectionSummary(
      {
        id: 'openai',
        connections: [
          {
            ...oauth,
            status: { status: 'needs_auth', message: 'PRIVATE SECRET' },
          },
        ],
      },
      'openai',
    ).allowed,
    false,
  )
  assert.equal(kimiSubscriptionKey('sk-payg-no'), undefined)
  const safe =
    'https://auth.openai.com/api/accounts/authorize?client_id=fixture&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A40501%2Fauth%2Fcallback'
  assert.equal(oauthBrowserURL(safe), safe)
  for (const url of [
    safe.replace('auth.openai.com', 'auth.openai.com.example.invalid'),
    safe.replace('40501', '99999'),
    safe.replace('127.0.0.1', 'example.invalid'),
    safe + '&access_token=private',
    'https://auth.openai.com/api/accounts/authorize',
  ])
    assert.throws(() => oauthBrowserURL(url))
})
test('M66 actual mock private native serve: Basic, verified PID/version/location, OAuth browser+poll, Kimi key body only, close', async (t) => {
  const f = setup(t)
  const signal = AbortSignal.timeout(15000)
  const a = await f.driver.inspect('openai', signal)
  assert.equal(a.connection, 'oauth')
  assert.equal(a.allowed, true)
  const b = await f.driver.connect('openai', undefined, signal)
  assert.equal(b.activeId, 'new')
  assert.equal(f.urls.length, 1)
  const k = await f.driver.connect('kimi-code-plan-global', 'sk-kimi-synthetic-fixture', signal)
  assert.equal(k.activeId, 'new')
  assert.deepEqual(
    f
      .entries()
      .filter((e) => ['oauth', 'key'].includes(e.action))
      .map((e) => e.action),
    ['oauth', 'key'],
  )
  assert.equal(f.entries().filter((e) => e.action === 'closed').length, 3)
  assert.doesNotMatch(JSON.stringify(f.entries()), /sk-kimi-|auth\.openai\.com/)
  assert.equal(f.driver.unconfirmed(), false)
})
test('M66 invalid OAuth URL and cancellation close native attempt; no browser on unverified URL', async (t) => {
  const bad = setup(t, 'bad-url')
  await assert.rejects(bad.driver.connect('openai', undefined, AbortSignal.timeout(10000)), /официальный URL/)
  assert.equal(bad.urls.length, 0)
  assert.ok(bad.entries().some((e) => e.action === 'cancel'))
  assert.ok(bad.entries().some((e) => e.action === 'closed'))
  const f = setup(t, 'pending'),
    controller = new AbortController()
  const op = f.driver.connect('openai', undefined, controller.signal)
  void op.catch(() => {})
  await until(() => f.entries().some((e) => e.action === 'poll'))
  controller.abort()
  await assert.rejects(op)
  assert.ok(f.entries().some((e) => e.action === 'cancel'))
  assert.ok(f.entries().some((e) => e.action === 'closed'))
  assert.equal(f.driver.unconfirmed(), false)
})
test('M66 controller serializes explicit login and status, no key in response, cancellation and task guard', async (t) => {
  const f = setup(t)
  let jobsBusy = false,
    invalidates = 0,
    saved = 'sk-kimi-synthetic-fixture'
  const ctl = createOpenCodeAuthController({
    driver: f.driver,
    savedKimiKey: () => saved,
    studioBusy: () => jobsBusy,
    notify: () => {},
    invalidate: () => {
      invalidates++
    },
  })
  t.after(() => ctl.close())
  const request = (provider = 'openai', action = 'status', confirm?: boolean) =>
    ctl.command({
      provider,
      action,
      ...(confirm === undefined ? {} : { confirm }),
    })
  assert.throws(() => ctl.command({ provider: 'moonshotai', action: 'connect', confirm: true }))
  assert.throws(() =>
    ctl.command({
      provider: 'openai',
      action: 'connect',
      confirm: true,
      url: 'https://outside.invalid',
    }),
  )
  assert.throws(() => request('openai', 'connect'))
  jobsBusy = true
  assert.throws(() => request('openai', 'connect', true), /завершите/)
  jobsBusy = false
  const status = request()
  assert.equal(status.state, 'checking')
  assert.equal(ctl.busy(), true)
  assert.throws(() => request('kimi-code-plan-global', 'connect', true), /Дождитесь/)
  await until(() => !ctl.busy())
  assert.equal(request().state, 'unchecked')
  const connect = request('openai', 'connect', true)
  assert.equal(connect.state, 'connecting')
  await until(() => !ctl.busy())
  const ready = request()
  assert.equal(ready.state, 'ready')
  assert.equal(invalidates, 1)
  const k = request('kimi-code-plan-global', 'connect', true)
  assert.equal(k.savedKey, true)
  assert.doesNotMatch(JSON.stringify(k), /sk-kimi-/)
  await until(() => !ctl.busy())
  assert.equal(request('kimi-code-plan-global').state, 'ready')
  assert.equal(invalidates, 2)
  saved = 'not-subscription'
  assert.equal(request('kimi-code-plan-global', 'connect', true).canConnect, false)
  assert.equal(f.entries().filter((e) => e.action === 'key').length, 1)
})

test('M66 controller cancellation retains serialization until owned native server closes and no model retry', async (t) => {
  const f = setup(t, 'pending')
  let invalidations = 0
  const ctl = createOpenCodeAuthController({
    driver: f.driver,
    savedKimiKey: () => '',
    studioBusy: () => false,
    notify: () => {},
    invalidate: () => {
      invalidations++
    },
  })
  t.after(() => ctl.close())
  ctl.command({ action: 'connect', provider: 'openai', confirm: true })
  await until(() => f.entries().some((e) => e.action === 'poll'))
  assert.equal(ctl.command({ action: 'cancel', provider: 'openai', confirm: true }).state, 'connecting')
  assert.equal(ctl.busy(), true)
  await until(() => !ctl.busy())
  const status = ctl.command({ action: 'status', provider: 'openai' })
  assert.equal(status.state, 'error')
  assert.match(status.reason || '', /отменено/)
  assert.equal(invalidations, 1)
  assert.ok(f.entries().some((e) => e.action === 'cancel') && f.entries().some((e) => e.action === 'closed'))
})
