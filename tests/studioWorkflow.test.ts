import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createStudio } from '../server/studio.ts'
import { bindKimiKey } from '../server/kimi.ts'
import type { createStore } from '../server/store.ts'
import type { execute } from '../server/appServer.ts'
import type { Event, Job } from '../shared.ts'
import {
  providerDisclosure,
  validBudgetExtension,
  diagnosticTask,
  planEconomyWarnings,
} from '../client/studioFormat.ts'

async function until(predicate: () => boolean) {
  for (let n = 0; n < 300; n++) {
    if (predicate()) return
    await delay(10)
  }
  assert.fail('Workflow did not reach expected state')
}

test('Launch confirmation lists every selected provider and budget removal is explicit', () => {
  const mixed = { steps: ['codex', 'qwen', 'kimi-code', 'kimi'].map((provider) => ({ provider })) } as Job
  const message = providerDisclosure([mixed])
  for (const name of ['Codex', 'Qwen', 'API Moonshot', 'Kimi Code CLI']) assert.ok(message.includes(name))
  assert.match(message, /не входят в бюджет/)
  assert.match(message, /50 действий \/ 5 мин/)
  assert.match(message, /80 действий \/ 10 мин/)
  assert.equal(validBudgetExtension('0', 50), true)
  assert.equal(validBudgetExtension('51', 50), true)
  for (const invalid of ['', '50', '1', '-1', '1.5']) assert.equal(validBudgetExtension(invalid, 50), false)
})

function fixture(t: TestContext, run: typeof execute) {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-workflow-')))
  const root = join(base, 'project')
  fs.mkdirSync(root)
  const second = join(base, 'second')
  fs.mkdirSync(second)
  const events: Event[] = []
  let db: DatabaseSync | undefined
  let studio: ReturnType<typeof createStudio> | undefined
  const close = () => {
    studio?.close()
    db?.close()
    studio = undefined
    db = undefined
  }
  t.after(() => {
    close()
    fs.rmSync(base, { recursive: true, force: true })
  })
  function open() {
    db = new DatabaseSync(join(base, 'workflow.sqlite'))
    db.exec(
      "CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY); INSERT OR IGNORE INTO projects VALUES('one'),('two')",
    )
    const store = {
      db,
      projects: new Map([
        ['one', { id: 'one', path: root }],
        ['two', { id: 'two', path: second }],
      ]),
      emit: (_: string, event: Event) => events.push(event),
    } as unknown as ReturnType<typeof createStore>
    studio = createStudio(
      store,
      () => {},
      run,
      async () => '',
    )
    return studio
  }
  return { root, second, events, open, close }
}

test('Qwen fullstack исправляет ошибку docs/ один раз, не трогает документацию и передаёт результат', async (t) => {
  const f = fixture(t, async () => 'Документация проверена')
  const studio = f.open()
  const roles = ['qwen:fullstack', 'codex:docs']
  studio.saveTeam('one', roles)
  const replies = [
    action('create', 'bad', 'docs/'),
    action('blocked', 'Путь docs/ недопустим'),
    action('create', 'bad', 'README.md'),
    action('create', '<button>OK</button>', 'index.html'),
    action('finish', 'Выполнено'),
  ]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url).endsWith('/show'))
      return Response.json({ details: { family: 'qwen2' }, capabilities: ['completion'] })
    assert.match(String(init.body), /Документацией займётся другой агент/)
    return qwenReply(replies.shift()!)
  })
  const { id } = studio.command({
    action: 'create',
    project: 'one',
    provider: 'codex',
    roles,
    title: 'Кнопка',
    description: 'Добавить кнопку',
  }) as { id: string }
  studio.command({ action: 'run', id, confirm: true })
  await until(() => !studio.running())
  const j = studio.snapshot().jobs[0]
  assert.equal(j.status, 'На проверке', j.error)
  assert.deepEqual(fs.readdirSync(f.root), ['index.html'])
  assert.equal(f.events.filter((e) => e.title.includes('Повтор Qwen')).length, 1)
  assert.equal(j.steps[0].tokens, 50)
})

test('Пустой результат fullstack блокирует очередь, разбор руководителем требует отдельного запуска', async (t) => {
  let calls = 0
  const f = fixture(t, async () => {
    calls++
    return 'План'
  })
  const studio = f.open()
  const roles = ['codex:lead', 'qwen:fullstack', 'codex:qa']
  studio.saveTeam('one', roles)
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    String(url).endsWith('/show')
      ? Response.json({ details: { family: 'qwen2' }, capabilities: ['completion'] })
      : qwenReply(action('finish', 'Готово')),
  )
  const { id } = studio.command({
    action: 'create',
    project: 'one',
    provider: 'codex',
    roles,
    title: 'Пример',
    description: 'Добавить кнопку',
  }) as { id: string }
  studio.command({ action: 'run', id, confirm: true })
  await until(() => !studio.running())
  const j = studio.snapshot().jobs[0]
  assert.equal(j.status, 'Заблокировано')
  assert.match(j.error!, /не изменил файлы/)
  const draft = diagnosticTask(j)!
  assert.throws(
    () => studio.command({ ...draft, roles: ['qwen:fullstack'], provider: 'qwen' }),
    /без права записи/,
  )
  assert.deepEqual(draft.roles, ['codex:lead'])
  assert.match(draft.description, /не изменил файлы/)
  studio.command(draft)
  const diagnosis = studio.snapshot().jobs.find((other) => other.id !== id)!
  assert.equal(diagnosis.status, 'В плане')
  assert.equal(diagnosis.steps[0].write, false)
  assert.equal(calls, 1)
  assert.equal(j.status, 'Заблокировано')
})

test('План не выдаёт документацию за реализацию и не навязывает запись при анализе', async (t) => {
  const f = fixture(t, async (opt) =>
    JSON.stringify({
      summary: 'План',
      steps: opt.prompt.includes('Только анализ')
        ? [{ role: 'qa', task: 'Сверить', after: [] }]
        : [
            { role: 'docs', task: 'Описать', after: [] },
            { role: 'qa', task: 'Сверить', after: [1] },
          ],
    }),
  )
  const studio = f.open()
  const plan = async (description: string) => {
    const { id } = studio.command({
      action: 'plan',
      confirm: true,
      project: 'one',
      title: 'Пример',
      description,
      roles: ['docs', 'fullstack', 'qa'],
    }) as { id: string }
    await until(() => !studio.running())
    return studio.snapshot().jobs.find((j) => j.id === id)!
  }
  const implementation = await plan('Добавить кнопку на страницу, остальное оставить без изменений')
  assert.deepEqual(
    implementation.steps.map((s) => s.id),
    ['lead', 'fullstack', 'docs', 'qa'],
  )
  assert.deepEqual(implementation.steps.at(-1)?.after, [1, 2])
  const analysis = await plan('Только анализ страницы. Проверь, как добавить кнопку')
  assert.deepEqual(
    analysis.steps.map((s) => s.id),
    ['lead', 'qa'],
  )
})

test('Доработка остановившегося этапа Qwen сохраняет готовую зависимость и не повторяет платный план', async (t) => {
  const role = 'qwen:fullstack',
    planner = 'codex:lead'
  let plans = 0
  const f = fixture(t, async () => {
    plans++
    return JSON.stringify({
      summary: 'Два файла',
      steps: [
        { role, task: 'Файл: one.txt\nПервый', after: [] },
        { role, task: 'Файл: two.txt\nВторой', after: [1] },
      ],
    })
  })
  const studio = f.open()
  studio.saveTeam('one', [planner, role])
  const replies = [
    action('create', '1', 'one.txt'),
    action('finish', '1'),
    action('blocked', 'Нужно уточнение'),
    action('create', '2', 'two.txt'),
    action('finish', '2'),
  ]
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    url.endsWith('/show')
      ? Response.json({ details: { family: 'qwen35' }, capabilities: ['completion'] })
      : qwenReply(replies.shift()!),
  )
  const { id } = studio.command({
    action: 'plan',
    project: 'one',
    title: 'Пример',
    description: 'Два файла',
    planner,
    roles: [role],
    provider: 'qwen',
    confirm: true,
  }) as { id: string }
  const job = () => studio.snapshot().jobs.find((j) => j.id === id)!
  await until(() => !studio.running())
  studio.command({ action: 'approve', id, revision: job().plan!.revision, confirm: true })
  await until(() => !studio.running())
  assert.equal(job().status, 'Заблокировано')
  studio.command({ action: 'run', id, note: 'Запиши 2', confirm: true })
  await until(() => !studio.running())
  assert.equal(job().status, 'На проверке')
  assert.equal(plans, 1)
  assert.deepEqual(
    job().steps.map((s) => s.attempt),
    [1, 1, 2],
  )
  assert.equal(fs.readFileSync(join(f.root, 'two.txt'), 'utf8'), '2')
})

test('Ошибка встроенного JavaScript блокирует приёмку до вызова QA', async (t) => {
  const f = fixture(t, async () => assert.fail('Модель не должна вызываться'))
  fs.writeFileSync(join(f.root, 'index.html'), '<script>const broken = ;</script>')
  const studio = f.open()
  const { id } = studio.command({
    action: 'create',
    project: 'one',
    roles: ['qa'],
    title: 'QA',
    description: 'Проверить страницу',
  }) as { id: string }
  studio.command({ action: 'run', id, confirm: true })
  await until(() => !studio.running())
  const j = studio.snapshot().jobs[0]
  assert.equal(j.status, 'Заблокировано')
  assert.match(j.error!, /синтаксическая ошибка/)
  assert.ok(j.steps[0].checkpoint?.checks.length)
})

const action = (action: string, text: string, path = '') => JSON.stringify({ action, text, path, find: '' })
const qwenReply = (content: string) =>
  Response.json({ message: { content }, prompt_eval_count: 8, eval_count: 2 })
const kimiReply = (content: string, total: number) =>
  Response.json({
    choices: [{ message: { content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: total - 1, completion_tokens: 1 },
  })

test('Mixed workflow: approval, real file, restart, budget, resume and final acceptance', async (t) => {
  let codex = 0
  const f = fixture(t, async (opt) => {
    codex++
    assert.equal(opt.write, false)
    opt.report({ type: 'start', title: 'GPT fixture', session: 'gpt-' + codex })
    opt.report({ type: 'usage', title: 'Usage', total: 10 })
    if (codex === 1)
      return JSON.stringify({
        summary: 'Create and review',
        steps: [
          { role: 'qwen:dev', task: 'Create artifact', after: [] },
          { role: 'kimi:qa', task: 'Review artifact', after: [1] },
        ],
      })
    assert.equal(fs.readFileSync(join(f.root, 'result.txt'), 'utf8'), 'WORKFLOW_OK')
    assert.match(opt.prompt, /Kimi review complete/)
    return 'ПРИНЯТО. Verified'
  })
  bindKimiKey(() => 'fixture-key')
  t.after(() => bindKimiKey(() => ''))
  let qwenCalls = 0,
    kimiCalls = 0,
    interrupted = false
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (String(url).endsWith('/show'))
      return Response.json({ details: { family: 'qwen' }, capabilities: ['completion'] })
    if (String(url).endsWith('/chat')) {
      qwenCalls++
      return qwenReply(
        qwenCalls === 1
          ? action('create', 'WORKFLOW_OK', 'result.txt')
          : action('finish', 'Artifact created'),
      )
    }
    assert.match(String(url), /\/chat\/completions$/)
    kimiCalls++
    if (kimiCalls === 1) return kimiReply(action('read', '', 'result.txt'), 5)
    if (kimiCalls === 2) {
      await new Promise<void>((resolve) =>
        options.signal!.addEventListener('abort', () => resolve(), { once: true }),
      )
      interrupted = true
      throw new DOMException('Aborted', 'AbortError')
    }
    return kimiReply(action('finish', 'Kimi review complete'), kimiCalls === 3 ? 20 : 5)
  })
  let studio = f.open()
  const planner = 'codex:lead',
    roles = ['qwen:dev', 'kimi:qa']
  studio.command({ action: 'team', project: 'one', roles: [planner, ...roles] })
  const { id } = studio.command({
    action: 'plan',
    project: 'one',
    title: 'Workflow',
    description: 'Create and review a small artifact',
    planner,
    roles,
    provider: 'kimi',
    budget: 50,
    finalReview: true,
    confirm: true,
  }) as { id: string }
  const job = () => studio.snapshot().jobs.find((j) => j.id === id)!
  await until(() => job().status === 'На утверждении')
  assert.equal(qwenCalls + kimiCalls, 0)
  assert.throws(() => studio.command({ action: 'approve', id, revision: 'stale', confirm: true }))
  studio.command({ action: 'approve', id, revision: job().plan!.revision, confirm: true })
  await until(() => kimiCalls === 2)
  assert.equal(fs.readFileSync(join(f.root, 'result.txt'), 'utf8'), 'WORKFLOW_OK')
  assert.equal(job().steps[1].status, 'Завершён')
  assert.equal(job().steps[2].tokens, 5)
  studio.close()
  await until(() => interrupted && studio.running() === 0)
  f.close()
  studio = f.open()
  assert.equal(job().status, 'Прервано')
  assert.equal(job().steps[1].status, 'Завершён')
  studio.command({ action: 'run', id, confirm: true })
  await until(() => job().status === 'Лимит токенов')
  assert.equal(codex, 1)
  assert.equal(qwenCalls, 2)
  assert.equal(job().steps[2].tokens, 25)
  assert.throws(() => studio.command({ action: 'run', id, budget: 50, confirm: true }))
  studio.command({ action: 'run', id, budget: 100, confirm: true })
  await until(() => job().status === 'Готово')
  assert.deepEqual(
    job().steps.map((s) => s.attempt),
    [1, 1, 3, 1],
  )
  assert.equal(codex, 2)
  assert.equal(qwenCalls, 2)
  assert.equal(kimiCalls, 4)
  assert.equal(
    job().steps.reduce((n, s) => n + (s.tokens || 0), 0),
    70,
  )
  assert.equal(
    f.events.reduce((n, e) => n + (e.usage?.total || e.localUsage?.total || 0), 0),
    70,
  )
  assert.ok(f.events.every((e) => e.task === id))
  f.close()
  studio = f.open()
  assert.equal(job().status, 'Готово')
  assert.throws(() => studio.command({ action: 'run', id, confirm: true }))
})

test('Parallel projects write isolated artifacts; stopping one does not cancel the other', async (t) => {
  let release!: () => void
  const barrier = new Promise<void>((resolve) => (release = resolve))
  const started = new Set<string>()
  const f = fixture(t, async (opt) => {
    assert.equal(opt.write, true)
    const first = opt.cwd === f.root
    assert.ok(first || opt.cwd === f.second)
    const label = first ? 'one' : 'two'
    started.add(label)
    opt.report({ type: 'start', title: 'Fixture', session: label })
    if (first) {
      await new Promise<void>((resolve) =>
        opt.signal.addEventListener('abort', () => resolve(), { once: true }),
      )
      return 'Stopped'
    }
    await barrier
    assert.equal(opt.signal.aborted, false)
    fs.writeFileSync(join(opt.cwd, 'result.txt'), label, { flag: 'wx' })
    opt.report({ type: 'file', title: 'Written', file: 'result.txt' })
    return 'Written'
  })
  const studio = f.open()
  const make = (project: string) =>
    (
      studio.command({
        action: 'create',
        project,
        roles: ['dev'],
        title: 'Parallel ' + project,
        description: 'Create project artifact',
      }) as { id: string }
    ).id
  const a = make('one'),
    b = make('two')
  studio.command({ action: 'parallel', ids: [a, b], confirm: true })
  await until(() => started.size === 2)
  assert.equal(studio.running(), 2)
  studio.command({ action: 'stop', id: a })
  await until(() => studio.running() === 1)
  release()
  await until(() => studio.running() === 0)
  const jobs = studio.snapshot().jobs
  assert.equal(jobs.find((j) => j.id === a)?.status, 'Прервано')
  assert.equal(jobs.find((j) => j.id === b)?.status, 'На проверке')
  assert.equal(fs.existsSync(join(f.root, 'result.txt')), false)
  assert.equal(fs.readFileSync(join(f.second, 'result.txt'), 'utf8'), 'two')
  assert.deepEqual(
    f.events.filter((e) => e.type === 'file').map((e) => e.task),
    [b],
  )
})

for (const provider of ['qwen', 'kimi'] as const) {
  test(`${provider}: budget cancellation prevents a pending file write`, async (t) => {
    const f = fixture(t, async () => assert.fail('Unexpected Codex fallback'))
    bindKimiKey(() => 'fixture-key')
    t.after(() => bindKimiKey(() => ''))
    let turns = 0
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (String(url).endsWith('/show'))
        return Response.json({ details: { family: 'qwen' }, capabilities: ['completion'] })
      turns++
      const content = action('create', 'DO NOT WRITE', 'forbidden.txt')
      return provider === 'qwen' ? qwenReply(content) : kimiReply(content, 10)
    })
    const studio = f.open()
    const { id } = studio.command({
      action: 'create',
      project: 'one',
      roles: ['dev'],
      title: 'Budget',
      description: 'Create a file',
      provider,
      budget: 5,
    }) as { id: string }
    studio.command({ action: 'run', id, confirm: true })
    await until(() => studio.running() === 0)
    const job = studio.snapshot().jobs.find((j) => j.id === id)!
    assert.equal(job.status, 'Лимит токенов')
    assert.equal(turns, 1)
    assert.equal(fs.existsSync(join(f.root, 'forbidden.txt')), false)
    assert.equal(job.steps[0].tokens, 10)
  })
}

test('Kimi CLI: защитная блокировка QA сохраняет завершённый этап и файл, не запускает дальнейшие шаги', async (t) => {
  const previous = process.env.STUDIO_KIMI_CODE
  process.env.STUDIO_KIMI_CODE = fileURLToPath(new URL('./fixture-kimicode.mjs', import.meta.url))
  t.after(() => {
    if (previous === undefined) delete process.env.STUDIO_KIMI_CODE
    else process.env.STUDIO_KIMI_CODE = previous
  })
  const planner = 'codex:lead',
    roles = ['kimi-code:dev', 'kimi-code:qa', 'kimi-code:review']
  const f = fixture(t, async (opt) => {
    assert.equal(opt.write, false)
    return JSON.stringify({
      summary: 'План',
      steps: [
        { role: roles[0], task: '[mock-kimi-write-complete]', after: [] },
        { role: roles[1], task: '[mock-kimi-repeat]', after: [1] },
        { role: roles[2], task: '[mock-kimi-no-final]', after: [2] },
      ],
    })
  })
  const studio = f.open()
  studio.saveTeam('one', [planner, ...roles])
  const { id } = studio.command({
    action: 'plan',
    project: 'one',
    provider: 'kimi-code',
    planner,
    roles,
    title: 'Kimi mock',
    description: 'Проверить последовательную работу',
    confirm: true,
  }) as { id: string }
  await until(() => !studio.running())
  const job = () => studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(job().status, 'На утверждении', job().error)
  studio.command({ action: 'approve', id, revision: job().plan!.revision, confirm: true })
  await until(() => !studio.running())
  assert.equal(job().status, 'Заблокировано', job().error)
  assert.equal(job().index, 2)
  assert.deepEqual(
    job().steps.map((s) => s.status),
    ['Завершён', 'Завершён', 'Заблокировано', 'В очереди'],
  )
  assert.match(job().error!, /Kimi Code CLI повторил один и тот же Grep/)
  assert.equal(fs.readFileSync(join(f.root, 'folder', 'note.txt'), 'utf8'), 'verified fixture')
  assert.deepEqual(job().steps[1].files, ['folder/note.txt'])
  assert.equal(job().steps[3].attempt, 0)
  assert.ok(f.events.some((e) => e.type === 'blocked'))
  assert.ok(!f.events.some((e) => e.type === 'usage'), 'no external calls or imaginary tokens')
})

test('M55: реальный Studio workflow — CLI блокирует непроверенный фон после уже сохранённой записи', async (t) => {
  const previous = process.env.STUDIO_KIMI_CODE
  process.env.STUDIO_KIMI_CODE = fileURLToPath(new URL('./fixture-kimicode.mjs', import.meta.url))
  t.after(() => {
    if (previous === undefined) delete process.env.STUDIO_KIMI_CODE
    else process.env.STUDIO_KIMI_CODE = previous
  })
  const planner = 'codex:lead',
    roles = ['kimi-code:dev', 'kimi-code:review']
  const f = fixture(t, async (opt) => {
    assert.equal(opt.write, false)
    assert.match(opt.prompt, /cohesive-cli/)
    assert.doesNotMatch(opt.prompt, /one-file-local/)
    return JSON.stringify({
      summary: 'Explicit staged fixture',
      steps: [
        { role: roles[0], task: '[mock-kimi-write-complete]', after: [] },
        { role: roles[0], task: '[mock-kimi-background-running]', after: [1] },
        { role: roles[1], task: '[mock-kimi-no-final]', after: [2] },
      ],
    })
  })
  const studio = f.open()
  studio.saveTeam('one', [planner, ...roles])
  const { id } = studio.command({
    action: 'plan',
    project: 'one',
    provider: 'kimi-code',
    planner,
    roles,
    title: 'M55 mock',
    description: 'Explicit staged fixture',
    mode: 'ECO',
    confirm: true,
  }) as { id: string }
  await until(() => !studio.running())
  const job = () => studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(job().status, 'На утверждении', job().error)
  assert.equal(planEconomyWarnings(job()).length, 1)
  studio.command({ action: 'approve', id, revision: job().plan!.revision, confirm: true })
  await until(() => !studio.running())
  assert.equal(job().status, 'Заблокировано', job().error)
  assert.equal(planEconomyWarnings(job()).length, 0)
  assert.deepEqual(
    job().steps.map((s) => s.status),
    ['Завершён', 'Завершён', 'Заблокировано', 'В очереди'],
  )
  assert.match(job().error!, /фоновая команда/)
  assert.equal(job().steps[3].attempt, 0)
  assert.equal(fs.readFileSync(join(f.root, 'folder', 'note.txt'), 'utf8'), 'verified fixture')
  assert.ok(!f.events.some((e) => e.type === 'usage'))
})

test('OpenCode: три именованных профиля, GPT план и Qwen запись через Studio, точный роутинг/учёт без реального провайдера', async (t) => {
  const previous = process.env.STUDIO_OPENCODE,
    rolesDir = process.env.AI_STUDIO_ROLE_DIR
  process.env.STUDIO_OPENCODE = fileURLToPath(new URL('./fixture-opencode.mjs', import.meta.url))
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/show')
    assert.equal(JSON.parse(String(init?.body)).model, 'qwen3.5:9b-opencode16k')
    return Response.json({ parameters: 'num_ctx 16384', details: { parent_model: 'qwen3.5:9b' } })
  })
  const f = fixture(t, async () => assert.fail('Unexpected legacy Codex fallback'))
  process.env.AI_STUDIO_ROLE_DIR = join(f.second, 'agents')
  t.after(() => {
    if (previous === undefined) delete process.env.STUDIO_OPENCODE
    else process.env.STUDIO_OPENCODE = previous
    if (rolesDir === undefined) delete process.env.AI_STUDIO_ROLE_DIR
    else process.env.AI_STUDIO_ROLE_DIR = rolesDir
  })
  const studio = f.open()
  const make = (provider: string, roleId: string, person: string, model: string) =>
    (studio.command({ action: 'agent', provider, roleId, person, model }) as { id: string }).id
  const lead = make('opencode-gpt', 'lead', 'OC GPT fixture', 'openai/gpt-6.3-astra')
  const kimi = make('opencode-kimi', 'dev', 'OC Kimi fixture', 'kimi-code-plan-global/kimi-for-coding')
  const qwen = make('opencode-qwen', 'dev', 'OC Qwen fixture', 'ollama/qwen3.5:9b-opencode16k')
  studio.saveTeam('one', [lead, kimi, qwen])
  assert.equal(studio.snapshot().agents.filter((a) => a.provider.startsWith('opencode-')).length, 3)
  assert.throws(() => make('opencode-qwen', 'dev', 'wrong', 'openai/gpt-6.3-astra'))
  const { id } = studio.command({
    action: 'plan',
    project: 'one',
    provider: 'opencode-qwen',
    planner: lead,
    roles: [qwen],
    mode: 'ECO',
    title: 'OC mock',
    description: '[oc-plan]\nworker-id: ' + qwen,
    confirm: true,
  }) as { id: string }
  await until(() => !studio.running())
  const job = () => studio.snapshot().jobs.find((j) => j.id === id)!
  assert.equal(job().status, 'На утверждении', job().error)
  assert.equal(job().steps[0].model, 'openai/gpt-6.3-astra')
  assert.equal(job().steps[1].preferredModel, 'ollama/qwen3.5:9b-opencode16k')
  studio.command({ action: 'approve', id, revision: job().plan!.revision, confirm: true })
  await until(() => !studio.running())
  assert.equal(job().status, 'На проверке', job().error)
  assert.equal(job().steps[1].model, 'ollama/qwen3.5:9b-opencode16k')
  assert.deepEqual(
    job().steps.map((s) => s.tokens),
    [130, 260],
  )
  assert.equal(fs.readFileSync(join(f.root, 'app.js'), 'utf8'), 'export const answer = 42;\n')
  assert.ok(f.events.some((e) => e.source?.includes('OpenCode') && e.localUsage?.total === 130))
  assert.equal(
    f.events.filter((e) => e.usage).reduce((n, e) => n + (e.usage?.total || 0), 0),
    130,
  )
  assert.equal(
    f.events.filter((e) => e.localUsage).reduce((n, e) => n + (e.localUsage?.total || 0), 0),
    260,
  )
  const disclosure = providerDisclosure([job()])
  assert.match(disclosure, /OpenCode GPT/)
  assert.match(disclosure, /OpenCode Qwen/)
})
