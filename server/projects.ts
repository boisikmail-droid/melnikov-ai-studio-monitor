import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import type { Project, Task } from '../shared.ts'
const run = promisify(execFile)
export const monitorRoot = fileURLToPath(new URL('../', import.meta.url))
export const staticRoot = path.join(monitorRoot, 'dist')
export const ignored =
  /(^|[\\/])(\.git|node_modules|dist|build|target|out|coverage|\.next|\.venv|vendor|\.cache|__pycache__|\.idea|\.turbo|tmp|temp|\.env[^\\/]*|[^\\/]*\.(?:tmp|swp|log|pem|key|pfx)|~[^\\/]*)($|[\\/])/i
export function redact(s: string) {
  return redactFull(s).slice(0, 100000)
}
// File tools validate every byte before showing a fragment. Only logs need a length cap.
export function redactFull(s: string) {
  return s
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gi, '[скрыто]')
    .replace(/(?:proxy-authorization|authorization|(?:set-)?cookie)["']?\s*[:=][^\n]*/gi, '[заголовок скрыт]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1[скрыто]@')
    .replace(
      /((?:authorization|bearer|password|pwd|passwd|пароль|secret|token|api[-_ ]?key|access[-_ ]?key|cookie|токен)["']?\s*(?:[:=]\s*|\s+)(?:bearer\s+)?)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/giu,
      '$1[скрыто]',
    )
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|eyJ)[\w./+=-]{8,}/g, '[скрыто]')
    .replace(/\b[A-Za-z0-9_+/=-]{48,}\b/g, '[скрыто]')
}
export function local(s: unknown) {
  if (typeof s !== 'string' || !path.isAbsolute(s) || /^[\\/]{2}|[\x00-\x1f]/.test(s) || s.length > 1000)
    throw Error()
  const dir = fs.realpathSync(s)
  if (dir === path.parse(dir).root || dir.startsWith('\\\\') || !fs.statSync(dir).isDirectory()) throw Error()
  return dir
}
// На Windows native relative учитывает регистр и оба разделителя;
// на POSIX сохраняет регистр и не путает обратную косую черту с разделителем.
export function pathsOverlap(a: string, b: string) {
  const contains = (parent: string, child: string) => {
    const r = path.relative(parent, child)
    return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r))
  }
  return contains(a, b) || contains(b, a)
}
function inside(root: string, f: string) {
  const name = path.join(root, f)
  if (
    fs.realpathSync(name).toLowerCase() !== name.toLowerCase() ||
    !fs.statSync(name).isFile() ||
    fs.statSync(name).size > 512000
  )
    return ''
  return fs.readFileSync(name, 'utf8')
}
function read(root: string, f: string) {
  try {
    return inside(root, f)
  } catch {
    return ''
  }
}
function list(root: string, dir: string) {
  try {
    const p = path.join(root, dir)
    return fs.realpathSync(p) === p
      ? fs.readdirSync(p, { withFileTypes: true }).filter((x) => !x.isSymbolicLink() && !ignored.test(x.name))
      : []
  } catch {
    return []
  }
}
export function tasks(text: string, project: string) {
  const a: Task[] = []
  let status = '',
    t: Task | undefined
  for (const line of text.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      status = line.slice(3).trim()
      t = undefined
    } else if (line.startsWith('### ') && status) {
      const [, id, title] = line.match(/^###\s+(\S+?)\s+(?:[·—:-]\s*)?(.+)/) || []
      if (id) {
        t = { project, status, id, title, owner: '', text: '' }
        a.push(t)
      }
    } else if (t) {
      t.text += line + '\n'
      const m = line.match(/^\s*[-*]?\s*(?:владелец|исполнитель)[^—:]*[—:]\s*(.+)/i)
      if (m) t.owner = m[1].trim()
    }
  }
  return a
}
export function inspect(p: Project): Project {
  const root = p.path
  if (local(root) !== root) throw Error()
  const docs: Record<string, string> = {},
    roles: Record<string, string> = {}
  for (const key of ['PROJECT', 'ARCHITECTURE', 'STATE', 'TASKS', 'CHANGELOG', 'TOOLS', 'AGENTS']) {
    const s = read(root, (key === 'AGENTS' ? '' : 'docs/') + key + '.md')
    if (s) docs[key] = redact(s)
  }
  const mapping = read(root, 'docs/MONITOR.json')
  if (mapping) docs.MONITOR = redact(mapping)
  const roleDir = fs.existsSync(path.join(root, '.ai-studio', 'agents'))
    ? '.ai-studio/agents'
    : '.codex/agents'
  for (const x of list(root, roleDir)
    .filter((x) => x.isFile() && x.name.endsWith('.toml'))
    .slice(0, 100)) {
    roles[x.name.slice(0, -5)] = redact(read(root, roleDir + '/' + x.name))
  }
  const skills = list(root, '.agents/skills')
    .filter((x) => x.isDirectory())
    .map((x) => x.name)
  const structure = list(root, '.')
    .slice(0, 150)
    .map((x) => x.name + (x.isDirectory() ? '/' : ''))
  let deps: string[] = []
  try {
    const j = JSON.parse(read(root, 'package.json'))
    deps = Object.keys({ ...j.dependencies, ...j.devDependencies })
  } catch {}
  const stack = Object.entries({
    'package.json': 'Node.js',
    'tsconfig.json': 'TypeScript',
    'Cargo.toml': 'Rust',
    'go.mod': 'Go',
    'pyproject.toml': 'Python',
    'requirements.txt': 'Python',
    'pom.xml': 'Java',
    'composer.json': 'PHP',
    Dockerfile: 'Docker',
    'AGENTS.md': 'Codex',
  })
    .filter(([f]) => structure.includes(f))
    .map(([, s]) => s)
  stack.push(
    ...['react', 'vite', 'next', 'vue', 'express', 'angular', 'svelte', 'electron', 'tailwindcss'].filter(
      (d) => deps.includes(d),
    ),
  )
  if (docs.TASKS && skills.length) stack.push('AI-Studio')
  return {
    ...p,
    docs,
    roles,
    skills,
    structure,
    stack: [...new Set(stack)],
    tasks: tasks(docs.TASKS || '', p.id),
    git: fs.existsSync(path.join(root, '.git')),
    error: '',
  }
}
export function discover(root: string) {
  return list(root, '.')
    .filter(
      (x) =>
        x.isDirectory() &&
        [
          'package.json',
          '.git',
          'AGENTS.md',
          'docs/TASKS.md',
          'Cargo.toml',
          'go.mod',
          'pyproject.toml',
          'requirements.txt',
          'src',
        ].some((n) => fs.existsSync(path.join(root, x.name, n))),
    )
    .slice(0, 200)
    .map((x) => path.join(root, x.name))
}
export async function diff(p: Project) {
  if (
    !p.git ||
    local(p.path) !== p.path ||
    fs.realpathSync(path.join(p.path, '.git')) !== path.join(p.path, '.git')
  )
    throw Error()
  const gitDir = path.join(p.path, '.git')
  if (
    !fs.statSync(gitDir).isDirectory() ||
    ['commondir', 'objects/info/alternates', 'objects/info/http-alternates'].some((x) =>
      fs.existsSync(path.join(gitDir, x)),
    )
  )
    throw Error()
  const win = process.platform === 'win32'
  const exe = win
    ? process.env.PATH?.split(';')
        .filter((x) => path.isAbsolute(x) && !x.startsWith('\\\\'))
        .map((x) => path.join(x, 'git.exe'))
        .find(
          (x) =>
            fs.existsSync(x) &&
            !fs
              .realpathSync(x)
              .toLowerCase()
              .startsWith(p.path.toLowerCase() + '\\'),
        )
    : '/usr/bin/git'
  if (!exe) throw Error()
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: win ? 'NUL' : '/dev/null',
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: '',
  }
  const opts = { env, cwd: p.path, windowsHide: true, maxBuffer: 2000000, timeout: 6000 }
  const config = await run(exe, ['config', '--local', '--no-includes', '--name-only', '--list'], opts)
  if (
    /^(?:filter\.|include|core\.(?:worktree|fsmonitor|attributesfile)|extensions\.worktreeconfig|remote\..*\.promisor)/im.test(
      config.stdout,
    )
  )
    throw Error()
  const args = [
    '--no-pager',
    '--no-optional-locks',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.hooksPath=NUL',
    '-c',
    'diff.external=',
    'diff',
    '--ignore-submodules=all',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    'HEAD',
    '--',
    '.',
  ]
  for (const name of ['.env*', '*.pem', '*.key', '*.pfx', 'node_modules/**', 'dist/**', 'build/**'])
    args.push(':(exclude,glob)**/' + name)
  const { stdout } = await run(exe, args, opts)
  return {
    added: (stdout.match(/^\+(?!\+\+)/gm) || []).length,
    removed: (stdout.match(/^-(?!--)/gm) || []).length,
    text: redact(stdout),
  }
}
