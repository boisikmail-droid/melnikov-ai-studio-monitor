// Real local Qwen on a disposable copy. No generated code is executed; the original is read-only.
import fs from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { executeLocal, localFiles } from '../server/ollama.ts'

const sourcePath = process.argv[2]
assert.ok(sourcePath, 'Pass the existing partial snake index.html for this targeted regression')
const sourceRoot = fs.realpathSync(dirname(sourcePath))
const sourceFile = basename(sourcePath)
const original = localFiles(sourceRoot, false).read(sourceFile)
const path = 'index.html'
const first = "  var btnBlocks = document.getElementById('btnBlocks');"
const firstText = first + "\n  var btnTanks = document.getElementById('btnTanks');"
const second = "    btnBlocks.classList.toggle('active', name === 'blocks');"
const secondText = second + "\n    btnTanks.classList.toggle('active', name === 'tanks');"
assert.ok(original.includes('id="btnTanks"'), 'Test expects a partial third button')
for (const anchor of [first, second])
  assert.ok(original.includes(anchor) && original.indexOf(anchor) === original.lastIndexOf(anchor))
assert.ok(!original.includes('var btnTanks =') && !original.includes('btnTanks.classList.toggle'))
const newline = original.includes('\r\n') && !original.replaceAll('\r\n', '').includes('\n') ? '\r\n' : '\n'
const expected = original
  .replace(first, firstText.replaceAll('\n', newline))
  .replace(second, secondText.replaceAll('\n', newline))
const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-replace-live-')))
const model = process.env.EXPECT_LOCAL_MODEL || 'qwen3.5:9b'
const localFetch = globalThis.fetch
const seed = process.argv.includes('--seed-failure')
const commands = [
  { action: 'read', path, find: '', text: '' },
  { action: 'replace', path, find: first, text: firstText },
  {
    action: 'replace',
    path,
    find: "btnBlocks.classList.toggle('active',name==='blocks');",
    text: secondText,
  },
]
let realTurns = 0
let recovered = false
let localTokens = 0
try {
  fs.writeFileSync(join(cwd, path), original)
  globalThis.fetch = (url, options) => {
    assert.match(String(url), /^http:\/\/127\.0\.0\.1:11434\/api\/(?:show|chat)$/)
    const body = JSON.parse(options.body)
    assert.equal(body.model, model)
    if (String(url).endsWith('/chat')) {
      if (seed && commands.length)
        return Promise.resolve(Response.json({ message: { content: JSON.stringify(commands.shift()) } }))
      realTurns++
      if (seed && realTurns === 1) {
        assert.match(body.messages.at(-1).content, /не найден дословно/)
        assert.ok(!body.format.properties.action.enum.includes('replace'))
      }
    }
    return localFetch(url, options)
  }
  console.log('Source characters', original.length, 'seeded failed replace:', seed)
  const result = await executeLocal({
    cwd,
    model,
    write: true,
    implementation: true,
    targetFile: path,
    signal: AbortSignal.timeout(180000),
    prompt:
      'В index.html уже есть кнопка btnTanks. Нужно сделать только два небольших дополнения, не добавлять игру и не менять остальное. ' +
      'Выполни две отдельные точечные замены.\n1. ' +
      first +
      '\nПосле этой строки добавь: ' +
      firstText.split('\n')[1] +
      '\n2. Найди фактическую строку: ' +
      second +
      '\nПосле неё добавь: ' +
      secondText.split('\n')[1] +
      '\nСохрани остальной файл побайтно. Проверь и заверши. Если find не совпал, перечитай указанный участок через range.',
    report(e) {
      if (e.type === 'start') console.log(e.model)
      if (e.type === 'tool' || e.type === 'file') console.log(e.title, e.file || '')
      if (e.type === 'tool' && /Фрагмент find не найден/.test(e.title)) recovered = true
      if (e.type === 'usage') localTokens = e.total || 0
    },
  })
  console.log(result, localTokens, 'локальных токенов, реальных ходов', realTurns)
  assert.doesNotMatch(result, /^БЛОКИРОВКА/)
  const actual = fs.readFileSync(join(cwd, path), 'utf8')
  if (actual !== expected) {
    let at = 0
    while (at < expected.length && actual[at] === expected[at]) at++
    console.log(
      'Mismatch at',
      at,
      'expected',
      JSON.stringify(expected.slice(at, at + 100)),
      'actual',
      JSON.stringify(actual.slice(at, at + 100)),
    )
  }
  assert.equal(actual === expected, true, 'Только две точные правки')
  assert.ok(realTurns > 0)
  if (seed) assert.ok(recovered)
  assert.equal(localFiles(sourceRoot, false).read(sourceFile) === original, true, 'Original changed')
  console.log('PASS: exact multi-edit on copy, original unchanged')
} finally {
  globalThis.fetch = localFetch
  fs.rmSync(cwd, { recursive: true, force: true })
}
