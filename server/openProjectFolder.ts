import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { folderPath } from './folders.ts'
import { InputError } from './apiInput.ts'

type ProjectRoot = { path: string }
type Launch = (file: string, args: string[]) => Promise<void>
const unavailable = () =>
  new InputError('Папка проекта недоступна. Проверьте зарегистрированный локальный путь.')

// Node lstat detects junctions/symlinks but not all Windows reparse tags.
// Check actual native attributes on every component, without following a
// redirected path or interpolating a user path into a PowerShell command.
function checkWindowsAttributes(root: string) {
  const system = process.env.SystemRoot
  if (process.platform !== 'win32' || !system || !path.isAbsolute(system)) throw unavailable()
  const ps = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const program =
    "$ErrorActionPreference='Stop'; $p=$env:STUDIO_REGISTERED_FOLDER; while($p){$a=[IO.File]::GetAttributes($p); if(($a -band [IO.FileAttributes]::ReparsePoint) -or ($a -band [IO.FileAttributes]::Offline) -or -not ($a -band [IO.FileAttributes]::Directory)){exit 2}; $next=[IO.Directory]::GetParent($p); if($null -eq $next){break}; $p=$next.FullName}; exit 0"
  try {
    execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', program], {
      env: { ...process.env, STUDIO_REGISTERED_FOLDER: root },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 5000,
    })
  } catch {
    throw unavailable()
  }
}
export function registeredFolder(value: string) {
  try {
    const direct = folderPath(value)
    const normalize = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s)
    if (
      normalize(path.resolve(value)) !== normalize(direct) ||
      normalize(value) !== normalize(direct) ||
      normalize(direct) === normalize(path.parse(direct).root)
    )
      throw unavailable()
    checkWindowsAttributes(direct)
    return direct
  } catch {
    throw unavailable()
  }
}
function explorerBinary() {
  const system = process.env.SystemRoot
  if (process.platform !== 'win32' || !system || !path.isAbsolute(system))
    throw new InputError('Открытие папки доступно только на Windows.')
  const exe = path.join(system, 'explorer.exe')
  try {
    if (
      !fs.lstatSync(exe).isFile() ||
      fs.lstatSync(exe).isSymbolicLink() ||
      fs.realpathSync(exe).toLowerCase() !== exe.toLowerCase()
    )
      throw Error()
    return exe
  } catch {
    throw new InputError('Не найден штатный Проводник Windows.')
  }
}
async function launchExplorer(file: string, args: string[]) {
  // A single argv value; never cmd, shell, a browser-supplied path or switch.
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { shell: false, detached: true, windowsHide: false, stdio: 'ignore' })
    child.once('error', () => reject(new InputError('Не удалось передать запрос Проводнику Windows.')))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
export async function openRegisteredProjectFolder(
  projects: ReadonlyMap<string, ProjectRoot>,
  d: Record<string, unknown>,
  launch: Launch = launchExplorer,
) {
  if (
    Object.keys(d).some((k) => !['project', 'confirm'].includes(k)) ||
    d.confirm !== true ||
    typeof d.project !== 'string' ||
    !d.project
  )
    throw new InputError('Подтвердите открытие папки зарегистрированного проекта.')
  const project = projects.get(d.project)
  if (!project) throw new InputError('Проект не найден.')
  const root = registeredFolder(project.path),
    exe = explorerBinary()
  // Verify again immediately before crossing the OS launch boundary.
  if (registeredFolder(project.path) !== root) throw unavailable()
  await launch(exe, [root])
  return { ok: true }
}
