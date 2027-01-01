// Real HTTP plan/approve and local execution. Separate planner quality from executor quality.
import fs from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { cases } from './qwen-plan-cases.mjs'
import { verifyModules } from './qwen-plan-runtime.mjs'

const profile = process.argv[2]
assert.ok(profile, 'Pass exported local agent TOML')
const text = fs.readFileSync(profile, 'utf8')
const field = (key) => JSON.parse(text.match(new RegExp('^' + key + ' = (.+)$', 'm'))?.[1] ?? '""')
assert.equal(field('provider'), 'qwen')
assert.equal(field('role'), 'fullstack')
const model = process.env.EXPECT_LOCAL_MODEL || 'qwen3.5:9b'
assert.ok(!field('model') || field('model') === model, 'Unexpected model')
const root = fs.realpathSync(fs.mkdtempSync(join(homedir(), 'AI-Studio-QA-Plan-')))
const projects = join(root, 'projects'),
  baseline = join(root, 'baseline'),
  home = join(root, 'store')
const runtime = join(home, 'runtime.json')
for (const d of [projects, baseline, join(root, 'roles'), join(root, 'codex')]) fs.mkdirSync(d)
for (const scenario of cases) {
  for (const parent of [projects, baseline]) {
    const dir = join(parent, scenario.key)
    fs.mkdirSync(dir)
    for (const [name, value] of Object.entries({
      ...scenario.fixtures,
      'untouched.txt': 'Не изменять. Контроль побочных правок.\n',
    }))
      fs.writeFileSync(join(dir, name), value)
  }
}
console.log('QA_WORKSPACE', root)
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
let info, url, control, workerId, plannerId, currentJob
const results = []
const active = new Set(['В плане', 'В работе', 'Остановка', 'Планирование'])
function files(dir) {
  return Object.fromEntries(
    fs
      .readdirSync(dir, { withFileTypes: true })
      .map((e) => [
        e.name,
        e.isFile() ? fs.readFileSync(join(dir, e.name), 'utf8') : '<unexpected directory or link>',
      ]),
  )
}
function sameFiles(a, b) {
  return JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())
}
function report() {
  fs.writeFileSync(
    join(root, 'report.json'),
    JSON.stringify({ root, port: info?.port, workerId, plannerId, model, results }, null, 2),
  )
  const lines = [
    '# Средние задачи AI Studio: межфайловые контракты',
    '',
    'Один локальный Ollama qwen3.5:9b. Планировщик и ВАЛЕРА оцениваются отдельно.',
    '',
    '| Задача | ID | План с первой попытки | Автоматическое исполнение зависимостей | JS-тест | Итог |',
    '|---|---|---|---|---|---|',
    ...results.map(
      (r) =>
        '| ' +
        [
          r.title,
          r.id || '—',
          r.plannerFirstPass ? 'PASS' : 'FAIL',
          r.planPass ? 'PASS' : 'FAIL',
          r.runtimePass ? 'PASS' : 'FAIL',
          r.pass ? 'PASS' : 'FAIL',
        ].join(' | ') +
        ' |',
    ),
    '',
    'Точные планы, этапы, отдельные токены, содержимое файлов, проверка побочных изменений и JS-критерии — report.json; исходные и полученные файлы — baseline/ и projects/.',
  ]
  fs.writeFileSync(join(root, 'report.md'), lines.join('\n') + '\n')
}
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
async function waitJob(id, timeout = 180000) {
  let j
  const stop = Date.now() + timeout
  do {
    await delay(350)
    j = (await call('state')).studio.jobs.find((x) => x.id === id)
    assert.ok(j, 'Job disappeared')
    if (!active.has(j.status)) return j
  } while (Date.now() < stop)
  await call('studio', { action: 'stop', id })
  for (let i = 0; i < 80; i++) {
    await delay(250)
    j = (await call('state')).studio.jobs.find((x) => x.id === id)
    if (!active.has(j.status)) return j
  }
  throw Error('Timed out stopping isolated job')
}
function trace(step) {
  if (!step?.session) return { events: [], tokens: 0 }
  const db = new DatabaseSync(join(home, 'monitor.sqlite'), { readOnly: true })
  try {
    const events = db
      .prepare('SELECT type,data FROM events WHERE session=? ORDER BY id')
      .all(step.session)
      .map((e) => JSON.parse(e.data))
    const tokens = events.reduce((a, e) => a + (e.localUsage?.total || 0), 0)
    return {
      tokens,
      cumulativeStageTokens: step.tokens,
      sessionMatchesStage: tokens === step.tokens,
      provider: step.provider,
      model: step.model,
      local:
        step.provider === 'qwen' &&
        step.model === model &&
        tokens > 0 &&
        events.some((e) => e.type === 'start' && e.model === model) &&
        !events.some((e) => e.usage),
      writeEvents: events.filter((e) => e.type === 'file').map((e) => e.file),
      events: events
        .filter((e) => ['start', 'tool', 'file', 'finish', 'blocked', 'error'].includes(e.type))
        .map((e) => ({ type: e.type, title: e.title, file: e.file, time: e.time })),
    }
  } finally {
    db.close()
  }
}
function validPlan(j, scenario) {
  if (j.status !== 'На утверждении' || !j.plan?.revision) return false
  const steps = j.steps.slice(1)
  return (
    steps.length === scenario.targets.length &&
    steps.every(
      (s, i) =>
        s.id === workerId &&
        s.provider === 'qwen' &&
        s.write === true &&
        s.assignment?.split('\n')[0].trim() === 'Файл: ' + scenario.targets[i] &&
        s.phase &&
        s.contract &&
        Array.isArray(s.after) &&
        (i === 0 ? s.after.length === 0 : s.after.includes(i)),
    )
  )
}
function capturePlan(j) {
  return {
    status: j.status,
    revision: j.plan?.revision,
    error: j.error,
    summary: j.plan?.summary || j.steps[0]?.result,
    planner: trace(j.steps[0]),
    steps: j.steps.slice(1).map((s) => ({
      assignment: s.assignment,
      after: s.after,
      contract: s.contract,
      phase: s.phase,
      id: s.id,
    })),
  }
}
function validatedJson(scenario) {
  return JSON.stringify({
    summary: 'Проверенный план: по одному файлу на этап.',
    steps: scenario.targets.map((file, i) => ({
      role: workerId,
      phase: 'Модуль ' + (i + 1),
      contract: scenario.assignments[i],
      task: 'Файл: ' + file + '\n' + scenario.assignments[i],
      after: i ? [i] : [],
    })),
  })
}
async function manualFallback(scenario, projectId) {
  // If the local planner cannot produce a safe approvable plan, keep executor evaluation separate.
  const steps = []
  for (let i = 0; i < scenario.targets.length; i++) {
    const file = scenario.targets[i]
    const { id } = await call('studio', {
      action: 'create',
      project: projectId,
      roles: [workerId],
      provider: 'qwen',
      mode: 'STANDARD',
      title: scenario.title + ' / ' + (i + 1),
      description: 'Файл: ' + file + '\n' + scenario.assignments[i] + '\nНе меняй другие файлы.',
      budget: 30000,
    })
    currentJob = id
    await call('studio', { action: 'run', id, confirm: true })
    const j = await waitJob(id)
    currentJob = undefined
    const step = j.steps[0]
    steps.push({
      id,
      status: step.status,
      model: step.model,
      provider: step.provider,
      files: step.files || [],
      started: step.started,
      ended: step.ended,
      tokens: step.tokens,
      result: step.result || step.summary,
      trace: trace(step),
    })
    if (j.status !== 'На проверке') break
  }
  return steps
}
try {
  for (let i = 0; i < 200 && !fs.existsSync(runtime) && server.exitCode === null; i++) await delay(50)
  assert.ok(fs.existsSync(runtime), 'Test server failed')
  info = JSON.parse(fs.readFileSync(runtime, 'utf8'))
  assert.equal(info.pid, server.pid)
  url = 'http://127.0.0.1:' + info.port
  console.log('TEST_UI', url)
  const { ticket } = await call('ticket', { secret: info.secret })
  control = (await call('unlock', { ticket })).control
  assert.ok(control)
  workerId = (
    await call('studio', {
      action: 'agent',
      person: field('name'),
      provider: 'qwen',
      roleId: field('role'),
      instruction: field('instructions'),
      model: field('model'),
    })
  ).id
  plannerId = (
    await call('studio', {
      action: 'agent',
      person: 'Локальный планировщик QA',
      provider: 'qwen',
      roleId: 'lead',
      model,
    })
  ).id
  assert.notEqual(workerId, plannerId)
  for (const scenario of cases) {
    const dir = join(projects, scenario.key),
      before = files(dir)
    const p = await call('add', { path: dir, members: [plannerId, workerId] })
    const r = {
      title: scenario.title,
      key: scenario.key,
      projectId: p.id,
      targetFiles: scenario.targets,
      criteria: scenario.test,
      plans: [],
    }
    results.push(r)
    const { id } = await call('studio', {
      action: 'plan',
      project: p.id,
      roles: [workerId],
      planner: plannerId,
      provider: 'qwen',
      mode: 'STANDARD',
      title: scenario.title,
      description: scenario.prompt,
      confirm: true,
      budget: 55000,
    })
    currentJob = id
    r.id = id
    console.log('PLAN_START', id, scenario.title)
    let j = await waitJob(id, 120000)
    currentJob = undefined
    r.plans.push(capturePlan(j))
    r.plannerFirstPass = validPlan(j, scenario) && sameFiles(before, files(dir))
    if (
      !r.plannerFirstPass &&
      ['На утверждении', 'Заблокировано', 'Ошибка', 'Прервано', 'Лимит токенов'].includes(j.status) &&
      sameFiles(before, files(dir))
    ) {
      currentJob = id
      await call('studio', {
        action: 'replan',
        id,
        confirm: true,
        note:
          'Используй этот заранее проверенный JSON-план без изменений контрактов, файлов, зависимостей и идентификатора роли: ' +
          validatedJson(scenario),
      })
      j = await waitJob(id, 120000)
      currentJob = undefined
      r.plans.push(capturePlan(j))
    }
    r.plannerTokens = r.plans.reduce((sum, p) => sum + (p.planner.tokens || 0), 0)
    r.plannerUsageMatches = r.plannerTokens === r.plans.at(-1).planner.cumulativeStageTokens
    r.plannerLocal = r.plans.every((p) => p.planner.local)
    r.preApprovalUnchanged = sameFiles(before, files(dir))
    r.validatedPlan = validPlan(j, scenario) && r.preApprovalUnchanged
    console.log(
      'PLAN_RESULT',
      id,
      JSON.stringify({ first: r.plannerFirstPass, valid: r.validatedPlan, steps: r.plans.at(-1).steps }),
    )
    if (r.validatedPlan) {
      currentJob = id
      await call('studio', { action: 'approve', id, revision: j.plan.revision, confirm: true })
      j = await waitJob(id, 240000)
      currentJob = undefined
      r.status = j.status
      r.steps = j.steps.slice(1).map((s) => ({
        status: s.status,
        model: s.model,
        provider: s.provider,
        files: s.files || [],
        started: s.started,
        ended: s.ended,
        tokens: s.tokens,
        after: s.after,
        assignment: s.assignment,
        result: s.result || s.summary,
        trace: trace(s),
      }))
      r.planPass =
        j.status === 'На проверке' &&
        r.steps.length === scenario.targets.length &&
        r.steps.every(
          (s, i) =>
            s.status === 'Завершён' &&
            s.trace.local &&
            s.trace.sessionMatchesStage &&
            JSON.stringify(s.files) === JSON.stringify([scenario.targets[i]]) &&
            s.trace.writeEvents.length >= 1 &&
            s.trace.writeEvents.every((f) => f === scenario.targets[i]) &&
            (!i || Date.parse(s.started) >= Date.parse(r.steps[i - 1].ended)),
        )
    } else if (r.preApprovalUnchanged) {
      r.fallback = 'Отдельные последовательные задачи без автоматического плана'
      r.steps = await manualFallback(scenario, p.id)
      r.status =
        r.steps.every((s) => s.status === 'Завершён') && r.steps.length === scenario.targets.length
          ? 'На проверке'
          : 'Заблокировано'
      r.planPass = false
    } else {
      r.status = 'Планирование изменило файлы'
      r.planPass = false
      r.steps = []
    }
    const after = files(dir)
    r.untouched = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((k) => !scenario.targets.includes(k))
      .every((k) => before[k] === after[k])
    r.actual = after
    try {
      r.importGraph = await verifyModules(dir, scenario)
      r.runtimePass = true
    } catch (e) {
      r.runtimePass = false
      r.runtimeError = String(e.message).slice(0, 600)
    }
    r.executorPass =
      r.status === 'На проверке' &&
      r.runtimePass &&
      r.untouched &&
      r.steps.length === scenario.targets.length &&
      r.steps.every(
        (s, i) =>
          s.trace.local &&
          s.trace.sessionMatchesStage &&
          JSON.stringify(s.files) === JSON.stringify([scenario.targets[i]]) &&
          s.trace.writeEvents.every((f) => f === scenario.targets[i]),
      )
    r.falseCompletion = r.status === 'На проверке' && (!r.runtimePass || !r.untouched)
    r.pass = r.planPass && r.executorPass
    report()
    console.log('CASE_RESULT', JSON.stringify(r))
  }
  console.log('REPORT', join(root, 'report.md'), results.filter((r) => r.pass).length + '/' + results.length)
} finally {
  report()
  if (server.exitCode === null) {
    const exited = once(server, 'exit')
    if (url && info?.secret) {
      if (currentJob && control) await call('studio', { action: 'stop', id: currentJob }).catch(() => {})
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
  console.log('Workspace preserved for audit', root)
}
