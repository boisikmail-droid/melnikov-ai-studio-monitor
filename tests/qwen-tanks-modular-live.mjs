// Real Studio HTTP, predetermined small module contracts; never edits original snake or production DB.
import fs from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { Script } from 'node:vm'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { inlineScripts } from '../server/inlineScripts.ts'
const [profile, sourcePath] = process.argv.slice(2)
assert.ok(profile && sourcePath)
const profileText = fs.readFileSync(profile, 'utf8')
const field = (k) => JSON.parse(profileText.match(new RegExp('^' + k + ' = (.+)$', 'm'))?.[1] ?? '""')
assert.equal(field('provider'), 'qwen')
const model = 'qwen3.5:9b'
assert.ok(!field('model') || field('model') === model)
const source = fs.readFileSync(sourcePath, 'utf8')
assert.ok(source.includes('id="btnTanks"') && !source.includes('var tanksGame'))
const root = fs.realpathSync(fs.mkdtempSync(join(homedir(), 'AI-Studio-QA-Tanks-')))
const project = join(root, 'project'),
  baseline = join(root, 'baseline'),
  home = join(root, 'store'),
  runtime = join(home, 'runtime.json')
for (const d of [project, baseline, join(root, 'codex'), join(root, 'roles')]) fs.mkdirSync(d)
for (const d of [project, baseline]) {
  fs.writeFileSync(join(d, 'index.html'), source)
  const readme = join(dirname(sourcePath), 'README.md')
  if (fs.existsSync(readme)) fs.copyFileSync(readme, join(d, 'README.md'))
}
console.log('QA_WORKSPACE', root)
const nl = source.includes('\r\n') ? '\r\n' : '\n'
const normalized = (s) => s.replaceAll('\r\n', '\n')
const anchor = (from, to) => ({ from, to })
const loader = anchor(
  '<script>\n(function () {',
  '<script src="games/tanks-model.js"></script>\n<script src="games/tanks-game.js"></script>\n<script>\n(function () {',
)
const factory = anchor(
  '  var games = {',
  "  var btnTanks = document.getElementById('btnTanks');\n  var tanksGame = window.createTanksGame({ctx: ctx, cell: CELL, cols: COLS, rows: ROWS, scoreEl: scoreEl, bestEl: bestEl, overlay: overlay, overlayTitle: overlayTitle, finalScoreEl: finalScoreEl});\n\n  var games = {",
)
const reg = anchor(
  "    blocks: { obj: blocksGame, title: '🧱 Падающие блоки', hint: 'Стрелки — движение и вращение, пробел — сброс' }",
  "    blocks: { obj: blocksGame, title: '🧱 Падающие блоки', hint: 'Стрелки — движение и вращение, пробел — сброс' },\n    tanks: { obj: tanksGame, title: 'Танчики', hint: 'Стрелки или WASD — движение, пробел — стрельба' }",
)
const active = anchor(
  "    btnBlocks.classList.toggle('active', name === 'blocks');",
  "    btnBlocks.classList.toggle('active', name === 'blocks');\n    btnTanks.classList.toggle('active', name === 'tanks');",
)
const click = anchor(
  "  btnBlocks.addEventListener('click', function () { if (currentName !== 'blocks') switchGame('blocks'); });",
  "  btnBlocks.addEventListener('click', function () { if (currentName !== 'blocks') switchGame('blocks'); });\n  btnTanks.addEventListener('click', function () { if (currentName !== 'tanks') switchGame('tanks'); });",
)
const patchPrompt = (patches) =>
  patches
    .map(
      (p, i) =>
        'Правка ' +
        (i + 1) +
        ': точный find = ' +
        JSON.stringify(p.from) +
        ', точный text = ' +
        JSON.stringify(p.to) +
        '. Это JSON-строки: \\n означает реальный перенос.',
    )
    .join('\n')
const tasks = [
  {
    file: 'games/tanks-model.js',
    title: 'Танки: состояние',
    prompt:
      'Создай games/tanks-model.js, самостоятельный компактный ES5 classic script (до 120 строк, без DOM, таймеров, импортов или I/O). Глобальная фабрика window.createTanksModel(cols,rows) возвращает объект {reset,move,shoot,tick,state}. reset() создаёт игрока {x,y,dx,dy} внизу, 3 врагов {x,y} сверху, несколько препятствий {x,y}, bullets[], score=0, over=false. move(dx,dy) обновляет направление и двигает на клетку, если в границах и не препятствие. shoot() создаёт пулю {x,y,dx,dy}. tick() двигает пули, удаляет попавших врагов и пули, начисляет +10 и добавляет нового врага; враги постепенно движутся вниз к игроку, опасность столкновения/нижней границы означает over=true. state() возвращает {player,enemies,obstacles,bullets,score,over}. Только этот файл, UI и подключение позднее. Не проверяй интерфейс на этом этапе.',
    check: (s) => {
      new Script(s)
      return (
        /window\.createTanksModel/.test(s) &&
        ['reset', 'move', 'shoot', 'tick', 'state'].every((k) => new RegExp('\\b' + k + '\\b').test(s))
      )
    },
  },
  {
    file: 'games/tanks-game.js',
    title: 'Танки: отображение и управление',
    prompt:
      'Создай только games/tanks-game.js (ES5 classic, до 120 строк). Прочитай контракт games/tanks-model.js. window.createTanksGame(env) получает ctx,cell,cols,rows,scoreEl,bestEl,overlay,overlayTitle,finalScoreEl. Используй window.createTanksModel(env.cols,env.rows) и model.reset/move/shoot/tick/state. Возвращай {start,stop,handleKey,isRunning,getBest}. Поле рисуй через ctx.clearRect/fillRect, различай цвет игрока, врагов, препятствий, пуль. start() очищает прежний таймер, сбрасывает модель/счёт, скрывает overlay через classList.remove("visible"), рисует и заводит один interval ~160ms. stop() выключает интервал. handleKey(e): стрелки/WASD движение, пробел выстрел, preventDefault, redraw. tick обновляет счёт и, при over, останавливает интервал, best, finalScoreEl и overlay visible; getBest возвращает отдельный best этого модуля. Не подключай к HTML, это следующий этап.',
    check: (s) => {
      new Script(s)
      return (
        /window\.createTanksGame/.test(s) &&
        ['start', 'stop', 'handleKey', 'isRunning', 'getBest', 'createTanksModel'].every((k) =>
          new RegExp('\\b' + k + '\\b').test(s),
        )
      )
    },
  },
  {
    file: 'index.html',
    title: 'Танки: подключение файлов',
    patches: [loader],
    prompt:
      'В index.html только подключи два уже созданных обычных локальных script src перед существующим inline script. Не переписывай файлы, не используй модули ES, сохрани запуск file://. ' +
      patchPrompt([loader]),
  },
  {
    file: 'index.html',
    title: 'Танки: фабрика и реестр',
    patches: [factory, reg],
    prompt:
      'В index.html только получи ссылку на УЖЕ имеющуюся HTML кнопку btnTanks, создай экземпляр через готовую фабрику и добавь tanks в games. Клик и active будут отдельным этапом. ' +
      patchPrompt([factory, reg]),
  },
  {
    file: 'index.html',
    title: 'Танки: переключатель',
    patches: [active, click],
    prompt:
      'В index.html только добавь active-переключатель и click-обработчик уже существующей btnTanks. Остальное сохрани. ' +
      patchPrompt([active, click]),
  },
]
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
let info, url, control, workerId, projectId, currentJob
const results = [],
  states = new Set(['В плане', 'В работе', 'Остановка', 'Планирование'])
const files = () => {
  const out = {}
  function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else {
        assert.ok(e.isFile())
        out[relative(project, p).replaceAll('\\', '/')] = fs.readFileSync(p, 'utf8')
      }
    }
  }
  walk(project)
  return out
}
const hash = (s) => createHash('sha256').update(s).digest('hex')
function report() {
  const body = {
    root,
    sourcePath,
    sourceHash: hash(source),
    sourceUnchanged: fs.readFileSync(sourcePath, 'utf8') === source,
    model,
    projectId,
    workerId,
    method: 'Предопределённые последовательные контракты через реальный HTTP Studio; не тест планировщика',
    tasks: tasks.map(({ title, file, prompt }) => ({ title, file, prompt })),
    results,
  }
  fs.writeFileSync(join(root, 'report.json'), JSON.stringify(body, null, 2))
  fs.writeFileSync(
    join(root, 'report.md'),
    [
      '# Модульное восстановление танков',
      '',
      body.method,
      'Исходный index.html: ' + body.sourceHash,
      'Оригинал неизменён: ' + body.sourceUnchanged,
      '',
      '|Этап|Job|Статус|Токены|Секунды|Приёмка|',
      '|---|---|---|---:|---:|---|',
      ...results.map(
        (r) => '|' + [r.title, r.id, r.status, r.tokens, r.seconds, r.pass ? 'PASS' : 'FAIL'].join('|') + '|',
      ),
      '',
      'Проверки на этом этапе: синтаксис модулей, границы файлов, точные интеграционные замены. Browser smoke и игровые правила отдельно.',
    ].join('\n') + '\n',
  )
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
  const json = await res.json()
  if (!res.ok) throw Error(route + ' ' + res.status + ' ' + (json.error || ''))
  return json
}
function idle() {
  const db = new DatabaseSync(join(homedir(), '.ai-studio-monitor', 'monitor.sqlite'), { readOnly: true })
  try {
    assert.ok(
      !db
        .prepare('select data from studio_jobs')
        .all()
        .map((r) => JSON.parse(r.data))
        .some((j) => states.has(j.status) && j.status !== 'В плане'),
      'Production Studio busy; do not start next test',
    )
  } finally {
    db.close()
  }
}
try {
  for (let i = 0; i < 200 && !fs.existsSync(runtime) && server.exitCode === null; i++) await delay(50)
  assert.ok(fs.existsSync(runtime))
  info = JSON.parse(fs.readFileSync(runtime, 'utf8'))
  assert.equal(info.pid, server.pid)
  url = 'http://127.0.0.1:' + info.port
  control = (await call('unlock', { ticket: (await call('ticket', { secret: info.secret })).ticket })).control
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
  projectId = (await call('add', { path: project, members: [workerId] })).id
  for (const task of tasks) {
    idle()
    const before = files()
    const { id } = await call('studio', {
      action: 'create',
      project: projectId,
      roles: [workerId],
      provider: 'qwen',
      mode: 'STANDARD',
      title: task.title,
      description:
        'Файл: ' +
        task.file +
        '\n' +
        task.prompt +
        '\nНе меняй никакие другие файлы. Сверь только контракт данного этапа.',
      budget: 35000,
    })
    currentJob = id
    console.log('JOB_START', id, task.title)
    await call('studio', { action: 'run', id, confirm: true })
    const deadline = Date.now() + 180000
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
      unchanged = Object.keys({ ...before, ...after })
        .filter((k) => k !== task.file)
        .every((k) => before[k] === after[k])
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
    let exact = false,
      verifyError
    try {
      if (task.check) exact = after[task.file] !== undefined && task.check(after[task.file])
      else {
        let expected = normalized(before[task.file])
        for (const p of task.patches) {
          assert.equal(expected.split(p.from).length, 2)
          expected = expected.replace(p.from, () => p.to)
        }
        assert.ok(!inlineScripts(after[task.file]).failure)
        exact = normalized(after[task.file]) === expected
      }
    } catch (e) {
      verifyError = e.message
    }
    const complete = j.status === 'На проверке' && step.status === 'Завершён',
      pass = complete && unchanged && exact && local
    const r = {
      id,
      title: task.title,
      file: task.file,
      status: j.status,
      stepStatus: step.status,
      model: step.model,
      provider: step.provider,
      tokens: step.tokens,
      usage,
      local,
      unchanged,
      exact,
      pass,
      verifyError,
      files: step.files || [],
      seconds: (Date.parse(step.ended) - Date.parse(step.started)) / 1000,
      result: step.result || step.summary,
      events: events
        .filter((e) => ['start', 'file', 'tool', 'blocked', 'finish'].includes(e.type))
        .map((e) => ({ type: e.type, title: e.title, file: e.file, time: e.time })),
      falseCompletion: complete && (!unchanged || !exact),
    }
    results.push(r)
    currentJob = undefined
    report()
    console.log('JOB_RESULT', JSON.stringify(r))
    if (!pass) break
  }
} finally {
  report()
  if (server.exitCode === null) {
    const exited = once(server, 'exit')
    if (url && info?.secret) {
      if (currentJob && control) await call('studio', { action: 'stop', id: currentJob }).catch(() => {})
      await call('stop', { secret: info.secret }).catch(() => {})
    }
    if (server.exitCode === null) await Promise.race([exited, delay(2500)])
    if (server.exitCode === null) server.kill()
    await exited
  }
  console.log('REPORT', join(root, 'report.md'), results.filter((r) => r.pass).length + '/' + tasks.length)
}
