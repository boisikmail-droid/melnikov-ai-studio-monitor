import fs from 'node:fs'
import { join, relative } from 'node:path'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { Script } from 'node:vm'
import assert from 'node:assert/strict'
const [root, mode] = process.argv.slice(2)
assert.ok(root && ['model', 'adapter'].includes(mode))
const project = join(root, 'project'),
  home = join(root, 'store'),
  runtime = join(home, 'runtime.json')
const src = JSON.parse(fs.readFileSync(join(root, 'report.json'), 'utf8'))
assert.equal(src.root, root)
assert.equal(src.sourceUnchanged, true)
assert.ok(!fs.existsSync(runtime), 'Isolated server already running')
const model = 'qwen3.5:9b'
const target = mode === 'model' ? 'games/tanks-model.js' : 'games/tanks-game.js'
const patches =
  mode === 'model'
    ? [
        ['function state() {', 'function snapshot() {'],
        ['state: state', 'state: snapshot'],
        [
          'state.player = { x: cols - 1, y: rows - 1, dx: 0, dy: 0 };',
          'state.player = { x: Math.floor(cols / 2), y: rows - 1, dx: 0, dy: -1 };',
        ],
        [
          'state.enemies = [];',
          'state.enemies = [{ x: 2, y: 2 }, { x: Math.floor(cols / 2), y: 2 }, { x: cols - 3, y: 2 }];',
        ],
        [
          'function move(dx, dy) {\n      if (!state.player || state.over) return;',
          'function move(dx, dy) {\n      if (!state.player || state.over) return;\n      state.player.dx = dx;\n      state.player.dy = dy;',
        ],
        [
          'const CELL_SIZE = 20;\n  const PLAYER_SPEED = 1;\n  const ENEMY_SPEED = 0.5;\n  const BULLET_SPEED = 3;\n  const MAX_BULLETS = 5;\n  const SPAWN_RATE = 60;',
          'var CELL_SIZE = 20;\n  var PLAYER_SPEED = 1;\n  var ENEMY_SPEED = 0.5;\n  var BULLET_SPEED = 3;\n  var MAX_BULLETS = 5;\n  var SPAWN_RATE = 60;',
        ],
        [
          '// Check collision with enemies\n        for (var j',
          '// Check collision with enemies\n        var hit = false;\n        for (var j',
        ],
        [
          'state.score += 10;\n            break;',
          'state.score += 10;\n            hit = true;\n            break;',
        ],
        [
          '// Check collision with obstacles\n        for (var k',
          'if (hit) continue;\n        // Check collision with obstacles\n        for (var k',
        ],
      ]
    : [
        [
          'var model = createTanksModel(cols, rows);\n    var timer = null;\n    var isRunning = false;',
          'var model = window.createTanksModel(cols, rows);\n    var timer = null;\n    var isRunning = false;\n    var best = 0;',
        ],
        ["bestEl.textContent = '0';", 'bestEl.textContent = best;'],
        [
          'isRunning = true;\n      timer = setInterval',
          'isRunning = true;\n      draw();\n      timer = setInterval',
        ],
        [
          'scoreEl.textContent = model.state().score;\n        }',
          "scoreEl.textContent = model.state().score;\n          if (model.state().over) {\n            best = Math.max(best, model.state().score);\n            bestEl.textContent = best;\n            stop();\n            overlayTitle.textContent = 'Игра окончена!';\n            finalScoreEl.textContent = model.state().score;\n            overlay.classList.add('visible');\n          }\n        }",
        ],
        [
          "timer = null;\n      overlay.classList.add('visible');\n      overlayTitle.textContent = 'Game Over';\n      finalScoreEl.textContent = model.state().score;",
          'timer = null;',
        ],
        ['return model.state().score;', 'return best;'],
        ['isRunning: isRunning,', 'isRunning: function () { return isRunning; },'],
      ]
const file = join(project, target),
  before = fs.readFileSync(file, 'utf8')
const normalize = (s) => s.replaceAll('\r\n', '\n')
let expected = normalize(before)
for (const [a, b] of patches) {
  assert.equal(expected.split(a).length, 2, 'Anchor must be exact and unique: ' + a)
  expected = expected.replace(a, () => b)
}
const sha = await import('node:crypto'),
  hash = (s) => sha.createHash('sha256').update(s).digest('hex')
const previous = join(root, 'before-rework-' + mode + '.js')
assert.ok(!fs.existsSync(previous), 'Rework already attempted')
fs.writeFileSync(previous, before)
const prod = new DatabaseSync(join(homedir(), '.ai-studio-monitor', 'monitor.sqlite'), { readOnly: true })
try {
  assert.ok(
    !prod
      .prepare('select data from studio_jobs')
      .all()
      .map((r) => JSON.parse(r.data))
      .some((j) => ['В работе', 'Остановка', 'Планирование'].includes(j.status)),
    'Production busy',
  )
} finally {
  prod.close()
}
const server = spawn(process.execPath, ['server/main.ts'], {
  windowsHide: true,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    MONITOR_HOME: home,
    CODEX_HOME: join(root, 'codex'),
    MONITOR_PORT: '17437',
    AI_STUDIO_ROLE_DIR: join(root, 'roles'),
    STUDIO_QWEN_MODEL: model,
  },
})
let info, url, control, id, report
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
  const json = await res.json()
  if (!res.ok) throw Error(route + ' ' + res.status + ' ' + json.error)
  return json
}
function files() {
  const result = {}
  function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else result[relative(project, p).replaceAll('\\', '/')] = hash(fs.readFileSync(p))
    }
  }
  walk(project)
  return result
}
const baseline = files()
try {
  for (let i = 0; i < 200 && !fs.existsSync(runtime) && server.exitCode === null; i++) await delay(50)
  assert.ok(fs.existsSync(runtime))
  info = JSON.parse(fs.readFileSync(runtime, 'utf8'))
  assert.equal(info.pid, server.pid)
  url = 'http://127.0.0.1:' + info.port
  control = (await call('unlock', { ticket: (await call('ticket', { secret: info.secret })).ticket })).control
  const desc =
    'Файл: ' +
    target +
    '\nИсправь только перечисленные точные фрагменты по результатам реальной проверки контракта. Не меняй другие файлы. Сначала прочитай файл. Каждую пару find/text применяй дословно и независимо, не переписывай весь файл. \\n в JSON означает реальный перенос.\n' +
    patches
      .map(([a, b], i) => i + 1 + '. find=' + JSON.stringify(a) + '; text=' + JSON.stringify(b))
      .join('\n')
  id = (
    await call('studio', {
      action: 'create',
      project: src.projectId,
      roles: [src.workerId],
      provider: 'qwen',
      mode: 'STANDARD',
      title: 'Танки: точная доработка ' + mode,
      description: desc,
      budget: 55000,
    })
  ).id
  console.log('REWORK_START', id, mode)
  await call('studio', { action: 'run', id, confirm: true })
  const states = new Set(['В плане', 'В работе', 'Остановка', 'Планирование']),
    deadline = Date.now() + 150000
  let j
  do {
    await delay(350)
    j = (await call('state')).studio.jobs.find((x) => x.id === id)
    assert.ok(j)
  } while (states.has(j.status) && Date.now() < deadline)
  if (states.has(j.status)) {
    await call('studio', { action: 'stop', id })
    for (let i = 0; i < 40; i++) {
      await delay(250)
      j = (await call('state')).studio.jobs.find((x) => x.id === id)
      if (!states.has(j.status)) break
    }
  }
  const step = j.steps[0],
    after = files(),
    untouched = Object.keys({ ...baseline, ...after })
      .filter((k) => k !== target)
      .every((k) => baseline[k] === after[k])
  const db = new DatabaseSync(join(home, 'monitor.sqlite'), { readOnly: true })
  let events
  try {
    events = db
      .prepare('select data from events where session=? order by id')
      .all(step.session || '')
      .map((e) => JSON.parse(e.data))
  } finally {
    db.close()
  }
  const usage = events.reduce((a, e) => a + (e.localUsage?.total || 0), 0),
    local =
      step.provider === 'qwen' &&
      step.model === model &&
      usage > 0 &&
      usage === step.tokens &&
      !events.some((e) => e.usage) &&
      events.some((e) => e.type === 'start' && e.model === model)
  const actual = fs.readFileSync(file, 'utf8'),
    exact = normalize(actual) === expected
  let syntax = true
  try {
    new Script(actual)
  } catch {
    syntax = false
  }
  report = {
    root,
    id,
    mode,
    target,
    patches,
    status: j.status,
    stepStatus: step.status,
    model: step.model,
    tokens: step.tokens,
    usage,
    local,
    untouched,
    exact,
    syntax,
    pass: j.status === 'На проверке' && untouched && exact && syntax && local,
    seconds: (Date.parse(step.ended) - Date.parse(step.started)) / 1000,
    result: step.result || step.summary,
    events: events
      .filter((e) => ['start', 'tool', 'file', 'blocked', 'finish'].includes(e.type))
      .map((e) => ({ type: e.type, title: e.title, file: e.file, time: e.time })),
    beforeHash: hash(before),
    afterHash: hash(actual),
    expectedHash: hash(expected),
  }
  fs.writeFileSync(join(root, 'rework-' + mode + '.json'), JSON.stringify(report, null, 2))
  console.log('REWORK_RESULT', JSON.stringify(report))
} finally {
  if (server.exitCode === null) {
    const exited = once(server, 'exit')
    if (url && info?.secret) {
      if (id && !report) await call('studio', { action: 'stop', id }).catch(() => {})
      await call('stop', { secret: info.secret }).catch(() => {})
    }
    if (server.exitCode === null) await Promise.race([exited, delay(2500)])
    if (server.exitCode === null) server.kill()
    await exited
  }
}
