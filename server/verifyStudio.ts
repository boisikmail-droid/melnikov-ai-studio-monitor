import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { relative } from 'node:path'
import { promisify } from 'node:util'
import { redact } from './projects.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const compiler = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url))
export const isStudioProject = (cwd: string) => relative(root, cwd) === ''
export async function verifyStudio(signal: AbortSignal) {
  try {
    await promisify(execFile)(process.execPath, [compiler, '--noEmit', '--pretty', 'false'], {
      cwd: root,
      windowsHide: true,
      timeout: 60000,
      signal,
    })
    return ''
  } catch (e) {
    signal.throwIfAborted()
    const failure = e as { stdout?: string; stderr?: string }
    return redact(
      (failure.stdout || failure.stderr || 'Не удалось запустить TypeScript').trim().slice(0, 1200),
    )
  }
}
