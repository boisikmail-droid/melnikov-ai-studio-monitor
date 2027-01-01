import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createStudio } from '../server/studio.ts'
import type { createStore } from '../server/store.ts'
import { listOpenCodeCatalog } from '../server/opencode.ts'
import { modelId } from '../server/opencodePolicy.ts'
import { browseFolders, folderPath } from '../server/folders.ts'
import type { Event } from '../shared.ts'
const cli = fileURLToPath(new URL('./fixture-opencode.mjs', import.meta.url))
const until = async (fn: () => boolean) => {
  for (let i = 0; i < 500; i++) {
    if (fn()) return
    await delay(10)
  }
  assert.fail('Timeout')
}

test('M58: native catalog exact authorized provider models, local alias remains listed unavailable, no PAYG fallback', async (t) => {
  const old = process.env.STUDIO_OPENCODE
  process.env.STUDIO_OPENCODE = cli
  t.after(() => {
    if (old === undefined) delete process.env.STUDIO_OPENCODE
    else process.env.STUDIO_OPENCODE = old
  })
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/show')
    throw Error('offline')
  })
  const c = await listOpenCodeCatalog(AbortSignal.timeout(15000))
  assert.deepEqual(c.models, [
    'kimi-code-plan-global/kimi-for-coding',
    'ollama/qwen3.5:9b-opencode16k',
    'openai/alternate',
    'openai/gpt-6.3-astra',
  ])
  assert.deepEqual(c.unavailable, ['ollama/qwen3.5:9b-opencode16k'])
  assert.equal(modelId('openai/alternate'), 'openai/alternate')
  for (const id of [
    'openrouter/paid-fallback',
    'ollama/qwen3.5:9b',
    'moonshotai/paid',
    'openai/../x',
    '',
    null,
  ])
    assert.throws(() => modelId(id))
})

test('M58: one engine for all roles; no legacy dispatch, immutable historical card, safe stop/delete and visible usage', async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-m58-unit-'))),
    project = join(base, 'project')
  fs.mkdirSync(project)
  fs.writeFileSync(join(project, 'sentinel.txt'), 'original')
  const old = process.env.STUDIO_OPENCODE,
    oldRole = process.env.AI_STUDIO_ROLE_DIR
  process.env.STUDIO_OPENCODE = cli
  process.env.AI_STUDIO_ROLE_DIR = join(base, 'roles', 'agents')
  const db = new DatabaseSync(join(base, 'test.sqlite'))
  db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('p')")
  const events: Event[] = []
  const store = {
    db,
    projects: new Map([['p', { id: 'p', path: project }]]),
    emit: (_: string, e: Event) => events.push(e),
  } as unknown as ReturnType<typeof createStore>
  let studio = createStudio(
    store,
    () => {},
    async () => {
      assert.fail('legacy dispatch')
    },
    async () => '',
    false,
  )
  t.after(() => {
    studio.close()
    db.close()
    if (old === undefined) delete process.env.STUDIO_OPENCODE
    else process.env.STUDIO_OPENCODE = old
    if (oldRole === undefined) delete process.env.AI_STUDIO_ROLE_DIR
    else process.env.AI_STUDIO_ROLE_DIR = oldRole
    if (dirname(base) === fs.realpathSync(tmpdir()) && basename(base).startsWith('studio-m58-unit-'))
      fs.rmSync(base, { recursive: true, force: true })
  })
  const make = (provider: string, model: string, roleId: string, person: string) =>
    studio.command({ action: 'agent', provider, model, roleId, person }) as { id: string }
  const legacy = make('codex', 'gpt-old', 'dev', 'Old')
  studio.saveTeam('p', [legacy.id])
  const prior = studio.command({
    action: 'create',
    project: 'p',
    roles: [legacy.id],
    provider: 'codex',
    title: 'old',
    description: 'prior',
  }) as { id: string }
  const priorData = db.prepare('select data from studio_jobs where id=?').get(prior.id)?.data
  studio.close()
  studio = createStudio(
    store,
    () => {},
    async () => {
      assert.fail('legacy dispatch')
    },
    async () => '',
    true,
  )
  assert.equal(db.prepare('select data from studio_jobs where id=?').get(prior.id)?.data, priorData)
  assert.throws(() => studio.command({ action: 'run', id: prior.id, confirm: true }), /прежний движок/)
  assert.equal(db.prepare('select data from studio_jobs where id=?').get(prior.id)?.data, priorData)
  assert.throws(
    () =>
      studio.command({
        action: 'create',
        project: 'p',
        roles: [legacy.id],
        provider: 'codex',
        title: 'old',
        description: 'new',
      }),
    /только сотрудников OpenCode/,
  )
  assert.throws(
    () =>
      studio.command({
        action: 'plan',
        project: 'p',
        roles: [legacy.id],
        provider: 'codex',
        title: 'old',
        description: 'new',
        confirm: true,
      }),
    /только сотрудников OpenCode/,
  )
  assert.throws(() => make('codex', 'gpt-old', 'dev', 'Forbidden'), /только через OpenCode/)
  const role = studio.command({
    action: 'role',
    name: 'Independent role',
    write: true,
    instruction: 'Write file',
    preferredModel: 'legacy-model',
  }) as { id: string }
  assert.equal(studio.snapshot().roles.find((r) => r.id === role.id)?.preferredModel, undefined)
  const a = make('opencode', 'openai/alternate', role.id, 'Writer A'),
    b = make('opencode', 'kimi-code-plan-global/kimi-for-coding', role.id, 'Writer B'),
    reader = make('opencode', 'openai/alternate', 'lead', 'Reader')
  assert.equal(
    studio.snapshot().agents.find((x) => x.id === a.id)?.roleId,
    studio.snapshot().agents.find((x) => x.id === b.id)?.roleId,
  )
  assert.equal(studio.snapshot().agents.find((x) => x.id === reader.id)?.write, false)
  assert.throws(() => make('opencode', 'openrouter/paid', 'dev', 'Forbidden'), /не подключён/)
  studio.saveTeam('p', [legacy.id, a.id, b.id, reader.id])
  const create = (description: string, agent = a.id) =>
    studio.command({
      action: 'create',
      project: 'p',
      roles: [agent],
      provider: 'opencode',
      title: 'fixture',
      description,
    }) as { id: string }
  const write = create('[oc-write]')
  studio.command({ action: 'run', id: write.id, confirm: true })
  await until(() => studio.snapshot().jobs.find((j) => j.id === write.id)?.status === 'На проверке')
  const j = studio.snapshot().jobs.find((j) => j.id === write.id)!
  assert.equal(j.steps[0].model, 'openai/alternate')
  assert.deepEqual(j.steps[0].files, ['app.js'])
  assert.equal(j.steps[0].tokens, 260)
  assert.deepEqual(j.steps[0].economy?.usage, {
    input: 240,
    output: 20,
    total: 260,
    freshInput: 200,
    cached: 40,
    write: 0,
    reasoning: 6,
  })
  assert.equal(j.steps[0].economy?.usageEvents, 2)
  assert.equal(j.steps[0].economy?.missingUsageEvents, 0)
  assert.equal(j.steps[0].economy?.turns?.length, 2)
  assert.equal(j.steps[0].economy?.staticChecks?.misses, 1)
  assert.equal(j.steps[0].economy?.sessionReuse, 'new')
  assert.ok(j.steps[0].economy?.prepareMs !== undefined && j.steps[0].economy.firstVisibleMs !== undefined)
  assert.ok(
    events.some(
      (e) => e.task === write.id && e.action === 'model' && e.actionStatus === 'started' && e.stepId === '1',
    ),
  )
  assert.ok(
    events.some(
      (e) =>
        e.task === write.id &&
        e.action === 'write' &&
        e.actionStatus === 'completed' &&
        e.file === 'app.js' &&
        e.session,
    ),
  )
  assert.ok(events.some((e) => e.task === write.id && e.type === 'message' && e.text && e.attempt === 1))
  studio.command({ action: 'run', id: write.id, confirm: true, note: '[oc-write] targeted correction' })
  await until(() => studio.snapshot().jobs.find((j) => j.id === write.id)?.status === 'На проверке')
  const retried = studio.snapshot().jobs.find((j) => j.id === write.id)!.steps[0]
  assert.equal(retried.tokens, 520)
  assert.equal(retried.economy?.usage?.total, 260)
  assert.equal(retried.economy?.staticChecks?.hits, 1)
  assert.equal(retried.economy?.sessionReuse, 'new')
  const partial = create('[oc-partial-usage]', reader.id)
  studio.command({ action: 'run', id: partial.id, confirm: true })
  await until(() => studio.snapshot().jobs.find((j) => j.id === partial.id)?.status === 'На проверке')
  const measured = studio.snapshot().jobs.find((j) => j.id === partial.id)!.steps[0].economy!
  assert.equal(measured.usage?.total, 130)
  assert.equal(measured.usage?.partial, true)
  assert.equal(measured.usageEvents, 1)
  assert.equal(measured.missingUsageEvents, 1)
  assert.throws(() => studio.command({ action: 'deleteJob', id: write.id }), /Подтвердите/)
  studio.command({ action: 'deleteJob', id: write.id, confirm: true })
  assert.equal(
    studio.snapshot().jobs.find((j) => j.id === write.id),
    undefined,
  )
  assert.ok(events.some((e) => e.task === write.id && e.usage?.total))
  assert.ok(fs.existsSync(join(project, 'app.js')))
  const hang = create('[oc-hang]', reader.id)
  studio.command({ action: 'run', id: hang.id, confirm: true })
  await until(() => events.some((e) => e.task === hang.id && e.type === 'start'))
  assert.throws(
    () => studio.command({ action: 'deleteJob', id: hang.id, confirm: true }),
    /Сначала остановите/,
  )
  studio.command({ action: 'stop', id: hang.id })
  await until(() => studio.snapshot().jobs.find((j) => j.id === hang.id)?.status === 'Прервано')
  studio.command({ action: 'deleteJob', id: hang.id, confirm: true })
  assert.equal(fs.readFileSync(join(project, 'sentinel.txt'), 'utf8'), 'original')
  assert.equal(db.prepare('select data from studio_jobs where id=?').get(prior.id)?.data, priorData)
})

test('M58: folder browser returns names/paths only; protected folders, files and directory links refused', (t) => {
  const home = fs.realpathSync(homedir()),
    base = fs.realpathSync(fs.mkdtempSync(join(home, 'Studio-Folder-Fixture-')))
  t.after(() => {
    if (dirname(base) === home && basename(base).startsWith('Studio-Folder-Fixture-'))
      fs.rmSync(base, { recursive: true, force: true })
  })
  fs.mkdirSync(join(base, 'alpha'))
  fs.mkdirSync(join(base, 'secret-folder'))
  fs.writeFileSync(join(base, 'secret.txt'), 'DO NOT READ')
  fs.mkdirSync(join(base, '.hidden'))
  const link = join(base, 'external-link')
  fs.symlinkSync(join(base, 'alpha'), link, process.platform === 'win32' ? 'junction' : 'dir')
  const result = browseFolders(base)
  assert.deepEqual(result.folders, [{ name: 'alpha', path: join(base, 'alpha') }])
  assert.equal(result.parent, home)
  assert.ok(!JSON.stringify(result).includes('DO NOT READ'))
  for (const p of [
    link,
    join(base, 'secret-folder'),
    join(base, 'secret.txt'),
    join(base, '.hidden'),
    base + '\\..\\',
    'relative',
  ])
    assert.throws(() => folderPath(p))
})
