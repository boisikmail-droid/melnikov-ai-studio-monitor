import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
const root = fs.mkdtempSync(join(tmpdir(), 'asm-check-'))
const busy = createServer((s) => s.end())
await new Promise((r) => busy.listen(0, '127.0.0.1', r))
const env = {
  ...process.env,
  MONITOR_HOME: join(root, 'store'),
  CODEX_HOME: join(root, 'codex'),
  MONITOR_PORT: String(busy.address().port),
  MONITOR_NO_BROWSER: '1',
}
const runtime = () => JSON.parse(fs.readFileSync(join(env.MONITOR_HOME, 'runtime.json'), 'utf8'))
const bat = async (name) =>
  promisify(execFile)(process.env.ComSpec, ['/d', '/c', name + '.bat'], {
    env,
    windowsHide: true,
    timeout: 60000,
  })
const project = join(root, 'local')
fs.mkdirSync(project)
try {
  await bat('start')
  const first = runtime()
  assert.notEqual(first.port, busy.address().port)
  await bat('start')
  assert.equal(runtime().pid, first.pid)
  const call = (route, body, more = {}) =>
    fetch('http://127.0.0.1:' + runtime().port + '/api/' + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Monitor': '1', 'Content-Type': 'application/json', ...more },
      body: body ? JSON.stringify(body) : undefined,
    })
  assert.equal((await call('state', null, { Origin: 'https://example.invalid' })).status, 403)
  assert.equal((await call('live', null, { Origin: 'https://example.invalid' })).status, 403)
  assert.equal((await call('stop', { secret: 'dummy' })).status, 403)
  const origin = { Origin: 'http://127.0.0.1:' + first.port }
  assert.equal((await (await call('state')).json()).studio.control, false)
  assert.equal((await call('studio', { action: 'run' }, origin)).status, 403)
  assert.equal((await call('opencode-auth', { action: 'status', provider: 'openai' }, origin)).status, 403)
  assert.equal(
    (await call('open-project-folder', { project: 'unavailable', confirm: true }, origin)).status,
    403,
  )
  assert.equal(
    (
      await call(
        'opencode-auth',
        { action: 'connect', provider: 'kimi-code-plan-global', confirm: true },
        origin,
      )
    ).status,
    403,
  )
  assert.equal((await call('ticket', { secret: 'wrong' })).status, 403)
  const token = await (await call('ticket', { secret: first.secret })).json()
  assert.equal((await call('unlock', token, { Origin: 'https://example.invalid' })).status, 403)
  const { control } = await (await call('unlock', token, origin)).json()
  assert.ok(control)
  const authHeaders = { ...origin, 'X-Studio': control }
  assert.equal(
    (await call('open-project-folder', { project: 'unavailable', confirm: true }, authHeaders)).status,
    400,
  )
  assert.equal(
    (await call('open-project-folder', { project: 'unavailable', confirm: false }, authHeaders)).status,
    403,
  )
  assert.equal(
    (
      await call(
        'open-project-folder',
        { project: 'unavailable', confirm: true, path: 'C:/not-allowed' },
        authHeaders,
      )
    ).status,
    400,
  )
  assert.equal(
    (
      await call(
        'open-project-folder',
        { project: 'unavailable', confirm: true },
        { Origin: 'https://example.invalid', 'X-Studio': control },
      )
    ).status,
    403,
  )
  assert.equal(
    (await call('opencode-auth', { action: 'connect', provider: 'openai' }, authHeaders)).status,
    400,
  )
  assert.equal(
    (await call('opencode-auth', { action: 'connect', provider: 'moonshotai', confirm: true }, authHeaders))
      .status,
    400,
  )
  assert.equal(
    (
      await call(
        'opencode-auth',
        { action: 'connect', provider: 'openai', confirm: true, url: 'https://example.invalid' },
        authHeaders,
      )
    ).status,
    400,
  )
  assert.equal(
    (
      await call(
        'opencode-auth',
        { action: 'status', provider: 'openai' },
        { Origin: 'https://example.invalid', 'X-Studio': control },
      )
    ).status,
    403,
  )
  assert.equal(
    (await (await call('state', null, { ...origin, 'X-Studio': control })).json()).studio.control,
    true,
  )
  assert.equal((await call('unlock', token, origin)).status, 403)
  assert.equal(
    (await call('studio', { action: 'run' }, { Origin: 'https://example.invalid', 'X-Studio': control }))
      .status,
    403,
  )
  assert.equal((await call('clear', {})).status, 403)
  assert.equal((await call('add', { path: project })).status, 200)
  const saved = await (await call('backup', {})).json()
  const db = new DatabaseSync(saved.file, { readOnly: true })
  assert.equal(db.prepare('select count(*) n from projects').get().n, 1)
  db.close()
  await bat('stop')
  await bat('start')
  assert.equal((await (await call('state')).json()).projects.length, 1)
  const restarted = runtime()
  assert.notEqual(restarted.pid, first.pid)
  const restartedOrigin = { Origin: 'http://127.0.0.1:' + restarted.port }
  assert.equal(
    (await (await call('state', null, { ...restartedOrigin, 'X-Studio': control })).json()).studio.control,
    false,
  )
  assert.equal(
    (await call('studio', { action: 'run' }, { ...restartedOrigin, 'X-Studio': control })).status,
    403,
  )
  const freshTicket = await (await call('ticket', { secret: restarted.secret })).json()
  const { control: fresh } = await (await call('unlock', freshTicket, restartedOrigin)).json()
  assert.ok(fresh && fresh !== control)
  assert.equal(
    (await (await call('state', null, { ...restartedOrigin, 'X-Studio': fresh })).json()).studio.control,
    true,
  )
  assert.equal((await call('unlock', freshTicket, restartedOrigin)).status, 403)
  assert.equal(
    (await call('state', null, { Origin: 'https://example.invalid', 'X-Studio': fresh })).status,
    403,
  )
  console.log(
    'BAT, port fallback, repeat, access checks, backup, stale controller rejection and fresh one-time launch after restart OK',
  )
} finally {
  await bat('stop')
  busy.close()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
