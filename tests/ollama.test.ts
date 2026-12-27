import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tokens } from '../server/economy.ts'
import { checkLocal, executeLocal, localFiles } from '../server/ollama.ts'

test('Локальные роли: границы проекта, доступ только к тексту и защита чужих изменений', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-local-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'project')
  fs.mkdirSync(root)
  const file = join(root, 'hello.ts')
  fs.writeFileSync(file, 'const val=10')
  fs.writeFileSync(join(dir, 'outside.ts'), 'outside')
  fs.writeFileSync(join(root, 'secret.json'), '{}')
  const reader = localFiles(root, false)
  const writer = localFiles(root, true)
  assert.equal(reader.act('read', 'hello.ts', '', ''), 'const val=10')
  for (const path of [
    '../outside.ts',
    '..\\outside.ts',
    'secret.json',
    '.git/config.txt',
    'C:/outside.ts',
    'file.cmd',
    'hello.ts:stream.txt',
  ])
    assert.throws(() => writer.act('read', path, '', ''))
  assert.throws(() => reader.act('replace', 'hello.ts', '11', '10'))
  assert.throws(() => reader.act('create', 'new.ts', 'file', ''))
  assert.throws(() => writer.act('replace', 'hello.ts', '11', '10'))
  writer.act('read', 'hello.ts', '', '')
  fs.writeFileSync(file, 'const val=100')
  assert.throws(() => writer.act('replace', 'hello.ts', '11', '10'))
  assert.equal(fs.readFileSync(file, 'utf8'), 'const val=100')
  writer.act('read', 'hello.ts', '', '')
  writer.act('replace', 'hello.ts', '200', '100')
  assert.equal(fs.readFileSync(file, 'utf8'), 'const val=200')
  assert.throws(() => writer.act('create', 'hello.ts', 'overwrite', ''))
  writer.act('create', 'new.ts', 'export const x=1', '')
  assert.equal(fs.readFileSync(join(root, 'new.ts'), 'utf8'), 'export const x=1')
})
test('Ollama с удалённым адресом модели не получает поручение', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ remote_host: 'cloud', capabilities: ['completion'], details: { family: 'qwen3moe' } }),
  )
  await assert.rejects(checkLocal(new AbortController().signal), /Облачные/)
  assert.equal(mock.mock.callCount(), 1)
})
test('Qwen не расходует дополнительные ходы при некорректном JSON или действии', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-invalid-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const content of [
    'not-json',
    JSON.stringify({ action: 'create', path: 'unexpected.txt', text: 'x' }),
  ]) {
    const mock = t.mock.method(globalThis, 'fetch', async (url: any) =>
      String(url).endsWith('/show')
        ? Response.json({ details: { family: 'qwen3moe' }, capabilities: ['completion'] })
        : Response.json({ message: { content }, prompt_eval_count: 7, eval_count: 3 }),
    )
    const totals: number[] = []
    await assert.rejects(
      executeLocal({
        cwd: dir,
        write: false,
        prompt: 'Проверка',
        signal: new AbortController().signal,
        report: (e) => {
          if (e.type === 'usage') totals.push(e.total!)
        },
      }),
      /неполный ответ|Неверное действие Qwen/,
    )
    assert.equal(mock.mock.callCount(), 2)
    assert.deepEqual(totals, [10])
    assert.equal(fs.existsSync(join(dir, 'unexpected.txt')), false)
    mock.mock.restore()
  }
})
test('Многострочная правка Qwen сохраняет переносы Windows', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-crlf-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const editor = localFiles(dir, true)
  editor.act('create', 'sample.txt', 'one\r\ntwo\r\nthree', '')
  editor.act('read', 'sample.txt', '', '')
  editor.act('replace', 'sample.txt', '1\n2', 'one\ntwo')
  assert.equal(fs.readFileSync(join(dir, 'sample.txt'), 'utf8'), '1\r\n2\r\nthree')
})
test('Запуск Qwen поднимает недоступный сервер и проверяет фактический ответ', async (t) => {
  const { prepareLocal } = await import('../server/ollama.ts')
  let launches = 0
  const mock = t.mock.method(globalThis, 'fetch', async (url: any, options: any) => {
    if (url.endsWith('/version')) throw Object.assign(Error('offline'), { cause: { code: 'ECONNREFUSED' } })
    if (url.endsWith('/show'))
      return Response.json({ details: { family: 'qwen3moe' }, capabilities: ['completion'] })
    assert.equal(url, 'http://127.0.0.1:11434/api/chat')
    assert.equal(JSON.parse(options.body).model, 'studio-qwen:7b')
    return Response.json({ done: true, message: { content: 'OK' } })
  })
  await prepareLocal(async () => {
    launches++
  })
  assert.equal(mock.mock.callCount(), 3)
  assert.equal(launches, 1)
})
test('Одновременные запуски не дублируют загрузку и не считают пустой ответ успехом', async (t) => {
  const { startLocal } = await import('../server/ollama.ts')
  const mock = t.mock.method(globalThis, 'fetch', async (url: any) =>
    Response.json(
      url.endsWith('/version')
        ? { version: '1' }
        : url.endsWith('/show')
          ? { details: { family: 'qwen3moe' }, capabilities: ['completion'] }
          : { done: true, message: { content: '' } },
    ),
  )
  const first = startLocal()
  assert.equal(first, startLocal())
  await assert.rejects(first, /не вернула текст/)
  assert.equal(mock.mock.callCount(), 3)
  await assert.rejects(startLocal(), /не вернула текст/)
  assert.equal(mock.mock.callCount(), 6)
})

test('Ollama: обычная и простая замена на одинаковом сценарии read → replace → finish', async (t) => {
  const run = async (simple: boolean) => {
    const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-one-edit-')))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'hello.ts')
    fs.writeFileSync(file, 'const val=10')
    const actions = [
      { action: 'read', path: 'hello.ts', find: '', text: '' },
      { action: 'replace', path: 'hello.ts', find: 'const val=10', text: 'const val=42' },
      { action: 'finish', path: '', find: '', text: 'Константа изменена' },
    ]
    const sizes: number[] = []
    const mock = t.mock.method(globalThis, 'fetch', async (url: any, options: any) => {
      if (String(url).endsWith('/api/show'))
        return Response.json({ details: { family: 'qwen3moe' }, capabilities: ['completion'] })
      assert.ok(String(url).endsWith('/api/chat'))
      const { messages } = JSON.parse(options.body)
      assert.ok(Array.isArray(messages) && messages.length > 0)
      const action = actions[sizes.length]
      assert.ok(action)
      sizes.push(tokens(JSON.stringify(messages)))
      return Response.json({ message: { content: JSON.stringify(action) } })
    })
    const result = await executeLocal({
      cwd: dir,
      write: true,
      implementation: true,
      simple,
      edit: simple ? { file: 'hello.ts', find: 'const val=10', text: 'const val=42' } : undefined,
      prompt: 'В файле hello.ts замени строку «const val=10» на «const val=42»',
      signal: new AbortController().signal,
      report: () => {},
    })
    assert.equal(fs.readFileSync(file, 'utf8'), 'const val=42')
    assert.match(result, simple ? /Изменение выполнено/ : /Константа изменена/)
    assert.match(result, /Изменённые файлы: hello\.ts/)
    assert.equal(sizes.length, simple ? 2 : 3)
    assert.equal(mock.mock.callCount(), sizes.length + 1)
    mock.mock.restore()
    return { calls: sizes.length, volume: sizes.reduce((sum, size) => sum + size, 0) }
  }
  const regular = await run(false)
  const simple = await run(true)
  assert.ok(simple.volume > 0 && simple.volume < regular.volume)
  t.diagnostic(
    `Рабочие вызовы без проверки доступности — обычная замена ${regular.calls}, простая ${simple.calls}. ` +
      `Прокси объёма JSON messages в токенах (не реальный расход) — обычная ${regular.volume}, простая ${simple.volume}.`,
  )
})
