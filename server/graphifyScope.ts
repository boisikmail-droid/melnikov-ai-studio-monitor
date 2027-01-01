import fs from 'node:fs/promises'
import { attributeReader, pathComponents } from './graphifyAttributes.ts'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { ignored, redactFull } from './projects.ts'

export const fingerprint = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex')
const caps = { entries: 12000, files: 600, total: 8 * 1024 * 1024, each: 256 * 1024, depth: 24, time: 8000 }
const source = /\.(?:[cm]?[jt]sx?|php|java|py|rb|go|rs|cs|c|h|cpp|hpp|kt|swift|scala)$/i
// Positive filename and extension policy; in particular no manifests, hidden/config, docs, binaries or git inputs.
const safeName = /^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,119}$/u
const excluded =
  /credential|passw(?:or)?d|secret|private[-_]?key|api[-_]?key|id_rsa|vault|token|^(?:config(?:uration)?|settings|auth|keystore|certs?|secrets?|credentials?|env|keys?|database)(?:$|[_.-])|(?:^|[.-])config(?:$|[.-])|^(?:venv|cache|packages-cache|graphify-out|generated|assets|public-media|logs|data|artifacts|bin|obj|third_party|scripts-cache|backups|node_modules|dist|build|vendor|coverage|target|out|__pycache__|tmp|temp)$/i
const unsafeName = /[. ]$|(?:^|\/)(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
export const equalPath = (a: string, b: string) => path.relative(a, b) === ''
export async function direct(dir: string) {
  if (
    !path.isAbsolute(dir) ||
    dir.startsWith('\\\\') ||
    dir.startsWith('//') ||
    path.resolve(dir) === path.parse(path.resolve(dir)).root
  )
    throw Error('Graphify: требуется обычная локальная папка.')
  const actual = await fs.realpath(dir),
    st = await fs.lstat(dir)
  if (!equalPath(path.resolve(dir), actual) || !st.isDirectory() || st.isSymbolicLink())
    throw Error('Graphify: ссылки на папки не разрешены.')
  return actual
}
export async function safeFile(file: string, limit: number, nonthrow = false) {
  const st = await fs.lstat(file)
  if (
    !st.isFile() ||
    st.isSymbolicLink() ||
    st.nlink !== 1 ||
    st.size > limit ||
    !equalPath(await fs.realpath(file), file)
  ) {
    if (nonthrow) return null
    throw Error('Graphify: небезопасный или слишком большой файл.')
  }
  const f = await fs.open(file, 'r')
  try {
    const s = await f.stat()
    if (s.dev !== st.dev || s.ino !== st.ino || s.size !== st.size || s.nlink !== 1)
      throw Error('Graphify: файл изменился во время чтения.')
    const bytes = Buffer.alloc(s.size + 1)
    let off = 0
    while (off < bytes.length) {
      const n = (await f.read(bytes, off, bytes.length - off, off)).bytesRead
      if (!n) break
      off += n
    }
    const e = await f.stat()
    if (
      off !== s.size ||
      s.size !== e.size ||
      s.mtimeMs !== e.mtimeMs ||
      e.nlink !== 1 ||
      !equalPath(await fs.realpath(file), file)
    )
      throw Error('Graphify: файл изменился во время чтения.')
    return bytes.subarray(0, off)
  } finally {
    await f.close()
  }
}
export async function mkdirPrivate(dir: string) {
  await direct(path.dirname(dir))
  try {
    await fs.mkdir(dir, { mode: 0o700 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  return direct(dir)
}
const none = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
type Check = (files: string[]) => Promise<boolean[]>
async function requireSafe(file: string, check: Check) {
  if (!(await check(pathComponents(file))).every(Boolean))
    throw Error('Graphify: linked or offline Windows path is not permitted.')
}
async function optionalText(file: string, lim: number, check: Check) {
  await requireSafe(file, check)
  try {
    return (await safeFile(file, lim))!.toString('utf8').trim()
  } catch (e) {
    if (none(e)) return null
    throw e
  }
}
async function revision(root: string, check: Check): Promise<{ branch: string; head: string }> {
  const git = path.join(root, '.git')
  try {
    await requireSafe(git, check)
    await direct(git)
  } catch (e) {
    if (none(e)) return { branch: '', head: '' }
    throw Error('Graphify: небезопасная или внешняя папка Git.')
  }
  const head = await optionalText(path.join(git, 'HEAD'), 400, check),
    valid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/
  if (head && valid.test(head)) return { branch: '', head }
  const branch = head?.match(/^ref: refs\/heads\/([A-Za-z0-9][A-Za-z0-9_./-]{0,180})$/)?.[1]
  if (
    !branch ||
    branch.includes('..') ||
    branch.includes('//') ||
    branch.endsWith('/') ||
    branch.split('/').some((s) => s.startsWith('.'))
  )
    throw Error('Graphify: неизвестный формат Git HEAD.')
  const ref = 'refs/heads/' + branch,
    loose = await optionalText(path.join(git, ref), 128, check)
  const hash =
    loose ??
    (await optionalText(path.join(git, 'packed-refs'), 256 * 1024, check))
      ?.split(/\r?\n/)
      .map((x) => x.split(' '))
      .find((x) => x[1] === ref)?.[0] ??
    ''
  if (hash !== '' && !valid.test(hash)) throw Error('Graphify: неверная ссылка ветки.')
  return { branch, head: hash }
}
export interface Snapshot {
  sourceHash: string
  branch: string
  head: string
  files: string[]
}
export async function snapshot(root: string, destination?: string): Promise<Snapshot> {
  const attrs = attributeReader()
  try {
    await requireSafe(root, attrs.inspect)
    const t = Date.now(),
      rev = await revision(root, attrs.inspect),
      files: string[] = [],
      hashes: string[] = []
    let total = 0,
      entries = 0,
      examined = 0
    async function walk(rel: string, depth: number) {
      if (depth > caps.depth) throw Error('Graphify: превышена глубина папок.')
      const dir = rel ? path.join(root, rel) : root
      await direct(dir)
      const items: import('node:fs').Dirent[] = []
      for await (const entry of await fs.opendir(dir)) {
        if (++entries > caps.entries || Date.now() - t > caps.time)
          throw Error('Graphify: превышен лимит обхода (12 000 записей / 8 с).')
        items.push(entry)
      }
      if (rel && items.some((i) => i.name.toLowerCase() === '.git')) return
      const candidates = items
        .sort((a, b) => cmp(a.name, b.name))
        .filter((entry) => {
          const n = entry.name,
            file = rel ? rel + '/' + n : n
          if (
            !safeName.test(n) ||
            n.startsWith('.') ||
            unsafeName.test(n) ||
            excluded.test(n) ||
            ignored.test(file) ||
            entry.isSymbolicLink() ||
            /[.]min[.][jt]s$|[.]d[.]ts$/i.test(n)
          )
            return false
          return entry.isDirectory() || (entry.isFile() && source.test(n))
        })
      const allowed = await attrs.inspect(candidates.map((e) => path.join(dir, e.name)))
      for (const [idx, entry] of candidates.entries()) {
        if (!allowed[idx]) continue
        const n = entry.name,
          file = rel ? rel + '/' + n : n
        const full = path.join(root, file)
        if (entry.isDirectory()) {
          await walk(file, depth + 1)
          continue
        }
        if (!entry.isFile() || !source.test(n)) continue
        if (Date.now() - t > caps.time) throw Error('Graphify: превышено время обхода.')
        // Reading and not only publishing is bounded; oversize ordinary source is rejected, never silently truncated.
        const st = await fs.lstat(full)
        if (st.size > caps.each)
          throw Error('Graphify: исходный файл больше 256 КиБ. Выберите меньший проект.')
        if ((examined += st.size) > caps.total) throw Error('Graphify: исходники превышают 8 МиБ.')
        const b = await safeFile(full, caps.each, true)
        if (!b || b.includes(0)) continue
        let code: string
        try {
          code = new TextDecoder('utf-8', { fatal: true }).decode(b)
        } catch {
          continue
        }
        if (redactFull(code) !== code) continue
        if (files.length === caps.files)
          throw Error('Graphify: более 600 исходников. Выберите меньший проект.')
        total += b.length
        files.push(file)
        hashes.push(fingerprint(b))
        if (destination) {
          const copy = path.join(destination, file)
          await fs.mkdir(path.dirname(copy), { recursive: true, mode: 0o700 })
          await fs.writeFile(copy, b, { flag: 'wx', mode: 0o600 })
        }
      }
    }
    await walk('', 0)
    // Reject a concurrently switched Git revision; do not attach mixed-branch source data.
    const finalRevision = await revision(root, attrs.inspect)
    if (finalRevision.branch !== rev.branch || finalRevision.head !== rev.head)
      throw Error('Graphify: Git revision changed while reading source.')
    return { ...rev, sourceHash: fingerprint(JSON.stringify([total, files, hashes])), files }
  } finally {
    attrs.close()
  }
}
