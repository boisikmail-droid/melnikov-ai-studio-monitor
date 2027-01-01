// One actual recovery of a previously blocked approved plan, in the same isolated report workspace.
import fs from 'node:fs'
import { join, basename } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { cases } from './qwen-plan-cases.mjs'
import { verifyModules } from './qwen-plan-runtime.mjs'
const root = fs.realpathSync(process.argv[2])
assert.ok(basename(root).startsWith('AI-Studio-QA-Plan-'), 'Only isolated plan QA workspace')
const reportPath = join(root, 'report.json'),
  report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
assert.equal(report.root, root)
const caseResult = report.results.find((r) => r.key === 'pagination')
assert.ok(caseResult && caseResult.status === 'Заблокировано' && !caseResult.recovery)
const scenario = cases.find((s) => s.key === 'pagination')
const project = join(root, 'projects', 'pagination'),
  home = join(root, 'store'),
  runtime = join(home, 'runtime.json')
assert.ok(!fs.existsSync(runtime), 'Stop isolated QA instance first')
const before = Object.fromEntries(
  fs.readdirSync(project).map((f) => [f, fs.readFileSync(join(project, f), 'utf8')]),
)
assert.deepEqual(before, caseResult.actual)
assert.ok(before['page.mjs'].includes('PAGE_SIZE') && !before['page.mjs'].includes('import'))
const model = report.model,
  id = caseResult.id
const server = spawn(process.execPath, ['server/main.ts'], {
  windowsHide: true,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    MONITOR_HOME: home,
    CODEX_HOME: join(root, 'codex'),
    MONITOR_PORT: '17428',
    AI_STUDIO_ROLE_DIR: join(root, 'roles'),
    STUDIO_QWEN_MODEL: model,
  },
})
let info,
  url,
  control,
  running = false
async function call(route, body) {
  const res = await fetch(url + '/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'X-Monitor': '1',
      'Content-Type': 'application/json',
      Origin: url,
      ...(control ? { 'X-Studio': control } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  })
  const j = await res.json()
  if (!res.ok) throw Error(route + ' ' + res.status + ' ' + (j.error || ''))
  return j
}
try {
  for (let i = 0; i < 200 && !fs.existsSync(runtime) && server.exitCode === null; i++) await delay(50)
  assert.ok(fs.existsSync(runtime))
  info = JSON.parse(fs.readFileSync(runtime, 'utf8'))
  assert.equal(info.pid, server.pid)
  url = 'http://127.0.0.1:' + info.port
  const { ticket } = await call('ticket', { secret: info.secret })
  control = (await call('unlock', { ticket })).control
  const old = (await call('state')).studio.jobs.find((j) => j.id === id)
  assert.equal(old.status, 'Заблокировано')
  assert.equal(old.plan.approved, true)
  assert.equal(old.index, 2)
  assert.equal(old.steps[1].status, 'Завершён')
  assert.equal(old.steps[2].status, 'Заблокировано')
  const note =
    "Существующая функция уже использует PAGE_SIZE. Добавь только одну строку import { PAGE_SIZE } from './settings.mjs'; в начало page.mjs. Не меняй функцию и остальные файлы."
  console.log('REWORK_START', id, 'старых токенов этапа', old.steps[2].tokens)
  await call('studio', { action: 'run', id, confirm: true, note })
  running = true
  let j
  const deadline = Date.now() + 120000
  do {
    await delay(350)
    j = (await call('state')).studio.jobs.find((x) => x.id === id)
    if (!['В работе', 'Остановка', 'В плане'].includes(j.status)) {
      running = false
      break
    }
  } while (Date.now() < deadline)
  assert.ok(!running, 'Recovery timed out')
  const step = j.steps[2]
  const db = new DatabaseSync(join(home, 'monitor.sqlite'), { readOnly: true })
  const events = db
    .prepare('SELECT data FROM events WHERE session=? ORDER BY id')
    .all(step.session || '')
    .map((e) => JSON.parse(e.data))
  db.close()
  const tokens = events.reduce((a, e) => a + (e.localUsage?.total || 0), 0)
  const after = Object.fromEntries(
    fs.readdirSync(project).map((f) => [f, fs.readFileSync(join(project, f), 'utf8')]),
  )
  const firstPreserved = ['session', 'tokens', 'attempt', 'started', 'ended', 'result'].every(
    (k) => old.steps[1][k] === j.steps[1][k],
  )
  const plannerPreserved = ['session', 'tokens', 'attempt', 'started', 'ended', 'result'].every(
    (k) => old.steps[0][k] === j.steps[0][k],
  )
  const unchanged = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((k) => k !== 'page.mjs')
    .every((k) => before[k] === after[k])
  const writeEvents = events.filter((e) => e.type === 'file').map((e) => e.file)
  const local =
    step.model === model &&
    step.provider === 'qwen' &&
    tokens > 0 &&
    step.tokens === old.steps[2].tokens + tokens &&
    !events.some((e) => e.usage) &&
    events.some((e) => e.type === 'start' && e.model === model)
  const r = {
    status: j.status,
    stepStatus: step.status,
    oldStageTokens: old.steps[2].tokens,
    sessionTokens: tokens,
    cumulativeStageTokens: step.tokens,
    model: step.model,
    provider: step.provider,
    local,
    firstPreserved,
    plannerPreserved,
    unchanged,
    writeEvents,
    actual: after,
    note,
    attempt: step.attempt,
    session: step.session,
    result: step.result || step.summary,
    tools: events.filter((e) => e.type === 'tool').map((e) => e.title),
  }
  try {
    r.importGraph = await verifyModules(project, scenario)
    r.runtimePass = true
  } catch (e) {
    r.runtimePass = false
    r.runtimeError = e.message
  }
  r.pass =
    j.status === 'На проверке' &&
    step.status === 'Завершён' &&
    r.runtimePass &&
    local &&
    firstPreserved &&
    plannerPreserved &&
    unchanged &&
    writeEvents.length > 0 &&
    writeEvents.every((f) => f === 'page.mjs')
  caseResult.recovery = r
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2))
  console.log('REWORK_RESULT', JSON.stringify(r))
} finally {
  if (server.exitCode === null) {
    const exited = once(server, 'exit')
    if (url && info?.secret) {
      if (running) await call('studio', { action: 'stop', id }).catch(() => {})
      for (let i = 0; i < 30; i++) {
        try {
          await call('stop', { secret: info.secret })
          break
        } catch {
          await delay(250)
        }
      }
    }
    if (server.exitCode === null) await Promise.race([exited, delay(2500)])
    if (server.exitCode === null) server.kill()
    await exited
  }
}
