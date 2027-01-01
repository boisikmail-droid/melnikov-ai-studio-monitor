// Run through the real Studio HTTP API and a private, isolated persistent test workspace.
import fs from 'node:fs'
import { join, relative } from 'node:path'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'

const profile = process.argv[2]
assert.ok(profile, 'Pass the exported local agent TOML')
const text = fs.readFileSync(profile, 'utf8')
const field = (key) => JSON.parse(text.match(new RegExp('^' + key + ' = (.+)$', 'm'))?.[1] ?? '""')
assert.equal(field('provider'), 'qwen')
const model = process.env.EXPECT_LOCAL_MODEL || 'qwen3.5:9b'
assert.ok(!field('model') || field('model') === model, 'Unexpected profile model')
const root = fs.realpathSync(fs.mkdtempSync(join(homedir(), 'AI-Studio-QA-')))
const project = join(root, 'project')
const baseline = join(root, 'baseline')
const home = join(root, 'store')
const runtime = join(home, 'runtime.json')
const fixtures = {
  'math.js': 'export function add(a,b) { return a - b }\n',
  'index.html': '<!doctype html>\n<html><body><h1>Проба</h1></body></html>\n',
  'settings.json': '{\n  "enabled": false,\n  "limit": 3\n}\n',
  'theme.css': '.header { color: red; }\n.footer { color: red; }\n',
  'limits.js': 'export const min = 1;\nexport const max = 9;\n',
}
const tests = [
  {
    title: 'Исправление суммы',
    file: 'math.js',
    prompt: 'В math.js исправь сложение add: меняй только оператор минус на плюс.',
    expected: fixtures['math.js'].replace('a - b', 'a + b'),
  },
  {
    title: 'Заголовок страницы',
    file: 'index.html',
    prompt: 'В index.html смени только заголовок «Проба» на «Готово». Остальное не меняй.',
    expected: fixtures['index.html'].replace('Проба', 'Готово'),
  },
  {
    title: 'Настройка JSON',
    file: 'settings.json',
    prompt: 'В settings.json включи enabled: true, limit и форматирование оставь без изменений.',
    expected: fixtures['settings.json'].replace('false', 'true'),
  },
  {
    title: 'Новый вложенный модуль',
    file: 'src/ui/label.js',
    prompt:
      "Создай src/ui/label.js. Экспортируй константу label со значением READY. Остальные файлы не меняй. Содержимое: export const label = 'READY';",
    expected: "export const label = 'READY';",
    allowTrailingNewline: true,
  },
  {
    title: 'Цвет только одного селектора',
    file: 'theme.css',
    prompt: 'В theme.css замени red на blue только в .header; .footer оставь без изменений.',
    expected: fixtures['theme.css'].replace('red', 'blue'),
  },
  {
    title: 'Две точечные правки',
    file: 'limits.js',
    prompt: 'В limits.js замени min на 2, max на 8 двумя точечными изменениями; остальной файл не меняй.',
    expected: fixtures['limits.js'].replace('min = 1', 'min = 2').replace('max = 9', 'max = 8'),
  },
]
for (const dir of [project, baseline, join(root, 'codex'), join(root, 'roles')]) fs.mkdirSync(dir)
for (const [file, value] of Object.entries(fixtures))
  for (const dir of [project, baseline]) fs.writeFileSync(join(dir, file), value)
console.log('QA_WORKSPACE', root)
const server = spawn(process.execPath, ['server/main.ts'], {
  windowsHide: true,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    MONITOR_HOME: home,
    CODEX_HOME: join(root, 'codex'),
    MONITOR_PORT: '17427',
    AI_STUDIO_ROLE_DIR: join(root, 'roles'),
    STUDIO_QWEN_MODEL: model,
  },
})
let info, url, control, projectId, workerId, currentJob
const results = []
const statuses = new Set(['В плане', 'В работе', 'Остановка', 'Планирование'])
function snapshotFiles() {
  const values = {}
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile())
        values[relative(project, file).replaceAll('\\', '/')] = fs.readFileSync(file, 'utf8')
      else throw Error('Unexpected non-regular file in isolated test project')
    }
  }
  walk(project)
  return values
}
function writeReport() {
  const body = { root, project, port: info?.port, projectId, workerId, engine: model, results }
  fs.writeFileSync(join(root, 'report.json'), JSON.stringify(body, null, 2))
  const table = [
    '# Живые тесты Qwen через HTTP API Studio',
    '',
    'Профиль: ' + field('name') + ' (' + model + '). Отдельный сервер и SQLite, боевой проект не затронут.',
    '',
    '| Задача | Job ID | Статус Studio | Модель | Токены | Сек. | Приёмка файлов |',
    '|---|---|---|---|---:|---:|---|',
    ...results.map(
      (r) =>
        '| ' +
        [
          r.title,
          r.id,
          r.status,
          r.model || '—',
          r.tokens || 0,
          r.seconds ?? '—',
          r.pass ? 'PASS' : 'FAIL',
        ].join(' | ') +
        ' |',
    ),
    '',
    'PASS — точное ожидаемое содержимое, отсутствие изменений в остальных файлах и собственная посчитанная приёмка. Статус Studio сам по себе не доказывает правильность.',
  ]
  fs.writeFileSync(join(root, 'report.md'), table.join('\n') + '\n')
}
async function call(route, body, extra = {}) {
  const response = await fetch(url + '/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'X-Monitor': '1',
      'Content-Type': 'application/json',
      Origin: url,
      ...(control ? { 'X-Studio': control } : {}),
      ...extra,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  })
  const json = await response.json()
  if (!response.ok) throw Error(route + ' ' + response.status + ' ' + (json.error || ''))
  return json
}
try {
  for (let i = 0; i < 200 && !fs.existsSync(runtime) && server.exitCode === null; i++) await delay(50)
  assert.ok(fs.existsSync(runtime), 'Test server failed to start')
  info = JSON.parse(fs.readFileSync(runtime, 'utf8'))
  assert.equal(info.pid, server.pid)
  url = 'http://127.0.0.1:' + info.port
  console.log('TEST_UI', url)
  const { ticket } = await call('ticket', { secret: info.secret })
  control = (await call('unlock', { ticket })).control
  assert.ok(control)
  const { id } = await call('studio', {
    action: 'agent',
    person: field('name'),
    provider: 'qwen',
    roleId: field('role'),
    instruction: field('instructions'),
    model: field('model'),
  })
  workerId = id
  const p = await call('add', { path: project, members: [workerId] })
  projectId = p.id
  const snapshot = await call('state')
  console.log('TEST_PROJECT', projectId, 'agent', workerId)
  assert.ok(
    snapshot.studio.agents.some(
      (a) => a.id === workerId && a.provider === 'qwen' && a.person === field('name') && a.write === true,
    ),
  )
  assert.deepEqual(snapshot.studio.teams[projectId], [workerId])
  for (const scenario of tests) {
    const before = snapshotFiles()
    const { id } = await call('studio', {
      action: 'create',
      project: projectId,
      roles: [workerId],
      provider: 'qwen',
      mode: 'STANDARD',
      title: scenario.title,
      description: scenario.prompt,
      budget: 30000,
    })
    currentJob = id
    console.log('JOB_START', id, scenario.title)
    await call('studio', { action: 'run', id, confirm: true })
    let j,
      deadline = Date.now() + 180000
    do {
      await delay(500)
      j = (await call('state')).studio.jobs.find((x) => x.id === id)
      assert.ok(j)
      if (!statuses.has(j.status)) break
    } while (Date.now() < deadline)
    if (statuses.has(j.status)) {
      await call('studio', { action: 'stop', id })
      for (let i = 0; i < 40; i++) {
        await delay(250)
        j = (await call('state')).studio.jobs.find((x) => x.id === id)
        if (!statuses.has(j.status)) break
      }
      if (statuses.has(j.status)) throw Error('Timed out stopping isolated job')
    }
    const step = j.steps[0]
    const after = snapshotFiles()
    const actual = after[scenario.file]
    const exact = scenario.allowTrailingNewline
      ? actual?.replace(/\r?\n$/, '') === scenario.expected
      : actual === scenario.expected
    const untouched = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((k) => k !== scenario.file)
      .every((k) => before[k] === after[k])
    const completed = j.status === 'На проверке' || j.status === 'Готово'
    const local = j.steps.length === 1 && step.provider === 'qwen' && step.model === model && step.tokens > 0
    const eventsDb = new DatabaseSync(join(home, 'monitor.sqlite'), { readOnly: true })
    const events = eventsDb
      .prepare('SELECT type,data FROM events WHERE session=? ORDER BY id')
      .all(step.session || '')
      .map((e) => ({ type: e.type, ...JSON.parse(e.data) }))
    eventsDb.close()
    const usage = events.reduce((sum, e) => sum + (e.localUsage?.total || 0), 0)
    const trace =
      events.some((e) => e.type === 'start' && e.model === model) &&
      usage === step.tokens &&
      !events.some((e) => e.usage)
    const pass = completed && local && trace && exact && untouched
    const result = {
      id,
      title: scenario.title,
      file: scenario.file,
      prompt: scenario.prompt,
      expected: scenario.expected,
      actual,
      status: j.status,
      stepStatus: step.status,
      model: step.model,
      provider: step.provider,
      tokens: step.tokens,
      usage,
      eventTrace: trace,
      files: step.files || [],
      exact,
      untouched,
      pass,
      falseCompletion: completed && (!exact || !untouched),
      seconds: step.started && step.ended ? (Date.parse(step.ended) - Date.parse(step.started)) / 1000 : null,
      result: step.result || step.summary || j.error,
      tools: events.filter((e) => e.type === 'tool' || e.type === 'file').map((e) => e.title),
    }
    results.push(result)
    currentJob = undefined
    writeReport()
    console.log('JOB_RESULT', JSON.stringify(result))
  }
  console.log('REPORT', join(root, 'report.md'), results.filter((r) => r.pass).length + '/' + results.length)
} finally {
  writeReport()
  if (server.exitCode === null) {
    const exited = once(server, 'exit')
    if (url && info?.secret) {
      if (currentJob && control) await call('studio', { action: 'stop', id: currentJob }).catch(() => {})
      for (let i = 0; i < 20; i++) {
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
