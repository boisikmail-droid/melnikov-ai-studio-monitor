import { Lang, parse } from '@ast-grep/napi'

const js = /\.[cm]?[jt]sx?$/i
export function scriptLanguage(path: string) {
  if (!js.test(path)) return undefined
  return /\.tsx$/i.test(path) ? Lang.Tsx : /\.[cm]?ts$/i.test(path) ? Lang.TypeScript : Lang.JavaScript
}

function bounded(text: string, limit: number) {
  if (text.length <= limit) return text
  const suffix = '\n[фрагмент сокращён, уточните диапазон или find]'
  return (text.slice(0, Math.max(0, limit - suffix.length)) + suffix).slice(0, limit)
}

// Lines are one-based and inclusive. Keep original line breaks for an exact replace.
export function lineRange(raw: string, find: string, limit: number) {
  const match = /^([1-9]\d{0,6})-([1-9]\d{0,6})$/.exec(find.trim())
  if (!match || +match[1] > +match[2]) throw Error('Укажите диапазон строк в find, например 10-80')
  let start = 0
  for (let n = 1; n < +match[1]; n++) {
    start = raw.indexOf('\n', start) + 1
    if (!start || start >= raw.length) throw Error('Начало диапазона за концом файла')
  }
  let end = start
  for (let n = +match[1]; n <= +match[2] && end - start <= limit; n++) {
    const next = raw.indexOf('\n', end)
    if (next === -1) {
      end = raw.length
      break
    }
    end = next + 1
  }
  return bounded(raw.slice(start, end), limit)
}

export function searchLines(raw: string, find: string, limit: number) {
  if (!find.trim() || /[\r\n]/.test(find) || find.length > 512)
    throw Error('В find нужна часть одной строки до 512 символов')
  const hits: string[] = []
  let cursor = 0,
    line = 1
  while (cursor < raw.length) {
    const pos = raw.indexOf(find, cursor)
    if (pos < 0) break
    if (hits.length === 30) {
      hits.push('[показаны первые 30 совпавших строк]')
      break
    }
    for (let i = cursor; i < pos; i++) if (raw.charCodeAt(i) === 10) line++
    const from = Math.max(raw.lastIndexOf('\n', pos) + 1, pos - 90)
    const next = raw.indexOf('\n', pos)
    const to = Math.min(next < 0 ? raw.length : next, pos + find.length + 100)
    hits.push(line + ': ' + raw.slice(from, to).trimEnd())
    if (next < 0) break
    line++
    cursor = next + 1
  }
  return bounded(hits.join('\n') || 'Совпадений нет', limit)
}

export function outline(file: string, raw: string, limit: number) {
  const names: string[] = []
  const lang = scriptLanguage(file)
  function collect(source: string, offset: number) {
    const ast = parse(lang ?? Lang.JavaScript, source).root()
    const kinds = [
      'function_declaration',
      'generator_function_declaration',
      'class_declaration',
      'method_definition',
      'variable_declarator',
    ]
    if (lang === Lang.TypeScript || lang === Lang.Tsx)
      kinds.push(
        'interface_declaration',
        'type_alias_declaration',
        'enum_declaration',
        'abstract_class_declaration',
      )
    for (const node of ast.findAll({ rule: { any: kinds.map((kind) => ({ kind })) } })) {
      if (names.length >= 120) break
      let kind = String(node.kind())
      if (kind === 'variable_declarator') {
        const value = node.field('value')?.kind()
        if (value !== 'arrow_function' && value !== 'function_expression') continue
        kind = 'function'
      }
      const name = node.field('name')?.text()
      if (!name || !/^#?[\p{L}$_][\p{L}\d$_]{0,119}$/u.test(name)) continue
      const { start, end } = node.range()
      names.push(
        start.line +
          offset +
          1 +
          '-' +
          (end.line + offset + 1) +
          ' ' +
          kind.replace(/_(declaration|definition)$/, '') +
          ' ' +
          name,
      )
    }
  }
  if (lang) collect(raw, 0)
  else if (/\.(html|vue|svelte)$/i.test(file)) {
    for (const script of parse(Lang.Html, raw)
      .root()
      .findAll({ rule: { kind: 'script_element' } })) {
      if (names.length >= 120) break
      const body = script.children().find((child) => child.kind() === 'raw_text')
      if (body) collect(body.text(), body.range().start.line)
    }
  } else return 'Для этого языка используйте search и range.'
  if (names.length === 120) names.push('[лимит 120 объявлений, для остальных используйте search]')
  return bounded(names.join('\n') || 'Объявлений не найдено. Используйте search и range.', limit)
}
