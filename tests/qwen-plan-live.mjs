// node tests/qwen-plan-live.mjs — real Ollama, deterministic planning, no generated code is run.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { createStudio } from '../server/studio.ts'

const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-qwen-plan-')))
const db = new DatabaseSync(':memory:')
const original = 'export function add(a, b) { return a - b }\n'
const example = "import { add } from './math.js'\nexport const result = add(2, 3)"
const source = join(root, 'math.js')
let planner = 'codex:lead'
let role = 'qwen:fullstack'
const events = []
let plans = 0
let studio
const localFetch = globalThis.fetch
const profileFlag = process.argv.indexOf('--profile')
const profilePath = profileFlag >= 0 ? process.argv[profileFlag + 1] : undefined
assert.ok(profileFlag < 0 || profilePath, 'Pass a Studio-exported TOML after --profile')
const expectedModel = process.env.EXPECT_LOCAL_MODEL
let chatRequests = 0
try {
  globalThis.fetch = (url, options) => {
    assert.match(String(url), /^http:\/\/127\.0\.0\.1:11434\/api\/(?:show|chat|tags|ps)$/)
    if (String(url).endsWith('/chat')) {
      chatRequests++
      if (expectedModel) assert.equal(JSON.parse(options.body).model, expectedModel)
    }
    return localFetch(url, { ...options, redirect: 'error' })
  }
  fs.writeFileSync(source, original)
  db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES('demo')")
  studio = createStudio(
    {
      db,
      projects: new Map([['demo', { id: 'demo', path: root }]]),
      emit: (_, e) => {
        events.push(e)
        if (['start', 'tool', 'file', 'blocked', 'error'].includes(e.type))
          console.log(e.type, e.title, e.file || '')
      },
    },
    () => {},
    async (opt) => {
      assert.equal(++plans, 1, 'Unexpected Codex fallback')
      assert.equal(opt.write, false)
      assert.equal(opt.cwd, root)
      return JSON.stringify({
        summary: 'Исправить сложение, затем добавить пример использования.',
        steps: [
          {
            role,
            phase: 'Модуль',
            contract: 'math.js экспортирует add(a,b), возвращающую сумму',
            task: 'Файл: math.js\nВ функции add замени оператор вычитания на сложение. Сохрани остальной текст и проверь результат.',
            after: [],
          },
          {
            role,
            phase: 'Подключение',
            contract: 'usage.js импортирует add из math.js',
            task: 'Файл: usage.js\nСоздай этот файл в корне ровно с двумя строками, сверь текст:\n' + example,
            after: [1],
          },
        ],
      })
    },
  )
  if (profilePath || process.argv.includes('--custom')) {
    // Read only the chosen Studio export. Recreate it in the test catalog, never in the working Studio.
    const text = profilePath ? fs.readFileSync(profilePath, 'utf8') : ''
    const field = (key) => JSON.parse(text.match(new RegExp('^' + key + ' = (.+)$', 'm'))?.[1] ?? '""')
    if (profilePath) assert.equal(field('provider'), 'qwen', 'Only a local Ollama profile is supported')
    const previous = process.env.AI_STUDIO_ROLE_DIR
    const profiles = fs.mkdtempSync(join(tmpdir(), 'studio-agent-test-'))
    try {
      process.env.AI_STUDIO_ROLE_DIR = join(profiles, 'agents')
      planner = studio.command({
        action: 'agent',
        person: 'Руководитель',
        provider: 'codex',
        roleId: 'lead',
      }).id
      role = studio.command({
        action: 'agent',
        person: profilePath ? field('name') : 'Разработчик',
        provider: 'qwen',
        roleId: profilePath ? field('role') : 'fullstack',
        ...(profilePath ? { model: field('model'), instruction: field('instructions') } : {}),
      }).id
    } finally {
      if (previous === undefined) delete process.env.AI_STUDIO_ROLE_DIR
      else process.env.AI_STUDIO_ROLE_DIR = previous
      fs.rmSync(profiles, { recursive: true, force: true })
    }
  }
  studio.command({ action: 'team', project: 'demo', roles: [planner, role] })
  const { id } = studio.command({
    action: 'plan',
    project: 'demo',
    title: 'Исправить сложение',
    description:
      'Функция add должна складывать числа. Нужен также пример импорта. Выполняй только назначенный шаг плана.',
    planner,
    roles: [role],
    provider: 'qwen',
    mode: 'ECO',
    confirm: true,
  })
  async function finished() {
    const deadline = Date.now() + 300000
    while (studio.running() && Date.now() < deadline) await delay(50)
    assert.equal(studio.running(), 0, 'Ollama timeout')
    return studio.snapshot().jobs.find((j) => j.id === id)
  }
  const draft = await finished()
  assert.equal(draft.status, 'На утверждении', draft.error)
  assert.deepEqual(
    draft.steps.map((s) => s.id),
    [planner, role, role],
  )
  assert.deepEqual(draft.steps[2].after, [1])
  assert.deepEqual(
    draft.steps.slice(1).map((s) => s.phase),
    ['Модуль', 'Подключение'],
  )
  assert.deepEqual(fs.readdirSync(root), ['math.js'])
  assert.equal(fs.readFileSync(source, 'utf8'), original)
  studio.command({ action: 'approve', id, revision: draft.plan.revision, confirm: true })
  const job = await finished()
  assert.equal(job.status, 'На проверке', job.error)
  assert.equal(plans, 1)
  assert.ok(chatRequests > 0, 'No actual Ollama chat calls')
  assert.ok(!events.some((e) => e.usage))
  const steps = job.steps.slice(1)
  assert.deepEqual(
    steps.map((s) => s.files),
    [['math.js'], ['usage.js']],
  )
  for (const step of steps) {
    console.log(step.model, step.files, step.tokens)
    assert.equal(step.provider, 'qwen')
    if (expectedModel) assert.equal(step.model, expectedModel)
    assert.equal(step.status, 'Завершён')
    assert.ok(step.tokens > 0)
  }
  assert.deepEqual(fs.readdirSync(root).sort(), ['math.js', 'usage.js'])
  assert.equal(fs.readFileSync(source, 'utf8'), original.replace('a - b', 'a + b'))
  assert.equal(
    fs.readFileSync(join(root, 'usage.js'), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, ''),
    example,
  )
  console.log('PASS: stub planner, approved dependency, two verified local edits')
} finally {
  studio?.close()
  globalThis.fetch = localFetch
  db.close()
  fs.rmSync(root, { recursive: true, force: true })
}
