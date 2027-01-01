import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { projectContext } from '../server/context.ts'

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  const path = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-deps-')))
  t.after(() => {
    db.close()
    fs.rmSync(path, { recursive: true, force: true, maxRetries: 3 })
  })
  function write(file: string, text: string) {
    const target = join(path, file)
    fs.mkdirSync(dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
  }
  const context = (query: string, mode: 'ECO' | 'STANDARD' | 'MAX' = 'STANDARD') =>
    projectContext(db, { id: 'work', path }, query, mode)
  const cache = () => String(db.prepare('SELECT entries FROM studio_context').get()?.entries)
  return { write, context, cache }
}

test('Карта связывает локальные импорты и обратные зависимости без чтения за границами проекта', (t) => {
  const { write, context, cache } = fixture(t)
  write(
    'src/view.ts',
    "import {calculate} from '../lib/math.js';export function showCost(){return calculate()}",
  )
  write(
    'lib/math.ts',
    "export {calculate} from './rates'; import '../../outside'; import './secrets'; import './.hidden'",
  )
  write('lib/rates/index.ts', "export function calculate(){return 'HIDDEN_VALUE'}")
  write('src/lazy.cjs', "const lazy = require('../lib/math'); export const load=()=>import('./view')")
  const text = context('lib/math.ts', 'MAX').text
  assert.match(text, /lib\/math\.ts → lib\/rates\/index\.ts ← [^\n]+/)
  const line = text.split('\n').find((row) => row.startsWith('lib/math.ts'))!
  for (const name of ['src/view.ts', 'src/lazy.cjs']) assert.ok(line.includes(name))
  assert.match(context('showCost', 'ECO').text, /src\/view.ts · showCost → lib\/math.ts ← src\/lazy.cjs/)
  assert.doesNotMatch(text + cache(), /outside|secret|hidden|HIDDEN_VALUE/)
  write('src/view.ts', 'export function showCost(){return 0}')
  assert.doesNotMatch(
    context('lib/math.ts', 'MAX')
      .text.split('\n')
      .find((row) => row.startsWith('lib/math.ts'))!,
    /src\/view.ts/,
  )
})
test('Карта HTML распознаёт локальные скрипты и стили и исключает параметры URL и закрытые пути', (t) => {
  const { write, context, cache } = fixture(t)
  write(
    'index.html',
    '<link href="theme.css?v=PRIVATE_DATA" rel="stylesheet"/><script src="src/app.js"></script><script src="https://external.test/web.js"></script><script src="secrets.js"></script><script src="node_modules/private.js"></script>',
  )
  write('src/app.js', 'export function initPage() {}')
  write('theme.css', 'body { color: blue }')
  const text = context('index.html').text
  assert.match(text, /index.html → (?:theme.css, src\/app.js|src\/app.js, theme.css)/)
  assert.match(context('initPage').text, /src\/app.js · initPage ← index.html/)
  assert.doesNotMatch(cache(), /PRIVATE_DATA|external|secrets|node_modules|private\.js/)
})
test('Карта учитывает размеры, ищет в хвосте модуля до 2 МиБ и не сохраняет текст файла', (t) => {
  const { write, context, cache } = fixture(t)
  const tail = '// needleAtEnd'
  write('large.js', ' '.repeat(2 * 1024 * 1024 - tail.length) + tail)
  write('excluded.js', ' '.repeat(2 * 1024 * 1024 + 1))
  write('opaque.ts', '\0needleAtEnd')
  write('tall.py', 'print(1)\r\n'.repeat(300))
  const result = context('needleAtEnd')
  assert.equal(result.files, 2)
  assert.match(result.text, /large.js · 1 стр., 2097152 симв. · проверь декомпозицию/)
  assert.match(context('tall.py').text, /300 стр., 3000 симв. · проверь декомпозицию/)
  assert.doesNotMatch(cache(), /needleAtEnd|excluded|opaque/)
})
test('Карта сохраняет пределы выдачи в режимах ECO, STANDARD, MAX', (t) => {
  const { write, context } = fixture(t)
  for (let n = 0; n < 18; n++)
    write('features/item' + n + '.js', "import './item" + ((n + 1) % 18) + "'; export function showItem(){}")
  for (const [mode, limit] of [
    ['ECO', 230],
    ['STANDARD', 650],
    ['MAX', 1400],
  ] as const) {
    const text = context('showItem', mode).text
    assert.match(text, /→ .* ← /)
    assert.ok(text.split('\n').slice(1).join('\n').length <= limit)
  }
})
