// Isolated real Ollama, no external planner and no execution of generated code.
import { executeLocal } from '../server/ollama.ts'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-modules-')))
const original =
  Array.from({ length: 11000 }, (_, i) => '// Documented item ' + i + ' belongs to the archive.\n').join('') +
  'export function invoiceTotal(a,b) { return a - b }\n'
const filename = join(cwd, 'archive.js')
const modulePath = 'src/cart/total.js'
const expected = 'export { invoiceTotal } from "../../archive.js"'
async function step(targetFile, prompt) {
  const tools = []
  const result = await executeLocal({
    cwd,
    write: true,
    implementation: true,
    targetFile,
    prompt,
    signal: AbortSignal.timeout(240000),
    report(e) {
      if (e.type === 'tool') tools.push(e.title)
      if (['start', 'tool', 'file'].includes(e.type)) console.log(e.model || e.title, e.file || '')
    },
  })
  assert.doesNotMatch(result, /^БЛОКИРОВКА/)
  return tools
}
try {
  fs.writeFileSync(filename, original)
  console.log('Source characters', original.length)
  const tools = await step(
    'archive.js',
    'Файл: archive.js\nПрочитай строки 11000-11001 командой range с find="11000-11001". В функции invoiceTotal исправь только оператор вычитания на сложение, не меняй пробелы или остальные строки.',
  )
  assert.equal(fs.readFileSync(filename, 'utf8') === original.replace('a - b', 'a + b'), true)
  assert.ok(tools.some((t) => /^(outline|search|range)/.test(t)))
  await step(
    modulePath,
    'Файл: ' +
      modulePath +
      '\nСоздай новый модуль одной командой create. Папки создадутся автоматически. Точное содержимое файла — одна строка:\n' +
      expected,
  )
  assert.equal(fs.readFileSync(join(cwd, modulePath), 'utf8').trim(), expected)
  assert.equal(fs.readFileSync(filename, 'utf8') === original.replace('a - b', 'a + b'), true)
  console.log('PASS: large source, exact edit, nested module')
} finally {
  fs.rmSync(cwd, { recursive: true, force: true })
}
