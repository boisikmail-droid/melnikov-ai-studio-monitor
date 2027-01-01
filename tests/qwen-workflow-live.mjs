// node tests/qwen-workflow-live.mjs — real local Ollama; lead and docs are deterministic stubs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { createStudio } from '../server/studio.ts'

const create = process.argv.includes('--create')
const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-qwen-live-')))
const db = new DatabaseSync(':memory:')
let studio
try {
  const page = join(root, 'index.html')
  const notes = join(root, 'docs', 'PROJECT.md')
  const original = '<!doctype html>\n<html><body>\n<h1>Каталог</h1>\n</body></html>\n'
  const documentation = 'Исходный каталог без кнопки.'
  fs.mkdirSync(join(root, 'docs'))
  fs.writeFileSync(notes, documentation)
  if (!create) fs.writeFileSync(page, original)
  db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES('demo')")
  const events = []
  let calls = 0
  const store = {
    db,
    projects: new Map([['demo', { id: 'demo', path: root }]]),
    emit: (_, e) => {
      events.push(e)
      if (['start', 'tool', 'file', 'blocked', 'error'].includes(e.type))
        console.log(e.type, e.title, e.file || '')
    },
  }
  studio = createStudio(
    store,
    () => {},
    async (opt) => {
      calls++
      assert.equal(opt.cwd, root)
      if (calls === 1) {
        assert.equal(opt.write, false)
        return (
          'План: ' +
          (create
            ? 'создать index.html с кнопкой «Помощь».'
            : 'добавить кнопку «Помощь» под заголовком в index.html.') +
          ' Проблемы: документация устарела. Следующий шаг: реализовать кнопку и обновить документацию в docs/.'
        )
      }
      assert.equal(calls, 2)
      assert.equal(opt.write, true)
      return 'Документатор получил результат.'
    },
  )
  const roles = ['codex:lead', 'qwen:fullstack', 'codex:docs']
  studio.command({ action: 'team', project: 'demo', roles })
  const { id } = studio.command({
    action: 'create',
    project: 'demo',
    roles,
    provider: 'codex',
    mode: 'MAX',
    title: 'Кнопка помощи',
    description: create
      ? 'Создай в корне index.html с единственной строкой <button>Помощь</button>. Остальное оставь без изменений.'
      : 'В index.html сразу после заголовка добавь <button>Помощь</button>. Остальное оставь без изменений.',
  })
  studio.command({ action: 'run', id, confirm: true })
  const stop = Date.now() + 120000
  while (studio.running() && Date.now() < stop) await delay(50)
  assert.equal(studio.running(), 0, 'Ollama timeout')
  const job = studio.snapshot().jobs.find((j) => j.id === id)
  console.log(job.status, job.error || '', job.steps[1].model, job.steps[1].tokens)
  assert.deepEqual(fs.readdirSync(join(root, 'docs')), ['PROJECT.md'])
  assert.equal(fs.readFileSync(notes, 'utf8'), documentation)
  assert.equal(job.status, 'На проверке', job.error)
  assert.deepEqual(fs.readdirSync(root).sort(), ['docs', 'index.html'])
  assert.equal(calls, 2)
  assert.equal(job.steps[1].provider, 'qwen')
  assert.deepEqual(job.steps[1].files, ['index.html'])
  assert.ok(job.steps[1].tokens > 0)
  assert.equal(
    events.reduce((n, e) => n + (e.localUsage?.total || 0), 0),
    job.steps[1].tokens,
  )
  assert.ok(!events.some((e) => e.usage))
  const expected = create
    ? '<button>Помощь</button>'
    : original.replace('</h1>', '</h1><button>Помощь</button>')
  const normalize = (html) => html.trim().replace(/>\s+</g, '><')
  assert.equal(normalize(fs.readFileSync(page, 'utf8')), normalize(expected))
  console.log('PASS: fullstack changed only index.html; docs unchanged')
} finally {
  studio?.close()
  db.close()
  fs.rmSync(root, { recursive: true, force: true })
}
