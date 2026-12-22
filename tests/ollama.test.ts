import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkLocal, localFiles } from '../server/ollama.ts'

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
