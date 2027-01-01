import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createStudio } from '../server/studio.ts'
import type { execute } from '../server/appServer.ts'
import type { Event } from '../shared.ts'
import { setImmediate } from 'node:timers/promises'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activity } from '../client/activity.ts'
import type { Row } from '../shared.ts'

function fixture(
  t: TestContext,
  run: typeof execute,
  root = process.cwd(),
  verify = async (_signal: AbortSignal) => '',
) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(
    "CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('one'),('server'),('client')",
  )
  const events: Event[] = []
  const store = {
    db,
    projects: new Map(
      ['one', 'server', 'client'].map((id) => [
        id,
        { id, path: id === 'one' ? root : join(process.cwd(), id) },
      ]),
    ),
    emit: (_: string, e: Event) => events.push(e),
  }
  const open = () => createStudio(store as any, () => {}, run, verify)
  const studio = open()
  const data = {
    action: 'create',
    project: 'one',
    roles: ['lead', 'dev', 'qa'],
    title: 'Проверка',
    description: 'Сложить числа',
  }
  const { id } = studio.command(data) as { id: string }
  return { studio, id, data, open, events, db, store }
}

test('Активная задача удерживает исходную папку, смена пути блокирует конфликтующий запуск', async (t) => {
  const { studio, data, store } = fixture(t, async (opt) => {
    await new Promise<void>((resolve) => opt.signal.addEventListener('abort', () => resolve()))
    return 'Прервано'
  })
  const a = (studio.command({ ...data, project: 'server', roles: ['dev'] }) as { id: string }).id
  const b = (studio.command({ ...data, project: 'client', roles: ['dev'] }) as { id: string }).id
  studio.command({ action: 'run', id: a, confirm: true })
  store.projects.get('server')!.path = store.projects.get('client')!.path
  assert.throws(() => studio.command({ action: 'run', id: b, confirm: true }), /пересекаются/)
  studio.command({ action: 'stop', id: a })
  await setImmediate()
  assert.equal(studio.running(), 0)
})

test('Следующий этап активной задачи не получает изменённую папку', async (t) => {
  let calls = 0
  const f = fixture(t, async () => {
    calls++
    f.store.projects.get('one')!.path = f.store.projects.get('client')!.path
    return 'Прочитано'
  })
  f.studio.command({ action: 'run', id: f.id, confirm: true })
  for (let i = 0; i < 5; i++) await setImmediate()
  const job = f.studio.snapshot().jobs.find((j) => j.id === f.id)!
  assert.equal(calls, 1)
  assert.equal(job.status, 'Ошибка')
  assert.match(job.error || '', /Путь активного проекта изменён/)
})

test('Каталог ролей мигрирует новые встроенные роли в существующую базу', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(
    'CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES(\'one\');CREATE TABLE studio_roles(id TEXT PRIMARY KEY,data TEXT);INSERT INTO studio_roles VALUES(\'lead\', \'{"id":"lead","name":"Старый руководитель","write":false,"instruction":"Старая инструкция"}\')',
  )
  const studio = createStudio(
    { db, projects: new Map([['one', { id: 'one', path: process.cwd() }]]), emit() {} } as any,
    () => {},
    async () => '',
  )
  const roles = studio.snapshot().roles
  assert.equal(
    roles.some((role) => role.id === 'fullstack' && role.name === 'Фуллстек-разработчик'),
    true,
  )
  assert.equal(
    roles.some((role) => role.id === 'docs' && role.name === 'Документатор'),
    true,
  )
  assert.equal(roles.find((role) => role.id === 'lead')?.name, 'Старый руководитель')
  studio.close()
  db.close()
})
test('Порядок, минимальные права, замороженные роли, дельты токенов, отдельная приёмка и перезапуск', async (t) => {
  const writes: boolean[] = []
  const { studio, id, events, open, data } = fixture(t, async (opt) => {
    writes.push(opt.write)
    opt.report({
      type: 'start',
      title: 'Старт',
      session: String(writes.length),
    })
    for (const total of [10, 10, 25]) opt.report({ type: 'usage', title: 'Токены', total })
    return 'Завершено'
  })
  studio.command({
    action: 'role',
    id: 'dev',
    name: 'Новый',
    instruction: 'Чтение',
    write: false,
  })
  assert.throws(() => studio.command({ ...data, roles: ['not-a-role'] }))
  assert.throws(() => studio.command({ action: 'run', id }))
  studio.command({ action: 'run', id, confirm: true })
  assert.throws(() => studio.command({ action: 'run', id, confirm: true }))
  await setImmediate()
  assert.deepEqual(writes, [false, true, false])
  assert.equal(
    events.reduce((a, e) => a + (e.usage?.total || 0), 0),
    75,
  )
  assert.equal(studio.snapshot().jobs[0].status, 'На проверке')
  studio.command({ action: 'accept', id })
  assert.equal(open().snapshot().jobs[0].status, 'Готово')
  assert.throws(() => studio.command({ action: 'run', id, confirm: true }))
})

test('ECO не принимает фиктивное событие записи и успешный tsc без вердикта', async (t) => {
  let calls = 0
  const { studio, data } = fixture(
    t,
    async (opt) => {
      calls++
      opt.report({ type: 'start', title: 'Старт', session: 'eco-' + calls })
      if (opt.write) opt.report({ type: 'file', title: 'Изменение файла', file: 'sample.ts' })
      return 'Готово'
    },
    process.cwd(),
    async () => '',
  )
  const { id } = studio.command({
    ...data,
    roles: ['dev', 'qa'],
    mode: 'ECO',
    finalReview: true,
  }) as { id: string }
  studio.command({ action: 'run', id, confirm: true })
  await setImmediate()
  const job = studio.snapshot().jobs.find((item) => item.id === id)!
  assert.equal(calls, 3)
  assert.equal(job.status, 'Заблокировано')
  assert.match(job.steps.at(-1)?.result || '', /^БЛОКИРОВКА/)
  assert.deepEqual(job.steps[0].files, ['sample.ts'])
})

test('Доработка очищает факты, а остановка проверки освобождает очередь', async (t) => {
  let attempts = 0
  let checks = 0
  const { studio, id } = fixture(
    t,
    async (opt) => {
      if (opt.write && !attempts++) {
        opt.report({ type: 'file', title: 'Файл', file: 'old.ts' })
        opt.report({ type: 'test', title: 'npm test', check: 'npm test · код 1' })
      }
      return 'Отчёт'
    },
    process.cwd(),
    async (signal) => {
      if (++checks === 1) return 'TS error'
      if (checks === 2) {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
        signal.throwIfAborted()
      }
      return ''
    },
  )
  const run = { action: 'run', id, confirm: true }
  studio.command(run)
  await setImmediate()
  const step = studio.snapshot().jobs[0].steps[1]
  assert.ok(step.checkpoint?.checks.includes('npm test · код 1'))
  studio.command({ ...run, note: 'Исправить' })
  await setImmediate()
  assert.equal(step.checkpoint, undefined)
  studio.command({ action: 'stop', id })
  await setImmediate()
  assert.equal(studio.running(), 0)
  assert.equal(studio.snapshot().jobs[0].status, 'Прервано')
  studio.command(run)
  await setImmediate()
  assert.deepEqual(step.files, undefined)
  assert.deepEqual(step.checks, ['TypeScript — пройдено'])
  assert.deepEqual(studio.snapshot().jobs[0].steps[1].checkpoint?.files, [])
})

test('ECO сохраняет выбранную модель и не сокращает составную задачу или доработку', async (t) => {
  const calls: unknown[] = []
  const { studio, data } = fixture(t, async (opt) => {
    calls.push([opt.model, opt.simple])
    return 'Отчёт'
  })
  studio.command({
    action: 'role',
    id: 'dev',
    name: 'Разработчик',
    instruction: 'Проверь результат',
    write: true,
    preferredModel: 'selected-model',
  })
  studio.command({ action: 'team', project: 'one', roles: ['codex:dev', 'qwen:dev'] })
  const { id } = studio.command({
    ...data,
    mode: 'ECO',
    provider: 'codex',
    roles: ['codex:dev'],
    title: 'Цвет',
    description: 'Измени цвет во всех файлах',
  }) as { id: string }
  studio.command({ action: 'run', id, confirm: true })
  await setImmediate()
  studio.command({ action: 'run', id, confirm: true, note: 'Добавь тесты' })
  await setImmediate()
  assert.deepEqual(calls, [
    ['selected-model', false],
    ['selected-model', false],
  ])
})

test('Одна правка Qwen запрещает запись другого текста даже в нужный файл', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-guard-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'page.txt')
  fs.writeFileSync(file, 'OLD')
  const { studio, data } = fixture(
    t,
    async () => {
      throw Error('cloud')
    },
    dir,
  )
  let turns = 0
  t.mock.method(globalThis, 'fetch', async (url: any) => {
    if (String(url).endsWith('/show'))
      return Response.json({ details: { family: 'qwen' }, capabilities: ['completion'] })
    const action = ++turns % 2 ? 'read' : 'replace'
    return Response.json({
      message: {
        content: JSON.stringify({
          action,
          path: 'page.txt',
          find: 'OLD',
          text: turns === 2 ? 'WRONG' : 'NEW',
        }),
      },
    })
  })
  for (const status of ['Заблокировано', 'На проверке', 'На проверке']) {
    const { id } = studio.command({
      ...data,
      title: 'Одна правка',
      mode: 'ECO',
      roles: ['dev'],
      provider: 'qwen',
      description: 'В файле page.txt замени строку «OLD» на «NEW»',
    }) as { id: string }
    studio.command({ action: 'run', id, confirm: true })
    await setImmediate()
    const job = studio.snapshot().jobs.find((j) => j.id === id)!
    assert.equal(job.status, status, job.error)
    assert.equal(fs.readFileSync(file, 'utf8'), status === 'Заблокировано' ? 'OLD' : 'NEW')
  }
  assert.equal(turns, 4)
})

test('Точная ECO-замена сверяет весь файл, повтор не вызывает выбранную модель', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-proof-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'page.txt')
  const before = 'one\r\nOLD\r\nthree'
  const after = 'one\r\nNEW\r\nthree'
  let calls = 0
  const { studio, data } = fixture(
    t,
    async (opt) => {
      calls++
      assert.equal(opt.simple, true)
      assert.equal(opt.write, false)
      assert.match(opt.prompt, /ПОДТВЕРЖДАЮ ЗАМЕНУ/)
      if (calls === 1) return 'ПОДТВЕРЖДАЮ ЗАМЕНУ'
      if (calls === 3) {
        fs.writeFileSync(file, before + ' extra')
        return 'ПОДТВЕРЖДАЮ ЗАМЕНУ'
      }
      return 'Выполнено'
    },
    dir,
  )
  const run = async () => {
    const { id } = studio.command({
      ...data,
      title: 'Одна правка',
      mode: 'ECO',
      roles: ['dev'],
      description: 'В файле page.txt замени строку «OLD» на «NEW»',
    }) as { id: string }
    studio.command({ action: 'run', id, confirm: true })
    await setImmediate()
    return studio.snapshot().jobs.find((j) => j.id === id)!
  }
  fs.writeFileSync(file, before)
  assert.deepEqual((await run()).steps[0].checkpoint?.files, ['page.txt'])
  assert.equal(fs.readFileSync(file, 'utf8'), after)
  assert.match((await run()).steps[0].result!, /уже установлена/)
  assert.equal(calls, 1)
  fs.writeFileSync(file, before)
  assert.equal((await run()).status, 'Заблокировано')
  assert.equal((await run()).status, 'Ошибка')
  assert.equal(fs.readFileSync(file, 'utf8'), before + ' extra')
  fs.writeFileSync(file, 'OLD\nOLD')
  assert.equal((await run()).status, 'Ошибка')
  assert.equal(calls, 3)
})

test('Остановка приёмщика прерывает ECO, продолжение повторяет только приёмку', async (t) => {
  let calls = 0
  const { studio, data } = fixture(t, async (opt) => {
    calls++
    if (calls === 3) {
      await new Promise<void>((resolve) => opt.signal.addEventListener('abort', () => resolve()))
      opt.signal.throwIfAborted()
    }
    return 'ПРИНЯТО. Проверено'
  })
  const { id } = studio.command({ ...data, mode: 'ECO', roles: ['dev', 'qa'], finalReview: true }) as {
    id: string
  }
  const run = { action: 'run', id, confirm: true }
  studio.command(run)
  await setImmediate()
  studio.command({ action: 'stop', id })
  await setImmediate()
  const job = studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(job.status, 'Прервано')
  assert.equal(studio.running(), 0)
  studio.command(run)
  await setImmediate()
  assert.equal(job.status, 'Готово')
  assert.deepEqual(
    job.steps.map((s) => s.attempt),
    [1, 1, 2],
  )
})

test('Противоречивый вердикт не завершает задачу', async (t) => {
  const { studio, data } = fixture(t, async (opt) =>
    opt.prompt.includes('итоговую приёмку') ? 'ПРИНЯТО частично. БЛОКИРОВКА' : 'OK',
  )
  const { id } = studio.command({ ...data, roles: ['dev', 'qa'], finalReview: true }) as { id: string }
  studio.command({ action: 'run', id, confirm: true })
  await setImmediate()
  assert.equal(studio.snapshot().jobs.find((j) => j.id === id)?.status, 'Заблокировано')
})
test('Остановка, продолжение с прерванного этапа и возврат разработчику', async (t) => {
  let n = 0
  const { studio, id } = fixture(t, async (opt) => {
    n++
    if (n === 2) await new Promise<void>((resolve) => opt.signal.addEventListener('abort', () => resolve()))
    return 'Готово'
  })
  const start = { action: 'run', id, confirm: true }
  studio.command(start)
  await setImmediate()
  studio.command({ action: 'stop', id })
  await setImmediate()
  assert.equal(studio.snapshot().jobs[0].status, 'Прервано')
  studio.command(start)
  await setImmediate()
  assert.equal(n, 4)
  assert.throws(() => studio.command(start))
  studio.command({ ...start, note: 'Проверить заново' })
  await setImmediate()
  assert.equal(n, 6)
  assert.equal(studio.snapshot().jobs[0].steps[0].attempt, 1)
})
test('Блокировка не выдаётся за успех, секреты удалены, нельзя принять сбой', async (t) => {
  const { studio, id } = fixture(t, async () => 'БЛОКИРОВКА. Нет файла')
  studio.command({ action: 'run', id, confirm: true })
  await setImmediate()
  assert.equal(studio.snapshot().jobs[0].status, 'Заблокировано')
  assert.throws(() => studio.command({ action: 'accept', id }))
  studio.command({
    action: 'role',
    name: 'Роль',
    instruction: 'password=PRIVATE123',
    write: false,
  })
  assert.doesNotMatch(JSON.stringify(studio.snapshot()), /PRIVATE123/)
})

test('Проверка всей группы до запуска, параллельная запись в разных папках, остановка одного', async (t) => {
  const started: string[] = []
  const { studio, id, data } = fixture(t, async (opt) => {
    started.push(opt.cwd)
    await new Promise<void>((resolve) => opt.signal.addEventListener('abort', () => resolve()))
    return 'Прервано'
  })
  const make = (project: string) =>
    (studio.command({ ...data, project, roles: ['dev'] }) as { id: string }).id
  const a = make('server'),
    b = make('client')
  const group = (...ids: string[]) => studio.command({ action: 'parallel', ids, confirm: true })
  assert.throws(() => group(a, b, id), /пересекаются/)
  assert.throws(() => group(a, a))
  assert.throws(() => group(a, 'missing'))
  assert.throws(() => studio.command({ action: 'parallel', ids: [a, b] }))
  assert.equal(started.length, 0)
  group(a, b)
  assert.equal(started.length, 2)
  assert.equal(studio.running(), 2)
  assert.throws(() => studio.command({ action: 'run', id, confirm: true }), /пересекаются/)
  studio.command({ action: 'stop', id: a })
  await setImmediate()
  assert.equal(studio.running(), 1)
  assert.equal(studio.snapshot().jobs.find((j) => j.id === b)?.status, 'В работе')
  studio.command({ action: 'stop', id: b })
  await setImmediate()
  assert.equal(studio.running(), 0)
})
test('Пересечение папок ловится при вложенном пути и не ловится у соседних папок', async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-nested-')))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const parent = join(base, 'work'),
    child = join(base, 'work', 'sub')
  fs.mkdirSync(child, { recursive: true })
  fs.mkdirSync(join(base, 'other'))
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(
    "CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('parent'),('child'),('other')",
  )
  const events: Event[] = []
  const store = {
    db,
    projects: new Map([
      ['parent', { id: 'parent', path: parent }],
      ['child', { id: 'child', path: child }],
      ['other', { id: 'other', path: join(base, 'other') }],
    ]),
    emit: (_: string, e: Event) => events.push(e),
  }
  const studio = createStudio(
    store as any,
    () => {},
    async () => '',
    async () => '',
  )
  const make = (project: string) =>
    (
      studio.command({
        action: 'create',
        project,
        roles: ['dev'],
        title: 'Запись',
        description: 'Сложить числа',
      }) as { id: string }
    ).id
  const a = make('parent'),
    b = make('child'),
    c = make('other')
  assert.throws(() => studio.command({ action: 'parallel', ids: [a, b], confirm: true }), /пересекаются/)
  studio.command({ action: 'parallel', ids: [a, c], confirm: true })
  studio.close()
  await setImmediate()
})
test('Совместное чтение, верхний предел и запрет записи во время чтения', async (t) => {
  const { studio, id, data } = fixture(t, async (opt) => {
    await new Promise<void>((resolve) => opt.signal.addEventListener('abort', () => resolve()))
    return ''
  })
  const ids = Array.from(
    { length: 5 },
    () => (studio.command({ ...data, roles: ['qa'] }) as { id: string }).id,
  )
  studio.command({ action: 'parallel', ids: ids.slice(0, 2), confirm: true })
  assert.throws(() => studio.command({ action: 'run', id, confirm: true }), /пересекаются/)
  studio.command({ action: 'parallel', ids: ids.slice(2, 4), confirm: true })
  assert.throws(() => studio.command({ action: 'run', id: ids[4], confirm: true }), /четырёх/)
  studio.close()
  await setImmediate()
})
test('Шкала разделяет попытки, обрезает период и суммирует пересечения без простоя', () => {
  const row = (ms: number, type: string, session = 'a') =>
    ({
      key: String(ms),
      session,
      type,
      time: new Date(ms).toISOString(),
      role: 'QA',
      project: 'one',
    }) as Row
  const events = [
    row(10, 'start'),
    row(30, 'stop'),
    row(60, 'start'),
    row(70, 'start', 'b'),
    row(90, 'finish'),
  ].reverse()
  const { loads, rows } = activity(events, [], 100, 20)
  assert.equal(rows.length, 3)
  assert.deepEqual(loads, [['QA', { count: 3, ms: 70, live: 1 }]])
  assert.equal(activity(events, [], 100, 95).rows.length, 1)
})

const proposal = JSON.stringify({
  summary: 'Проверить и исправить',
  steps: [
    { role: 'qa', task: 'Проверка A', after: [] },
    { role: 'qa', task: 'Проверка B', after: [] },
    { role: 'dev', task: 'Исправить', after: [1, 2], write: false },
    { role: 'qa', task: 'Проверить итог', after: [3], write: true },
  ],
})
test('Руководитель ждёт утверждения актуальной версии, два чтения параллельно, запись отдельно, итог', async (t) => {
  let n = 0,
    running = 0,
    peak = 0
  const { studio, data, open, events } = fixture(t, async (opt) => {
    const call = ++n
    opt.report({ type: 'start', session: 'session-' + call, title: 'Начало' })
    if (call <= 2) {
      assert.equal(opt.write, false)
      return proposal
    }
    running++
    peak = Math.max(peak, running)
    if (call === 5) {
      assert.equal(running, 1)
      assert.equal(opt.write, true)
      assert.match(opt.prompt, /Итог 3/)
      assert.match(opt.prompt, /Итог 4/)
    } else assert.equal(opt.write, false)
    await setImmediate()
    running--
    return 'Итог ' + call
  })
  const { id } = studio.command({ ...data, action: 'plan', confirm: true }) as { id: string }
  await setImmediate()
  const job = () => studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(job().status, 'На утверждении')
  assert.equal(n, 1)
  assert.throws(() => studio.command({ action: 'run', confirm: true, id }))
  assert.throws(() => studio.command({ action: 'accept', id }))
  const approve = { action: 'approve', confirm: true, id, revision: job().plan!.revision }
  studio.command({ action: 'replan', id, note: 'Уточнить', confirm: true })
  await setImmediate()
  assert.throws(() => studio.command(approve))
  const resumed = open()
  resumed.command({ ...approve, revision: job().plan!.revision })
  for (let i = 0; i < 8; i++) await setImmediate()
  const final = resumed.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(peak, 2)
  assert.equal(n, 6)
  assert.equal(final.status, 'На проверке')
  assert.match(final.plan!.report!, /Итог 6/)
  assert.equal(new Set(events.filter((e) => e.type === 'finish').map((e) => e.session)).size, 6)
  assert.deepEqual(
    events
      .filter((e) => e.type === 'finish')
      .map((e) => e.stageIndex)
      .sort(),
    [0, 0, 1, 2, 3, 4],
  )
  resumed.command({ action: 'accept', id })
  assert.equal(final.status, 'Готово')
})
test('Некорректный план, неизвестные роли и циклы не запускают исполнителей', async (t) => {
  const variants = [
    'нет JSON',
    JSON.stringify({ summary: 'План', steps: [{ role: 'dev', task: 'Запись', after: [] }] }),
    JSON.stringify({ summary: 'План', steps: [{ role: 'qa', task: 'Цикл', after: [1] }] }),
  ]
  const { studio, data } = fixture(t, async () => variants.shift()!)
  for (let i = 0; i < 3; i++) {
    const { id } = studio.command({ ...data, roles: ['qa'], action: 'plan', confirm: true }) as { id: string }
    await setImmediate()
    assert.equal(studio.snapshot().jobs.find((j) => j.id === id)?.status, 'Ошибка')
    assert.throws(() => studio.command({ action: 'approve', confirm: true, id }))
  }
})
test('Блокировка в параллельной группе удерживает запись, продолжение сохраняет успешные шаги', async (t) => {
  let tries = 0,
    writes = 0
  const { studio, data } = fixture(t, async (opt) => {
    if (opt.prompt.includes('Верни только JSON')) return proposal
    if (opt.write) writes++
    if (opt.prompt.includes('плана: Проверка B') && !tries++) return 'БЛОКИРОВКА. Нужен контекст'
    return 'Проверено'
  })
  const { id } = studio.command({ ...data, action: 'plan', confirm: true }) as { id: string }
  await setImmediate()
  const job = () => studio.snapshot().jobs.find((j) => j.id === id)!
  studio.command({ action: 'approve', id, revision: job().plan!.revision, confirm: true })
  await setImmediate()
  assert.equal(job().status, 'Заблокировано')
  assert.equal(writes, 0)
  studio.command({ action: 'run', id, note: 'Повторить', confirm: true })
  await setImmediate()
  assert.equal(job().status, 'На проверке')
  assert.equal(writes, 1)
  assert.equal(job().steps[1].attempt, 1)
  assert.equal(job().steps[2].attempt, 2)
})

test('Остановка утверждённого плана прерывает обе проверки, продолжение не повторяет анализ', async (t) => {
  let count = 0,
    stops = 0
  const { studio, data } = fixture(t, async (opt) => {
    count++
    if (count === 1) return proposal
    if (count <= 3)
      await new Promise<void>((resolve) =>
        opt.signal.addEventListener('abort', () => {
          stops++
          resolve()
        }),
      )
    return 'Выполнено'
  })
  const { id } = studio.command({ ...data, action: 'plan', confirm: true }) as { id: string }
  const current = () => studio.snapshot().jobs.find((j) => j.id === id)!
  await setImmediate()
  studio.command({ action: 'approve', id, revision: current().plan!.revision, confirm: true })
  assert.equal(count, 3)
  studio.command({ action: 'stop', id })
  await setImmediate()
  assert.equal(stops, 2)
  assert.equal(current().status, 'Прервано')
  assert.deepEqual(
    current()
      .steps.slice(1, 3)
      .map((s) => s.status),
    ['Прервано', 'Прервано'],
  )
  studio.command({ action: 'run', id, confirm: true })
  await setImmediate()
  assert.equal(current().status, 'На проверке')
  assert.equal(current().steps[0].attempt, 1)
  assert.equal(count, 7)
})
test('Бюджет останавливает задачу и позволяет продолжить после увеличения', async (t) => {
  let calls = 0
  const { studio, data } = fixture(t, async (opt) => {
    calls++
    opt.report({ type: 'start', title: 'Старт', session: 'budget-' + calls })
    opt.report({
      type: 'usage',
      title: 'Токены',
      total: 40,
      input: 28,
      cached: 12,
      output: 12,
      reasoning: 4,
    })
    if (opt.signal.aborted) return 'остановлено'
    return 'Готово'
  })
  const { id } = studio.command({
    ...data,
    title: 'Лимит',
    description: 'Остановиться по бюджету',
    roles: ['dev'],
    mode: 'ECO',
    budget: 30,
  }) as { id: string }
  const job = () => studio.snapshot().jobs.find((j) => j.id === id)!
  studio.command({ action: 'run', id, confirm: true })
  await setImmediate()
  assert.equal(calls, 1)
  assert.equal(job().status, 'Лимит токенов')
  assert.ok((job().steps[0].tokens || 0) >= 30)
  assert.equal(job().mode, 'ECO')
  assert.throws(() => studio.command({ action: 'run', id, confirm: true, budget: 30 }))
  studio.command({ action: 'run', id, confirm: true, budget: 100 })
  await setImmediate()
  assert.equal(calls, 2)
  assert.equal(job().status, 'На проверке')
  assert.ok(job().optimization?.length)
})

test('Отключённая Ollama не приводит к запуску Codex и списанию облачных токенов', async (t) => {
  let requests = 0
  const { studio, data, events } = fixture(t, async () => {
    requests++
    return 'cloud'
  })
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('offline')
  })
  const { id } = studio.command({ ...data, provider: 'qwen', roles: ['qa'] }) as { id: string }
  studio.command({ action: 'run', confirm: true, id })
  await setImmediate()
  const j = studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(j.status, 'Ошибка')
  assert.match(j.error || '', /Ollama/)
  assert.equal(requests, 0)
  assert.equal(mock.mock.callCount(), 1)
  assert.ok(events.every((e) => !e.usage))
  assert.throws(() => studio.command({ ...data, provider: 'unknown' }))
})

test('Именная команда разделена по проектам. После редактирования сохраняются история и маршруты GPT/Qwen', async (t) => {
  let codex = 0
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-edit-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(join(root, 'sample.txt'), 'AAAA '.repeat(2700) + 'OLD')
  const actions = [
    { action: 'read', find: 'OLD' },
    { action: 'read', find: 'OLD' },
    { action: 'replace', find: 'OLD', text: 'NEW' },
    { action: 'finish', text: 'Локальный результат' },
  ]
  const { studio, open, data, events } = fixture(
    t,
    async (opt) => {
      codex++
      assert.equal(opt.write, false)
      if (codex === 2) assert.match(opt.prompt, /Локальный результат/)
      opt.report({ type: 'start', title: 'GPT', session: 'gpt-session' + codex, model: 'gpt-test' })
      opt.report({ type: 'usage', title: 'GPT', total: 11, input: 9, output: 2 })
      return 'ПРИНЯТО. Проверено'
    },
    root,
  )
  const request = t.mock.method(globalThis, 'fetch', async (url: any) =>
    String(url).endsWith('/show')
      ? Response.json({ details: { family: 'qwen3moe' }, capabilities: ['completion'] })
      : Response.json({
          message: {
            content: JSON.stringify({ text: '', find: '', path: 'sample.txt', ...actions.shift() }),
          },
          prompt_eval_count: 8,
          eval_count: 2,
        }),
  )
  const roles = ['qwen:dev', 'codex:qa', 'codex:lead']
  studio.command({ action: 'team', project: 'one', roles })
  studio.command({ action: 'team', project: 'client', roles: [] })
  assert.throws(() => studio.command({ ...data, roles, provider: 'qwen' }))
  assert.throws(() => studio.command({ ...data, roles: ['codex:dev'], provider: 'codex' }))
  assert.throws(() => studio.command({ ...data, project: 'client', roles: ['qwen:dev'], provider: 'qwen' }))
  const { id } = studio.command({ ...data, roles: roles.slice(0, 2), provider: 'codex' }) as { id: string }
  studio.command({ action: 'run', id, confirm: true })
  await setImmediate()
  const j = studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(j.status, 'На проверке', j.error)
  assert.equal(codex, 1)
  assert.equal(request.mock.callCount(), 5)
  assert.ok(fs.readFileSync(join(root, 'sample.txt'), 'utf8').endsWith('NEW'))
  const body = JSON.parse((request.mock.calls[3].arguments as any)[1].body)
  assert.ok(body.format.properties.action.enum.includes('replace'))
  assert.match(body.messages.find((m: any) => m.content.includes('AAAA')).content, /OLD/)
  assert.deepEqual(
    events.filter((e) => e.type === 'start').map((e) => [e.name, e.workerId]),
    [
      ['Тимур', 'qwen:dev'],
      ['Злата', 'codex:qa'],
    ],
  )
  assert.deepEqual(
    events.filter((e) => e.type === 'usage').map((e) => [e.usage?.total, e.localUsage?.total]),
    [
      [undefined, 10],
      [undefined, 10],
      [undefined, 10],
      [undefined, 10],
      [11, undefined],
    ],
  )
  studio.command({ action: 'team', project: 'one', roles: ['qwen:qa'] })
  const saved = open().snapshot()
  assert.deepEqual(saved.teams.one, ['qwen:qa'])
  assert.deepEqual(saved.teams.client, [])
  assert.deepEqual(
    saved.jobs.find((j) => j.id === id)!.steps.map((s) => s.person),
    ['Тимур', 'Злата'],
  )
})
test('Qwen не передаёт пустую реализацию на проверку и не запускает следующие этапы', async (t) => {
  const { studio, data, events } = fixture(t, async () => {
    throw Error('cloud')
  })
  const mock = t.mock.method(globalThis, 'fetch', async (url: any) =>
    Response.json(
      String(url).endsWith('/show')
        ? { details: { family: 'qwen3moe' }, capabilities: ['completion'] }
        : {
            message: {
              content: JSON.stringify({ action: 'finish', text: 'Всё готово', find: '', path: '' }),
            },
          },
    ),
  )
  const { id } = studio.command({ ...data, roles: ['dev', 'qa'], provider: 'qwen' }) as { id: string }
  studio.command({ action: 'run', confirm: true, id })
  await setImmediate()
  const j = studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(j.status, 'Заблокировано')
  assert.match(j.error || '', /не изменил файлы/)
  assert.equal(mock.mock.callCount(), 3)
  assert.equal(events.filter((e) => e.type === 'start').length, 1)
  assert.ok(!events.some((e) => e.type === 'finish'))
})
test('Ошибка типов блокирует проверяющих и возвращается разработчику при доработке', async (t) => {
  let failed = true
  const prompts: string[] = []
  const { studio, data } = fixture(
    t,
    async (opt) => {
      prompts.push(opt.prompt)
      return 'Готово'
    },
    process.cwd(),
    async () => (failed ? 'server/example.ts(1,1): error TS1308' : ''),
  )
  const { id } = studio.command({ ...data, roles: ['dev', 'qa'] }) as { id: string }
  studio.command({ action: 'run', confirm: true, id })
  await setImmediate()
  const current = () => studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(current().status, 'Заблокировано')
  assert.match(current().error || '', /TS1308/)
  assert.equal(prompts.length, 1)
  failed = false
  studio.command({ action: 'run', confirm: true, id, note: 'Исправить' })
  await setImmediate()
  assert.match(prompts[1], /TS1308/)
  assert.equal(current().status, 'На проверке')
  assert.equal(current().steps[0].typeChecked, true)
})
test('Повтор чтения не расходует весь лимит и оставляет причину в журнале', async (t) => {
  const { studio, data, events } = fixture(t, async () => {
    throw Error('cloud')
  })
  const mock = t.mock.method(globalThis, 'fetch', async (url: any) =>
    Response.json(
      String(url).endsWith('/show')
        ? { details: { family: 'qwen3moe' }, capabilities: ['completion'] }
        : {
            message: {
              content: JSON.stringify({ action: 'read', text: '', find: '', path: 'workers.ts' }),
            },
          },
    ),
  )
  const { id } = studio.command({ ...data, roles: ['dev', 'qa'], provider: 'qwen' }) as { id: string }
  studio.command({ action: 'run', confirm: true, id })
  await setImmediate()
  const j = studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(j.status, 'Заблокировано')
  assert.match(j.error || '', /Повторное чтение/)
  assert.equal(mock.mock.callCount(), 5)
  assert.ok(events.some((e) => e.title.includes('Повторное чтение')))
  const req = JSON.parse((mock.mock.calls[3].arguments as any)[1].body)
  assert.equal(req.messages.at(-2).role, 'assistant')
  assert.ok(!req.format.properties.action.enum.includes('read'))
  assert.ok(req.format.properties.action.enum.includes('replace'))
})
test('Ручная задача без руководителя останавливается на ошибке исполнителя и продолжается с него', async (t) => {
  const prompts: string[] = []
  let failure = true
  const { studio, data } = fixture(t, async (opt) => {
    prompts.push(opt.prompt)
    if (prompts.length === 2 && failure) throw Error('Нет ответа модели')
    return 'ПРИНЯТО. Этап проверен'
  })
  const roles = ['codex:dev', 'codex:qa', 'codex:lead']
  studio.command({ action: 'team', project: 'one', roles })
  const { id } = studio.command({ ...data, roles: roles.slice(0, 2), provider: 'codex' }) as { id: string }
  const current = () => studio.snapshot().jobs.find((j) => j.id === id)!
  studio.command({ action: 'run', confirm: true, id })
  await setImmediate()
  assert.deepEqual(
    current().steps.map((s) => s.roleId),
    ['dev', 'qa'],
  )
  assert.equal(current().status, 'Ошибка')
  assert.match(current().error || '', /Нет ответа модели/)
  assert.equal(prompts.length, 2)
  failure = false
  studio.command({ action: 'run', confirm: true, id, note: 'Повтори проверку' })
  await setImmediate()
  assert.equal(prompts.length, 3)
  assert.equal(current().status, 'На проверке')
  assert.match(prompts[2], /Повтори проверку/)
})
test('Отдельно выбранный руководитель составляет план один раз, исполнители запускаются после утверждения', async (t) => {
  let n = 0
  const { studio, data } = fixture(t, async () =>
    ++n === 1
      ? JSON.stringify({
          summary: 'План',
          steps: [
            { role: 'codex:qa', task: 'Проверить', after: [] },
            { role: 'codex:review', task: 'Оценить', after: [] },
          ],
        })
      : 'Отчёт',
  )
  const roles = ['codex:lead', 'codex:qa', 'codex:review']
  studio.command({ action: 'team', project: 'one', roles })
  const { id } = studio.command({
    ...data,
    action: 'plan',
    confirm: true,
    roles: roles.slice(1),
    planner: roles[0],
    provider: 'codex',
  }) as {
    id: string
  }
  await setImmediate()
  const current = () => studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(current().status, 'На утверждении')
  assert.equal(n, 1)
  assert.deepEqual(
    current().steps.map((s) => s.roleId),
    ['lead', 'qa', 'review'],
  )
  studio.command({ action: 'approve', confirm: true, id, revision: current().plan!.revision })
  await setImmediate()
  assert.equal(current().status, 'На проверке')
  assert.equal(n, 3)
})

test('Старая незавершённая задача продолжает работу без автопроверки и сохраняет расход', async (t) => {
  let runs = 0
  const { studio, data, open, db } = fixture(t, async () => {
    runs++
    return 'Отчёт исполнителя'
  })
  const { id } = studio.command({ ...data, roles: ['lead', 'qa'] }) as { id: string }
  const old = studio.snapshot().jobs.find((j) => j.id === id)!
  const [lead, qa] = old.steps
  old.steps = [
    { ...lead, supervision: 'start', status: 'Завершён', tokens: 10 },
    qa,
    { ...lead, supervision: 'review' },
  ]
  old.index = 1
  old.status = 'Прервано'
  db.prepare('UPDATE studio_jobs SET data=? WHERE id=?').run(JSON.stringify(old), id)
  studio.close()
  const reopened = open()
  const current = () => reopened.snapshot().jobs.find((j) => j.id === id)!
  assert.deepEqual(
    current().steps.map((step) => step.id),
    ['qa'],
  )
  assert.equal(current().priorSupervisionTokens, 10)
  reopened.command({ action: 'run', confirm: true, id })
  await setImmediate()
  assert.equal(runs, 1)
  assert.equal(current().status, 'На проверке')
})

test('GPT планирует работу исполнителя Kimi Code в смешанной команде', async (t) => {
  const { studio, data } = fixture(t, async (opt) => {
    assert.equal(opt.write, false)
    return JSON.stringify({
      summary: 'Изменить проект',
      steps: [{ role: 'kimi-code:dev', task: 'Реализовать изменение', after: [] }],
    })
  })
  const planner = 'codex:lead'
  const roles = ['kimi-code:dev']
  studio.command({ action: 'team', project: 'one', roles: [planner, ...roles] })
  const { id } = studio.command({
    ...data,
    action: 'plan',
    confirm: true,
    roles,
    planner,
    provider: 'kimi-code',
  }) as { id: string }
  await setImmediate()
  const plan = studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(plan.status, 'На утверждении', plan.error)
  assert.deepEqual(
    plan.steps.map((step) => step.provider),
    ['codex', 'kimi-code'],
  )
})

test('Первый агент возвращается один раз для итоговой приёмки без прав записи', async (t) => {
  const calls: { write: boolean; prompt: string }[] = []
  const { studio, data } = fixture(t, async ({ write, prompt }) => {
    calls.push({ write, prompt })
    return calls.length === 3 ? 'ПРИНЯТО. Критерии подтверждены.' : 'Отчёт с результатом'
  })
  assert.throws(() => studio.command({ ...data, roles: ['lead'], finalReview: true }), /двух участников/)
  const { id } = studio.command({ ...data, roles: ['lead', 'dev'], finalReview: true }) as { id: string }
  studio.command({ action: 'run', confirm: true, id })
  await setImmediate()
  const job = studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(job.status, 'Готово')
  assert.deepEqual(
    job.steps.map((s) => s.id),
    ['lead', 'dev', 'lead'],
  )
  assert.deepEqual(
    calls.map((s) => s.write),
    [false, true, false],
  )
  assert.match(calls[2].prompt, /Отчёт с результатом/)
})

test('Финальная приёмка плана ждёт утверждения и требует явного вердикта', async (t) => {
  let runs = 0
  const { studio, data } = fixture(t, async () => {
    if (++runs === 1)
      return JSON.stringify({
        summary: 'План',
        steps: [
          { role: 'qa', task: 'Проверить', after: [] },
          { role: 'review', task: 'Сверить', after: [] },
        ],
      })
    return 'Отчёт без итогового вердикта'
  })
  const { id } = studio.command({
    ...data,
    action: 'plan',
    confirm: true,
    roles: ['qa', 'review'],
    finalReview: true,
  }) as { id: string }
  await setImmediate()
  const current = () => studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(current().status, 'На утверждении')
  assert.equal(runs, 1)
  assert.deepEqual(current().steps.at(-1)?.after, [1, 2])
  studio.command({ action: 'approve', id, confirm: true, revision: current().plan?.revision })
  await setImmediate()
  assert.equal(runs, 4)
  assert.equal(current().status, 'Заблокировано')
  assert.match(current().error || '', /не подтвердил критерии/)
})

test('Утверждённый этап readOnly ограничивает разработчика без изменения роли', async (t) => {
  const calls: boolean[] = []
  const { studio, data } = fixture(t, async (opt) => {
    calls.push(opt.write)
    if (opt.prompt.includes('Верни только JSON'))
      return JSON.stringify({
        summary: 'Проверить',
        steps: [
          { role: 'dev', task: 'Сверить результат', readOnly: true, after: [] },
          { role: 'dev', task: 'Проверь результат в режиме чтения. Отчёт.', after: [1] },
        ],
      })
    assert.match(opt.prompt, /Режим этапа: только чтение/)
    assert.match(opt.prompt, /только текущий контракт/)
    return 'Проверено'
  })
  const { id } = studio.command({ ...data, action: 'plan', confirm: true }) as { id: string }
  await setImmediate()
  const current = () => studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(current().status, 'На утверждении')
  assert.deepEqual(
    current()
      .steps.slice(1)
      .map((s) => s.write),
    [false, false],
  )
  assert.equal(current().plan!.pool.find((r) => r.id === 'dev')!.write, true)
  studio.command({ action: 'approve', id, revision: current().plan!.revision, confirm: true })
  await setImmediate()
  assert.equal(current().status, 'На проверке')
  assert.deepEqual(calls, [false, false, false])
})
