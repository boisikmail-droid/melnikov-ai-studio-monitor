import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { projectContext, clearContext } from '../server/context.ts'

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-map-')))
  const project = { id: 'sample', path: join(base, 'work') }
  fs.mkdirSync(project.path)
  t.after(() => {
    db.close()
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 })
  })
  const write = (name: string, value: string) => fs.writeFileSync(join(project.path, name), value)
  return { db, base, project, write }
}
test('Карта: точные символы, импорты, повторное чтение, изменение и удаление', (t) => {
  const { db, project, write } = fixture(t)
  const one = "import {score} from './rates'; export function estimatePrice(){return score('RAW_TEXT')}"
  write('billing.ts', one)
  write('cart.js', 'const checkout = () => true')
  const result = projectContext(db, project, 'estimatePrice', 'STANDARD')
  assert.equal(result.hits, 1)
  assert.ok(result.tools.includes('ast-grep'))
  assert.match(result.text, /billing.ts · estimatePrice → .\/rates/)
  assert.doesNotMatch(result.text, /RAW_TEXT|cart/)
  assert.deepEqual(projectContext(db, project, 'estimatePrice', 'STANDARD').text, result.text)
  assert.equal(db.prepare('SELECT changes() n').get()?.n, 1)
  assert.equal(db.prepare('SELECT total_changes() n').get()?.n, 1)
  write('billing.ts', one.replace('estimatePrice', 'estimateTotal'))
  assert.equal(projectContext(db, project, 'estimatePrice', 'STANDARD').hits, 0)
  assert.match(projectContext(db, project, 'estimateTotal', 'ECO').text, /estimateTotal/)
  fs.unlinkSync(join(project.path, 'billing.ts'))
  assert.equal(projectContext(db, project, 'estimateTotal', 'MAX').hits, 0)
  assert.doesNotMatch(
    String(db.prepare('SELECT entries FROM studio_context').get()?.entries),
    /billing|RAW_TEXT/,
  )
  clearContext(db, project.id)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM studio_context').get()?.n, 0)
})
test('Карта: исключены закрытые пути, ссылки, секреты, бинарные и крупные файлы', (t) => {
  const { db, project, base, write } = fixture(t)
  const value = 'export const hiddenMarker = "RAW_TEXT"'
  for (const dir of ['node_modules', '.private', 'credentials', 'dist']) {
    fs.mkdirSync(join(project.path, dir))
    write(dir + '/data.ts', value)
  }
  write('secrets.ts', value)
  write('config.env.ts', value)
  write('dump.sql', value.repeat(4000))
  write(
    'safe.ts',
    "import x from './secrets';import y from './.private/data'; export const publicFn=()=>true",
  )
  fs.writeFileSync(join(base, 'outside.ts'), value)
  fs.linkSync(join(base, 'outside.ts'), join(project.path, 'copy.ts'))
  const outside = join(base, 'external')
  fs.mkdirSync(outside)
  fs.writeFileSync(join(outside, 'data.ts'), value)
  fs.symlinkSync(outside, join(project.path, 'alias'), 'junction')
  const result = projectContext(db, project, 'hiddenMarker', 'MAX')
  assert.equal(result.files, 1)
  assert.equal(result.text, '')
  assert.doesNotMatch(
    String(db.prepare('SELECT entries FROM studio_context').get()?.entries),
    /hiddenMarker|secret|private|RAW_TEXT/,
  )
  assert.equal(
    projectContext(db, { id: 'forged', path: join(project.path, 'alias') }, 'hiddenMarker', 'ECO').hits,
    0,
  )
  assert.equal(projectContext(db, project, '', 'ECO').text, '')
})
test('Карта: поиск по содержимому, резервный путь без rg и ограничения режимов', (t) => {
  const { db, project, write } = fixture(t)
  for (let i = 0; i < 10; i++) write('module' + i + '.py', 'def build():\n  return "RockyMountain"')
  const run = (mode: 'ECO' | 'STANDARD' | 'MAX') => projectContext(db, project, 'RockyMountain', mode)
  const standard = run('STANDARD')
  assert.equal(standard.hits, 5)
  assert.doesNotMatch(standard.text, /return|RockyMountain/)
  const old = process.env.PATH
  try {
    process.env.PATH = ''
    const eco = run('ECO'),
      max = run('MAX')
    assert.ok(eco.tools.includes('fs'))
    assert.equal(eco.hits, 2)
    assert.equal(max.hits, 9)
    assert.equal(standard.text, run('STANDARD').text)
    assert.ok(eco.text.length < standard.text.length && standard.text.length < max.text.length)
  } finally {
    if (old === undefined) delete process.env.PATH
    else process.env.PATH = old
  }
})
