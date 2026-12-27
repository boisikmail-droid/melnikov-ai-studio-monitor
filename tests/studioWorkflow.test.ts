import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createStudio } from '../server/studio.ts'
import { bindKimiKey } from '../server/kimi.ts'
import type { createStore } from '../server/store.ts'
import type { execute } from '../server/appServer.ts'
import type { Event, Job } from '../shared.ts'
import { providerDisclosure, validBudgetExtension } from '../client/studioFormat.ts'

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
