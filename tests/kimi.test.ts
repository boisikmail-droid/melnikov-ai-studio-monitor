import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { bindKimiKey, checkKimi, executeKimi } from '../server/kimi.ts'
import { providers, workers, channel, cloud, teamIds } from '../workers.ts'
import type { Job } from '../shared.ts'

const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }
const reply = (content: string) =>
  Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }], usage })
function project() {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-kimi-')))
  fs.writeFileSync(join(dir, 'hello.ts'), 'const val=10')
  return dir
}
test('Каталог исполнителей содержит Kimi и Kimi Code рядом с Qwen и Codex', () => {
  assert.deepEqual(providers, ['qwen', 'kimi', 'kimi-code', 'codex'])
  const roster = workers([
    { id: 'lead', name: 'Руководитель', write: false, instruction: 'Веди задачу' },
    { id: 'dev', name: 'Разработчик', write: true, instruction: 'Пиши код' },
  ])
  assert.equal(roster.length, 8)
  const kimiDev = roster.find((r) => r.id === 'kimi:dev')!
  assert.equal(kimiDev.provider, 'kimi')
  assert.equal(kimiDev.person, 'Данияр')
  assert.match(kimiDev.name, /Kimi · API$/)
  const kimiCodeDev = roster.find((r) => r.id === 'kimi-code:dev')!
  assert.equal(kimiCodeDev.provider, 'kimi-code')
  assert.equal(kimiCodeDev.person, 'Самат')
  assert.match(kimiCodeDev.name, /Kimi Code · CLI$/)
  assert.equal(teamIds(['lead', 'codex:qa']).join(','), 'qwen:lead,codex:qa')
  const job = {
    steps: [{ provider: 'kimi' }],
    provider: 'kimi',
  } as unknown as Job
  assert.equal(channel(job), 'Kimi · API')
  assert.equal(cloud(job), true)
  const codeJob = {
    steps: [{ provider: 'kimi-code' }],
    provider: 'kimi-code',
  } as unknown as Job
  assert.equal(channel(codeJob), 'Kimi Code · CLI')
  assert.equal(cloud(codeJob), true)
  const mixed = { steps: [{ provider: 'qwen' }, { provider: 'kimi' }] } as unknown as Job
  assert.equal(channel(mixed), 'Qwen + Kimi · API')
})
test('Kimi без ключа и с отклонённым ключом не получает поручение', async (t) => {
  bindKimiKey(() => '')
  await assert.rejects(checkKimi(new AbortController().signal), /ключ Kimi/)
  bindKimiKey(() => 'bad-key')
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'invalid key' }, { status: 401 }))
  await assert.rejects(checkKimi(new AbortController().signal), /отклонил ключ/)
  assert.equal(mock.mock.callCount(), 1)
  bindKimiKey(() => 'test-key')
})
test('Kimi читает файл и возвращает отчёт с расходом', async (t) => {
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const events: string[] = []
  const answers = [
    reply('OK'),
    reply(JSON.stringify({ action: 'read', path: 'hello.ts', find: '', text: '' })),
    reply(JSON.stringify({ action: 'finish', path: '', find: '', text: 'Прочитано значение 10' })),
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => answers.shift())
  const result = await executeKimi({
    cwd: dir,
    write: false,
    prompt: 'Изучи файл',
    signal: new AbortController().signal,
    report: (s) => events.push(s.type),
  })
  assert.match(result, /Прочитано значение 10/)
  assert.equal(mock.mock.callCount(), 3)
  assert.ok(events.includes('start') && events.includes('usage') && events.includes('tool'))
})
test('Kimi без права записи не меняет файлы и блокируется после повторов', async (t) => {
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const answers = [
    reply('OK'),
    ...Array(4)
      .fill(null)
      .map(() => reply(JSON.stringify({ action: 'create', path: 'new.ts', find: '', text: 'x' }))),
  ]
  t.mock.method(globalThis, 'fetch', async () => answers.shift())
  const result = await executeKimi({
    cwd: dir,
    write: false,
    prompt: 'Создай файл',
    signal: new AbortController().signal,
    report: () => {},
  })
  assert.match(result, /^БЛОКИРОВКА/)
  assert.ok(!fs.existsSync(join(dir, 'new.ts')))
})
test('Разработчик Kimi не завершает этап без изменений', async (t) => {
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const answers = [
    reply('OK'),
    reply(JSON.stringify({ action: 'finish', path: '', find: '', text: 'Всё готово' })),
    reply(JSON.stringify({ action: 'finish', path: '', find: '', text: 'Всё готово' })),
  ]
  t.mock.method(globalThis, 'fetch', async () => answers.shift())
  const result = await executeKimi({
    cwd: dir,
    write: true,
    implementation: true,
    prompt: 'Измени константу',
    signal: new AbortController().signal,
    report: () => {},
  })
  assert.match(result, /^БЛОКИРОВКА\. Разработчик не изменил файлы/)
  assert.equal(fs.readFileSync(join(dir, 'hello.ts'), 'utf8'), 'const val=10')
})
test('Разработчик Kimi записывает изменение через replace', async (t) => {
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const answers = [
    reply('OK'),
    reply(JSON.stringify({ action: 'read', path: 'hello.ts', find: '', text: '' })),
    reply(JSON.stringify({ action: 'replace', path: 'hello.ts', find: 'const val=10', text: 'const val=42' })),
    reply(JSON.stringify({ action: 'finish', path: '', find: '', text: 'Константа изменена' })),
  ]
  t.mock.method(globalThis, 'fetch', async () => answers.shift())
  const result = await executeKimi({
    cwd: dir,
    write: true,
    implementation: true,
    prompt: 'Измени константу на 42',
    signal: new AbortController().signal,
    report: () => {},
  })
  assert.match(result, /Константа изменена/)
  assert.match(result, /Изменённые файлы: hello\.ts/)
  assert.equal(fs.readFileSync(join(dir, 'hello.ts'), 'utf8'), 'const val=42')
})
test('На последнем ходе модель завершает отчёт по собранным данным', async (t) => {
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const read = (i: number) =>
    reply(
      JSON.stringify({
        action: 'read',
        path: 'hello.ts',
        find: 'const val=10'[i],
        text: '',
      }),
    )
  const answers = [
    reply('OK'),
    ...Array(13)
      .fill(null)
      .map((_, i) => read(i)),
    reply(JSON.stringify({ action: 'finish', path: '', find: '', text: 'Итог по собранным данным' })),
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => answers.shift())
  const result = await executeKimi({
    cwd: dir,
    write: false,
    prompt: 'Изучи всё',
    signal: new AbortController().signal,
    report: () => {},
  })
  assert.match(result, /Итог по собранным данным/)
  assert.equal(mock.mock.callCount(), 15)
})
test('Неверный find получает подсказку без лишнего хода', async (t) => {
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const answers = [
    reply('OK'),
    reply(JSON.stringify({ action: 'read', path: 'hello.ts', find: 'несуществующееИмя', text: '' })),
    reply(JSON.stringify({ action: 'finish', path: '', find: '', text: 'Нашёл значение 10' })),
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => answers.shift())
  const result = await executeKimi({
    cwd: dir,
    write: false,
    prompt: 'Найди константу',
    signal: new AbortController().signal,
    report: () => {},
  })
  assert.match(result, /Нашёл значение 10/)
  assert.equal(mock.mock.callCount(), 3)
})
test('Ключ подписки Kimi Code использует endpoint coding и формат Anthropic', async (t) => {
  bindKimiKey(() => 'sk-kimi-test')
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const seen: { url: string; headers: Record<string, string>; body: any }[] = []
  const codeReply = (text: string) =>
    Response.json({
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 7, output_tokens: 3 },
    })
  const answers = [
    codeReply('OK'),
    codeReply(JSON.stringify({ action: 'finish', path: '', find: '', text: 'Готово' })),
  ]
  const mock = t.mock.method(globalThis, 'fetch', async (url: any, options: any) => {
    seen.push({ url: String(url), headers: options.headers, body: JSON.parse(options.body) })
    return answers.shift()
  })
  const result = await executeKimi({
    cwd: dir,
    write: false,
    prompt: 'Осмотри проект',
    signal: new AbortController().signal,
    report: () => {},
  })
  assert.match(result, /Готово/)
  assert.equal(mock.mock.callCount(), 2)
  assert.ok(seen.every((s) => s.url === 'https://api.kimi.com/coding/v1/messages'))
  assert.equal(seen[0].headers['x-api-key'], 'sk-kimi-test')
  assert.equal(seen[0].headers['anthropic-version'], '2023-06-01')
  assert.equal(seen[0].headers['Authorization'], undefined)
  assert.equal(seen[0].body.model, 'kimi-for-coding')
  assert.equal(typeof seen[0].body.system, 'string')
  assert.ok(Array.isArray(seen[0].body.messages))
  bindKimiKey(() => 'test-key')
})
