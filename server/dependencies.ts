import { posix } from 'node:path'
import { Lang, parse } from '@ast-grep/napi'
import { reviewChars, reviewLines } from './architecture.ts'

export type Entry = {
  file: string
  stamp: string
  symbols: string[]
  imports: string[]
  parsed: boolean
  lines: number
  chars: number
}

// Walk only static URLs, never load the document or fetch assets. Strip all parameters before saving.
export function htmlSources(text: string, add: (specifier: string) => void) {
  const root = parse(Lang.Html, text).root()
  for (const kind of ['start_tag', 'self_closing_tag']) {
    for (const tag of root.findAll({ rule: { kind } }).slice(0, 512)) {
      const [name, ...attributes] = tag.namedChildren()
      const element = name?.text().toLowerCase()
      if (element !== 'script' && element !== 'link') continue
      const attrs = new Map<string, string>()
      for (const attribute of attributes) {
        const [key, value] = attribute.namedChildren()
        if (key && value) attrs.set(key.text().toLowerCase(), value.text().replace(/^['"]|['"]$/g, ''))
      }
      if (element === 'link' && attrs.get('rel')?.toLowerCase() !== 'stylesheet') continue
      const url = attrs.get(element === 'script' ? 'src' : 'href')?.split(/[?#]/, 1)[0]
      if (!url || url.startsWith('/') || url.includes(':')) continue
      add(url.startsWith('.') ? url : './' + url)
    }
  }
}

export function relativeTarget(file: string, specifier: string) {
  if (!/^\.\.?\//.test(specifier)) return
  const target = posix.join(posix.dirname(file), specifier)
  if (target === '..' || target.startsWith('../')) return
  return target
}

const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']
function resolveImport(files: Set<string>, file: string, specifier: string) {
  const target = relativeTarget(file, specifier)
  if (!target) return
  if (files.has(target)) return target
  const ts = target.replace(/\.(c|m)?js(x?)$/, '.$1ts$2')
  if (ts !== target && files.has(ts)) return ts
  for (const suffix of ['', '/index']) {
    for (const ext of extensions) {
      const candidate = target + suffix + ext
      if (files.has(candidate)) return candidate
    }
  }
}

// Recompute edges from the current safe file list even when individual AST entries are cached.
export function dependencyMap(entries: Entry[]) {
  const files = new Set(entries.map((e) => e.file))
  const links = new Map(
    entries.map(({ file }) => [file, { outgoing: new Set<string>(), incoming: new Set<string>() }]),
  )
  for (const entry of entries) {
    const edges = links.get(entry.file)!
    for (const dep of entry.imports) {
      const target = resolveImport(files, entry.file, dep)
      if (target === entry.file) continue
      if (target) links.get(target)!.incoming.add(entry.file)
      edges.outgoing.add(target || dep)
    }
  }
  return links
}

export function describeFile(
  entry: Entry,
  names: string[],
  links: ReturnType<typeof dependencyMap>,
  count: number,
  budget: number,
) {
  const { incoming, outgoing } = links.get(entry.file)!
  const large = entry.lines >= reviewLines || entry.chars >= reviewChars
  const size =
    ' · ' + entry.lines + ' стр., ' + entry.chars + ' симв.' + (large ? ' · проверь декомпозицию' : '')
  let line = entry.file
  const append = (extra: string) => {
    if (line.length + extra.length + size.length <= budget) line += extra
  }
  if (names.length) append(' · ' + names.join(', '))
  const targets = [...outgoing].sort((a, b) => Number(links.has(b)) - Number(links.has(a)))
  if (targets.length) append(' → ' + targets.slice(0, count).join(', '))
  if (incoming.size) append(' ← ' + [...incoming].slice(0, count).join(', '))
  return line + size
}
