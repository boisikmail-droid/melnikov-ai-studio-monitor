import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, relative, isAbsolute, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { executeOpenCode } from '../server/opencode.ts'
import { openCodeConfiguration } from '../server/opencodePolicy.ts'
import { buildPrompt } from '../server/economy.ts'
import type { Job } from '../shared.ts'
import type { Signal } from '../server/executionTypes.ts'

const fixture = fileURLToPath(new URL('./fixture-scope-denial.mjs', import.meta.url))
function harness(t: import('node:test').TestContext) {
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/show')
    assert.equal(JSON.parse(String(init?.body)).model, 'qwen3.5:9b-opencode16k')
    return Response.json({ parameters: 'num_ctx 16384', details: { parent_model: 'qwen3.5:9b' } })
  })
  const old = process.env.STUDIO_OPENCODE
  process.env.STUDIO_OPENCODE = fixture
  const base = fs.realpathSync(tmpdir())
  t.after(() => {
    if (old === undefined) delete process.env.STUDIO_OPENCODE
    else process.env.STUDIO_OPENCODE = old
  })
  return async (scenario: string) => {
    const dir = fs.realpathSync(fs.mkdtempSync(join(base, 'studio-m69-scope-')))
    const rel = relative(base, dir)
    assert.ok(rel.startsWith('studio-m69-scope-') && !isAbsolute(rel) && !rel.includes(sep))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
    fs.writeFileSync(join(dir, 'note.txt'), 'original\n')
    if (scenario === 'no-proof-read') fs.writeFileSync(join(dir, 'app.js'), 'export const a = 1;\n')
    const signals: Signal[] = []
    const answer = await executeOpenCode({
      cwd: dir,
      provider: 'opencode-qwen',
      write: true,
      targetFile: 'app.js',
      prompt: '[m69-' + scenario + ']',
      report: (e) => signals.push(e),
      signal: new AbortController().signal,
    })
    return { dir, signals, answer }
  }
}
test('M69: exact native permission-denied siblings are logged as denied, not writes, with unchanged witness and normal final', async (t) => {
  const run = harness(t)
  for (const [scenario, denied] of [
    ['deny-ok', 'style.css'],
    ['denied-existing', 'note.txt'],
  ]) {
    const { dir, signals, answer } = await run(scenario)
    assert.doesNotMatch(answer, /^БЛОКИРОВКА/)
    assert.match(answer, /Факты Studio/)
    assert.deepEqual(
      signals.filter((e) => e.type === 'file').map((e) => e.file),
      ['app.js'],
    )
    assert.deepEqual(
      signals.filter((e) => e.actionStatus === 'denied').map((e) => e.file),
      [denied],
    )
    assert.equal(fs.readFileSync(join(dir, 'note.txt'), 'utf8'), 'original\n')
    assert.equal(fs.existsSync(join(dir, 'style.css')), false)
    assert.ok(signals.some((e) => e.type === 'test'))
    assert.doesNotMatch(JSON.stringify(signals), /SYNTHETIC_PRIVATE_INPUT/)
  }
})
test('M69: scope denial exception cannot accept unexpected completed write, changed sibling, malformed metadata, forbidden path or absent final', async (t) => {
  const run = harness(t)
  for (const scenario of [
    'completed-other',
    'other-mutates',
    'existing-mutates',
    'late-mutation',
    'bad-metadata',
    'wrong-error',
    'outside',
    'protected',
    'traversal',
    'same-target',
    'repeated',
    'no-final',
    'no-target',
    'no-proof-read',
  ]) {
    const { signals, answer } = await run(scenario)
    assert.match(answer, /^БЛОКИРОВКА/, scenario)
    assert.ok(
      signals.filter((e) => e.type === 'file').every((e) => e.file === 'app.js'),
      scenario,
    )
    if (scenario === 'repeated') {
      assert.equal(signals.filter((e) => e.actionStatus === 'denied').length, 3)
      assert.match(answer, /повторные попытки/)
    }
    if (scenario === 'no-proof-read') assert.ok(!signals.some((e) => e.action === 'verified-existing'))
  }
})
test('M69: one-file system and task prompt make scope explicit before overall context without expanding policies', () => {
  const step = {
    id: 'agent:qwen',
    name: 'Qwen',
    instruction: 'Fullstack development',
    provider: 'opencode',
    preferredModel: 'ollama/qwen3.5:9b-opencode16k',
    write: true,
    attempt: 1,
    status: 'В очереди',
    assignment: 'Файл: index.html. Создай страницу и подключи CSS и JS.',
    contract: 'HTML only',
  }
  const j = {
    id: 'MS-abcdef12',
    project: 'fixture',
    created: '2026-01-01',
    updated: '2026-01-01',
    title: 'Snake',
    description: 'Создай три файла index.html, style.css, script.js',
    status: 'В работе',
    index: 1,
    provider: 'opencode',
    mode: 'ECO',
    steps: [{ ...step, write: false }, step],
    plan: { approved: true, pool: [step], revision: 'fixed' },
  } as Job
  const prompt = buildPrompt(j, 1, { text: '', files: 0, hits: 0, tools: [] }).prompt
  assert.ok(prompt.startsWith('ОБЯЗАТЕЛЬНАЯ ГРАНИЦА ЭТАПА:'))
  assert.match(prompt, /единственный файл.*"index.html"/)
  assert.match(prompt, /Общая цель проекта \(только контекст будущих этапов\)/)
  assert.match(prompt, /Остальные файлы можно только читать/)
  assert.match(prompt, /фактически вызови write\/edit.*дождись успешного результата/)
  assert.match(prompt, /Не заверши этап обещанием будущей записи/)
  const c = openCodeConfiguration('ollama/qwen3.5:9b-opencode16k', true, 'index.html', true)
  assert.match(c.config.agents[c.agent].system, /ONLY file.*"index.html"/)
  assert.match(c.config.agents[c.agent].system, /actually call write\/edit/)
  assert.deepEqual(
    c.permissions.filter((r) => r.action === 'edit' && r.effect === 'allow').map((r) => r.resource),
    ['index.html'],
  )
})
