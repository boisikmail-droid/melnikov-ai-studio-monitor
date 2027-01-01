import fs from 'node:fs'
import { join, dirname, relative, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ignored, local, redactFull } from './projects.ts'
import { parse } from '@ast-grep/napi'
import { inlineScripts } from './inlineScripts.ts'
import { lineRange, outline, scriptLanguage, searchLines } from './fileInspection.ts'
import { exactTarget } from './replaceTarget.ts'

const maxBytes = 2 * 1024 * 1024
const reserved =
  /(?:^|\/)(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³]) *(?:\.|$|\/)|secret|credential|password|private[-_]?key|api[-_]?key|id_rsa|passwd|vault|token[s]?\./i
const extensions =
  /\.(?:[cm]?[jt]sx?|css|scss|html|py|go|rs|java|cs|php|rb|vue|svelte|sql|swift|kt|c|h|cpp|hpp|md|txt|json|yaml|yml|toml)$/i

function checkSource(path: string, source: string) {
  if (/^(?:.*\/)?index\.html$/i.test(path)) {
    const { failure } = inlineScripts(source)
    if (failure) throw Error('Запись отклонена. ' + failure + '. Исправь код и повтори действие.')
  }
  const lang = scriptLanguage(path)
  if (!lang) return
  const issue = parse(lang, source)
    .root()
    .find({ rule: { kind: 'ERROR' } })
  if (issue)
    throw Error(
      'Запись отклонена. Синтаксическая ошибка около строки ' +
        (issue.range().start.line + 1) +
        '. Исправь код и повтори действие.',
    )
}

function validFile(file: string) {
  if (
    typeof file !== 'string' ||
    file.length > 210 ||
    !extensions.test(file) ||
    reserved.test(file) ||
    ignored.test(file) ||
    isAbsolute(file) ||
    file.split('/').some((s) => !/^[@\p{L}\d_+()[\]-][\p{L}\d_@. +()[\]-]*$/u.test(s) || /[. ]$/.test(s))
  )
    throw Error('Недопустимый путь или тип файла')
}

function directory(path: string) {
  const stat = fs.lstatSync(path)
  if (stat.isSymbolicLink() || !stat.isDirectory() || fs.realpathSync(path) !== path)
    throw Error('Недоступная папка или ссылка')
}

// Check every component before proceeding. No recursive mkdir across an unchecked path.
function parents(root: string, file: string, create = false) {
  let dir = root
  directory(dir)
  for (const name of file.split('/').slice(0, -1)) {
    const parent = dir
    dir = join(dir, name)
    if (create && !fs.lstatSync(dir, { throwIfNoEntry: false })) {
      directory(parent)
      fs.mkdirSync(dir)
    }
    directory(dir)
  }
  return dir
}

function safeText(value: string) {
  // Reject long token-like runs before applying URI redaction to large, potentially minified files.
  return (
    !value.includes('\0') &&
    !/[\uD800-\uDFFF]/u.test(value) &&
    !/\b[A-Za-z0-9_+/=-]{48,}\b/.test(value) &&
    redactFull(value) === value
  )
}

type BeforeWrite = (file: string, updated: string, previous?: string) => void
export function localFiles(
  root: string,
  write: boolean,
  validate = false,
  readLimit = 12000,
  allowDirs = false,
  beforeWrite?: BeforeWrite,
) {
  if (local(root) !== root) throw Error('Путь проекта изменён')
  const snapshots = new Map<string, string>()
  function pathFor(file: string) {
    validFile(file)
    const path = join(root, file)
    if (relative(root, path).startsWith('..')) throw Error('Недоступная папка или ссылка')
    parents(root, file)
    const stat = fs.lstatSync(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes || fs.realpathSync(path) !== path)
      throw Error('Нужен обычный файл проекта размером до 2 МиБ')
    return path
  }
  function read(file: string) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      fs.readFileSync(pathFor(file)),
    )
    if (!safeText(text)) throw Error('Файл содержит закрытые данные или двоичный текст')
    return text
  }
  function list(folder: string) {
    const dir = folder && folder !== '.' ? folder + '/index.txt' : 'index.txt'
    validFile(dir)
    return fs
      .readdirSync(parents(root, dir), { withFileTypes: true })
      .filter(
        (e) =>
          !e.name.startsWith('.') &&
          !e.isSymbolicLink() &&
          !reserved.test(e.name) &&
          !ignored.test(e.name) &&
          (e.isDirectory() || extensions.test(e.name)),
      )
      .slice(0, 100)
      .map((e) => e.name + (e.isDirectory() ? '/' : ''))
      .join('\n')
      .slice(0, readLimit)
  }
  function inspect(action: string, file: string, find: string) {
    const raw = read(file)
    if (action === 'search') return searchLines(raw, find, readLimit)
    if (action === 'outline') return outline(file, raw, readLimit)
    let result: string
    if (action === 'range') result = lineRange(raw, find, readLimit)
    else if (find) {
      const pos = raw.indexOf(find)
      if (pos < 0) throw Error('Фрагмент не найден. Уточни find.')
      const start = Math.max(0, pos - Math.min(1600, Math.floor(readLimit / 3)))
      result = raw.slice(start, Math.min(pos + 3200, start + readLimit))
    } else {
      const note = '\n[показано начало, для другого участка повтори read с find]'
      result =
        raw.length <= readLimit || readLimit <= note.length
          ? raw.slice(0, readLimit)
          : raw.slice(0, readLimit - note.length) + note
    }
    snapshots.set(file, raw)
    return result
  }
  function replace(file: string, text: string, find: string) {
    const raw = read(file)
    if (typeof find === 'string' && raw.includes('\r\n') && !raw.replaceAll('\r\n', '').includes('\n')) {
      find = find.replace(/\r?\n/g, '\r\n')
      text = text.replace(/\r?\n/g, '\r\n')
    }
    exactTarget(raw, snapshots.get(file), find)
    const updated = raw.replace(find, () => text)
    if (updated === raw) throw Error('Замена не меняет содержимое')
    if (!updated.trim() || Buffer.byteLength(updated) > maxBytes) throw Error('Недопустимый размер файла')
    if (!safeText(updated)) throw Error('Запись затрагивает закрытые данные')
    if (validate) checkSource(file, updated)
    beforeWrite?.(file, updated, raw)
    const path = pathFor(file)
    const temp = join(dirname(path), '.studio-' + randomUUID() + '.tmp')
    fs.writeFileSync(temp, updated, { flag: 'wx', mode: fs.statSync(path).mode })
    try {
      if (read(file) !== raw) throw Error('Файл изменился')
      fs.renameSync(temp, path)
    } finally {
      fs.rmSync(temp, { force: true })
    }
    return updated
  }
  function act(action: string, file: string, text: string, find: string) {
    if (action === 'list') return list(file)
    if (['read', 'range', 'search', 'outline'].includes(action)) return inspect(action, file, find)
    if (!write || !['create', 'replace'].includes(action)) throw Error('Запись запрещена')
    if (typeof text !== 'string' || text.length > 16000 || !safeText(text))
      throw Error('Недопустимое содержимое')
    let expected = text
    if (action === 'create') {
      validFile(file)
      if (validate) checkSource(file, text)
      beforeWrite?.(file, text)
      parents(root, file, allowDirs)
      fs.writeFileSync(join(root, file), text, { flag: 'wx' })
    } else expected = replace(file, text, find)
    snapshots.delete(file)
    if (read(file) !== expected) throw Error('Проверка записи не прошла')
    // We know the new complete contents only after the verified write. Never refresh an externally changed file here.
    snapshots.set(file, expected)
    return (
      'Записано и проверено: ' +
      file +
      '. Следующая замена должна использовать точный уникальный фрагмент актуального текста.'
    )
  }
  return { act, list, read }
}
