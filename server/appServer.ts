import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { join, delimiter, isAbsolute } from 'node:path'
import { redact } from './projects.ts'
import { fileURLToPath } from 'node:url'
import { appVersion } from './version.ts'

// Desktop handles and session IDs belong to the parent process, not this independent CLI.
function cliEnvironment() {
  const env = { ...process.env }
  for (const key of [
    'CODEX_APP_RUNTIME_CLI_PATH',
    'CODEX_APP_TOOLS_PIPE_PATH',
    'CODEX_THREAD_ID',
    'CODEX_SESSION_ID',
    'CODEX_TOOL_CALL_ID',
    'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
    'CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY',
    'CODEX_WINDOWS_REGISTERED_CORE',
  ])
    delete env[key]
  return env
}

export function executable() {
  const custom = process.env.STUDIO_CODEX
  if (custom && isAbsolute(custom) && existsSync(custom)) return custom
  const win = process.platform === 'win32'
  if (win) {
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
    const binary = fileURLToPath(
      new URL(
        '../node_modules/@openai/codex-win32-' +
          process.arch +
          '/vendor/' +
          arch +
          '-pc-windows-msvc/bin/codex.exe',
        import.meta.url,
      ),
    )
    if (existsSync(binary)) return binary
  }
  for (const path of (process.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(path) || path.startsWith('\\\\')) continue
    const exe = join(path, win ? 'codex.exe' : 'codex')
    if (existsSync(exe)) return exe
  }
  if (win)
    try {
      const ps = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const root = execFileSync(
        ps,
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation',
        ],
        { windowsHide: true, encoding: 'utf8', timeout: 7000 },
      ).trim()
      const path = join(root, 'app', 'resources', 'codex.exe')
      if (isAbsolute(path) && existsSync(path)) return path
    } catch {}
  throw Error('Codex не найден. Задайте STUDIO_CODEX — полный путь к codex.exe.')
}
export type Signal = {
  type: 'start' | 'message' | 'tool' | 'test' | 'error' | 'file' | 'usage'
  title: string
  session?: string
  model?: string
  file?: string
  check?: string
  total?: number
  input?: number
  output?: number
  cached?: number
  reasoning?: number
}
// В журнал попадают только известные названия проверок и числовой код процесса.
export function commandSignal(command: string, exitCode?: unknown, failed = false): Signal {
  const label =
    /(?:^|(?:&&|;|-(?:command|c))\s*["']?)\s*(?:npx |python -m )?((?:npm|pnpm|yarn|bun) (?:run )?(?:test|check|lint|build|typecheck)|node --test|vitest|pytest|playwright|jest|tsc|cargo test|go test|dotnet test)(?=[\s"';&|]|$)/i
      .exec(command)?.[1]
      .toLowerCase()
  const code = typeof exitCode === 'number' && Number.isSafeInteger(exitCode) ? exitCode : undefined
  const title = (label || 'Команда') + (code !== undefined ? ' · код ' + code : failed ? ' · ошибка' : '')
  return {
    type: failed || code ? 'error' : label ? 'test' : 'tool',
    title,
    ...(label && { check: title }),
  }
}

export type Options = {
  cwd: string
  prompt: string
  write: boolean
  signal: AbortSignal
  report: (event: Signal) => void
  model?: string
  simple?: boolean
}
export function rpcTimeout(value = process.env.STUDIO_RPC_TIMEOUT) {
  const ms = Number(value)
  return Number.isSafeInteger(ms) && ms >= 100 && ms <= 1800000 ? ms : 20000
}
function spawnCodex(cwd: string) {
  const bin = executable()
  if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin))
    throw Error('Укажите STUDIO_CODEX — путь к codex.exe, а не к CMD/BAT-скрипту.')
  return spawn(bin, ['app-server', '--stdio'], {
    cwd,
    env: cliEnvironment(),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
}
export async function execute(
  { cwd, prompt, write, signal, report, model: preferred, simple }: Options,
  launch: typeof spawnCodex = spawnCodex,
): Promise<string> {
  if (signal.aborted) throw Error('Прервано')
  const child = launch(cwd)
  const timeout = rpcTimeout()
  let seq = 0,
    thread = '',
    turn = '',
    answer = '',
    settled = false,
    stopTimer: NodeJS.Timeout | undefined
  const pending = new Map<number, { ok: (v: any) => void; bad: (e: Error) => void }>()
  let resolve!: (s: string) => void, reject!: (e: Error) => void
  const done = new Promise<string>((ok, bad) => {
    resolve = ok
    reject = bad
  })
  void done.catch(() => {})
  const send = (obj: any) => {
    if (child.stdin.writable) child.stdin.write(JSON.stringify(obj) + '\n')
  }
  // Одиночный RPC не должен висеть до общего таймаута этапа.
  function rpc(method: string, params: any) {
    const id = ++seq
    return new Promise<any>((ok, bad) => {
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return
        bad(Error('Codex не ответил на ' + method + ' за ' + timeout / 1000 + ' с'))
      }, timeout)
      pending.set(id, {
        ok: (v) => {
          clearTimeout(timer)
          ok(v)
        },
        bad: (e) => {
          clearTimeout(timer)
          bad(e)
        },
      })
      send({ method, id, params })
    })
  }
  function fail(e: Error) {
    if (settled) return
    settled = true
    for (const p of pending.values()) p.bad(e)
    pending.clear()
    reject(e)
  }
  const abort = () => {
    if (stopTimer !== undefined) return
    if (turn) send({ method: 'turn/interrupt', params: { threadId: thread, turnId: turn }, id: ++seq })
    stopTimer = setTimeout(() => fail(Error('Прервано')), turn ? 4000 : 0)
  }
  signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => fail(Error('Превышено время этапа (30 минут)')), 1800000)
  child.on('error', () => fail(Error('Не удалось запустить Codex')))
  child.stdin.on('error', () => fail(Error('Нет связи с Codex')))
  child.on('exit', () => fail(Error('Процесс Codex остановлен')))
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    if (settled) return
    try {
      const { id, method, params: p, result, error } = JSON.parse(line)
      if (id != null && method) {
        send({ id, error: { code: -32601, message: 'Interactive requests are disabled' } })
        return
      }
      if (id != null) {
        const cb = pending.get(id)
        pending.delete(id)
        if (error) cb?.bad(Error(redact(String(error.message)).slice(0, 320)))
        else cb?.ok(result)
        return
      }
      if (!thread || p?.threadId !== thread) return
      if (method === 'turn/started') turn = p.turn.id
      if (method === 'thread/tokenUsage/updated') {
        const u = p.tokenUsage?.total
        if (Number.isSafeInteger(u?.totalTokens))
          report({
            type: 'usage',
            title: 'Расход токенов',
            total: u.totalTokens,
            input: u.inputTokens,
            output: u.outputTokens,
            cached: u.cachedInputTokens,
            reasoning: u.reasoningOutputTokens,
          })
      }
      if (method === 'item/completed') {
        const item = p.item
        if (item.type === 'agentMessage' && item.text) {
          answer = redact(item.text).slice(0, 6000)
          report({ type: 'message', title: answer.slice(0, 220) })
        }
        if (item.type === 'commandExecution') {
          report(commandSignal(item.command || '', item.exitCode, item.status === 'failed'))
        }
        if (item.type === 'fileChange' && item.status === 'completed') {
          for (const change of item.changes || [])
            if (typeof change.path === 'string')
              report({ type: 'file', title: 'Изменение файла', file: redact(change.path) })
        }
      }
      if (method === 'turn/completed') {
        if (p.turn.status !== 'completed')
          return fail(Error(redact(String(p.turn.error?.message || 'Ход прерван')).slice(0, 300)))
        if (!answer) return fail(Error('Codex не вернул итоговый ответ'))
        settled = true
        resolve(answer)
      }
    } catch {
      fail(Error('Не удалось обработать событие Codex'))
    }
  })
  try {
    await rpc('initialize', {
      clientInfo: { name: 'melnikov_studio', title: 'Melnikov AI Studio', version: appVersion },
      capabilities: { experimentalApi: true },
    })
    send({ method: 'initialized', params: {} })
    const auth = await rpc('account/read', { refreshToken: false })
    if (!auth.account) throw Error('Войдите в Codex и повторите запуск')
    const models = await rpc('model/list', {})
    const list = Array.isArray(models.data) ? models.data : []
    const fallback = list.find((m: any) => m.isDefault)?.id || list[0]?.id
    const model = preferred ? list.find((m: any) => m.id === preferred)?.id : fallback
    if (!model)
      throw Error(preferred ? 'Модель роли недоступна в Codex' : 'Codex не вернул доступных моделей')
    const result = await rpc('thread/start', {
      cwd,
      model,
      ephemeral: true,
      sandbox: write ? 'workspace-write' : 'read-only',
      approvalPolicy: 'never',
      config: { 'features.multi_agent': false, 'sandbox_workspace_write.network_access': false },
      developerInstructions:
        'Работай только в выбранном проекте. Не делегируй, не делай коммитов и публикаций, не меняй настройки, не обращайся к сети или секретам. Отвечай кратко по-русски. Если задание невыполнимо, начни итоговый ответ словом БЛОКИРОВКА.' +
        (simple && !write
          ? ' Только проверь возможность замены. Соблюдай формат подтверждения из поручения. Запись выполнит студия.'
          : ''),
    })
    thread = result.thread.id
    if (result.sandbox?.type !== (write ? 'workspaceWrite' : 'readOnly'))
      throw Error('Codex не подтвердил требуемые ограничения доступа')
    report({ type: 'start', title: 'Сессия открыта', session: thread, model: result.model })
    if (signal.aborted) throw Error('Прервано')
    const started = await rpc('turn/start', {
      threadId: thread,
      input: [{ type: 'text', text: prompt, text_elements: [] }],
    })
    turn = started.turn.id
    if (signal.aborted) abort()
    return await done
  } finally {
    settled = true
    clearTimeout(timer)
    clearTimeout(stopTimer)
    signal.removeEventListener('abort', abort)
    for (const p of pending.values()) p.bad(Error('Сессия Codex закрыта'))
    pending.clear()
    lines.close()
    child.stdin.end()
    if (child.exitCode === null)
      setTimeout(() => {
        if (child.exitCode === null) child.kill()
      }, 1500).unref()
  }
}
