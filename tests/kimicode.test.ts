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
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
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
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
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

async function fixtureExited(dir: string) {
  const pid = Number(fs.readFileSync(join(dir, 'fixture-pid.txt'), 'utf8'))
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(pid, 0)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return
      throw e
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail('CLI fixture did not stop')
}

test('Kimi CLI: циклический Grep в read-only остановлен по четырём точным парам запрос/результат', async (t) => {
  useFixture(t)
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
  const events: Signal[] = []
  const controller = new AbortController()
  const result = await executeKimiCode({
    cwd: dir,
    write: false,
    prompt: '[mock-kimi-repeat]',
    signal: controller.signal,
    report: (e) => events.push(e),
  })
  assert.match(result, /^БЛОКИРОВКА\. Kimi Code CLI повторил один и тот же Grep.*4 раза/)
  assert.match(result, /Действий зарегистрировано: 7/)
  assert.doesNotMatch(result + JSON.stringify(events), /same-private-pattern|same-result/)
  assert.ok(!controller.signal.aborted, 'guard is not user stop')
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  assert.ok(events.some((e) => /действие 7\/50/.test(e.title)))
  await fixtureExited(dir)
})

test('Kimi CLI: разнородные запросы и изменившиеся результаты не блокируют нормальную проверку', async (t) => {
  useFixture(t)
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
  const events: Signal[] = []
  const result = await executeKimiCode({
    cwd: dir,
    write: false,
    prompt: '[mock-kimi-diverse]',
    signal: new AbortController().signal,
    report: (e) => events.push(e),
  })
  assert.equal(result, 'Финальная проверка завершена')
  assert.ok(events.some((e) => /действие 37\/50/.test(e.title)))
  await fixtureExited(dir)
})

test('Kimi CLI: общий предел останавливает уникальные запросы read-only и запись без сброса на промежуточный текст', async (t) => {
  useFixture(t)
  for (const [write, limit] of [
    [false, 50],
    [true, 80],
  ] as const) {
    const dir = project()
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
    const events: Signal[] = []
    const controller = new AbortController()
    const result = await executeKimiCode({
      cwd: dir,
      write,
      prompt: '[mock-kimi-cap]',
      signal: controller.signal,
      report: (e) => events.push(e),
    })
    assert.match(result, new RegExp('^БЛОКИРОВКА\\. Kimi Code CLI достиг предела ' + limit + ' действий'))
    assert.match(result, new RegExp('Действий зарегистрировано: ' + limit))
    assert.ok(events.some((e) => e.title.includes('действие ' + limit + '/' + limit)))
    assert.equal(events.filter((e) => e.type === 'tool' && e.title.startsWith('Grep')).length, limit)
    assert.ok(!controller.signal.aborted)
    await fixtureExited(dir)
  }
})

test('Kimi CLI: промежуточный текст вместе с командой не выдаётся за финальный ответ при code 0', async (t) => {
  useFixture(t)
  const dir = project()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
  await assert.rejects(
    executeKimiCode({
      cwd: dir,
      write: false,
      prompt: '[mock-kimi-no-final]',
      signal: new AbortController().signal,
      report: () => {},
    }),
    /не вернул итоговый ответ/,
  )
  await fixtureExited(dir)
})

test('Kimi CLI: таймер read-only и записи завершает как блокировку, не отмену пользователя', async (t) => {
  useFixture(t)
  for (const [write, minutes] of [
    [false, 5],
    [true, 10],
  ] as const) {
    const dir = project()
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
    const controller = new AbortController()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    try {
      const result = executeKimiCode({
        cwd: dir,
        write,
        prompt: '[mock-kimi-timer]',
        signal: controller.signal,
        report: () => {},
      })
      t.mock.timers.tick(minutes * 60_000 - 1)
      assert.ok(!controller.signal.aborted)
      t.mock.timers.tick(1)
      assert.match(await result, new RegExp('^БЛОКИРОВКА.*предела времени этапа \\(' + minutes + ' мин\\)'))
      assert.ok(!controller.signal.aborted)
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
    } finally {
      t.mock.timers.reset()
    }
  }
})

test('Kimi CLI: код 0 не подтверждает фоновую проверку; только связанный успешный TaskOutput', async (t) => {
  useFixture(t)
  for (const kind of [
    'running',
    'confirmed',
    'wrong-id',
    'failed',
    'ambiguous',
    'fake-output',
    'markerless',
    'ordinary',
    'native-ceiling',
  ]) {
    const dir = project()
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
    const events: Signal[] = []
    const answer = await executeKimiCode({
      cwd: dir,
      write: true,
      mode: 'ECO',
      prompt: '[mock-kimi-background-' + kind + ']',
      signal: new AbortController().signal,
      report: (e) => events.push(e),
    })
    if (['confirmed', 'ordinary'].includes(kind)) assert.equal(answer, 'Проверка завершена', kind)
    else assert.match(answer, /^БЛОКИРОВКА.*фонов/u, kind)
    assert.doesNotMatch(answer + JSON.stringify(events), /bash-private-test-id/)
    assert.equal(JSON.parse(fs.readFileSync(join(dir, 'background-env.json'), 'utf8')).ceiling, '15')
    await fixtureExited(dir)
  }
})

test('Kimi CLI: длительная foreground-команда и промежуточный текст не считаются простоем', async (t) => {
  useFixture(t)
  for (const kind of ['foreground', 'candidate-hang']) {
    const dir = project()
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
    t.mock.timers.enable({ apis: ['setTimeout'] })
    try {
      let started!: () => void
      const ready = new Promise<void>((resolve) => {
        started = resolve
      })
      let settled = false
      const result = executeKimiCode({
        cwd: dir,
        write: true,
        mode: 'STANDARD',
        prompt: '[mock-kimi-background-' + kind + ']',
        signal: new AbortController().signal,
        report: (e) => {
          if (kind === 'foreground' ? e.type === 'test' : e.type === 'message') started()
        },
      }).finally(() => {
        settled = true
      })
      await ready
      t.mock.timers.tick(60_000)
      assert.equal(settled, false)
      fs.writeFileSync(join(dir, 'finish-foreground.flag'), 'yes')
      assert.equal(await result, 'Проверка завершена')
      assert.equal(JSON.parse(fs.readFileSync(join(dir, 'background-env.json'), 'utf8')).ceiling, '20')
    } finally {
      t.mock.timers.reset()
    }
    await fixtureExited(dir)
  }
})

test('Kimi CLI: терминальный маркер с открытой фоновой задачей ограничен 10 секундами; abort остаётся отменой', async (t) => {
  useFixture(t)
  for (const abort of [false, true]) {
    const dir = project()
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
    const controller = new AbortController()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    try {
      const result = executeKimiCode({
        cwd: dir,
        write: true,
        mode: 'MAX',
        prompt: '[mock-kimi-background-terminal-hang]',
        signal: controller.signal,
        report: () => {},
      })
      // Wait until fixture emitted terminal; allow readline to process it before virtual tick.
      while (!fs.existsSync(join(dir, 'terminal.flag'))) await new Promise<void>((r) => setImmediate(r))
      for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r))
      // Race intentionally: abort should win only when the guard has not settled.
      if (abort) {
        controller.abort()
        await assert.rejects(result, /Прервано/)
      } else {
        t.mock.timers.tick(10000)
        assert.match(await result, /^БЛОКИРОВКА/)
      }
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
    } finally {
      t.mock.timers.reset()
    }
    await fixtureExited(dir)
  }
})
