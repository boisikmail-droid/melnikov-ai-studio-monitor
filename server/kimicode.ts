import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, writeFileSync } from 'node:fs'
import { join, delimiter, isAbsolute } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { redact } from './projects.ts'
import { commandSignal, type Signal, type Options } from './appServer.ts'
import { kimiCliLimits, type Job } from '../shared.ts'
import {
  backgroundEnvironment,
  KimiBackgroundTracker,
  printCeiling,
  terminalGraceMs,
} from './kimiCodeBackground.ts'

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

type Progress = {
  write: boolean
  calls: number
  pending: Map<string, { name: string; key: string }>
  unresolved: Set<string>
  repeats: Map<string, number>
}

function callLimit(write: boolean) {
  return write ? kimiCliLimits.writeCalls : kimiCliLimits.readOnlyCalls
}

// Canonicalise JSON keys so rearranged arguments are the same request; never persist tool arguments/results.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((key) => [key, canonical(obj[key])]),
    )
  }
  return value
}
function fingerprint(value: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)) ?? 'undefined')
    .digest('hex')
}

export type LineState = {
  answer: string
  changed: Set<string>
  session: string
  started: boolean
  pendingChecks?: Map<string, string>
  progress?: Progress
  background?: KimiBackgroundTracker
  resumeHint?: boolean
}

// Разбор одной строки stream-json. Вынесено отдельно для тестов.
export function handleLine(
  line: string,
  state: LineState,
  report: (s: Signal) => void,
  model: string,
): string | undefined {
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
  if (item?.type === 'session.resume_hint' && item.role === 'meta' && typeof item.session_id === 'string') {
    state.session = item.session_id
    state.resumeHint = true
  }
  if (item?.role === 'tool') {
    // A previous message mentioning the next tool is not a final answer.
    state.answer = ''
    const progress = state.progress
    progress?.unresolved.delete(item.tool_call_id)
    if (state.background?.result(item.tool_call_id, item.content, item.is_error === true))
      report({
        type: 'tool',
        title: 'Kimi Code CLI: команда переведена в фон; проверка ещё не завершена.',
        session: state.session,
      })
    const pending = progress?.pending.get(item.tool_call_id)
    if (progress && pending) {
      progress.pending.delete(item.tool_call_id)
      const key = fingerprint([
        pending.key,
        item.content,
        item.is_error === true,
        item.exit_code ?? item.exitCode,
      ])
      const repeats = (progress.repeats.get(key) || 0) + 1
      progress.repeats.set(key, repeats)
      if (repeats >= kimiCliLimits.repeatedReads)
        return (
          'Kimi Code CLI повторил один и тот же ' +
          pending.name +
          ' с неизменным результатом ' +
          repeats +
          ' раза. Проверка остановлена без результата.'
        )
    }
    const label = state.pendingChecks?.get(item.tool_call_id)
    if (label) {
      state.pendingChecks?.delete(item.tool_call_id)
      const code = item.exit_code ?? item.exitCode
      if (Number.isSafeInteger(code) || item.is_error === true)
        report({ ...commandSignal(label, code, item.is_error === true), session: state.session })
    }
  }
  const calls = item?.role === 'assistant' ? item.tool_calls : undefined
  if (Array.isArray(calls) && calls.length) state.answer = ''
  if (Array.isArray(calls))
    for (const call of calls) {
      const name = String(call?.function?.name || '')
      let parsed: unknown
      try {
        parsed = JSON.parse(call?.function?.arguments || '{}')
      } catch {
        parsed = call?.function?.arguments
      }
      const args =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {}
      const progress = state.progress
      if (typeof call.id === 'string' && call.id) state.background?.call(call.id, name, args)
      let suffix = ''
      if (progress) {
        progress.calls++
        if (typeof call.id === 'string' && call.id) progress.unresolved.add(call.id)
        suffix = ' · действие ' + progress.calls + '/' + callLimit(progress.write)
        if (!progress.write && /^(Read|Grep|Glob|LS)$/.test(name) && typeof call.id === 'string')
          progress.pending.set(call.id, { name, key: fingerprint([name, parsed]) })
      }
      const file = typeof args.path === 'string' ? args.path : ''
      if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) {
        if (file) state.changed.add(file)
        report({ type: 'file', title: 'Изменение файла' + suffix, file })
      } else if (/^(Bash|Shell|Cmd)$/.test(name)) {
        const command = String(args.command || '')
        const event = commandSignal(command)
        if (event.check && typeof call.id === 'string' && call.id) {
          state.pendingChecks ??= new Map()
          state.pendingChecks.set(call.id, event.check)
        }
        report({ ...event, title: event.title + suffix, session: state.session })
      } else report({ type: 'tool', title: name + suffix, session: state.session })
      if (progress && progress.calls >= callLimit(progress.write))
        return (
          'Kimi Code CLI достиг предела ' +
          callLimit(progress.write) +
          ' действий на этап. Разделите поручение на меньшие шаги.'
        )
    }
  if (item?.role === 'assistant' && typeof item.content === 'string' && item.content.trim()) {
    const message = redact(item.content).slice(0, 6000)
    if (!Array.isArray(calls) || !calls.length) state.answer = message
    report({ type: 'message', title: message.slice(0, 220) })
  }
}

function instructions(write: boolean) {
  return write
    ? [
        'Работай только в текущей папке проекта. Не делай коммиты и публикации, не меняй',
        'системные настройки, не обращайся к сети для посторонних задач.',
        'Проверяй только необходимые критерии. Для короткого smoke-теста используй Bash.timeout 10–15 секунд, конечный тест с assertions и fake timers или try/finally с остановкой всех таймеров, серверов и открытых ресурсов. Не запускай короткие тесты в фоне и не повторяй успешно пройденные проверки без изменения кода или нового критерия. Для действительно долгой сборки или проверки задавай достаточный foreground timeout. Если команда ушла в фон, не повторяй опросы: требуется подтверждённое завершение, иначе явно сообщи, что проверка не завершена.',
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

export async function executeKimiCode(opt: Options & { mode?: Job['mode'] }): Promise<string> {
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
    env: { ...process.env, ...backgroundEnvironment(opt.mode) },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let closed = false
  const exited = new Promise<void>((ok) =>
    child.once('close', () => {
      closed = true
      ok()
    }),
  )
  const state: LineState = {
    answer: '',
    changed: new Set(),
    session: 'kimi-code-' + randomUUID().slice(0, 8),
    started: false,
    progress: { write: opt.write, calls: 0, pending: new Map(), unresolved: new Set(), repeats: new Map() },
    background: new KimiBackgroundTracker(),
  }
  let stderr = '',
    settled = false,
    ceilingReached = false
  let terminalTimer: ReturnType<typeof setTimeout> | undefined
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
    if (settled) return
    fail(Error('Прервано'))
    child.kill()
  }
  opt.signal.addEventListener('abort', abort, { once: true })
  function stopWithBlock(reason: string) {
    if (settled) return
    settled = true
    if (!closed) child.kill()
    const result =
      'БЛОКИРОВКА. ' +
      reason +
      ' Действий зарегистрировано: ' +
      state.progress!.calls +
      '. ' +
      (opt.write
        ? 'Часть правок могла быть сохранена. Проверьте файлы перед повтором.'
        : 'Этап только чтения; предыдущие записи сохраняются.')
    resolveDone(result)
    try {
      opt.report({ type: 'tool', title: reason })
    } catch {
      /* The stage is already blocked even if logging fails. */
    }
  }
  const minutes = opt.write ? kimiCliLimits.writeMinutes : kimiCliLimits.readOnlyMinutes
  const timer = setTimeout(() => {
    stopWithBlock('Kimi Code CLI достиг предела времени этапа (' + minutes + ' мин).')
  }, minutes * 60_000)
  child.on('error', () => fail(Error('Не удалось запустить Kimi Code CLI')))
  // A candidate assistant message does not prove a terminal turn.
  const ceilingReason =
    'Kimi Code CLI: достигнут предел ожидания фоновых команд после ответа; завершение не подтверждено.'
  function terminalWait() {
    if (settled || terminalTimer !== undefined) return
    if (!ceilingReached && !(state.resumeHint && state.background!.unverified)) return
    terminalTimer = setTimeout(
      () => stopWithBlock(ceilingReached ? ceilingReason : state.background!.reason()),
      terminalGraceMs,
    )
  }
  child.stderr.on('data', (d) => {
    stderr += d
    if (printCeiling(stderr)) ceilingReached = true
    stderr = stderr.slice(-16_384)
    terminalWait()
  })
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    if (settled) return
    try {
      const reason = handleLine(line, state, opt.report, model)
      if (reason) stopWithBlock(reason)
      else terminalWait()
    } catch {
      fail(Error('Не удалось обработать событие Kimi Code CLI'))
    }
  })
  child.on('close', (code) => {
    if (settled) return
    if (ceilingReached) return stopWithBlock(ceilingReason)
    if (state.background!.unverified) return stopWithBlock(state.background!.reason())
    if (code !== 0) return fail(Error(cliFailure(stderr, 'Процесс Kimi Code CLI остановлен')))
    if (state.progress?.unresolved.size) return fail(Error('Kimi Code CLI не вернул результат инструмента'))
    if (!state.answer) return fail(Error('Kimi Code CLI не вернул итоговый ответ'))
    settled = true
    resolveDone(state.answer)
  })
  try {
    return await done
  } finally {
    settled = true
    clearTimeout(timer)
    clearTimeout(terminalTimer)
    opt.signal.removeEventListener('abort', abort)
    lines.close()
    // Do not return an aborted/blocked stage while its own CLI still holds project handles.
    if (!closed) {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      let grace: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        exited,
        new Promise<void>((ok) => {
          grace = setTimeout(ok, 1500)
        }),
      ])
      clearTimeout(grace)
      if (!closed) {
        child.kill('SIGKILL')
        await Promise.race([
          exited,
          new Promise<void>((ok) => {
            grace = setTimeout(ok, 1500)
          }),
        ])
        clearTimeout(grace)
      }
    }
  }
}
