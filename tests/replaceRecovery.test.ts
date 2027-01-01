import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { executeLocal, localFiles } from '../server/ollama.ts'

function fixture(t: TestContext) {
  const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-replace-')))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const path = 'index.html'
  const file = join(cwd, path)
  const source =
    '<html>\n<button>First</button>\n' +
    '<!-- archive -->\n'.repeat(1500) +
    '<script>\n  var first = 1;\n  var second = 2;\n  var third = 2;\n</script>\n</html>\n'
  fs.writeFileSync(file, source)
  return { cwd, path, file, source }
}

test('Две точные замены подряд: собственная проверенная запись даёт актуальный снимок, чужая — нет', (t) => {
  const { cwd, path, file, source } = fixture(t)
  const f = localFiles(cwd, true, true, 16000, true)
  f.act('read', path, '', '')
  f.act('replace', path, '<button>Second</button>', '<button>First</button>')
  f.act('replace', path, 'var second = 20;', 'var second = 2;')
  const expected = source.replace('>First<', '>Second<').replace('second = 2;', 'second = 20;')
  assert.equal(fs.readFileSync(file, 'utf8'), expected)
  assert.throws(() => f.act('replace', path, 'oops', 'not found'), /не найден/i)
  assert.throws(() => f.act('replace', path, 'oops', 'var '), /неоднознач|несколько/i)
  assert.equal(fs.readFileSync(file, 'utf8'), expected)
  fs.writeFileSync(file, expected + '<!-- external -->')
  assert.throws(() => f.act('replace', path, 'var first = 10;', 'var first = 1;'), /актуальный файл/i)
  assert.equal(fs.readFileSync(file, 'utf8'), expected + '<!-- external -->')
})

test('Qwen: после ошибочной замены требуется свежий узкий участок, затем вторая правка проходит', async (t) => {
  const { cwd, path, file, source } = fixture(t)
  const call = (action: string, find = '', text = '') => ({ action, path, find, text })
  const commands = [
    call('read'),
    call('replace', '<button>First</button>', '<button>Second</button>'),
    call('replace', 'var second=2;', 'var second=20;'),
    call('range', '1504-1507'),
    call('replace', 'var second = 2;', 'var second = 20;'),
    call('finish', '', 'Готово'),
  ]
  const events: string[] = []
  let round = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/show'))
      return Response.json({ details: { family: 'qwen35' }, capabilities: ['completion', 'thinking'] })
    const body = JSON.parse(String(init.body))
    const action = commands[round]
    assert.ok(action, 'Unexpected model call')
    if (round === 3) {
      const hint = body.messages.at(-1).content
      assert.match(hint, /не найден/i)
      assert.match(hint, /(?:range|read)/)
      assert.ok(hint.length < 2000, 'Не возвращать целую голову файла после ошибки')
      assert.ok(!body.format.properties.action.enum.includes('replace'))
      assert.ok(!body.format.properties.action.enum.includes('finish'))
      assert.equal(fs.readFileSync(file, 'utf8'), source.replace('>First<', '>Second<'))
    }
    assert.ok(body.format.properties.action.enum.includes(action.action))
    round++
    return Response.json({ message: { content: JSON.stringify(action) } })
  })
  const result = await executeLocal({
    cwd,
    write: true,
    implementation: true,
    targetFile: path,
    prompt: 'Две отдельные правки',
    signal: new AbortController().signal,
    report: (e) => events.push(e.title),
  })
  assert.equal(round, commands.length)
  assert.match(result, /Изменённые файлы: index\.html/)
  assert.equal(
    fs.readFileSync(file, 'utf8'),
    source.replace('>First<', '>Second<').replace('second = 2;', 'second = 20;'),
  )
  assert.ok(events.some((e) => /не найден/i.test(e)))
})

test('Qwen: повтор ошибочного replace и попытка finish без исправления не обходят лимит', async (t) => {
  const { cwd, path, file, source } = fixture(t)
  const replace = { action: 'replace', path, find: 'var second=2;', text: 'var second=20;' }
  const commands = [
    { ...replace, action: 'read', find: '', text: '' },
    { ...replace, find: '<button>First</button>', text: '<button>Second</button>' },
    replace,
    replace,
    { ...replace, action: 'finish', text: 'Готово' },
  ]
  let round = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/show'))
      return Response.json({ details: { family: 'qwen35' }, capabilities: ['completion', 'thinking'] })
    const next = commands[round++]
    assert.ok(next, 'Unexpected extra model round')
    return Response.json({ message: { content: JSON.stringify(next) } })
  })
  const result = await executeLocal({
    cwd,
    write: true,
    implementation: true,
    prompt: 'Две правки',
    signal: new AbortController().signal,
    report: () => {},
  })
  assert.equal(round, commands.length)
  assert.match(result, /^БЛОКИРОВКА\. Три действия подряд/)
  assert.equal(fs.readFileSync(file, 'utf8'), source.replace('>First<', '>Second<'))
})

test('Синтаксическая ошибка после первой записи не считается завершением, исправленная замена проходит', async (t) => {
  const { cwd, path, file, source } = fixture(t)
  const call = (action: string, find = '', text = '') => ({ action, path, find, text })
  const pending = [
    call('read'),
    call('replace', '<button>First</button>', '<button>Second</button>'),
    call('replace', 'var second = 2;', 'var second = ;'),
  ]
  const finish = call('finish', '', 'Готово')
  const commands: ReturnType<typeof call>[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/show'))
      return Response.json({ details: { family: 'qwen35' }, capabilities: ['completion', 'thinking'] })
    const body = JSON.parse(String(init.body))
    const next = commands.shift()
    assert.ok(next, 'Unexpected extra model round')
    if (body.messages.at(-1).content.includes('Синтаксическая ошибка'))
      assert.ok(!body.format.properties.action.enum.includes('finish'))
    return Response.json({ message: { content: JSON.stringify(next) } })
  })
  const run = () =>
    executeLocal({
      cwd,
      write: true,
      implementation: true,
      prompt: 'Две правки',
      signal: new AbortController().signal,
      report: () => {},
    })
  commands.push(...pending, finish)
  assert.match(await run(), /^БЛОКИРОВКА/)
  assert.equal(fs.readFileSync(file, 'utf8'), source.replace('>First<', '>Second<'))
  fs.writeFileSync(file, source)
  commands.push(...pending, call('replace', 'var second = 2;', 'var second = 20;'), finish)
  assert.match(await run(), /Изменённые файлы: index\.html/)
  assert.equal(
    fs.readFileSync(file, 'utf8'),
    source.replace('>First<', '>Second<').replace('second = 2;', 'second = 20;'),
  )
})

test('Отклонённая запись: отчёт модели о якобы добавленном модуле не маскирует проверенный сбой', async (t) => {
  const { cwd, path, file, source } = fixture(t)
  const call = (action: string, find = '', text = '') => ({ action, path, find, text })
  const commands = [
    call('read'),
    call('replace', 'var first=1;', 'var first = 8;'),
    call('range', '1504-1507'),
    call('replace', 'var first=1;', 'var first = 8;'),
    call('range', '1504-1507'),
    call('replace', 'var first = 1;', 'var first = ;'),
    call('search', 'var first'),
    call('blocked', '', 'Модуль tanksGame добавлен, нужно подключить кнопку.'),
  ]
  const events: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/show'))
      return Response.json({ details: { family: 'qwen35' }, capabilities: ['completion', 'thinking'] })
    const body = JSON.parse(String(init.body))
    const next = commands.shift()
    assert.ok(next, 'Unexpected model call')
    if (next.action === 'search') {
      assert.match(body.messages.at(-1).content, /синтаксическая ошибка.*строка HTML 1504/)
      assert.match(body.messages.at(-1).content, /Файл не изменён/)
      assert.ok(!body.format.properties.action.enum.includes('finish'))
      assert.ok(body.messages.at(-1).content.length < 2000)
    }
    if (next.action === 'blocked') {
      assert.match(body.messages.at(-1).content, /Предыдущая запись всё ещё отклонена/)
      assert.ok(!body.format.properties.action.enum.includes('finish'))
    }
    return Response.json({ message: { content: JSON.stringify(next) } })
  })
  const result = await executeLocal({
    cwd,
    write: true,
    implementation: true,
    targetFile: path,
    prompt: 'Добавь только небольшой модуль',
    signal: new AbortController().signal,
    report: (e) => events.push(e.type),
  })
  assert.equal(commands.length, 0)
  assert.match(result, /^БЛОКИРОВКА\. Последняя запись не выполнена: replace.*синтаксическая ошибка/)
  assert.match(result, /Фактически записано: нет/)
  assert.match(result, /Комментарий модели \(не подтверждён\): Модуль tanksGame добавлен/)
  assert.equal(fs.readFileSync(file, 'utf8'), source)
  assert.ok(!events.includes('file'))
})
