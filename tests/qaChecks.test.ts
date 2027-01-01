import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { qaChecks } from '../server/qaChecks.ts'

function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-qa-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'index.html')
  return { root, path, write: (source: string) => fs.writeFileSync(path, source) }
}

test('QA проверяет обычные встроенные скрипты без запуска и изменения проекта', (t) => {
  const { root, path, write } = fixture(t)
  const source = `<!doctype html><!-- <script>bad(</script> -->
    <script type="application/json">{}</script>
    <script src="remote.js">bad(</script>
    <script type=module>export default 1</script>
    <script type='text/javascript'>throw new Error('must never execute')</script>
    <script>const text = "ok"</script>`
  write(source)
  const result = qaChecks(root)
  assert.equal(result.failure, undefined)
  assert.match(result.checks[0], /проверен \(2\), без запуска/)
  assert.equal(fs.readFileSync(path, 'utf8'), source)
  assert.deepEqual(fs.readdirSync(root), ['index.html'])
})

test('QA возвращает номер сломанного скрипта без фрагментов исходника', (t) => {
  const { root, write } = fixture(t)
  write('<script>var a=1</script><script>const internalName = ;</script>')
  const result = qaChecks(root)
  assert.match(result.failure || '', /синтаксическая ошибка.*№2/)
  assert.deepEqual(result.checks, [result.failure])
  assert.doesNotMatch(JSON.stringify(result), /internalName/)
})

test('QA пропускает внешние скрипты и отсутствующую страницу без фиктивного успеха', (t) => {
  const { root, write } = fixture(t)
  assert.deepEqual(qaChecks(root), { checks: [] })
  write('<script src="external.js"></script><script type="application/json">bad(</script>')
  assert.deepEqual(qaChecks(root), { checks: [] })
})

test('QA соблюдает ограничения чтения на размер, тип и закрытые данные', (t) => {
  const { root, path, write } = fixture(t)
  fs.mkdirSync(path)
  assert.match(qaChecks(root).checks[0], /не проверен/)
  fs.rmdirSync(path)
  write(' '.repeat(96001) + '<script>bad(</script>')
  assert.match(qaChecks(root).failure || '', /синтаксическая ошибка/)
  for (const text of [' '.repeat(2 * 1024 * 1024 + 1), 'password=fixture', '\0']) {
    write('<script>bad(' + text + '</script>')
    const result = qaChecks(root)
    assert.equal(result.failure, undefined)
    assert.match(result.checks[0], /не проверен/)
  }
})
