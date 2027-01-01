import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tokens } from '../server/economy.ts'
import { checkLocal, executeLocal, localFiles, prepareLocal, qwen } from '../server/ollama.ts'

test('Qwen 3.5: прогрев, план и команды используют один профиль без скрытых рассуждений', async (t) => {
  const model = 'qwen3.5:9b'
  const requests: Record<string, any>[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/version')) return Response.json({ version: '1' })
    if (url.endsWith('/show'))
      return Response.json({ details: { family: 'qwen35' }, capabilities: ['completion', 'thinking'] })
    const body = JSON.parse(String(init.body))
    requests.push(body)
    if (!body.format)
      return Response.json({ done: true, message: { content: body.think === false ? 'OK' : '' } })
    const content = body.format.properties.steps
      ? '{"steps":[{}]}'
      : '{"action":"finish","path":"","text":"OK","find":""}'
    return Response.json({ message: { content } })
  })
  await prepareLocal(undefined, model)
  for (const planning of [true, false])
    await executeLocal({
      cwd: fs.realpathSync(process.cwd()),
      model,
      write: false,
      planning,
      pool: ['dev'],
      prompt: 'test',
      signal: new AbortController().signal,
      report: () => {},
    })
  assert.equal(requests.length, 3)
  for (const req of requests) {
    assert.equal(req.model, model)
    assert.equal(req.think, false)
    assert.equal(req.options.num_ctx, 16384)
  }
  assert.match(requests[2].messages[0].content, /"path":"app.js"/)
})

test('Только для неявного выбора модели при 404 разрешён переход на локальную 7B', async (t) => {
  const asked: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const model = JSON.parse(String(init.body)).model
    asked.push(model)
    return model === 'studio-qwen:7b'
      ? Response.json({ details: { family: 'qwen2' }, capabilities: ['completion'] })
      : Response.json({}, { status: 404 })
  })
  const signal = new AbortController().signal
  await assert.rejects(checkLocal(signal, 'missing:9b'), /404/)
  assert.deepEqual(asked, ['missing:9b'])
  if (!process.env.STUDIO_QWEN_MODEL) assert.equal((await checkLocal(signal)).name, 'studio-qwen:7b')
})

test('Qwen исправляет ошибку синтаксиса до записи и не выходит за пределы назначения', async (t) => {
  const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-guard-')))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const todo = [
    ['wrong.js', 'export const a = 0'],
    ['right.js', 'export const = ;'],
    ['right.js', 'export const a = 2'],
  ]
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/show'))
      return Response.json({ details: { family: 'qwen35' }, capabilities: ['completion', 'thinking'] })
    const pair = todo.shift()
    if (pair) assert.deepEqual(fs.readdirSync(cwd), [])
    const content = JSON.stringify(
      pair
        ? { action: 'create', path: pair[0], text: pair[1], find: '' }
        : { action: 'finish', text: 'OK', path: '', find: '' },
    )
    return Response.json({ message: { content } })
  })
  await executeLocal({
    cwd,
    write: true,
    implementation: true,
    targetFile: 'right.js',
    signal: new AbortController().signal,
    prompt: 'test',
    report: () => {},
  })
  assert.deepEqual(fs.readdirSync(cwd), ['right.js'])
  assert.equal(fs.readFileSync(join(cwd, 'right.js'), 'utf8'), 'export const a = 2')
})

test('Одна и та же выбранная Qwen проверяется, запускается и попадает в журнал', async (t) => {
  const model = 'qwen2.5-coder:7b'
  const models: string[] = []
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)).model)
    if (String(url).endsWith('/show'))
      return Response.json({ details: { family: 'qwen2' }, capabilities: ['completion'] })
    return Response.json({
      message: { content: JSON.stringify({ action: 'finish', path: '', text: 'OK', find: '' }) },
    })
  })
  await executeLocal({
    cwd: fs.realpathSync(process.cwd()),
    model,
    write: false,
    prompt: 'Test',
    signal: new AbortController().signal,
    report: (s) => {
      if (s.model) models.push(s.model)
    },
  })
  assert.deepEqual(requests, [model, model])
  assert.deepEqual(models, [model])
})

test('Ошибки синтаксиса Qwen не портят существующий index.html и не создают битый модуль', (t) => {
  const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-source-')))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const files = localFiles(cwd, true, true)
  const html = '<script>const x = 1</script>'
  files.act('create', 'index.html', html, '')
  files.act('read', 'index.html', '', '')
  assert.throws(
    () => files.act('replace', 'index.html', 'const x = ;', 'const x = 1'),
    /синтаксическая ошибка/,
  )
  assert.equal(files.read('index.html'), html)
  assert.throws(() => files.act('create', 'module.ts', 'export const = ;', ''), /Синтаксическая ошибка/)
  assert.equal(fs.existsSync(join(cwd, 'module.ts')), false)
})

test('Qwen после повторного чтения один раз уточняет обещание replace и проверяет фактическую запись', async (t) => {
  const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-repeat-')))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const path = 'index.html',
    file = join(cwd, path)
  const source = '<article>sample</article>'.repeat(580) + '<h1>Каталог</h1>'
  fs.writeFileSync(file, source)
  const read = { action: 'read', path, find: '', text: '' }
  const blocked = {
    action: 'blocked',
    path: '',
    find: '',
    text: 'Повторное чтение не требуется. Использую replace для точечной правки.',
  }
  const replies = [
    read,
    { ...read, find: 'Каталог' },
    { ...read, find: 'Каталог' },
    blocked,
    { action: 'replace', path, find: '<h1>Каталог</h1>', text: '<h1>Список</h1>' },
    { ...blocked, action: 'finish', text: 'Обновлено' },
  ]
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/show'))
      return Response.json({ details: { family: 'qwen35' }, capabilities: ['completion', 'thinking'] })
    requests.push(String(init.body))
    return Response.json({ message: { content: JSON.stringify(replies.shift()) } })
  })
  const run = () =>
    executeLocal({
      cwd,
      write: true,
      implementation: true,
      prompt: 'Переименуй заголовок',
      signal: new AbortController().signal,
      report: () => {},
    })
  assert.match(await run(), /Изменённые файлы: index\.html/)
  assert.match(requests[1], /Каталог/)
  assert.equal(fs.readFileSync(file, 'utf8'), source.replace('Каталог', 'Список'))
  replies.push(read, read, blocked, blocked)
  assert.match(await run(), /^БЛОКИРОВКА/)
  assert.equal(replies.length, 0)
  replies.push(read, read, { ...blocked, text: 'Нет доступа к файлу' })
  assert.match(await run(), /Нет доступа/)
  assert.equal(requests.length, 13)
})

test('Qwen: повтор диапазона восстанавливает обещанную замену один раз, но не реальный отказ', async (t) => {
  const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-range-retry-')))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const path = 'archive.js'
  const source = '// archive\n'.repeat(2500) + 'const qty = 1\n'
  const file = join(cwd, path)
  const range = { action: 'range', path, find: '2501-2501', text: '' }
  const promise = { action: 'blocked', path: '', find: '', text: 'Использую replace для исправления.' }
  const denied = { ...promise, text: 'Нет доступа. Не применю replace.' }
  const replace = { action: 'replace', path, find: 'qty = 1', text: 'qty = 2' }
  const finish = { ...promise, action: 'finish', text: 'Готово' }
  const replies: (typeof range)[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/show'))
      return Response.json({ details: { family: 'qwen35' }, capabilities: ['completion', 'thinking'] })
    const next = replies.shift()
    assert.ok(next, 'Unexpected extra model request')
    const body = JSON.parse(String(init.body))
    assert.ok(body.format.properties.action.enum.includes(next.action))
    return Response.json({ message: { content: JSON.stringify(next) } })
  })
  const run = () =>
    executeLocal({
      cwd,
      write: true,
      implementation: true,
      targetFile: path,
      prompt: 'Исправь qty',
      signal: new AbortController().signal,
      report: () => {},
    })
  fs.writeFileSync(file, source)
  replies.push(range, range, promise, replace, finish)
  assert.match(await run(), /Изменённые файлы: archive\.js/)
  assert.equal(fs.readFileSync(file, 'utf8'), source.replace('qty = 1', 'qty = 2'))
  for (const tail of [[denied], [promise, promise]]) {
    replies.push(range, range, ...tail)
    assert.match(await run(), /^БЛОКИРОВКА/)
    assert.equal(replies.length, 0)
    assert.equal(fs.readFileSync(file, 'utf8'), source.replace('qty = 1', 'qty = 2'))
  }
})

test('Отказ в записи не вызывает повторных запросов Qwen', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-denied-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  let turns = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (String(url).endsWith('/show'))
      return Response.json({ details: { family: 'qwen2' }, capabilities: ['completion'] })
    turns++
    return Response.json({
      message: { content: JSON.stringify({ action: 'create', path: 'demo.ts', text: 'ok', find: '' }) },
    })
  })
  t.mock.method(fs, 'writeFileSync', () => {
    throw Object.assign(Error('denied'), { code: 'EPERM' })
  })
  await assert.rejects(
    executeLocal({
      cwd: root,
      write: true,
      implementation: true,
      prompt: 'test',
      signal: new AbortController().signal,
      report: () => {},
    }),
    /EPERM/,
  )
  assert.equal(turns, 1)
})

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
    assert.equal(JSON.parse(options.body).model, qwen)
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
