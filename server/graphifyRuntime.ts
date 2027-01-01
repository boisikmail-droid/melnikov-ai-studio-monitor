import fs from 'node:fs/promises'
import path from 'node:path'
import { version, python, runtime } from './graphifyAttributes.ts'
export { version } from './graphifyAttributes.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { direct, safeFile } from './graphifyScope.ts'
import { redactFull } from './projects.ts'

const dist = 'graphifyy-' + version + '.dist-info'
// No PATH lookup or request-supplied executable. Private installation outside both the source project and repository.
export async function installed() {
  try {
    if (process.platform !== 'win32') return false
    await direct(runtime)
    if ((await fs.lstat(python)).isSymbolicLink() || path.relative(python, await fs.realpath(python)) !== '')
      return false
    const metadata = (await safeFile(
      path.join(runtime, 'Lib', 'site-packages', dist, 'METADATA'),
      512 * 1024,
    ))!.toString()
    return (
      metadata.split(/\r?\n/).includes('Version: ' + version) &&
      metadata.split(/\r?\n/).includes('Name: graphifyy')
    )
  } catch {
    return false
  }
}
const run = promisify(execFile)
const guard = `import os, sys, runpy, importlib.metadata
if importlib.metadata.version("graphifyy") != "${version}": raise SystemExit(2)
base=os.path.normcase(os.path.realpath(os.path.dirname(os.getcwd())))
roots=[os.path.normcase(os.path.realpath(p)) for p in (base,sys.prefix,sys.base_prefix)]
def inside(p,allowed):
 p=os.path.normcase(os.path.realpath(os.fsdecode(p)))
 if p.startswith(chr(92)*2+'?'+chr(92)) and len(p)>6 and p[5]==':': p=p[4:]
 return any(p==r or p.startswith(r+os.sep) for r in allowed)
def audit(event,args):
 if event.startswith(("socket.","subprocess.","os.spawn","os.exec","os.startfile","os.system","os.posix_spawn","webbrowser.")): raise PermissionError("external operation disabled")
 if event=="open" and not isinstance(args[0],int):
  write=(args[2] & (os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND)) != 0
  if not inside(args[0], [base] if write else roots) and os.fsdecode(args[0]).lower()!="nul": raise PermissionError("path outside isolated runtime")
sys.addaudithook(audit)
for ev in ('socket.connect','subprocess.Popen'):
 try: sys.audit(ev)
 except PermissionError: pass
 else: raise SystemExit(4)
sys.argv=["graphify","extract",".","--code-only","--no-dedup","--max-workers","1"]
runpy.run_module("graphify",run_name="__main__")`
export const graphEnv = (privateHome: string): NodeJS.ProcessEnv => ({
  SystemRoot: process.env.SystemRoot || 'C:\\Windows',
  PATH: '',
  HOME: privateHome,
  USERPROFILE: privateHome,
  APPDATA: privateHome,
  LOCALAPPDATA: privateHome,
  TEMP: privateHome,
  TMP: privateHome,
  XDG_CACHE_HOME: privateHome,
  XDG_CONFIG_HOME: privateHome,
  XDG_DATA_HOME: privateHome,
  GRAPHIFY_BACKEND: 'none',
  GRAPHIFY_QUERY_LOG_DISABLE: '1',
  OMP_NUM_THREADS: '1',
  OPENBLAS_NUM_THREADS: '1',
  NO_COLOR: '1',
})
export type GraphNode = { label: string; file: string; line: number }
export type GraphEdge = { a: number; b: number; kind: string; confidence: string }
export type CompactGraph = { vertices: GraphNode[]; links: GraphEdge[] }
export async function extractGraph(
  source: string,
  privateHome: string,
  files: string[],
): Promise<CompactGraph> {
  try {
    await run(python, ['-I', '-B', '-X', 'utf8', '-c', guard], {
      cwd: source,
      env: graphEnv(privateHome),
      windowsHide: true,
      shell: false,
      timeout: 20000,
      killSignal: 'SIGKILL',
      maxBuffer: 65536,
    })
  } catch (e) {
    const c = e as { killed?: boolean }
    throw Error(
      c.killed
        ? 'Graphify: превышено время извлечения (20 с).'
        : 'Graphify: автономное извлечение не завершилось; внешние вызовы запрещены.',
    )
  }
  const binary = await safeFile(path.join(source, 'graphify-out', 'graph.json'), 16 * 1024 * 1024)
  const raw = JSON.parse(binary!.toString())
  if (
    !Array.isArray(raw.nodes) ||
    raw.nodes.length > 40000 ||
    !Array.isArray(raw.links) ||
    raw.links.length > 80000
  )
    throw Error('Graphify: превышен размер графа.')
  const allowed = new Set(files)
  const vertices: GraphNode[] = [],
    links: GraphEdge[] = [],
    ids = new Map<string, number>()
  for (const n of raw.nodes) {
    const file =
      typeof n?.source_file === 'string' ? n.source_file.replaceAll('\\', '/').replace(/^\.\//, '') : ''
    if (
      !allowed.has(file) ||
      redactFull(file) !== file ||
      n._origin !== 'ast' ||
      n.file_type !== 'code' ||
      typeof n.id !== 'string' ||
      typeof n.label !== 'string' ||
      n.label.length > 120 ||
      !/^[$\p{L}\p{N}_.#():/ -]+$/u.test(n.label) ||
      redactFull(n.label) !== n.label
    )
      continue
    const line = Number(/^L(\d{1,8})\b/.exec(n.source_location)?.[1] ?? 0)
    ids.set(n.id, vertices.length)
    vertices.push({ label: n.label, file, line })
  }
  for (const e of raw.links) {
    const a = ids.get(e?.source),
      b = ids.get(e?.target),
      kind = e?.relation
    if (
      a === undefined ||
      b === undefined ||
      !/^\w{1,40}$/.test(kind) ||
      !['EXTRACTED', 'INFERRED'].includes(e.confidence) ||
      e._origin !== 'ast'
    )
      continue
    links.push({ a, b, kind, confidence: e.confidence })
  }
  return { vertices, links }
}
