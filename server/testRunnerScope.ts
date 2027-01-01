import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { canonicalPlannedFile } from './plannedTarget.ts'
import { ignored, redactFull } from './projects.ts'

export const acceptanceTestPath = 'tests/studio-acceptance.json' as const
export const acceptanceProfile = 'html-js-v1' as const
export const assetLimits = {
  entries: 1500,
  depth: 10,
  files: 64,
  fileBytes: 512 * 1024,
  totalBytes: 4 * 1024 * 1024,
}
const protectedName =
  /(^|[\\/])(?:\.[^\\/]+|opencode\.json[^\\/]*|auth\.json)|credential|password|passwd|secret|private[-_]?key|api[-_]?key|id_rsa|token\.json|\.(?:pem|key|pfx|p12|crt|sqlite[^\\/]*|db)$/i
const sourceExtension = /\.(?:html?|js|mjs|css)$/i
const excludedSource = /(^|\/)(?:tests?|__tests__|e2e)(?:\/|$)|\.(?:test|spec|config)\.(?:js|mjs)$/i
const sha = (v: Uint8Array | string) => createHash('sha256').update(v).digest('hex')
const invalid = (message: string): never => {
  throw Error(message)
}
const genericScope = 'Приёмка: путь вне безопасных обычных файлов проекта.'
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function components(full: string) {
  const parts: string[] = []
  for (let p = full; ; p = path.dirname(p)) {
    parts.unshift(p)
    if (path.dirname(p) === p) break
  }
  return parts
}

// Windows lstat recognizes links/junctions, but not every reparse/offline
// attribute. Inspect metadata before reading even one byte. Fixed trusted code;
// paths are JSON on stdin, never PowerShell source or command-line expression.
function checkAttributes(paths: string[]) {
  if (process.platform !== 'win32' || !paths.length) return
  const system = process.env.SystemRoot
  if (!system || !path.isAbsolute(system)) invalid('Приёмка: проверка атрибутов Windows недоступна.')
  const exe = path.join(system!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const program =
    "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); $bad=0x400 -bor 0x1000 -bor 0x40000 -bor 0x400000; $paths=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd()); foreach($p in $paths){ try { $a=[int][IO.File]::GetAttributes([string]$p); if($a -band $bad){exit 2} } catch [IO.FileNotFoundException] {} catch [IO.DirectoryNotFoundException] {} }; exit 0"
  const checked = [...new Set(paths)]
  const result = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', program], {
    input: JSON.stringify(checked),
    env: { SystemRoot: system, WINDIR: system, PATH: path.join(system!, 'System32') },
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    timeout: 5000,
    maxBuffer: 128 * 1024,
  })
  if (result.status !== 0 || result.error)
    invalid('Приёмка: reparse/offline или небезопасные атрибуты файлов.')
}
function directRoot(value: string) {
  if (!path.isAbsolute(value) || /^[\\/]{2}/.test(value)) invalid(genericScope)
  const root = path.resolve(value)
  checkAttributes(components(root))
  if (
    fs.realpathSync(root) !== root ||
    !fs.lstatSync(root).isDirectory() ||
    fs.lstatSync(root).isSymbolicLink()
  )
    invalid(genericScope)
  return root
}
function allowedPath(file: string) {
  if (
    file.length > 300 ||
    canonicalPlannedFile(file) !== file ||
    protectedName.test(file) ||
    ignored.test(file) ||
    redactFull(file) !== file
  )
    invalid(genericScope)
  return file
}
function safeFile(root: string, file: string, allowMissing = false, native = true) {
  allowedPath(file)
  const dest = path.join(root, file)
  if (native) checkAttributes(components(dest))
  let p = root
  const names = file.split('/')
  for (let i = 0; i < names.length; i++) {
    p = path.join(p, names[i])
    const stat = fs.lstatSync(p, { throwIfNoEntry: false })
    if (!stat) {
      if (allowMissing) return undefined
      invalid('Приёмка: необходимый файл отсутствует.')
    }
    if (
      stat!.isSymbolicLink() ||
      fs.realpathSync(p) !== p ||
      (i === names.length - 1 ? !stat!.isFile() || stat!.nlink !== 1 : !stat!.isDirectory())
    )
      invalid(genericScope)
  }
  return fs.lstatSync(dest)
}

function scopedBytes(root: string, file: string, max: number, native = true) {
  const before = safeFile(root, file, false, native)!
  if (before.size > max) invalid('Приёмка: превышен размер безопасного файла.')
  const absolute = path.join(root, file)
  const fd = fs.openSync(absolute, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  const same = (s: fs.Stats) =>
    s.isFile() &&
    s.nlink === 1 &&
    s.size === before.size &&
    s.ino === before.ino &&
    s.dev === before.dev &&
    s.mtimeMs === before.mtimeMs &&
    s.ctimeMs === before.ctimeMs
  try {
    if (!same(fs.fstatSync(fd))) invalid('Приёмка: файл изменился во время чтения.')
    const bytes = Buffer.alloc(before.size + 1)
    let length = 0
    while (length < bytes.length) {
      const n = fs.readSync(fd, bytes, length, bytes.length - length, null)
      if (!n) break
      length += n
    }
    if (length !== before.size || !same(fs.fstatSync(fd)) || !same(safeFile(root, file, false, native)!))
      invalid('Приёмка: файл изменился во время чтения.')
    const exact = bytes.subarray(0, length)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(exact)
    if (text.includes('\0') || redactFull(text) !== text)
      invalid('Приёмка: бинарный файл или возможные закрытые данные; проверка остановлена.')
    return { bytes: exact, text }
  } finally {
    fs.closeSync(fd)
  }
}

export type AcceptanceStep =
  | { action: 'click' | 'expectVisible' | 'expectHidden'; selector: string }
  | { action: 'fill' | 'expectValue'; selector: string; value: string }
  | { action: 'expectText'; selector: string; text: string }
  | { action: 'expectCount'; selector: string; count: number }
  | { action: 'press'; key: string; selector?: string }
export type AcceptanceCase = { id: string; steps: AcceptanceStep[] }
export type AcceptanceManifest = {
  version: 1
  profile: typeof acceptanceProfile
  entry: string
  cases: AcceptanceCase[]
}

function keys(v: Record<string, unknown>, list: string[]) {
  if (Object.keys(v).some((k) => !list.includes(k)))
    invalid('Приёмка: неизвестное поле декларативного теста.')
}
function str(v: unknown, max: number, empty = false) {
  if (
    typeof v !== 'string' ||
    v.length > max ||
    (!empty && !v.trim()) ||
    /[\u0000-\u001f\u007f-\u009f\p{Cf}]/u.test(v) ||
    redactFull(v) !== v
  )
    invalid('Приёмка: недопустимое текстовое поле теста.')
  return v as string
}
function selector(value: unknown) {
  const s = str(value, 120)
  // CSS only. Never accept Playwright selector engines, chains, script,
  // escaping function arguments or custom pseudo selectors from a test.
  if (!/^[\p{L}\p{N}_#.\[\]="': >+~*-]+$/u.test(s) || s.includes('>>') || s.includes(':') || !s.trim())
    invalid('Приёмка: нужен простой CSS-селектор без кода.')
  return s
}
function step(value: unknown): AcceptanceStep {
  if (!isRecord(value)) invalid('Приёмка: действие теста должно быть объектом.')
  const v = value as Record<string, unknown>
  const action = v.action
  if (action === 'press') {
    keys(v, ['action', 'key', 'selector'])
    const key = str(v.key, 16)
    if (!/^(?:Arrow(?:Up|Down|Left|Right)|Escape|Enter|Space|Backspace|Tab|[A-Za-z0-9])$/.test(key))
      invalid('Приёмка: клавиша не поддерживается.')
    return { action, key, ...(v.selector !== undefined ? { selector: selector(v.selector) } : {}) }
  }
  const s = selector(v.selector)
  if (action === 'click' || action === 'expectVisible' || action === 'expectHidden') {
    keys(v, ['action', 'selector'])
    return { action, selector: s }
  }
  if (action === 'fill' || action === 'expectValue') {
    keys(v, ['action', 'selector', 'value'])
    return { action, selector: s, value: str(v.value, 300, true) }
  }
  if (action === 'expectText') {
    keys(v, ['action', 'selector', 'text'])
    return { action, selector: s, text: str(v.text, 500, true) }
  }
  if (action === 'expectCount') {
    keys(v, ['action', 'selector', 'count'])
    if (typeof v.count !== 'number' || !Number.isInteger(v.count) || v.count < 0 || v.count > 100)
      invalid('Приёмка: допустимое ожидаемое количество 0–100.')
    return { action, selector: s, count: v.count as number }
  }
  return invalid('Приёмка: неподдерживаемое действие. Разрешены только декларативные действия браузера.')
}

export function parseAcceptance(text: string): AcceptanceManifest {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return invalid('Приёмка: неверный JSON.')
  }
  if (!isRecord(v)) return invalid('Приёмка: неверная схема теста.')
  keys(v, ['version', 'profile', 'entry', 'cases'])
  if (
    v.version !== 1 ||
    v.profile !== acceptanceProfile ||
    typeof v.entry !== 'string' ||
    !Array.isArray(v.cases) ||
    v.cases.length < 1 ||
    v.cases.length > 8
  )
    return invalid('Приёмка: нужен профиль html-js-v1 и 1–8 проверок.')
  const entry = allowedPath(v.entry)
  if (!/\.html?$/i.test(entry) || excludedSource.test(entry))
    return invalid('Приёмка: входом должен быть локальный HTML-файл.')
  let total = 0
  const ids = new Set<string>()
  const cases: AcceptanceCase[] = v.cases.map((item) => {
    if (!isRecord(item)) return invalid('Приёмка: неверная схема проверки.')
    keys(item, ['id', 'steps'])
    const id = str(item.id, 48)
    if (
      !/^[a-z][a-z0-9_-]{0,47}$/.test(id) ||
      ids.has(id) ||
      !Array.isArray(item.steps) ||
      item.steps.length < 1 ||
      item.steps.length > 12
    )
      return invalid('Приёмка: нужен уникальный идентификатор и 1–12 действий проверки.')
    ids.add(id)
    const steps = item.steps.map(step)
    total += steps.length
    if (total > 48 || !steps.some((s) => s.action.startsWith('expect')))
      return invalid('Приёмка: в каждой проверке требуется утверждение; общий предел 48 действий.')
    return { id, steps }
  })
  return { version: 1, profile: acceptanceProfile, entry, cases }
}

export function loadAcceptance(value: string) {
  const root = directRoot(value)
  const { bytes, text } = scopedBytes(root, acceptanceTestPath, 64 * 1024)
  const manifest = parseAcceptance(text)
  const exists = !!safeFile(root, manifest.entry, true)
  return { root, manifest, sha256: sha(bytes), entryExists: exists }
}

export function validateAcceptance(value: string) {
  const loaded = loadAcceptance(value)
  return { sha256: loaded.sha256, count: loaded.manifest.cases.length, entry: loaded.manifest.entry }
}
export type Asset = { bytes: Buffer; type: string }
function mime(file: string) {
  if (/\.html?$/i.test(file)) return 'text/html; charset=utf-8'
  if (/\.css$/i.test(file)) return 'text/css; charset=utf-8'
  return 'text/javascript; charset=utf-8'
}
export const virtualURL = (file: string) =>
  'https://studio-acceptance.invalid/' + file.split('/').map(encodeURIComponent).join('/')

// A bounded virtual copy. No project server, file://, package config, native
// test code, .git, credentials, tooling or arbitrary assets enter the browser.
export function snapshotAssets(value: string) {
  const root = directRoot(value)
  const assets = new Map<string, Asset>()
  const hashes: [string, string][] = []
  let dirs = [''],
    entries = 0,
    total = 0
  for (let depth = 0; dirs.length; depth++) {
    if (depth > assetLimits.depth) invalid('Приёмка: слишком глубокая структура проекта.')
    const candidates: { rel: string; dir: boolean }[] = []
    for (const dir of dirs) {
      for (const ent of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        if (++entries > assetLimits.entries)
          invalid('Приёмка: слишком большой проект для статического профиля.')
        const rel = dir ? dir + '/' + ent.name : ent.name
        if (ignored.test(rel) || protectedName.test(rel) || excludedSource.test(rel)) continue
        if (ent.isSymbolicLink()) invalid(genericScope)
        if (!ent.isDirectory() && !sourceExtension.test(rel)) continue
        allowedPath(rel)
        if (!ent.isFile() && !ent.isDirectory()) invalid(genericScope)
        candidates.push({ rel, dir: ent.isDirectory() })
      }
    }
    checkAttributes(candidates.map((c) => path.join(root, c.rel)))
    dirs = []
    for (const c of candidates) {
      const full = path.join(root, c.rel)
      if (c.dir) {
        const s = fs.lstatSync(full)
        if (!s.isDirectory() || s.isSymbolicLink() || fs.realpathSync(full) !== full) invalid(genericScope)
        dirs.push(c.rel)
        continue
      }
      if (assets.size >= assetLimits.files) invalid('Приёмка: превышено число локальных исходников.')
      const { bytes } = scopedBytes(root, c.rel, assetLimits.fileBytes, false)
      total += bytes.length
      if (total > assetLimits.totalBytes) invalid('Приёмка: превышен объём виртуального проекта.')
      const url = virtualURL(c.rel)
      assets.set(url, { bytes, type: mime(c.rel) })
      hashes.push([c.rel, sha(bytes)])
    }
  }
  return { root, assets, digest: sha(JSON.stringify(hashes.sort((a, b) => a[0].localeCompare(b[0])))) }
}
