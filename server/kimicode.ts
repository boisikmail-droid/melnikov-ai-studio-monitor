import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, writeFileSync } from 'node:fs'
import { join, delimiter, isAbsolute } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { redact } from './projects.ts'
import { commandSignal, type Signal, type Options } from './appServer.ts'

// Поиск установленного Kimi Code CLI. Предпочитаем прямой запуск main.mjs
// через node — это обходит проблему spawn .cmd-шимов на Windows без shell.
export function resolve(): { cmd: string; args: string[] } {
  const win = process.platform === 'win32'
  const custom = process.env.STUDIO_KIMI_CODE
  const dirs = (process.env.PATH || '').split(delimiter).filter((d) => isAbsolute(d) && !d.startsWith('\\\\'))
  // Первый проход: прямой запуск main.mjs через node. Предпочтительнее .cmd-шимов:
  // spawn без shell не ломает кавычки длинного поручения на Windows.
  // Внимание: exe-кандидаты не сканируем — на Windows находит посторонние Kimi.exe.
  const prefixes = [
    ...(win ? [join(process.env.USERPROFILE || '', 'AppData', 'Roaming', 'npm')] : []),
    ...(process.env.npm_config_prefix ? [process.env.npm_config_prefix] : []),
    ...dirs,
  ]
  const mjs = prefixes.map((d) => join(d, 'node_modules', '@moonshot-ai', 'kimi-code', 'dist', 'main.mjs'))
  const shims = win
    ? dirs.flatMap((d) => [join(d, 'kimi.cmd'), join(d, 'kimi.bat')])
    : dirs.map((d) => join(d, 'kimi'))
  const candidates = [...(custom && isAbsolute(custom) ? [custom] : []), ...mjs, ...shims]
  for (const file of candidates) {
    if (!existsSync(file)) continue
    if (file.endsWith('.mjs')) return { cmd: process.execPath, args: [file] }
    if (win) return { cmd: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', file] }
    return { cmd: file, args: [] }
  }
  throw Error('Kimi Code CLI не найден. Установите: npm install -g @moonshot-ai/kimi-code')
}

// Профиль агента с инструментами только для чтения: безопасность шагов
// проверки, анализа и планирования. Инструменты ограничиваются и на уровне
// списка, и повторно перед исполнением самим CLI.
let readonlyProfile = ''
export function readOnlyAgentFile() {
  if (!readonlyProfile) {
    readonlyProfile = join(
      tmpdir(),
      'kimi-code-readonly-' + process.pid + '-' + randomUUID().slice(0, 8) + '.md',
    )
    writeFileSync(
      readonlyProfile,
      [
        '---',
        'name: studio-readonly',
        'description: "Studio read-only stage: read and analyse, never modify"',
        'tools:',
        '  - Read',
        '  - Grep',
        '  - Glob',
        '  - LS',
        'disallowedTools:',
        '  - Write',
        '  - Edit',
        '  - MultiEdit',
        '  - NotebookEdit',
        '  - Bash',
        '  - Agent',
        '  - AgentSwarm',
        '---',
        '',
        'You are a read-only stage of the Melnikov AI Studio pipeline. Analyse, read and verify,',
        'but never modify files and never run commands. Reply briefly in Russian.',
        'If the task cannot be done read-only, start the final reply with the word БЛОКИРОВКА.',
      ].join('\n'),
      'utf8',
    )
  }
  return readonlyProfile
}

export type LineState = {
  answer: string
  changed: Set<string>
  session: string
  started: boolean
  pendingChecks?: Map<string, string>
}

// Разбор одной строки stream-json. Вынесено отдельно для тестов.
export function handleLine(line: string, state: LineState, report: (s: Signal) => void, model: string): void {
  let item: any
  try {
    item = JSON.parse(line)
  } catch {
    return
  }
  if (!state.started) {
    state.started = true
    report({ type: 'start', title: 'Kimi Code · CLI', session: state.session, model })
  }
  if (item?.type === 'session.resume_hint' && typeof item.session_id === 'string')
    state.session = item.session_id
  if (item?.role === 'tool') {
    const label = state.pendingChecks?.get(item.tool_call_id)
    if (label) {
      state.pendingChecks?.delete(item.tool_call_id)
      const code = item.exit_code ?? item.exitCode
      if (Number.isSafeInteger(code) || item.is_error === true)
        report({ ...commandSignal(label, code, item.is_error === true), session: state.session })
    }
  }
  const calls = item?.role === 'assistant' ? item.tool_calls : undefined
  if (Array.isArray(calls))
    for (const call of calls) {
      const name = String(call?.function?.name || '')
      let args: any = {}
      try {
        args = JSON.parse(call?.function?.arguments || '{}')
      } catch {
        /* аргументы не обязательны для журнала */
      }
      const file = typeof args.path === 'string' ? args.path : ''
      if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) {
        if (file) state.changed.add(file)
        report({ type: 'file', title: 'Изменение файла', file })
      } else if (/^(Bash|Shell|Cmd)$/.test(name)) {
        const command = String(args.command || '')
        const event = commandSignal(command)
        if (event.check && typeof call.id === 'string' && call.id) {
          state.pendingChecks ??= new Map()
          state.pendingChecks.set(call.id, event.check)
        }
        report({ ...event, session: state.session })
      } else report({ type: 'tool', title: name, session: state.session })
    }
  if (item?.role === 'assistant' && typeof item.content === 'string' && item.content.trim()) {
    state.answer = redact(item.content).slice(0, 6000)
    report({ type: 'message', title: state.answer.slice(0, 220) })
  }
}

function instructions(write: boolean) {
  return write
    ? [
        'Работай только в текущей папке проекта. Не делай коммиты и публикации, не меняй',
        'системные настройки, не обращайся к сети для посторонних задач.',
        'Отвечай кратко по-русски. Если задание невыполнимо, начни итоговый ответ словом БЛОКИРОВКА.',
      ].join(' ')
    : [
        'Режим только чтения: не изменяй файлы и не выполняй команды, только читай и анализируй.',
        'Отвечай кратко по-русски. Если без изменений обойтись нельзя, начни итоговый ответ словом БЛОКИРОВКА.',
      ].join(' ')
}

function cliFailure(output: string, fallback: string) {
  if (output.includes('Git Bash was not found')) {
    return 'Kimi Code CLI нужен Git Bash для запуска в Windows. Установите Git for Windows или задайте KIMI_SHELL_PATH с путём к bash.exe.'
  }
  return redact(output).trim().slice(0, 300) || fallback
}

export async function checkKimiCode(signal: AbortSignal) {
  if (signal.aborted) throw Error('Прервано')
  const run = resolve()
  const result = await new Promise<string>((ok, bad) => {
    const child = spawn(
      run.cmd,
      [...run.args, '-p', 'Reply with the single word OK', '--output-format', 'text'],
      {
        env: { ...process.env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let out = '',
      err = ''
    let cleaned = false
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    const timer = setTimeout(() => {
      cleanup()
      child.kill()
      bad(Error('Kimi Code CLI не ответила за 60 секунд'))
    }, 60000)
    const abort = () => {
      cleanup()
      child.kill()
      bad(Error('Прервано'))
    }
    signal.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', () => {
      cleanup()
      bad(Error('Не удалось запустить Kimi Code CLI'))
    })
    child.on('close', (code) => {
      cleanup()
      if (code !== 0) bad(Error(cliFailure(err || out, 'Kimi Code CLI завершился с ошибкой')))
      else ok(out)
    })
  })
  if (!result.trim()) throw Error('Kimi Code CLI не вернул текст. Проверьте ключ в ~/.kimi-code/config.toml.')
  return { name: 'kimi-for-coding' }
}

export async function executeKimiCode(opt: Options): Promise<string> {
  if (opt.signal.aborted) throw Error('Прервано')
  const run = resolve()
  const model = opt.model || 'kimi-for-coding'
  const args = [
    ...run.args,
    '-p',
    instructions(opt.write) +
      (opt.simple && !opt.write
        ? '\nТолько проверь возможность замены. Соблюдай формат подтверждения из поручения. Запись выполнит студия.'
        : '') +
      '\n\nЗадание студии:\n' +
      opt.prompt,
    '--output-format',
    'stream-json',
    '-m',
    model,
  ]
  if (!opt.write) args.push('--agent-file', readOnlyAgentFile())
  const child = spawn(run.cmd, args, {
    cwd: opt.cwd,
    env: { ...process.env },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const state: LineState = {
    answer: '',
    changed: new Set(),
    session: 'kimi-code-' + randomUUID().slice(0, 8),
    started: false,
  }
  let stderr = '',
    settled = false
  let resolveDone!: (s: string) => void, rejectDone!: (e: Error) => void
  const done = new Promise<string>((ok, bad) => {
    resolveDone = ok
    rejectDone = bad
  })
  void done.catch(() => {})
  function fail(e: Error) {
    if (settled) return
    settled = true
    rejectDone(e)
  }
  const abort = () => {
    child.kill()
    fail(Error('Прервано'))
  }
  opt.signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => {
    child.kill()
    fail(Error('Превышено время этапа (30 минут)'))
  }, 1800000)
  child.on('error', () => fail(Error('Не удалось запустить Kimi Code CLI')))
  child.stderr.on('data', (d) => (stderr += d))
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    if (settled) return
    try {
      handleLine(line, state, opt.report, model)
    } catch {
      fail(Error('Не удалось обработать событие Kimi Code CLI'))
    }
  })
  child.on('close', (code) => {
    if (settled) return
    if (code !== 0) return fail(Error(cliFailure(stderr, 'Процесс Kimi Code CLI остановлен')))
    if (!state.answer) return fail(Error('Kimi Code CLI не вернул итоговый ответ'))
    settled = true
    resolveDone(state.answer)
  })
  try {
    return await done
  } finally {
    settled = true
    clearTimeout(timer)
    opt.signal.removeEventListener('abort', abort)
    lines.close()
    if (child.exitCode === null)
      setTimeout(() => {
        if (child.exitCode === null) child.kill()
      }, 1500).unref()
  }
}
