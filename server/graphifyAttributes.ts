import path from 'node:path'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export const version = '0.9.138'
export const runtime = path.join(homedir(), 'AppData', 'Local', 'AI-Studio-Monitor', 'graphify-' + version)
export const python = path.join(runtime, 'Scripts', 'python.exe')
export function pathComponents(full: string) {
  const paths: string[] = []
  for (let p = full; ;) {
    paths.unshift(p)
    const parent = path.dirname(p)
    if (parent === p) break
    p = parent
  }
  return paths
}
// Node lstat reports symlinks/junctions, not every Windows reparse tag.
// Read only native attributes, never open a file (including cloud placeholders).
const program = `import sys,json,ctypes
from ctypes import wintypes
kernel=ctypes.WinDLL("kernel32",use_last_error=True)
attrs=kernel.GetFileAttributesW
attrs.argtypes=[wintypes.LPCWSTR]
attrs.restype=wintypes.DWORD
def good(p):
 a=attrs(p)
 if a==0xffffffff: return ctypes.get_last_error() in (2,3)
 return not bool(a & (0x400|0x1000|0x40000|0x400000))
for row in sys.stdin.buffer:
 ps=json.loads(row)
 if not isinstance(ps,list) or len(ps)>256: sys.exit(2)
 print("".join("1" if good(p) else "0" for p in ps),flush=True)`
export function attributeReader() {
  if (process.platform !== 'win32')
    return {
      async inspect(paths: string[]) {
        return paths.map(() => true)
      },
      close() {},
    }
  const child = spawn(python, ['-I', '-B', '-X', 'utf8', '-c', program], {
    cwd: runtime,
    env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', PATH: '' },
    windowsHide: true,
    shell: false,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  let pending: ((s: string | null) => void) | undefined,
    closed = false
  const lines = createInterface({ input: child.stdout })
  const stop = () => {
    closed = true
    const fn = pending
    pending = undefined
    fn?.(null)
  }
  child.on('error', stop)
  child.on('close', stop)
  child.stdin.on('error', stop)
  lines.on('line', (line) => {
    const done = pending
    pending = undefined
    done?.(line)
  })
  const timer = setTimeout(() => {
    stop()
    child.kill()
  }, 8000)
  timer.unref()
  return {
    async inspect(paths: string[]) {
      const results: boolean[] = []
      for (let j = 0; j < paths.length; j += 256) {
        const batch = paths.slice(j, j + 256)
        if (closed) throw Error('Graphify: проверка атрибутов Windows недоступна.')
        const result = await new Promise<string | null>((resolve) => {
          pending = resolve
          child.stdin.write(JSON.stringify(batch) + '\n')
        })
        if (result === null || !/^[01]+$/.test(result) || result.length !== batch.length)
          throw Error('Graphify: не удалось подтвердить безопасность пути.')
        results.push(...Array.from(result, (x) => x === '1'))
      }
      return results
    },
    close() {
      clearTimeout(timer)
      stop()
      lines.close()
      child.kill()
    },
  }
}
