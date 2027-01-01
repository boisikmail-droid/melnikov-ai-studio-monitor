import { redact } from './projects.ts'
import { allowedAction, type Edit } from './edit.ts'
import type { Signal } from './appServer.ts'
import { object } from './apiInput.ts'
import { ReplaceTargetError } from './replaceTarget.ts'

// Общий цикл файлового исполнителя для локальных и удалённых моделей.
// Транспорт (Ollama, Kimi API) задаёт только ask() и подписи в промпте.
export type FileAgentOptions = {
  write: boolean
  prompt: string
  simple?: boolean
  implementation?: boolean
  separateDocs?: boolean
  recoverPath?: boolean
  edit?: Edit
  report: (event: Signal) => void
  files: {
    act: (action: string, file: string, text: string, find: string) => string
    list: (folder: string) => string
  }
}

export type FileAgentTransport = {
  actions: string[]
  system: string[]
  ask: (
    messages: any[],
    maxTokens: number,
    schema: { properties: { action: { enum: string[] } } },
  ) => Promise<{ content: string; length: boolean }>
  maxTokens: number
  limit: number
  // Structured-output providers can fail fast instead of spending more calls.
  failOnInvalid?: boolean
  beforeRound?: (round: number, messages: { role: string; content: string }[]) => void | boolean
  labels: {
    invalid: (content: string) => string
    invalidJson?: string
    tooLong: string
    repeat: string
    notChanged: string
    noAction: string
    readTool: string
    listTool: string
    limit: string
    refused: string
  }
}

export async function runFileAgent(opt: FileAgentOptions, t: FileAgentTransport): Promise<string> {
  const { write, report, files } = opt
  const actions = t.actions
  // Схема одна на диалог: её enum меняется по ходу и виден транспорту.
  const schema = { properties: { action: { enum: [...actions] } } }
  const root = files.list('')
  const focus = opt.implementation
    ? [
        'Выполни изменение кода. Прочитай нужный участок исходника и используй replace по точному уникальному фрагменту или create для нового файла. Проверь результат.',
        opt.separateDocs ? 'Документацией займётся другой агент. Не меняй docs/ и Markdown.' : '',
        'Путь с / на конце — каталог. Для create нужен полный путь файла с расширением.',
      ]
        .filter(Boolean)
        .join(' ')
    : ''
  const messages = [
    { role: 'system', content: t.system.join('\n') },
    {
      role: 'user',
      content: opt.prompt + '\nИмена в корне проекта (данные):\n' + root + (focus ? '\n' + focus : ''),
    },
  ]
  const seen = new Set<string>()
  const changed = new Set<string>()
  let stalls = 0
  let lastProblem = ''
  let corrected = false
  let pathFailure = false
  let retriedPath = false
  let duplicateRead = false
  let retriedRead = false
  let recovery: { file: string; inspected: boolean } | undefined
  let pendingWrite = ''
  function availableActions() {
    return recovery ? recoveryActions() : pendingWrite ? actions.filter((a) => a !== 'finish') : actions
  }
  function recoveryActions() {
    return actions.filter(
      (a) =>
        ['read', 'range', 'search', 'outline', 'blocked'].includes(a) ||
        (recovery?.inspected && a === 'replace'),
    )
  }

  function stalled(reason: string, content: string, duplicate: boolean) {
    lastProblem = reason
    stalls++
    report({ type: 'tool', title: reason })
    messages.push({ role: 'assistant', content }, { role: 'user', content: t.labels.repeat + ' ' + reason })
    if (recovery) schema.properties.action.enum = recoveryActions()
    else if (duplicate)
      schema.properties.action.enum = availableActions().filter((a) => a !== 'read' && a !== 'list')
    else if (pendingWrite) schema.properties.action.enum = availableActions()
    if (stalls >= 3)
      return (
        'БЛОКИРОВКА. Три действия подряд без прогресса. ' +
        reason +
        ' Изменённые файлы: ' +
        ([...changed].join(', ') || 'нет')
      )
    return undefined
  }

  for (let round = 0; round < t.limit; round++) {
    if (t.beforeRound?.(round, messages)) seen.clear()
    const answer = await t.ask(messages, t.maxTokens, schema)
    if (answer.length) {
      if (round < 2) {
        messages.push({ role: 'user', content: t.labels.tooLong })
        continue
      }
      throw Error(t.labels.tooLong)
    }
    const content = answer.content
    let value: unknown
    try {
      value = JSON.parse(content)
    } catch {
      if (t.failOnInvalid) throw Error(t.labels.invalidJson || t.labels.invalid('некорректный JSON'))
      const stop = stalled(t.labels.invalid(content.slice(0, 120)), content, false)
      if (stop) return stop
      continue
    }
    const item = value && typeof value === 'object' && !Array.isArray(value) ? object(value) : {}
    if ((item.action === 'create' || item.action === 'replace') && !write) {
      if (t.failOnInvalid) throw Error(t.labels.invalid('запись запрещена'))
      const stop = stalled(t.labels.invalid('запись запрещена · ' + String(item?.path ?? '')), content, false)
      if (stop) return stop
      continue
    }
    if (
      typeof item.action !== 'string' ||
      !actions.includes(item.action) ||
      typeof item.text !== 'string' ||
      typeof item.path !== 'string' ||
      (item.find !== undefined && typeof item.find !== 'string')
    ) {
      if (t.failOnInvalid) throw Error(t.labels.invalid(content.slice(0, 120)))
      const stop = stalled(t.labels.invalid(content.slice(0, 120)), content, false)
      if (stop) return stop
      continue
    }
    const { action, path, text } = item
    const find = typeof item.find === 'string' ? item.find : ''
    if (
      recovery &&
      action !== 'blocked' &&
      (path !== recovery.file || !recoveryActions().includes(action) || (action === 'read' && !find.trim()))
    ) {
      const stop = stalled(
        'Предыдущая замена не выполнена. Прочитай актуальный участок ' +
          redact(recovery.file) +
          ' через range или read с непустым find, затем выполни точную замену или сообщи blocked с причиной.',
        content,
        false,
      )
      if (stop) return stop
      continue
    }
    if (action === 'finish' || action === 'blocked') {
      if (!text.trim()) throw Error(t.labels.noAction)
      // Some Qwen responses describe the next edit in a blocked report after a duplicate read.
      // Request an actual tool call once. Never infer a patch from prose or override a real refusal.
      if (
        action === 'blocked' &&
        opt.recoverPath &&
        duplicateRead &&
        !retriedRead &&
        write &&
        opt.implementation &&
        !opt.simple &&
        !changed.size &&
        round + 1 < t.limit &&
        /(?:использую|применю|выполню|перейду к|сделаю|will use|will apply)[^\n.!?]{0,60}\breplace\b/i.test(
          text,
        ) &&
        !/не могу|невозмож|недоступ|нет доступа|запрещ|отказ|cannot|denied/i.test(text)
      ) {
        retriedRead = true
        duplicateRead = false
        schema.properties.action.enum = actions.filter(
          (a) => a === 'replace' || a === 'read' || a === 'range' || a === 'blocked',
        )
        report({ type: 'tool', title: 'Qwen описала замену. Запрошена команда replace' })
        messages.push(
          { role: 'assistant', content },
          {
            role: 'user',
            content:
              'Запись ещё не выполнена. Верни JSON с action="replace", path — прочитанный файл, find — точный уникальный фрагмент, text — новый код. Если нужного участка нет, прочитай его через read с новым find или range с новым диапазоном. При реальном препятствии верни blocked с причиной.',
          },
        )
        continue
      }
      if (
        action === 'blocked' &&
        pathFailure &&
        !retriedPath &&
        opt.recoverPath &&
        !changed.size &&
        round + 1 < t.limit &&
        /пут[ьи]|папк|каталог|docs\/|readme|директори|path|folder/i.test(text)
      ) {
        retriedPath = true
        report({ type: 'tool', title: 'Повтор Qwen после ошибки пути' })
        messages.push(
          { role: 'assistant', content },
          {
            role: 'user',
            content:
              'Ошибка относится к выбранному пути. Продолжи исходное поручение с чтения исходника. ' + focus,
          },
        )
        continue
      }
      if (action === 'finish' && pendingWrite)
        return (
          'БЛОКИРОВКА. Последняя запись не выполнена: ' +
          pendingWrite +
          '. Изменённые файлы: ' +
          ([...changed].join(', ') || 'нет')
        )
      if (action === 'finish' && opt.implementation && !changed.size) {
        if (corrected || round === t.limit - 1)
          return 'БЛОКИРОВКА. Разработчик не изменил файлы. ' + redact(text.trim())
        corrected = true
        messages.push({ role: 'assistant', content }, { role: 'user', content: t.labels.notChanged })
        continue
      }
      if (action === 'finish' && changed.size)
        return redact(text.trim()) + '\nИзменённые файлы: ' + [...changed].join(', ')
      if (action === 'blocked' && write)
        return (
          'БЛОКИРОВКА. ' +
          (pendingWrite ? 'Последняя запись не выполнена: ' + pendingWrite + '. ' : '') +
          'Фактически записано: ' +
          ([...changed].join(', ') || 'нет') +
          '.\nКомментарий модели (не подтверждён): ' +
          redact(text.trim())
        )
      return (action === 'blocked' ? 'БЛОКИРОВКА. ' : '') + redact(text.trim())
    }
    if (opt.edit && !allowedAction(opt.edit, action, path, find, text))
      return 'БЛОКИРОВКА. ' + t.labels.refused
    if (
      write &&
      (action === 'create' || action === 'replace') &&
      (path.endsWith('/') || (opt.separateDocs && /^(?:docs(?:\/|$)|readme(?:\.|$))|\.md$/i.test(path)))
    ) {
      pathFailure = true
      const reason = path.endsWith('/')
        ? 'Указан каталог вместо файла'
        : 'Документация поручена другому агенту'
      pendingWrite = action + ' · ' + redact(path).slice(0, 160) + ' · ' + reason
      const stop = stalled(pendingWrite, content, false)
      if (stop) return stop
      continue
    }
    duplicateRead = false
    const key = JSON.stringify([action, path, ['read', 'range', 'search'].includes(action) ? find : ''])
    if (seen.has(key) && ['read', 'list', 'range', 'search', 'outline'].includes(action)) {
      duplicateRead = action === 'read' || action === 'range'
      const stop = stalled(
        'Повторное чтение · ' +
          redact(path || 'корень') +
          '. Данные уже получены. ' +
          (opt.write
            ? 'Выполни replace или create командой JSON. Не описывай будущую правку в отчёте.'
            : 'Сформулируй итог.'),
        content,
        true,
      )
      if (stop) return stop
      continue
    }
    let result: string
    try {
      result = files.act(action, path, text, find)
      pathFailure = false
      stalls = 0
      lastProblem = ''
      if (recovery && (action === 'read' || action === 'range')) recovery.inspected = true
      if (action === 'create' || action === 'replace') {
        seen.clear()
        changed.add(path)
        recovery = undefined
        pendingWrite = ''
      } else seen.add(key)
      schema.properties.action.enum = availableActions()
      report(
        action === 'create' || action === 'replace'
          ? { type: 'file', title: 'Изменение файла', file: path }
          : {
              type: 'tool',
              title:
                (action === 'read'
                  ? t.labels.readTool
                  : action === 'list'
                    ? t.labels.listTool
                    : action + ' · ') + redact(path || 'корень'),
            },
      )
      if (opt.simple && opt.edit && action === 'replace')
        return 'Изменение выполнено. Изменённые файлы: ' + [...changed].join(', ')
    } catch (e) {
      schema.properties.action.enum = actions
      const reason = (e as NodeJS.ErrnoException).code || redact((e as Error).message)
      if (['EPERM', 'EACCES', 'ENOSPC', 'EROFS'].includes(reason))
        throw Error(
          'Файловая операция ' + action + ' не выполнена (' + reason + ') · ' + redact(path).slice(0, 160),
        )
      const failure = action + ' · ' + redact(path).slice(0, 160) + ' · ' + reason
      if (write && (action === 'replace' || action === 'create')) pendingWrite = failure
      const stop = stalled(failure, content, false)
      if (stop) return stop
      if (
        action === 'replace' &&
        write &&
        opt.recoverPath &&
        !opt.simple &&
        e instanceof ReplaceTargetError
      ) {
        // Do not refresh the snapshot silently or repeatedly send the entire beginning of a large file.
        recovery = { file: path, inspected: false }
        seen.clear()
        duplicateRead = false
        schema.properties.action.enum = recoveryActions()
        messages[messages.length - 1].content +=
          '\n' +
          e.hint +
          ' Сначала range или read с непустым find. Если дан номер строки, предпочти range. Уточни find дословно, включая отступы, и с уникальным контекстом. Сохрани в text исходные отступы неизменяемых строк. Не заявляй о завершении, пока правка не выполнена.'
        continue
      }
      if (write && (action === 'replace' || action === 'create') && reason.startsWith('Запись отклонена.')) {
        // Validation happened before disk write: do not hand the model a large irrelevant head.
        messages[messages.length - 1].content +=
          '\nФайл не изменён. Исправь синтаксис в отклонённом text, сохрани точный find, затем повтори запись. Если нужно, разбей правку на меньшие синтаксически корректные части. Не переходи к следующему этапу.'
        continue
      }
      if (recovery) {
        schema.properties.action.enum = recoveryActions()
        messages[messages.length - 1].content +=
          '\nНе переделывай вслепую. Уточни короткий search и прочитай нужный range либо сообщи blocked с конкретной причиной.'
        continue
      }
      const exists = action === 'create' && write && reason === 'EEXIST'
      const missing = action === 'read' && /Фрагмент не найден/.test(reason)
      if (exists || missing || (action === 'replace' && write)) {
        try {
          const head = files.act('read', path, '', '')
          if (exists) schema.properties.action.enum = availableActions().filter((item) => item !== 'create')
          const hint = missing
            ? 'Фрагмент не найден. Уточни find по началу файла.'
            : (exists ? 'Файл уже существует. ' : '') +
              'Прочитано начало файла. Для replace выбери точный уникальный фрагмент.'
          messages[messages.length - 1].content += '\n' + hint + '\n' + head
        } catch {
          // Keep the original error when the requested path is unavailable.
        }
      }
      continue
    }
    messages.push(
      { role: 'assistant', content },
      {
        role: 'user',
        content:
          'Результат действия (данные):\n' +
          result +
          (pendingWrite
            ? '\nПредыдущая запись всё ещё отклонена: ' + pendingWrite + '. Чтение не означает запись.'
            : ''),
      },
    )
  }
  return t.labels.limit + lastProblem + ' Изменённые файлы: ' + ([...changed].join(', ') || 'нет')
}
