import fs from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { spawnSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { ignored, redact, redactFull } from './projects.ts'
import type {
  GitJobInfo,
  GitProjectStatus,
  GitDiscardFile,
  GitDiscardPending,
  GitDiscardResult,
} from '../shared.ts'

const win = process.platform === 'win32'
const nullDevice = win ? 'NUL' : '/dev/null'
const now = () => new Date().toISOString()
const sha = (v: Uint8Array) => createHash('sha256').update(v).digest('hex')
const protectedPath =
  /(^|[\\/])(?:\.env[^\\/]*|\.git(?:[\\/]|$)|\.opencode(?:[\\/]|$)|opencode\.json[^\\/]*|\.ssh(?:[\\/]|$)|\.config(?:[\\/]|$)|\.npmrc|\.netrc|auth\.json)|credential|password|passwd|secret|private[-_]?key|api[-_]?key|id_rsa|token\.json|\.(?:pem|key|pfx|p12|crt|sqlite[^\\/]*|db)$/i
const hashRef = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/
const branchName = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,180}$/
const remoteName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const safeConfig =
  /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|symlinks|autocrlf|safecrlf|eol|quotepath|longpaths|precomposeunicode|protectntfs|protecthfs|abbrev|sharedrepository)|user\.(?:name|email)|remote\.[a-z0-9._-]+\.(?:url|pushurl|fetch|tagopt)|branch\.[a-z0-9._/-]+\.(?:remote|merge|rebase|description)|init\.defaultbranch|push\.default|pull\.(?:ff|rebase)|fetch\.prune)$/i
function fail(message: string): never {
  throw Error(message)
}
function directRoot(value: string) {
  if (!path.isAbsolute(value) || /^[\\/]{2}/.test(value)) fail('Git: нужен прямой локальный корень проекта.')
  const real = fs.realpathSync(value),
    same = win ? real.toLowerCase() === path.resolve(value).toLowerCase() : real === path.resolve(value)
  if (!same || !fs.statSync(real).isDirectory() || fs.lstatSync(value).isSymbolicLink())
    fail('Git: ссылки на корень проекта недопустимы.')
  return real
}
function executable(root: string) {
  const candidates = win
    ? [
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd', 'git.exe'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'cmd', 'git.exe'),
      ]
    : ['/usr/bin/git', '/usr/local/bin/git']
  for (const candidate of candidates)
    try {
      const real = fs.realpathSync(candidate)
      const rel = path.relative(root, real)
      if (
        fs.statSync(real).isFile() &&
        (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep))
      )
        return real
    } catch {}
  return fail('Git не найден вне папки проекта.')
}
function environment(protocol = ''): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(?:GIT_|SSH_|GCM_|SSH_ASKPASS|GIT_ASKPASS|PATH$)/i.test(k),
    ),
  )
  return {
    ...env,
    PATH: win
      ? [
          path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd'),
          path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'mingw64', 'bin'),
          path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'),
          process.env.SystemRoot || 'C:\\Windows',
        ].join(path.delimiter)
      : '/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: nullDevice,
    GIT_CONFIG_SYSTEM: nullDevice,
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_ALLOW_PROTOCOL: protocol,
    GIT_PROTOCOL_FROM_USER: '0',
    GCM_INTERACTIVE: 'Never',
    GIT_LITERAL_PATHSPECS: '1',
  }
}
const opts = [
  '--no-pager',
  '-c',
  'core.hooksPath=' + nullDevice,
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.untrackedCache=false',
  '-c',
  'core.attributesFile=' + nullDevice,
  '-c',
  'diff.external=',
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'credential.helper=',
  '-c',
  'submodule.recurse=false',
]
function call(root: string, args: string[], allowed = [0], timeout = 8000) {
  const r = spawnSync(executable(root), [...opts, ...args], {
    cwd: root,
    env: environment(),
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    maxBuffer: 3_000_000,
  })
  if (r.error || r.status === null || !allowed.includes(r.status))
    fail('Git: команда ' + args[0] + ' не подтверждена. Проверьте состояние репозитория.')
  return { out: r.stdout || '', code: r.status }
}
const get = (root: string, ...args: string[]) => call(root, args).out.trim()
function checkBranch(root: string, branch: string) {
  if (
    !branchName.test(branch) ||
    branch.startsWith('-') ||
    branch.includes('..') ||
    branch.endsWith('/') ||
    branch.endsWith('.lock')
  )
    fail('Git: недопустимое имя ветки.')
  if (call(root, ['check-ref-format', '--branch', branch], [0, 1, 128]).code !== 0)
    fail('Git: недопустимое имя ветки.')
  return branch
}
function checkHash(hash: string | undefined) {
  if (!hash || !hashRef.test(hash)) fail('Git: нет подтверждённого коммита.')
  return hash
}
function pathAllowed(file: string) {
  return (
    !!file &&
    file.length <= 500 &&
    !path.isAbsolute(file) &&
    !file.includes('\\') &&
    !file.split('/').some((v) => !v || v === '.' || v === '..' || /[. ]$|[:<>|\x00-\x1f]/.test(v)) &&
    !protectedPath.test(file) &&
    !ignored.test(file) &&
    redact(file) === file
  )
}
function fileBytes(root: string, file: string) {
  if (!pathAllowed(file)) fail('Git: путь не разрешён для staging.')
  const p = path.join(root, file),
    rel = path.relative(root, p)
  if (rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) fail('Git: путь вне проекта.')
  const st = fs.lstatSync(p)
  if (
    !st.isFile() ||
    st.isSymbolicLink() ||
    st.nlink !== 1 ||
    fs.realpathSync(p) !== p ||
    st.size > 2 * 1024 * 1024
  )
    fail('Git: нужен обычный файл до 2 МиБ.')
  const bytes = fs.readFileSync(p),
    after = fs.statSync(p)
  if (
    bytes.length !== st.size ||
    after.size !== st.size ||
    after.mtimeMs !== st.mtimeMs ||
    after.ino !== st.ino
  )
    fail('Git: файл изменился во время проверки.')
  return bytes
}
function stagingBytes(root: string, file: string) {
  const bytes = fileBytes(root, file),
    text = bytes.toString('utf8')
  if (text.includes('\0') || !Buffer.from(text, 'utf8').equals(bytes) || redactFull(text) !== text)
    fail(
      'Git: бинарный файл или возможные закрытые данные; сделайте осознанный commit вручную, Studio не добавит файл.',
    )
  return bytes
}
function exactLocation(root: string) {
  const canonical = directRoot(root),
    gitDir = path.join(canonical, '.git')
  for (let parent = path.dirname(canonical); parent !== canonical; parent = path.dirname(parent)) {
    if (fs.existsSync(path.join(parent, '.git')))
      fail('Git: папка вложена в другой репозиторий. Выберите его точный корень.')
    if (path.dirname(parent) === parent) break
  }
  if (!fs.existsSync(gitDir)) {
    if (['HEAD', 'objects', 'refs'].every((x) => fs.existsSync(path.join(canonical, x))))
      fail('Git: bare repository не является рабочим проектом.')
    return { root: canonical, gitDir, exists: false }
  }
  const stat = fs.lstatSync(gitDir)
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(gitDir) !== gitDir)
    fail('Git: worktree, gitfile и ссылка на .git пока не поддерживаются.')
  return { root: canonical, gitDir, exists: true }
}
function validateLayout(root: string, gitDir: string) {
  for (const n of [
    'commondir',
    'objects/info/alternates',
    'objects/info/http-alternates',
    'info/grafts',
    'refs/replace',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-apply',
    'rebase-merge',
    'BISECT_LOG',
    'sequencer',
    'index.lock',
    'HEAD.lock',
    'config.lock',
    'shallow',
    'worktrees',
  ])
    if (fs.existsSync(path.join(gitDir, n)))
      fail('Git: нестандартная структура или незавершённая операция; завершите её вручную.')
  let count = 0
  const walk = (dir: string) => {
    for (const x of fs.readdirSync(dir, { withFileTypes: true })) {
      if (++count > 25000) fail('Git: служебная структура слишком велика для безопасной проверки.')
      const p = path.join(dir, x.name),
        s = fs.lstatSync(p)
      if (s.isSymbolicLink() || (!s.isDirectory() && (!s.isFile() || s.nlink !== 1)))
        fail('Git: в .git обнаружена ссылка или нестандартный файл.')
      if (s.isDirectory()) walk(p)
    }
  }
  walk(gitDir)
  const names = call(root, ['config', '--local', '--no-includes', '--name-only', '--list'])
    .out.split(/\r?\n/)
    .filter(Boolean)
  if (names.some((k) => !safeConfig.test(k)))
    fail(
      'Git: нестандартные локальные настройки (hooks/filters/includes/helpers или другие неподтверждённые параметры). Studio не изменит репозиторий.',
    )
  if (get(root, 'rev-parse', '--is-inside-work-tree') !== 'true') fail('Git: не обычное рабочее дерево.')
  const top = fs.realpathSync(get(root, 'rev-parse', '--show-toplevel'))
  if (top !== root) fail('Git: корень репозитория не совпадает с проектом.')
  const entries = call(root, ['--no-optional-locks', 'ls-files', '--stage', '-z'])
    .out.split('\0')
    .filter(Boolean)
  if (entries.some((x) => /^(?:120000|160000) /.test(x)))
    fail('Git: символьные ссылки и submodules пока не поддерживаются.')
  if (fs.existsSync(path.join(root, '.gitmodules'))) fail('Git: submodules пока не поддерживаются.')
  if (fs.existsSync(path.join(root, '.gitattributes'))) {
    const bytes = fileBytes(root, '.gitattributes')
    if (/(?:^|\s)(?:filter|merge|diff|working-tree-encoding)=/m.test(bytes.toString('utf8')))
      fail('Git: нестандартные атрибуты фильтров/драйверов пока не поддерживаются.')
  }
}
export function requireGitRoot(value: string) {
  const loc = exactLocation(value)
  if (!loc.exists) fail('Git: репозиторий не создан. Включите Git в настройках проекта.')
  validateLayout(loc.root, loc.gitDir)
  return loc.root
}
export function initializeGit(value: string, autoEmptyBaseline = false) {
  const loc = exactLocation(value)
  if (!loc.exists) call(loc.root, ['init', '--initial-branch=main', '--template='])
  const root = requireGitRoot(loc.root)
  if (!loc.exists && autoEmptyBaseline && fs.readdirSync(root).every((x) => x === '.git')) {
    // Only the newly initialized, truly empty root; no files are added and no identity is invented.
    try {
      baselineCommit(root, [], 'Initial empty repository')
    } catch (e) {
      if (!String((e as Error).message).includes('user.name')) throw e
    }
  }
  return root
}
function remoteURL(raw: string) {
  if (raw.length > 500 || /[\x00-\x1f]/.test(raw)) return { url: '[адрес скрыт]', pushable: false }
  if (path.isAbsolute(raw)) return { url: redact(raw), pushable: false }
  try {
    const u = new URL(raw)
    const safe =
      u.protocol === 'https:' &&
      !!u.hostname &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      redact(raw) === raw
    return { url: safe ? raw : redact(u.protocol + '//' + u.host + u.pathname), pushable: safe }
  } catch {}
  const ssh = /^(?:[\w.-]+@)?([\w.-]+):([^\r\n]+)$/.exec(raw)
  return {
    url: ssh && !/^[A-Za-z]:[\\/]/.test(raw) ? redact('ssh://' + ssh[1] + '/' + ssh[2]) : redact(raw),
    pushable: false,
  }
}
function remotes(root: string) {
  const raw = call(
    root,
    ['config', '--local', '--no-includes', '--null', '--get-regexp', '^remote\\..*\\.(url|pushurl)$'],
    [0, 1],
  ).out
  const map = new Map<string, { url: string[]; pushurl: string[] }>()
  for (const entry of raw.split('\0').filter(Boolean)) {
    const i = entry.indexOf('\n')
    if (i < 0) continue
    const m = /^remote\.(.+)\.(url|pushurl)$/i.exec(entry.slice(0, i))
    if (!m) continue
    const target = map.get(m[1]) || { url: [], pushurl: [] }
    target[m[2].toLowerCase() as 'url' | 'pushurl'].push(entry.slice(i + 1))
    map.set(m[1], target)
  }
  return [...map.entries()].map(([name, v]) => {
    const values = v.pushurl.length ? v.pushurl : v.url,
      display = remoteURL(values[0] || '')
    return {
      name: remoteName.test(name) ? name : '[имя скрыто]',
      url: values.length === 1 ? display.url : '[несколько адресов]',
      pushable: remoteName.test(name) && values.length === 1 && display.pushable,
      raw: values.length === 1 ? values[0] : undefined,
    }
  })
}
export function gitStatus(value: string, enabled = false, active = false): GitProjectStatus {
  const empty = {
    enabled,
    kind: 'none' as const,
    unborn: true,
    dirty: false,
    staged: false,
    remoteAttached: false,
    remotes: [],
    files: [],
    active,
  }
  try {
    const loc = exactLocation(value)
    if (!loc.exists) return empty
    const root = requireGitRoot(loc.root),
      branch = call(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], [0, 1]).out.trim(),
      head = call(root, ['rev-parse', '--verify', 'HEAD'], [0, 128]).out.trim()
    if (branch) checkBranch(root, branch)
    if (head) checkHash(head)
    const lines = call(root, [
      '--no-optional-locks',
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignore-submodules=all',
      '--no-renames',
    ])
      .out.split('\0')
      .filter(Boolean)
    const staged = lines.some((x) => x[0] !== ' ' && x[0] !== '?')
    const files = lines
      .map((x) => ({ status: x.slice(0, 2), path: x.slice(3) }))
      .filter((x) => pathAllowed(x.path) && x.status.length === 2)
      .slice(0, 500)
    const destinations = remotes(root)
    return {
      enabled,
      kind: 'repo',
      ...(branch ? { branch } : {}),
      ...(head ? { head } : {}),
      unborn: !head,
      dirty: lines.length > 0,
      staged,
      remoteAttached: destinations.length > 0,
      remotes: destinations.map(({ raw, ...publicRemote }) => publicRemote),
      files,
      omitted: lines.length - files.length,
      active,
      ...(!branch ? { blocked: 'Git HEAD отсоединён. Выберите обычную ветку вручную.' } : {}),
    }
  } catch (e) {
    return { ...empty, kind: 'unsafe', blocked: redact((e as Error).message).slice(0, 400) }
  }
}
function usable(root: string) {
  const status = gitStatus(root, true)
  if (status.kind !== 'repo' || !status.branch || status.blocked)
    fail(status.blocked || 'Git: нужен обычный репозиторий.')
  return status
}
function clean(status: GitProjectStatus) {
  if (status.dirty || status.staged)
    fail('Git: рабочее дерево должно быть чистым. Studio не будет автоматически stash/reset.')
}
function cleanIndex(status: GitProjectStatus) {
  if (status.staged)
    fail('Git: в индексе уже есть изменения. Studio не будет автоматически сбрасывать или коммитить их.')
}
function identity(root: string) {
  const find = (key: string) => {
    const a = call(root, ['config', '--local', '--no-includes', '--get', key], [0, 1]).out.trim()
    if (a) return a
    for (const f of [path.join(homedir(), '.gitconfig'), path.join(homedir(), '.config', 'git', 'config')])
      if (fs.existsSync(f)) {
        const x = call(root, ['config', '--file', f, '--no-includes', '--get', key], [0, 1]).out.trim()
        if (x) return x
      }
    return ''
  }
  const name = find('user.name'),
    email = find('user.email')
  if (!name || !email || name.length > 200 || email.length > 254 || /[\x00-\x1f<>]/.test(name + email))
    fail('Git: настройте собственные user.name и user.email для commit. Studio не выдумывает личность.')
  return ['-c', 'user.name=' + name, '-c', 'user.email=' + email]
}
function message(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 240 ||
    /[\x00-\x1f]/.test(value) ||
    redact(value) !== value
  )
    fail('Git: укажите короткое сообщение коммита без закрытых данных.')
  return value.trim()
}
function samePaths(a: string[], b: string[]) {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
}
function expectedBlob(root: string, file: string, bytes: Buffer) {
  const r = spawnSync(executable(root), [...opts, 'hash-object', '--path=' + file, '--stdin'], {
    cwd: root,
    env: environment(),
    input: bytes,
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
    maxBuffer: 100000,
  })
  if (r.status !== 0) fail('Git: не удалось проверить содержимое для индекса.')
  return checkHash(r.stdout.trim())
}
function stageAndCommit(
  root: string,
  files: string[],
  msg: string,
  empty = false,
  proof?: Map<string, string>,
) {
  const ident = identity(root)
  // Read and hash every selected file fresh before touching the index, including Git line-ending normalization.
  const expected = new Map<string, string>()
  for (const f of files) {
    const bytes = stagingBytes(root, f)
    if (proof && proof.get(f) !== sha(bytes)) fail('Git: файл изменился после выполнения задачи.')
    expected.set(f, expectedBlob(root, f, bytes))
  }
  if (files.length) {
    try {
      call(root, ['add', '--', ...files])
      const staged = call(root, ['diff', '--cached', '--name-only', '--no-renames', '-z', '--'])
        .out.split('\0')
        .filter(Boolean)
      if (!samePaths(files, staged)) throw Error()
      for (const f of files)
        if (get(root, 'rev-parse', '--verify', ':' + f) !== expected.get(f)) throw Error()
    } catch {
      fail(
        'Git: содержимое/состав индекса не совпали с подтверждёнными файлами. Индекс оставлен как есть, проверьте его вручную.',
      )
    }
  }
  try {
    call(root, [
      ...ident,
      'commit',
      '--no-verify',
      '--no-gpg-sign',
      ...(empty ? ['--allow-empty'] : []),
      '-m',
      msg,
      ...(files.length ? ['--only', '--', ...files] : []),
    ])
  } catch {
    fail('Git: commit не подтверждён. Выбранные файлы могли остаться в индексе; Studio не сбрасывала индекс.')
  }
  const head = checkHash(get(root, 'rev-parse', '--verify', 'HEAD'))
  const changed = call(root, [
    'diff-tree',
    '--root',
    '--no-commit-id',
    '--name-only',
    '-r',
    '--no-renames',
    '-z',
    head,
  ])
    .out.split('\0')
    .filter(Boolean)
  if (
    !samePaths(files, changed) ||
    files.some((f) => get(root, 'rev-parse', '--verify', head + ':' + f) !== expected.get(f))
  )
    fail(
      'Git: созданный commit не совпал с подтверждёнными файлами. Он сохранён, но Studio не считает его подтверждённым; проверьте вручную.',
    )
  return head
}
export function baselineCommit(root: string, files: unknown, msg: unknown) {
  root = directRoot(root)
  const status = usable(root)
  if (!status.unborn) fail('Git: исходный commit уже существует.')
  cleanIndex(status)
  if (
    !Array.isArray(files) ||
    files.length > 500 ||
    !files.every((x) => typeof x === 'string' && pathAllowed(x)) ||
    new Set(files).size !== files.length
  )
    fail('Git: подтвердите точный список исходных файлов.')
  const selected = files as string[],
    allowed = status.files.filter((x) => x.status === '??').map((x) => x.path)
  if (selected.some((x) => !allowed.includes(x)))
    fail('Git: список файлов изменился. Обновите предварительный просмотр.')
  if (!selected.length && fs.readdirSync(root).some((x) => x !== '.git'))
    fail('Git: пустой commit допустим только в действительно пустом проекте. Выберите исходные файлы явно.')
  return stageAndCommit(root, selected, message(msg), !selected.length)
}
function verifyTree(root: string, ref: string) {
  const hash = checkHash(ref),
    entries = call(root, ['ls-tree', '-r', '-z', '--full-tree', hash]).out.split('\0').filter(Boolean)
  if (
    entries.some((line) => {
      const i = line.indexOf('\t')
      return i < 0 || /^(?:120000|160000) /.test(line) || !pathAllowed(line.slice(i + 1))
    })
  )
    fail('Git: дерево содержит закрытые пути, ссылки, submodules или неподтверждённые файлы.')
  for (const line of entries) {
    const file = line.slice(line.indexOf('\t') + 1)
    if (file.endsWith('.gitattributes')) {
      const text = call(root, ['show', hash + ':' + file]).out
      if (/(?:^|\s)(?:filter|merge|diff|working-tree-encoding)=/m.test(text))
        fail('Git: в дереве есть неподтверждённые фильтры или драйверы.')
    }
  }
}
function verifyChanges(root: string, status: GitProjectStatus, job: GitJobInfo) {
  cleanIndex(status)
  if (status.omitted) fail('Git: есть скрытые/неподтверждённые изменения; Studio не будет их добавлять.')
  const proof = new Map((job.files || []).map((x) => [x.path, x.sha256]))
  for (const f of status.files) {
    if (!['??', ' M'].includes(f.status) || proof.get(f.path) !== sha(fileBytes(root, f.path)))
      fail(
        'Git: есть изменения, не подтверждённые этой задачей. Проверьте их вручную; Studio не будет их коммитить или переключать ветку.',
      )
  }
}
export function verifyTaskBranch(value: string, job: GitJobInfo) {
  const root = directRoot(value),
    status = usable(root)
  if (job.merged) fail('Git: ветка задачи уже объединена. Создайте новую задачу для изменений.')
  if (status.branch !== job.taskBranch || status.head !== (job.taskHead || job.baseCommit))
    fail('Git: текущая ветка или HEAD не совпадает с зафиксированной веткой задачи.')
  verifyTree(root, checkHash(status.head))
  verifyChanges(root, status, job)
  return status
}
export function prepareTaskBranch(value: string, id: string, prior?: GitJobInfo): GitJobInfo {
  const root = directRoot(value)
  if (prior) {
    verifyTaskBranch(root, prior)
    return prior
  }
  const status = usable(root)
  clean(status)
  if (status.unborn) fail('Git: сначала явно создайте исходный commit в настройках проекта.')
  const baseBranch = checkBranch(root, status.branch!),
    baseCommit = checkHash(status.head)
  if (baseBranch.startsWith('studio/'))
    fail('Git: сначала завершите предыдущую ветку задачи командой Merge или вручную выберите базовую ветку.')
  if (!/^MS-[a-f0-9]{8}$/i.test(id)) fail('Git: неверный идентификатор задачи.')
  const taskBranch = checkBranch(root, 'studio/' + id.toLowerCase())
  verifyTree(root, baseCommit)
  if (call(root, ['show-ref', '--verify', '--quiet', 'refs/heads/' + taskBranch], [0, 1, 128]).code === 0)
    fail('Git: ветка задачи уже существует. Studio не присвоит чужую ветку.')
  call(root, ['switch', '--no-guess', '-c', taskBranch, baseCommit])
  const after = usable(root)
  if (after.branch !== taskBranch || after.head !== baseCommit || after.dirty)
    fail('Git: создание ветки не подтверждено; проверьте текущую ветку вручную.')
  return { baseBranch, baseCommit, taskBranch, taskHead: baseCommit, files: [] }
}
export function recordTaskFile(root: string, job: GitJobInfo, file: string) {
  const digest = sha(fileBytes(root, file))
  const files = (job.files || []).filter((f) => f.path !== file)
  if (files.length >= 500) fail('Git: слишком много изменений задачи для подтверждаемого commit.')
  job.files = [...files, { path: file, sha256: digest }]
}
export function commitTask(root: string, job: GitJobInfo, msg: unknown) {
  const status = verifyTaskBranch(root, job)
  if (!status.dirty) fail('Git: нет изменений для commit.')
  const files = status.files.map((x) => x.path)
  const hash = stageAndCommit(
    root,
    files,
    message(msg),
    false,
    new Map((job.files || []).map((f) => [f.path, f.sha256])),
  )
  job.taskHead = hash
  job.commits = [...(job.commits || []), { hash, time: now() }]
  return hash
}
export function mergeTask(root: string, job: GitJobInfo, base: unknown, task: unknown) {
  if (base !== job.baseBranch || task !== job.taskBranch)
    fail('Git: подтвердите точную базовую и рабочую ветки.')
  const status = verifyTaskBranch(root, job)
  clean(status)
  const taskHead = checkHash(status.head),
    target = checkHash(
      get(root, 'rev-parse', '--verify', 'refs/heads/' + checkBranch(root, job.baseBranch) + '^{commit}'),
    )
  verifyTree(root, target)
  const ancestor = (a: string, b: string) =>
    call(root, ['merge-base', '--is-ancestor', a, b], [0, 1]).code === 0
  if (!ancestor(target, taskHead) && !ancestor(taskHead, target))
    fail(
      'Git: ветки разошлись. Fast-forward невозможен; Studio не создаёт конфликтный merge и не переключает ветку.',
    )
  call(root, ['switch', '--no-guess', job.baseBranch])
  const before = usable(root)
  if (before.branch !== job.baseBranch || before.head !== target || before.dirty)
    fail('Git: базовая ветка изменилась после переключения; merge не начат.')
  try {
    call(root, ['merge', '--ff-only', '--no-edit', taskHead])
  } catch {
    fail(
      'Git: merge не подтверждён. Базовая ветка выбрана, ветка задачи сохранена; проверьте состояние вручную.',
    )
  }
  const after = usable(root)
  if (after.branch !== job.baseBranch || after.dirty || !ancestor(taskHead, checkHash(after.head)))
    fail('Git: результат merge не подтверждён.')
  job.merged = { hash: checkHash(after.head), time: now() }
  return job.merged.hash
}

// Abandonment is deliberately distinct from merge or ordinary delete. No
// reset, stash, clean, force, branch deletion or remote operation is used.
function discardNativeAttributes(root: string) {
  if (win) {
    const system = process.env.SystemRoot
    if (!system || !path.isAbsolute(system)) fail('Git: проверка атрибутов Windows недоступна.')
    const ps = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const program =
      "$ErrorActionPreference='Stop'; $p=$env:STUDIO_DISCARD_ROOT; $bad=0x400 -bor 0x1000 -bor 0x40000 -bor 0x400000; while($p){$a=[int][IO.File]::GetAttributes($p); if($a -band $bad){exit 2}; $next=[IO.Directory]::GetParent($p); if($null -eq $next){break}; $p=$next.FullName}; $stack=New-Object 'System.Collections.Generic.Stack[string]'; $stack.Push($env:STUDIO_DISCARD_ROOT); $count=0; while($stack.Count){$dir=$stack.Pop(); foreach($entry in [IO.Directory]::EnumerateFileSystemEntries($dir)){ $count++; if($count -gt 30000){exit 3}; $a=[int][IO.File]::GetAttributes($entry); if($a -band $bad){exit 2}; if($a -band 0x10){$stack.Push($entry)} }}; exit 0"
    const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', program], {
      env: { ...process.env, STUDIO_DISCARD_ROOT: root },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 8000,
    })
    if (result.status !== 0 || result.error)
      fail(
        'Git: в проекте есть ссылка, reparse/offline или слишком большая структура; удаление без слияния не подтверждено.',
      )
  }
  let count = 0
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (++count > 30000) fail('Git: слишком большая структура для безопасного удаления без слияния.')
      const p = path.join(dir, entry.name),
        st = fs.lstatSync(p)
      if (
        st.isSymbolicLink() ||
        (!st.isDirectory() && (!st.isFile() || st.nlink !== 1)) ||
        fs.realpathSync(p) !== p
      )
        fail('Git: ссылка или нестандартный файл; удаление без слияния не подтверждено.')
      if (st.isDirectory()) walk(p)
    }
  }
  walk(root)
}
function discardStatus(root: string) {
  discardNativeAttributes(root)
  const status = usable(root)
  cleanIndex(status)
  const flags = call(root, ['--no-optional-locks', 'ls-files', '-v', '-z']).out.split('\0').filter(Boolean)
  if (flags.some((line) => !line.startsWith('H ')))
    fail('Git: есть скрытые флаги индекса (assume-unchanged/skip-worktree). Проверьте индекс вручную.')
  const ignoredFiles = call(root, [
    '--no-optional-locks',
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--ignored=matching',
    '--ignore-submodules=all',
    '--no-renames',
  ])
    .out.split('\0')
    .filter(Boolean)
  if (ignoredFiles.some((line) => line.startsWith('!! ')))
    fail('Git: есть игнорируемые файлы. Studio не будет рисковать их перезаписью при переключении.')
  if (status.omitted) fail('Git: есть скрытые или защищённые изменения; проверьте их вручную.')
  return status
}
function branchHead(root: string, branch: string) {
  return checkHash(
    get(root, 'rev-parse', '--verify', 'refs/heads/' + checkBranch(root, branch) + '^{commit}'),
  )
}
function assertTaskHistory(root: string, job: GitJobInfo, head: string) {
  const base = checkHash(job.baseCommit)
  const expected = (job.commits || []).map((c) => checkHash(c.hash))
  const lines = call(root, ['rev-list', '--reverse', '--first-parent', '--parents', base + '..' + head])
    .out.split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.trim().split(' '))
  let parent = base
  if (lines.length !== expected.length)
    fail('Git: история ветки задачи не совпадает с сохранёнными коммитами.')
  for (const [i, line] of lines.entries()) {
    if (line.length !== 2 || line[0] !== expected[i] || line[1] !== parent)
      fail('Git: история ветки задачи не совпадает с сохранёнными коммитами.')
    parent = line[0]
  }
  if (parent !== head) fail('Git: не подтверждён исходный commit ветки задачи.')
}
function committedTaskPaths(root: string, job: GitJobInfo, taskHead: string) {
  const fields = call(root, ['diff', '--name-status', '-z', '--no-renames', job.baseCommit, taskHead, '--'])
    .out.split('\0')
    .filter(Boolean)
  const proof = new Set((job.files || []).map((f) => f.path))
  if (fields.length % 2 !== 0 || fields.length > 1000)
    fail('Git: список изменений сохранённой ветки не подтверждён.')
  const result: { path: string; status: string }[] = []
  for (let i = 0; i < fields.length; i += 2) {
    const status = fields[i],
      file = fields[i + 1]
    if (!['A', 'M'].includes(status) || !pathAllowed(file) || !proof.has(file))
      fail('Git: сохранённая ветка содержит неподтверждённые изменения.')
    result.push({ path: file, status })
  }
  return result
}
function rawBlob(root: string, bytes: Buffer) {
  const result = spawnSync(executable(root), [...opts, 'hash-object', '--no-filters', '--stdin'], {
    cwd: root,
    env: environment(),
    input: bytes,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 8000,
    maxBuffer: 100000,
  })
  if (result.status !== 0) fail('Git: не удалось проверить точные байты recovery commit.')
  return checkHash(result.stdout.trim())
}
function discardFiles(root: string, status: GitProjectStatus, job: GitJobInfo): GitDiscardFile[] {
  verifyChanges(root, status, job)
  const recorded = new Map((job.files || []).map((f) => [f.path, f.sha256]))
  if (status.files.length) identity(root) // validate without exposing identity
  return [...status.files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((item) => {
      const bytes = stagingBytes(root, item.path),
        digest = sha(bytes),
        blob = expectedBlob(root, item.path, bytes)
      if (recorded.get(item.path) !== digest) fail('Git: файл изменился после выполнения задачи.')
      if (blob !== rawBlob(root, bytes))
        fail(
          'Git: нормализация изменила бы точные байты файла. Сделайте осознанную локальную резервную копию вручную.',
        )
      return { path: item.path, status: item.status, sha256: digest, blob }
    })
}
export function inspectTaskDiscard(value: string, id: string, job: GitJobInfo) {
  const root = directRoot(value)
  if (
    !/^MS-[a-f0-9]{8}$/i.test(id) ||
    job.taskBranch !== 'studio/' + id.toLowerCase() ||
    job.merged ||
    job.baseBranch.startsWith('studio/') ||
    job.baseBranch === job.taskBranch
  )
    fail('Git: нет подтверждённой несоединённой ветки этой задачи.')
  const status = discardStatus(root),
    baseHead = branchHead(root, job.baseBranch),
    taskHead = branchHead(root, job.taskBranch),
    savedHead = checkHash(job.taskHead || job.baseCommit),
    pending = job.discardPending
  if (baseHead !== checkHash(job.baseCommit))
    fail('Git: базовая ветка изменилась после создания задачи; автоматическое удаление не подтверждено.')
  if (taskHead !== savedHead)
    fail(
      pending
        ? 'Git: recovery commit или ветка изменились после прерывания. Данные сохранены; проверьте репозиторий вручную.'
        : 'Git: HEAD ветки задачи изменился; обновите или проверьте репозиторий вручную.',
    )
  verifyTree(root, baseHead)
  verifyTree(root, taskHead)
  assertTaskHistory(root, job, taskHead)
  const committedPaths = committedTaskPaths(root, job, taskHead)
  if (pending && (pending.baseHead !== baseHead || !['prepared', 'ready'].includes(pending.phase)))
    fail('Git: незавершённое удаление не подтверждено; проверьте репозиторий вручную.')
  const ready = pending?.phase === 'ready'
  if (ready) {
    if (
      pending!.recoveryHead !== taskHead ||
      ![job.taskBranch, job.baseBranch].includes(status.branch!) ||
      status.head !== (status.branch === job.taskBranch ? taskHead : baseHead)
    )
      fail('Git: состояние сохранённой recovery ветки/base не подтверждено.')
    clean(status)
    // A Git-clean file can still have different physical bytes after EOL
    // normalization. Do not lose those bytes when switching to the base.
    if (status.branch === job.taskBranch)
      for (const { path: file } of committedPaths)
        if (
          rawBlob(root, fileBytes(root, file)) !== get(root, 'rev-parse', '--verify', taskHead + ':' + file)
        )
          fail(
            'Git: точные байты сохранённого файла отличаются от recovery commit. Проверьте нормализацию вручную.',
          )
    return {
      root,
      taskBranch: job.taskBranch,
      taskHead,
      baseBranch: job.baseBranch,
      baseHead,
      currentBranch: status.branch!,
      files: [] as GitDiscardFile[],
      committedPaths,
      needsCommit: false,
      recoveryReady: true,
    }
  }
  if (status.branch !== job.taskBranch || status.head !== taskHead)
    fail('Git: выберите точную несоединённую ветку задачи; Studio не присвоит чужую ветку.')
  const files = discardFiles(root, status, job)
  const dirtyPaths = new Set(files.map((file) => file.path))
  for (const { path: file } of committedPaths)
    if (
      !dirtyPaths.has(file) &&
      rawBlob(root, fileBytes(root, file)) !== get(root, 'rev-parse', '--verify', taskHead + ':' + file)
    )
      fail(
        'Git: точные байты сохранённого файла отличаются от recovery commit. Проверьте нормализацию вручную.',
      )
  if (pending && (pending.taskBefore !== taskHead || JSON.stringify(pending.files) !== JSON.stringify(files)))
    fail('Git: незавершённая recovery операция изменилась; данные оставлены в ветке, проверьте вручную.')
  return {
    root,
    taskBranch: job.taskBranch,
    taskHead,
    baseBranch: job.baseBranch,
    baseHead,
    currentBranch: status.branch!,
    files,
    committedPaths,
    needsCommit: files.length > 0,
    recoveryReady: false,
  }
}
type DiscardInspection = ReturnType<typeof inspectTaskDiscard>
// Unlike ordinary commit, a failed-task recovery must never update ambient
// HEAD. Commit the verified staged tree with the explicit task parent, then
// compare-and-swap only the exact task ref. Never reset an uncertain index.
function commitRecovery(root: string, current: DiscardInspection, id: string) {
  const files = current.files.map((f) => f.path),
    taskRef = 'refs/heads/' + current.taskBranch,
    ident = identity(root)
  const verifyHead = () => {
    if (
      get(root, 'symbolic-ref', '--quiet', 'HEAD') !== taskRef ||
      get(root, 'rev-parse', '--verify', 'HEAD') !== current.taskHead ||
      branchHead(root, current.baseBranch) !== current.baseHead
    )
      fail('Git: ветка или HEAD изменились до recovery commit.')
  }
  const verifyBytes = () => {
    for (const f of current.files)
      if (sha(stagingBytes(root, f.path)) !== f.sha256) fail('Git: файл изменился до recovery commit.')
  }
  verifyHead()
  verifyBytes()
  call(root, ['add', '--', ...files])
  verifyHead()
  const staged = call(root, ['diff', '--cached', '--name-only', '--no-renames', '-z', current.taskHead, '--'])
    .out.split('\0')
    .filter(Boolean)
  if (
    !samePaths(staged, files) ||
    current.files.some((f) => get(root, 'rev-parse', '--verify', ':' + f.path) !== f.blob)
  )
    fail('Git: точные файлы или содержимое recovery индекса не подтверждены.')
  const tree = checkHash(get(root, 'write-tree'))
  verifyTree(root, tree)
  const changed = call(root, ['diff', '--name-only', '--no-renames', '-z', current.taskHead, tree, '--'])
    .out.split('\0')
    .filter(Boolean)
  if (
    !samePaths(changed, files) ||
    current.files.some((f) => get(root, 'rev-parse', '--verify', tree + ':' + f.path) !== f.blob)
  )
    fail('Git: дерево recovery commit не совпало с подтверждёнными файлами.')
  const head = checkHash(
    get(
      root,
      ...ident,
      'commit-tree',
      tree,
      '-p',
      current.taskHead,
      '-m',
      'Studio: preserve failed task ' + id,
    ),
  )
  verifyHead()
  verifyBytes()
  if (get(root, 'write-tree') !== tree) fail('Git: recovery индекс изменился до обновления ветки.')
  // --no-deref prevents an unexpected symbolic task reference from updating
  // another branch; the old OID is mandatory and base is never a target.
  call(root, ['update-ref', '--no-deref', taskRef, head, current.taskHead])
  return head
}
export function discardTask(
  value: string,
  id: string,
  initial: GitJobInfo,
  approved: DiscardInspection,
  persist: (next: GitJobInfo) => void,
): GitDiscardResult {
  const root = directRoot(value)
  let job = initial
  let current = inspectTaskDiscard(root, id, job)
  if (JSON.stringify(current) !== JSON.stringify(approved))
    fail('Git: предварительный просмотр устарел. Просмотрите изменения заново.')
  const update = (next: GitJobInfo) => {
    persist(next)
    job = next
  }
  if (!current.recoveryReady) {
    const pending: GitDiscardPending = job.discardPending || {
      phase: 'prepared',
      baseHead: current.baseHead,
      taskBefore: current.taskHead,
      files: current.files,
      started: now(),
    }
    if (!job.discardPending) update({ ...job, discardPending: pending })
    current = inspectTaskDiscard(root, id, job)
    if (current.needsCommit) {
      // The confirmed task-owned hashes and exact raw Git blobs were
      // verified before staging. Do not recover/reset the index on failure.
      let head: string
      try {
        head = commitRecovery(root, current, id)
        const after = discardStatus(root)
        const parents = get(root, 'rev-list', '--parents', '-n', '1', head).split(/\s+/)
        if (
          after.branch !== job.taskBranch ||
          after.head !== head ||
          after.dirty ||
          branchHead(root, job.baseBranch) !== current.baseHead ||
          parents.length !== 2 ||
          parents[1] !== current.taskHead ||
          current.files.some(
            (f) =>
              get(root, 'rev-parse', '--verify', head + ':' + f.path) !== f.blob ||
              sha(fileBytes(root, f.path)) !== f.sha256,
          )
        )
          fail('Git: recovery commit не подтверждён точными файлами.')
        verifyTree(root, head)
      } catch {
        fail(
          'Git: recovery commit не подтверждён. Карточка, ветка и индекс сохранены; проверьте вручную, Studio не делает reset.',
        )
      }
      update({
        ...job,
        taskHead: head,
        commits: [...(job.commits || []), { hash: head, time: now() }],
        discardPending: { ...pending, phase: 'ready', recoveryHead: head },
      })
    } else update({ ...job, discardPending: { ...pending, phase: 'ready', recoveryHead: current.taskHead } })
  }
  // The recovery HEAD must already be durably stored before leaving the
  // task branch. A retry from the same clean base is safe after DB failure.
  current = inspectTaskDiscard(root, id, job)
  if (!current.recoveryReady) fail('Git: recovery ветка не подтверждена.')
  if (current.currentBranch === job.taskBranch) {
    try {
      call(root, ['switch', '--no-guess', '--no-overwrite-ignore', job.baseBranch])
    } catch {
      fail(
        'Git: переключение не подтверждено. Recovery ветка сохранена, карточка оставлена; проверьте репозиторий.',
      )
    }
  }
  const after = inspectTaskDiscard(root, id, job)
  if (
    !after.recoveryReady ||
    after.currentBranch !== job.baseBranch ||
    after.baseHead !== current.baseHead ||
    after.taskHead !== current.taskHead
  )
    fail('Git: чистая базовая ветка не подтверждена. Recovery ветка и карточка сохранены.')
  return {
    ok: true,
    recoveryBranch: job.taskBranch,
    recoveryCommit: after.taskHead,
    baseBranch: job.baseBranch,
  }
}

const runAsync = promisify(execFile)
async function pushHTTPS(root: string, args: string[]) {
  const exe = executable(root),
    env = environment('https'),
    helper: string[] = []
  // Only the standard Git for Windows helper in its trusted installation; no user-configured helper or global config.
  if (win) {
    const install = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git'),
      trusted = path.join(install, 'cmd', 'git.exe'),
      manager = path.join(install, 'mingw64', 'bin', 'git-credential-manager.exe')
    try {
      if (
        fs.realpathSync(exe).toLowerCase() === fs.realpathSync(trusted).toLowerCase() &&
        fs.realpathSync(manager).toLowerCase() === manager.toLowerCase() &&
        fs.statSync(manager).isFile()
      ) {
        helper.push('-c', 'credential.helper=manager')
        env.PATH = [
          path.join(install, 'cmd'),
          path.join(install, 'mingw64', 'bin'),
          path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'),
          process.env.SystemRoot || 'C:\\Windows',
        ].join(path.delimiter)
      }
    } catch {}
  }
  try {
    await runAsync(exe, [...opts, ...helper, ...args], {
      cwd: root,
      env,
      windowsHide: true,
      timeout: 60000,
      maxBuffer: 1_000_000,
    })
  } catch {
    fail(
      'Git: push не подтверждён. Проверьте удалённую ветку и существующую неинтерактивную авторизацию перед повтором. Force push не выполнялся.',
    )
  }
}
export async function pushBranch(
  root: string,
  req: { remote: unknown; branch: unknown; head: unknown; remoteUrl: unknown },
  invoke = pushHTTPS,
) {
  root = requireGitRoot(root)
  const status = usable(root)
  clean(status)
  if (
    req.branch !== status.branch ||
    req.head !== status.head ||
    typeof req.remote !== 'string' ||
    !remoteName.test(req.remote)
  )
    fail('Git: ветка или commit изменились. Подтвердите актуальное состояние.')
  const remote = remotes(root).find((r) => r.name === req.remote)
  if (!remote?.pushable || !remote.raw || req.remoteUrl !== remote.url)
    fail(
      'Git: нужен подтверждённый HTTPS push-адрес без логина/токена. SSH, file и helpers пока не выполняются Studio.',
    )
  const branch = checkBranch(root, status.branch!),
    ref = 'refs/heads/' + branch
  if (branch.startsWith('studio/'))
    fail('Git: сначала объедините ветку задачи командой Merge, затем отправляйте базовую ветку.')
  // Pin exact confirmed commit, not a mutable symbolic source ref. No force.
  await invoke(root, ['push', '--porcelain', '--no-verify', remote.raw, checkHash(status.head) + ':' + ref])
}
