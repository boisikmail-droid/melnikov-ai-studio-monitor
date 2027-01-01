import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { localFiles } from '../server/localFiles.ts'
import { redact } from '../server/projects.ts'

function fixture(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-files-')))
  const root = join(dir, 'project')
  fs.mkdirSync(root)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return root
}

test('Большой файл: поиск, чтение строк и точечная замена сохраняют BOM, CRLF и остальные строки', (t) => {
  const root = fixture(t)
  const files = localFiles(root, true, false, 1200)
  const file = 'large.ts'
  const original = '\uFEFF' + '// item\r\n'.repeat(65000) + 'const target = 41\r\n// end\r\n'
  fs.writeFileSync(join(root, file), original)
  assert.equal(redact(original).length, 100000)
  assert.equal(files.act('search', file, '', 'target'), '65001: const target = 41')
  assert.ok(files.act('search', file, '', 'item').length <= 1200)
  assert.throws(() => files.act('replace', file, '42', '41'))
  assert.ok(files.act('read', file, '', '').length <= 1200)
  assert.match(files.act('read', file, '', 'target'), /const target = 41/)
  assert.ok(files.act('range', file, '', '1-900').length <= 1200)
  assert.equal(files.act('range', file, '', '65001-65002'), 'const target = 41\r\n// end\r\n')
  files.act('replace', file, '42\n// end', '41\n// end')
  assert.equal(fs.readFileSync(join(root, file), 'utf8'), original.replace('41', '42'))
  for (const query of ['0-20', '1-0', '100000-100001', '2.1', '-1-2', '1-2-3'])
    assert.throws(() => files.act('range', file, '', query))
  assert.throws(() => files.act('search', file, '', ''))
})

test('Размер до 2 МиБ включительно, отказ при изменении прочитанного файла и обнаружении закрытого текста за пределом отчёта', (t) => {
  const root = fixture(t)
  const files = localFiles(root, true)
  const file = 'test.txt',
    path = join(root, file)
  const full = 'a\n'.repeat(1024 * 1024 - 1) + '42'
  fs.writeFileSync(path, full)
  assert.equal(files.act('range', file, '', '1048576-1048576'), '42')
  assert.throws(() => files.act('replace', file, '1024', '42'), /размер/)
  assert.equal(fs.readFileSync(path, 'utf8'), full)
  fs.writeFileSync(path, full + '1')
  assert.throws(() => files.act('range', file, '', '1-2'), /2 МиБ/)
  fs.writeFileSync(path, full.slice(2))
  assert.throws(() => files.act('replace', file, '43', '42'), /актуальный файл/)
  fs.writeFileSync(path, 'public\n'.repeat(25000) + 'password = fixture')
  for (const action of ['read', 'range', 'outline', 'search'])
    assert.throws(() => files.act(action, file, '', '1-2'), /закрытые данные/)
})

test('Оглавление TS и встроенного JS показывает границы объявлений без тела', (t) => {
  const root = fixture(t)
  const files = localFiles(root, false)
  fs.writeFileSync(
    join(root, 'module.ts'),
    'class Order {\n  amount() {return 100}\n}\nfunction price() {}\nconst pay = () => true',
  )
  const lines = files.act('outline', 'module.ts', '', '')
  for (const label of ['1-3 class Order', '2-2 method amount', '4-4 function price', '5-5 function pay'])
    assert.ok(lines.includes(label))
  assert.doesNotMatch(lines, /return|100/)
  fs.writeFileSync(join(root, 'index.html'), '<html>\n<script>\nfunction init(){}\n</script></html>')
  assert.equal(files.act('outline', 'index.html', '', ''), '3-3 function init')
})

test('Создание родителей только по разрешению, с проверкой полного пути и кода до mkdir', (t) => {
  const root = fixture(t)
  const path = 'src/pages/card.ts'
  const created: string[] = []
  const writer = localFiles(root, true, true, 12000, true, (file, updated, previous) => {
    if (updated.includes('deny')) throw Error('Отклонено')
    created.push(file + ':' + (previous ?? ''))
  })
  assert.throws(() => localFiles(root, true).act('create', path, 'ok', ''))
  assert.throws(
    () => localFiles(root, false, true, 12000, true).act('create', path, 'ok', ''),
    /Запись запрещена/,
  )
  for (const name of [
    'src/../other.js',
    'src/.git/config.txt',
    'src/node_modules/a.js',
    'src/NUL/file.ts',
    'src\\out.ts',
    'src//a.js',
    'src/secret.json',
    'src/a.exe',
  ])
    assert.throws(() => writer.act('create', name, 'ok', ''))
  assert.throws(() => writer.act('create', path, 'const = ;', ''), /Синтаксическая ошибка/)
  assert.throws(() => writer.act('create', path, 'deny', ''), /Отклонено/)
  assert.throws(() => writer.act('create', path, 'password = hidden', ''))
  assert.throws(() => writer.act('create', path, '\uD800', ''))
  assert.throws(() => writer.act('list', 'src/pages', '', ''))
  assert.deepEqual(fs.readdirSync(root), [])
  writer.act('create', path, 'const x = 1', '')
  writer.act('range', path, '', '1-1')
  writer.act('replace', path, '2', '1')
  assert.deepEqual(created, [path + ':', path + ':const x = 1'])
  assert.throws(() => writer.act('create', path, 'const x = 3', ''))
  assert.equal(fs.readFileSync(join(root, path), 'utf8'), 'const x = 2')
})

test('Родители проверяются повторно при записи, в том числе после изменения дерева каталогов', (t) => {
  const root = fixture(t)
  const outside = join(root, '..', 'outside')
  fs.mkdirSync(outside)
  const link = join(root, 'linked')
  try {
    fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    // Managed Windows can deny junction creation. Exercise the same component check with a test double.
    fs.mkdirSync(link)
    const stat = fs.lstatSync
    t.mock.method(fs, 'lstatSync', (file: string, options: unknown) => {
      const actual = stat(file, options as { throwIfNoEntry: false })
      if (file === link && actual) actual.isSymbolicLink = () => true
      return actual
    })
  }
  const writer = localFiles(root, true, false, 12000, true)
  assert.throws(() => writer.act('create', 'linked/new/file.txt', 'hello', ''), /ссылка/)
  assert.deepEqual(fs.readdirSync(outside), [])
  assert.equal(fs.existsSync(join(link, 'new')), false)
})
