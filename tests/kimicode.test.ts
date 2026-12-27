import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  checkKimiCode,
  executeKimiCode,
  handleLine,
  readOnlyAgentFile,
  resolve,
  type LineState,
} from '../server/kimicode.ts'
import type { Signal } from '../server/appServer.ts'

const fixture = fileURLToPath(new URL('./fixture-kimicode.mjs', import.meta.url))
function useFixture(t: import('node:test').TestContext) {
  const prev = process.env.STUDIO_KIMI_CODE
  process.env.STUDIO_KIMI_CODE = fixture
  t.after(() => {
    if (prev === undefined) delete process.env.STUDIO_KIMI_CODE
    else process.env.STUDIO_KIMI_CODE = prev
  })
}
function project() {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-kimicode-')))
  fs.writeFileSync(join(dir, 'note.txt'), 'текст')
  return dir
}
function state(): LineState {
  return { answer: '', changed: new Set(), session: 's', started: false }
}
test('Разбор stream-json: старт, файл, команды и итоговый ответ', () => {
  const events: Signal[] = []
  const s = state()
  handleLine(
    JSON.stringify({ role: 'meta', type: 'system.version', version: '2.0' }),
    s,
    (e) => events.push(e),
    'm',
  )
  assert.equal(s.started, true)
  assert.equal(events[0].type, 'start')
  handleLine(
    JSON.stringify({
      role: 'assistant',
      tool_calls: [
        {
          type: 'function',
          id: 't1',
          function: { name: 'Write', arguments: JSON.stringify({ path: 'a.txt' }) },
        },
        {
          type: 'function',
          id: 't2',
          function: { name: 'Bash', arguments: JSON.stringify({ command: 'npm test' }) },
        },
        { type: 'function', id: 't3', function: { name: 'Read', arguments: '{}' } },
      ],
    }),
    s,
    (e) => events.push(e),
    'm',
  )
  assert.deepEqual(
    events.slice(1).map((e) => e.type),
    ['file', 'test', 'tool'],
  )
  assert.deepEqual([...s.changed], ['a.txt'])
  handleLine(JSON.stringify({ role: 'assistant', content: 'Готово' }), s, (e) => events.push(e), 'm')
  assert.equal(s.answer, 'Готово')
  assert.equal(events.at(-1)!.type, 'message')
  handleLine('не json', s, () => assert.fail('нет событий для мусора'), 'm')
  handleLine(
    JSON.stringify({ role: 'meta', type: 'session.resume_hint', session_id: 's9' }),
    s,
    () => {},
    'm',
  )
  assert.equal(s.session, 's9')
})
test('Поиск CLI: фикстура доступна, запуск идёт через node', () => {
  process.env.STUDIO_KIMI_CODE = fixture
  const run = resolve()
  assert.equal(run.cmd, process.execPath)
  assert.deepEqual(run.args, [fixture])
  delete process.env.STUDIO_KIMI_CODE
})
test('Kimi Code читает проект в режиме только чтения и возвращает отчёт', async (t) => {
  useFixture(t)
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const result = await executeKimiCode({
    cwd: dir,
    write: false,
    prompt: 'Проверь файл note.txt',
    signal: new AbortController().signal,
    report: () => {},
  })
  assert.match(result, /Прочитал файл/)
  assert.equal(fs.readdirSync(dir).join(','), 'note.txt')
})
test('Kimi Code в режиме записи получает отчёт об изменении', async (t) => {
  useFixture(t)
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const files: string[] = []
  const result = await executeKimiCode({
    cwd: dir,
    write: true,
    prompt: 'Создай файл folder/note.txt',
    signal: new AbortController().signal,
    report: (e) => {
      if (e.type === 'file' && e.file) files.push(e.file)
    },
  })
  assert.match(result, /Создал файл/)
  assert.deepEqual(files, ['folder/note.txt'])
})
test('Профиль только чтения валиден: описание в кавычках, запись и команды запрещены', () => {
  const body = fs.readFileSync(readOnlyAgentFile(), 'utf8')
  assert.match(body, /description: "Studio read-only stage/)
  for (const tool of ['Read', 'Grep', 'Glob', 'Write', 'Edit', 'Bash', 'Agent'])
    assert.match(body, new RegExp('  - ' + tool + '\\n'))
})
test('Kimi Code проверка связи возвращает модель', async (t) => {
  useFixture(t)
  const result = await checkKimiCode(new AbortController().signal)
  assert.equal(result.name, 'kimi-for-coding')
})
test('Kimi Code проверка связи снимает обработчик abort и не оставляет таймер', async (t) => {
  useFixture(t)
  const controller = new AbortController()
  const added: unknown[] = []
  const removed: unknown[] = []
  const add = controller.signal.addEventListener.bind(controller.signal)
  const remove = controller.signal.removeEventListener.bind(controller.signal)
  controller.signal.addEventListener = ((...args: any[]) => {
    added.push(args[1])
    return (add as any)(...args)
  }) as any
  controller.signal.removeEventListener = ((...args: any[]) => {
    removed.push(args[1])
    return (remove as any)(...args)
  }) as any
  await checkKimiCode(controller.signal)
  assert.equal(added.length, 1)
  assert.deepEqual(removed, added)
})
test('Kimi Code проверка связи очищает обработчик при отмене и заранее отменённом сигнале', async (t) => {
  useFixture(t)
  const controller = new AbortController()
  const running = checkKimiCode(controller.signal)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1)
  controller.abort()
  await assert.rejects(running, /Прервано/)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  await assert.rejects(checkKimiCode(controller.signal), /Прервано/)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})
