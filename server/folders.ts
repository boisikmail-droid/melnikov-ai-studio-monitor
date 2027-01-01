import fs from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { InputError } from './apiInput.ts'
import { execFileSync } from 'node:child_process'
let drives: { at: number; roots: Set<string> } | undefined
function fixedDrive(root: string) {
  if (process.platform !== 'win32') return true
  if (!drives || Date.now() - drives.at > 60_000) {
    const known = new Set<string>()
    try {
      const output = execFileSync(
        path.join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe',
        ),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_LogicalDisk -Filter \"DriveType=3\" | ForEach-Object {$_.DeviceID}',
        ],
        { encoding: 'utf8', timeout: 5000, windowsHide: true },
      )
      for (const d of output.split(/\r?\n/))
        if (/^[A-Za-z]:$/.test(d.trim())) known.add(d.trim().toUpperCase() + '\\')
    } catch {
      if (/^[A-Za-z]:$/.test(process.env.SystemDrive || ''))
        known.add(process.env.SystemDrive!.toUpperCase() + '\\')
    }
    drives = { at: Date.now(), roots: known }
  }
  return drives.roots.has(root.toUpperCase())
}
// Only directory names. Never read a file, follow a symlink, or expose a UNC path.
const protectedDir =
  /^(?:\.|AppData$|Windows$|Program Files(?: \(x86\))?$|ProgramData$|System Volume Information$|\$Recycle\.Bin$|node_modules$|.*(?:credential|private[-_]?key|secret|password).*)/i
export function folderPath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 1000 ||
    !path.isAbsolute(value) ||
    /^[\\/]{2}|[\x00-\x1f]/.test(value) ||
    value.split(/[\\/]/).includes('..')
  )
    throw new InputError('Выберите локальный абсолютный путь к папке.')
  const abs = path.resolve(value)
  const parsed = path.parse(abs)
  if (!fixedDrive(parsed.root)) throw new InputError('Доступны только локальные диски.')
  if (
    path
      .relative(parsed.root, abs)
      .split(path.sep)
      .filter(Boolean)
      .some((x) => protectedDir.test(x) || /[. ]$|[:<>|]/.test(x))
  )
    throw new InputError('Эта папка недоступна в выборе проекта.')
  let part = parsed.root
  for (const name of path.relative(parsed.root, abs).split(path.sep).filter(Boolean)) {
    part = path.join(part, name)
    if (fs.lstatSync(part).isSymbolicLink()) throw new InputError('Ссылки на папки не допускаются.')
  }
  const real = fs.realpathSync(abs)
  const normalize = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s)
  if (
    normalize(real) !== normalize(abs) ||
    fs.lstatSync(abs).isSymbolicLink() ||
    !fs.statSync(abs).isDirectory() ||
    /^[\\/]{2}/.test(real)
  )
    throw new InputError('Выберите прямой путь к локальной папке.')
  return real
}
export function browseFolders(value?: unknown) {
  const current = folderPath(value === undefined || value === '' ? homedir() : value)
  const root = path.parse(current).root
  const folders = fs
    .readdirSync(current, { withFileTypes: true })
    .filter((x) => x.isDirectory() && !x.isSymbolicLink() && !protectedDir.test(x.name))
    .slice(0, 1000)
    .flatMap((x) => {
      try {
        const candidate = folderPath(path.join(current, x.name))
        return [{ name: x.name, path: candidate }]
      } catch {
        return []
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
  return { path: current, ...(current === root ? {} : { parent: path.dirname(current) }), folders }
}
