import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  direct,
  equalPath,
  fingerprint,
  mkdirPrivate,
  safeFile,
  snapshot,
  type Snapshot,
} from './graphifyScope.ts'
import { extractGraph, installed, version, type CompactGraph } from './graphifyRuntime.ts'
import { pathsOverlap, redactFull } from './projects.ts'
import type { GraphifyIndexStatus, GraphifyQueryResult } from '../shared.ts'

type Index = CompactGraph & {
  schema: 1
  version: string
  key: string
  indexDigest: string
  builtAt: string
  files: number
  branch: string
  head: string
  sourceHash: string
}
type Transition = { baseBranch: string; baseCommit: string; taskBranch: string }
const hash = /^[a-f0-9]{64}$/
const revisionHash = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/
const validBranch = (branch: string) =>
  /^[A-Za-z0-9][A-Za-z0-9_./-]{0,180}$/.test(branch) &&
  !branch.includes('..') &&
  !branch.includes('//') &&
  !branch.endsWith('/') &&
  !branch.split('/').some((s) => s.startsWith('.'))
class InvalidIndex extends Error {}
const canon = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s)
const digest = (
  r: Pick<Index, 'schema' | 'version' | 'key' | 'branch' | 'head' | 'sourceHash' | 'vertices' | 'links'>,
) =>
  fingerprint(
    JSON.stringify([r.schema, r.version, r.key, r.branch, r.head, r.sourceHash, r.vertices, r.links]),
  )
const same = (i: Index, s: Snapshot, tr?: Transition) =>
  i.sourceHash === s.sourceHash &&
  ((i.branch === s.branch && i.head === s.head) ||
    !!(
      tr &&
      i.head &&
      tr.baseCommit === i.head &&
      s.head === i.head &&
      tr.baseBranch === i.branch &&
      tr.taskBranch === s.branch
    ))
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
function select(i: CompactGraph, q: string, budget: number) {
  const tokens = q.toLowerCase().match(/[\p{L}\p{N}_$]+/gu) ?? []
  const refs = i.vertices.map((n) => n.file + ':' + n.line + ' ' + n.label)
  const rank = i.vertices
    .map((n, k) => {
      const label = n.label.toLowerCase().replace(/^\./, '').replace(/\(\)$/, ''),
        file = n.file.toLowerCase()
      return {
        k,
        score: tokens.reduce(
          (s, t) => s + (t === label ? 10 : label.includes(t) ? 5 : file.includes(t) ? 2 : 0),
          0,
        ),
      }
    })
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score || order(refs[a.k], refs[b.k]))
    .slice(0, 8)
  if (!rank.length) throw Error('Graphify: совпадений нет. Укажите имя класса, функции или файла.')
  const found = new Set(rank.map((x) => x.k)),
    lines: string[] = [],
    seen = new Set<string>()
  const push = (line: string) => {
    if (!seen.has(line) && lines.join('\n').length + (lines.length ? 1 : 0) + line.length <= budget) {
      lines.push(line)
      seen.add(line)
    }
  }
  // Always include a direct reference; edges are one-hop and never include source text or full-graph metadata.
  push(refs[rank[0].k])
  const edges = i.links
    .filter((e) => found.has(e.a) || found.has(e.b))
    .map((e) => ({
      label: refs[e.a] + ' --' + e.kind + ' (' + e.confidence + ')--> ' + refs[e.b],
      priority: e.kind === 'contains' ? 1 : 0,
    }))
    .sort((a, b) => a.priority - b.priority || order(a.label, b.label))
  for (const e of edges.slice(0, 24)) push(e.label)
  for (const { k } of rank) push(refs[k])
  if (!lines.length) throw Error('Graphify: лимит слишком мал для ссылки на файл.')
  return lines.join('\n')
}
export function createGraphify(home: string) {
  let busy = false
  async function location(id: string, root: string) {
    const checked = await direct(root),
      base = await direct(home)
    if (!id || id.length > 256 || pathsOverlap(base, checked))
      throw Error('Graphify: недопустимая папка проекта.')
    const key = fingerprint(JSON.stringify([id, canon(checked)])),
      storage = path.join(base, 'graphify-index-v1')
    return { root: checked, base, storage, key, file: path.join(storage, key + '.json') }
  }
  async function load(loc: Awaited<ReturnType<typeof location>>): Promise<Index | null> {
    try {
      await direct(loc.storage)
      const data = (await safeFile(loc.file, 12 * 1024 * 1024))!
      let i: Index
      try {
        i = JSON.parse(data.toString()) as Index
      } catch {
        throw new InvalidIndex('Graphify: invalid index JSON.')
      }
      if (
        !i ||
        i.schema !== 1 ||
        i.version !== version ||
        i.key !== loc.key ||
        !hash.test(i.indexDigest) ||
        !hash.test(i.sourceHash) ||
        typeof i.branch !== 'string' ||
        (i.branch !== '' && !validBranch(i.branch)) ||
        typeof i.head !== 'string' ||
        (i.head !== '' && !revisionHash.test(i.head)) ||
        !Array.isArray(i.vertices) ||
        !Array.isArray(i.links) ||
        digest(i) !== i.indexDigest
      )
        throw new InvalidIndex('Graphify: индекс повреждён; пересоберите.')
      return i
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }
  const info = (i: Index): GraphifyIndexStatus => ({
    available: true,
    state: 'ready',
    version,
    indexDigest: i.indexDigest,
    builtAt: i.builtAt,
    files: i.files,
    nodes: i.vertices.length,
    edges: i.links.length,
    ...(i.branch && validBranch(i.branch) && redactFull(i.branch) === i.branch ? { branch: i.branch } : {}),
    ...(i.head && revisionHash.test(i.head) ? { head: i.head } : {}),
  })
  const unavailable: GraphifyIndexStatus = {
    available: false,
    state: 'unavailable',
    reason: 'Graphify ' + version + ' не установлен в приватном окружении Studio.',
  }
  async function rebuild(
    id: string,
    root: string,
    force: boolean,
  ): Promise<{ outcome: 'built' | 'unchanged'; index: GraphifyIndexStatus }> {
    if (busy) throw Error('Graphify: идёт другая сборка.')
    busy = true
    try {
      if (!(await installed())) throw Error(unavailable.reason)
      const l = await location(id, root)
      if (!force) {
        let existing: Index | null
        try {
          existing = await load(l)
        } catch (e) {
          if (!(e instanceof InvalidIndex)) throw e
          existing = null
        }
        // No-op refresh: verify the exact current snapshot, not last build time or job result.
        // Keep the existing file/digest/timestamp and do not spawn the Graphify extractor.
        if (existing && same(existing, await snapshot(l.root)))
          return { outcome: 'unchanged', index: info(existing) }
      }
      const storage = await mkdirPrivate(l.storage)
      const stage = await fs.mkdtemp(path.join(storage, 'build-'))
      try {
        const src = await mkdirPrivate(path.join(stage, 'src')),
          isolated = await mkdirPrivate(path.join(stage, 'home'))
        const snap = await snapshot(l.root, src)
        if (!snap.files.length) throw Error('Graphify: разрешённых исходных файлов нет.')
        const graph = await extractGraph(src, isolated, snap.files)
        if (!graph.vertices.length) throw Error('Graphify: извлечение не вернуло безопасных символов.')
        const i: Index = {
          ...graph,
          schema: 1,
          version,
          key: l.key,
          indexDigest: '',
          builtAt: new Date().toISOString(),
          files: snap.files.length,
          sourceHash: snap.sourceHash,
          branch: snap.branch,
          head: snap.head,
        }
        i.indexDigest = digest(i)
        const data = JSON.stringify(i)
        if (Buffer.byteLength(data) > 12 * 1024 * 1024)
          throw Error('Graphify: индекс превышает лимит хранения.')
        if (!same(i, await snapshot(l.root)))
          throw Error('Graphify: исходники изменились во время извлечения. Повторите сборку.')
        const tmp = path.join(stage, randomUUID() + '.json')
        await fs.writeFile(tmp, data, { flag: 'wx', mode: 0o600 })
        await direct(storage)
        await fs.rename(tmp, l.file)
        return { outcome: 'built', index: info(i) }
      } finally {
        if (
          equalPath(await direct(stage), stage) &&
          equalPath(path.dirname(stage), storage) &&
          path.basename(stage).startsWith('build-')
        )
          await fs.rm(stage, { recursive: true, force: true })
      }
    } finally {
      busy = false
    }
  }
  return {
    async status(id: string, root: string): Promise<GraphifyIndexStatus> {
      if (!(await installed())) return unavailable
      const l = await location(id, root)
      try {
        const i = await load(l)
        if (!i) return { available: true, state: 'missing', version }
        if (!same(i, await snapshot(l.root)))
          return {
            ...info(i),
            state: 'stale',
            reason: 'Исходники или ветка изменились. Пересоберите индекс.',
          }
        return info(i)
      } catch {
        return {
          available: true,
          state: 'stale',
          version,
          reason: 'Не удалось подтвердить индекс и текущие исходники. Требуется явная пересборка.',
        }
      }
    },
    async build(id: string, root: string): Promise<GraphifyIndexStatus> {
      return (await rebuild(id, root, true)).index
    },
    refreshIfChanged(id: string, root: string) {
      return rebuild(id, root, false)
    },
    async query(id: string, root: string, q: string, budget = 1200): Promise<GraphifyQueryResult> {
      if (!(await installed())) throw Error(unavailable.reason)
      if (
        typeof q !== 'string' ||
        q.length > 180 ||
        !q.trim() ||
        redactFull(q) !== q ||
        !/^[$\p{L}\p{N}_ .:/()#?-]+$/u.test(q) ||
        !Number.isInteger(budget) ||
        budget < 120 ||
        budget > 2400
      )
        throw Error('Graphify: запрос до 180 символов, лимит 120–2400 символов.')
      const l = await location(id, root),
        i = await load(l)
      if (!i || !same(i, await snapshot(l.root)))
        throw Error('Graphify: индекс отсутствует или устарел. Пересоберите индекс.')
      const text = select(i, q.trim(), budget)
      return { text, query: q.trim(), version, indexDigest: i.indexDigest, chars: text.length }
    },
    async verify(id: string, root: string, ref: string, transition?: Transition): Promise<boolean> {
      try {
        if (!hash.test(ref) || !(await installed())) return false
        const l = await location(id, root),
          i = await load(l)
        return !!i && ref === i.indexDigest && same(i, await snapshot(l.root), transition)
      } catch {
        return false
      }
    },
  }
}
