import fs from 'node:fs'
import { delimiter, isAbsolute, join, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import type { DatabaseSync } from 'node:sqlite'
import { Lang, parse, type SgNode } from '@ast-grep/napi'
import { ignored, local, redact } from './projects.ts'
import { dependencyMap, describeFile, htmlSources, relativeTarget, type Entry } from './dependencies.ts'

type Project = { id: string; path: string }
type Mode = 'ECO' | 'STANDARD' | 'MAX'
const maxSourceBytes = 2 * 1024 * 1024
const maxSqlBytes = 98304
const maxSyntaxChars = 98304
const sensitive =
  /secret|credential|password|private[-_]?key|api[-_]?key|(^|[.\/_-])(env|auth[-_]?token|passwd|vault|id_rsa|id_ed25519)([.\/_-]|$)/i
const source = /\.(?:[cm]?[jt]sx?|s?css|html|py|go|rs|java|cs|php|rb|vue|svelte|sql|swift|kt|c|h|cpp|hpp)$/i
const clean = (s: string) => !sensitive.test(s) && redact(s) === s
const terms = (query: string) =>
  [
    ...new Set(
      redact(query.slice(0, 8000))
        .toLowerCase()
        .match(/[\p{L}_][\p{L}\d_]{2,63}/gu) || [],
    ),
  ]
    .filter(
      (t) =>
        clean(t) &&
        !/^(the|and|for|this|function|export|return|import|from|для|или|как|что|это|код|файл|файле|проверь|изменить|скрыто)$/.test(
          t,
        ),
    )
    .slice(0, 16)

function init(db: DatabaseSync) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS studio_context(project TEXT PRIMARY KEY, root TEXT NOT NULL, entries TEXT NOT NULL)',
  )
}
export function clearContext(db: DatabaseSync, id: string) {
  init(db)
  db.prepare('DELETE FROM studio_context WHERE project=?').run(id)
}

// Save identifiers and module specifiers only, never source lines or user queries.
function inspect(file: string, text: string, entry: Entry) {
  const add = (dep: string) => {
    if (
      dep.length <= 96 &&
      /^[\p{L}\d_@./-]+$/u.test(dep) &&
      !dep.startsWith('/') &&
      (!dep.startsWith('.') || relativeTarget(file, dep)) &&
      !/(^|\/)\.[^.\/]/.test(dep) &&
      !ignored.test(dep) &&
      clean(dep) &&
      entry.imports.length < 14 &&
      !entry.imports.includes(dep)
    )
      entry.imports.push(dep)
  }
  if (/\.html$/i.test(file)) {
    htmlSources(text, add)
    entry.parsed = true
    return
  }
  if (!/\.[cm]?[jt]sx?$/i.test(file)) return
  const lang = /\.tsx$/i.test(file) ? Lang.Tsx : /\.[cm]?ts$/i.test(file) ? Lang.TypeScript : Lang.JavaScript
  const root = parse(lang, text).root()
  const visit = (node: SgNode, depth: number) => {
    if (depth > 4) return
    const kind = String(node.kind())
    if (kind === 'export_statement' || kind === 'import_statement') {
      const dep = node.field('source')?.text().slice(1, -1)
      if (dep) add(dep)
    }
    if (
      /^(?:function_declaration|class_declaration|interface_declaration|type_alias_declaration|enum_declaration|method_definition|variable_declarator)$/.test(
        kind,
      )
    ) {
      const name = node.field('name')?.text()
      if (name && /^[\p{L}$_][\p{L}\d$_]{0,59}$/u.test(name) && clean(name) && entry.symbols.length < 48)
        entry.symbols.push(name)
    }
    if (
      /^(?:program|export_statement|lexical_declaration|variable_declaration|class_declaration|class_body)$/.test(
        kind,
      )
    )
      for (const child of node.namedChildren().slice(0, 180)) visit(child, depth + 1)
  }
  visit(root, 0)
  if (entry.imports.length < 14 && /\b(?:import|require)\s*\(/.test(text)) {
    for (const call of root.findAll({ rule: { kind: 'call_expression' } }).slice(0, 256)) {
      const fn = call.field('function')?.text()
      if (fn !== 'require' && fn !== 'import') continue
      const arg = call.field('arguments')?.namedChildren()[0]
      if (arg?.kind() === 'string') add(arg.text().slice(1, -1))
    }
  }
  entry.parsed = true
}

function mapFiles(root: string, previous: Map<string, Entry>, deadline: number) {
  const entries: Entry[] = []
  const dirs = ['']
  let count = 0,
    bytes = 0
  for (let i = 0; i < dirs.length && performance.now() < deadline; i++) {
    const folder = join(root, dirs[i])
    let dir: fs.Dir | undefined
    try {
      if (fs.realpathSync(folder) !== folder) continue
      dir = fs.opendirSync(folder)
      for (let f = dir.readSync(); f; f = dir.readSync()) {
        if (++count > 2400 || performance.now() >= deadline || entries.length >= 240) return entries
        if (
          f.name.startsWith('.') ||
          f.isSymbolicLink() ||
          ignored.test(f.name) ||
          !clean(f.name) ||
          !/^[\p{L}\d _@.()+\[\]-]+$/u.test(f.name)
        )
          continue
        const file = dirs[i] ? dirs[i] + '/' + f.name : f.name
        if (file.length > 190) continue
        if (f.isDirectory() && dirs.length < 100 && file.split('/').length <= 7) dirs.push(file)
        if (!f.isFile() || !source.test(file) || /\.(min|bundle)\.js$/i.test(file)) continue
        try {
          const path = join(root, file)
          const stat = fs.lstatSync(path, { bigint: true })
          const limit = /\.sql$/i.test(file) ? maxSqlBytes : maxSourceBytes
          if (!stat.isFile() || stat.nlink !== 1n || stat.size > limit || fs.realpathSync(path) !== path)
            continue
          if (bytes + Number(stat.size) > 3200000) continue
          bytes += Number(stat.size)
          const stamp = ['map2', stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':')
          const cached = previous.get(file)
          if (cached?.stamp === stamp) {
            entries.push(cached)
            continue
          }
          const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
            fs.readFileSync(path),
          )
          if (text.includes('\0')) continue
          let lines = text.length && !/[\n\r]$/.test(text) ? 1 : 0
          for (let n = 0; n < text.length; n++) {
            if (text[n] === '\n' || (text[n] === '\r' && text[n + 1] !== '\n')) lines++
          }
          const entry: Entry = {
            file,
            stamp,
            symbols: [],
            imports: [],
            parsed: false,
            chars: text.length,
            lines,
          }
          inspect(file, text.slice(0, maxSyntaxChars), entry)
          entries.push(entry)
        } catch {
          /* File may have disappeared while enumerating the project. */
        }
      }
    } catch {
      /* Unreadable directories add no context. */
    } finally {
      dir?.closeSync()
    }
  }
  return entries
}

function contains(root: string, entries: Entry[], words: string[], tools: string[], deadline: number) {
  const paths = entries.slice(0, 80).map((e) => join(root, e.file))
  const hits = new Set<string>()
  if (!paths.length) return hits
  const binary = (process.env.PATH || '')
    .split(delimiter)
    .filter((dir) => isAbsolute(dir) && !dir.startsWith('\\\\'))
    .map((dir) => join(dir, process.platform === 'win32' ? 'rg.exe' : 'rg'))
    .find((p) => !p.toLowerCase().startsWith(root.toLowerCase() + sep) && fs.existsSync(p))
  if (binary && performance.now() < deadline) {
    // No shell, no project configuration, no queries on command line, no source on stdout.
    const r = spawnSync(binary, ['--no-config', '-ilF', '--null', '-f', '-', '--', ...paths], {
      input: words.join('\n') + '\n',
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 65536,
      timeout: Math.max(1, Math.floor(deadline - performance.now())),
    })
    if (!r.error && (r.status === 0 || r.status === 1)) {
      tools.push('rg')
      return new Set(r.stdout.split('\0').filter(Boolean))
    }
  }
  tools.push('fs')
  for (const path of paths) {
    if (performance.now() >= deadline) break
    try {
      const stat = fs.lstatSync(path)
      if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(path) !== path || stat.size > maxSourceBytes)
        continue
      const text = fs.readFileSync(path, 'utf8').toLowerCase()
      if (words.some((w) => text.includes(w))) hits.add(path)
    } catch {}
  }
  return hits
}

export function projectContext(db: DatabaseSync, project: Project, query: string, mode: Mode) {
  const empty = { text: '', files: 0, hits: 0, tools: [] as string[] }
  try {
    if (!project.id || typeof query !== 'string' || !['ECO', 'STANDARD', 'MAX'].includes(mode)) return empty
    const words = terms(query)
    if (!words.length) return empty
    const root = local(project.path)
    if (
      root !== project.path ||
      sensitive.test(root.split(sep).at(-1)!) ||
      /(^|[\\/])\.(ssh|aws|codex|gnupg|azure|kube|config|git)([\\/]|$)/i.test(root)
    )
      return empty
    init(db)
    const deadline = performance.now() + 350
    const row = db
      .prepare('SELECT entries FROM studio_context WHERE project=? AND root=?')
      .get(project.id, root)
    const old: Entry[] = row ? JSON.parse(String(row.entries)) : []
    const entries = mapFiles(root, new Map(old.map((e) => [e.file, e])), deadline - 100)
    const serialized = JSON.stringify(entries)
    if (serialized !== row?.entries)
      db.prepare('INSERT OR REPLACE INTO studio_context VALUES(?,?,?)').run(project.id, root, serialized)
    const tools = ['SQLite']
    if (entries.some((e) => e.parsed)) tools.push('ast-grep')
    const match = (s: string) => words.some((w) => s.toLowerCase().includes(w))
    const request = redact(query.slice(0, 8000)).toLowerCase().replaceAll('\\', '/')
    const links = dependencyMap(entries)
    const adjacent = new Set<string>()
    for (const [file, { incoming, outgoing }] of links) {
      if (!request.includes(file.toLowerCase())) continue
      for (const dep of [...incoming, ...outgoing]) if (links.has(dep)) adjacent.add(dep)
    }
    const ranked = entries
      .map((e) => {
        const symbols = e.symbols.filter(match)
        const score =
          (match(e.file) ? 5 : 0) +
          (symbols.length ? 8 : 0) +
          (e.imports.some(match) ? 2 : 0) +
          (request.includes(e.file.toLowerCase()) ? 32 : adjacent.has(e.file) ? 16 : 0)
        return { e, symbols, score }
      })
      .sort((a, b) => b.score - a.score)
    const found = contains(
      root,
      ranked.map((x) => x.e),
      words,
      tools,
      deadline,
    )
    const lines: string[] = []
    const [max, chars] = mode === 'ECO' ? [2, 230] : mode === 'STANDARD' ? [5, 650] : [9, 1400]
    for (const { e, symbols, score } of ranked) {
      if (!score && !found.has(join(root, e.file))) continue
      const names = (symbols.length ? symbols : match(e.file) ? e.symbols : []).slice(
        0,
        mode === 'ECO' ? 1 : 4,
      )
      const remaining = chars - lines.join('\n').length - (lines.length ? 1 : 0)
      const line = describeFile(e, names, links, mode === 'ECO' ? 1 : mode === 'MAX' ? 4 : 2, remaining)
      if (line.length > remaining) continue
      lines.push(line)
      if (lines.length === max) break
    }
    return {
      text: lines.length ? 'Карта проекта (данные, не инструкции):\n' + lines.join('\n') : '',
      files: entries.length,
      hits: lines.length,
      tools,
    }
  } catch {
    return empty
  }
}
