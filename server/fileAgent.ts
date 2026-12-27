import { redact } from './projects.ts'
import { allowedAction, type Edit } from './edit.ts'
import type { Signal } from './appServer.ts'
import { object } from './apiInput.ts'

// Общий цикл файлового исполнителя для локальных и удалённых моделей.
// Транспорт (Ollama, Kimi API) задаёт только ask() и подписи в промпте.
export type FileAgentOptions = {
  write: boolean
  prompt: string
  simple?: boolean
  implementation?: boolean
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
  beforeRound?: (round: number, messages: any[]) => void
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
  const messages = [
    { role: 'system', content: t.system.join('\n') },
    { role: 'user', content: opt.prompt + '\nИмена в корне проекта (данные):\n' + files.list('') },
  ]
  const seen = new Set<string>()
  const changed = new Set<string>()
  let stalls = 0
  let lastProblem = ''
  let corrected = false

  function stalled(reason: string, content: string, duplicate: boolean) {
    lastProblem = reason
    stalls++
    report({ type: 'tool', title: reason })
    messages.push({ role: 'assistant', content }, { role: 'user', content: t.labels.repeat + ' ' + reason })
    if (duplicate) schema.properties.action.enum = actions.filter((a) => a !== 'read' && a !== 'list')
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
    t.beforeRound?.(round, messages)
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
    if (action === 'finish' || action === 'blocked') {
      if (!text.trim()) throw Error(t.labels.noAction)
      if (action === 'finish' && opt.implementation && !changed.size) {
        if (corrected || round === t.limit - 1)
          return 'БЛОКИРОВКА. Разработчик не изменил файлы. ' + redact(text.trim())
        corrected = true
        messages.push({ role: 'assistant', content }, { role: 'user', content: t.labels.notChanged })
        continue
      }
      if (action === 'finish' && changed.size)
        return redact(text.trim()) + '\nИзменённые файлы: ' + [...changed].join(', ')
      return (action === 'blocked' ? 'БЛОКИРОВКА. ' : '') + redact(text.trim())
    }
    if (opt.edit && !allowedAction(opt.edit, action, path, find, text))
      return 'БЛОКИРОВКА. ' + t.labels.refused
    const key = JSON.stringify([action, path, action === 'read' ? find : ''])
    if (seen.has(key) && ['read', 'list'].includes(action)) {
      const stop = stalled(
        'Повторное чтение · ' +
          redact(path || 'корень') +
          '. Данные уже получены. ' +
          (opt.write ? 'Перейди к точечной правке через replace или create.' : 'Сформулируй итог.'),
        content,
        true,
      )
      if (stop) return stop
      continue
    }
    let result: string
    try {
      result = files.act(action, path, text, find)
      stalls = 0
      lastProblem = ''
      schema.properties.action.enum = actions
      if (action === 'create' || action === 'replace') {
        seen.clear()
        changed.add(path)
      } else seen.add(key)
      report(
        action === 'create' || action === 'replace'
          ? { type: 'file', title: 'Изменение файла', file: path }
          : {
              type: 'tool',
              title: (action === 'read' ? t.labels.readTool : t.labels.listTool) + redact(path || 'корень'),
            },
      )
      if (opt.simple && opt.edit && action === 'replace')
        return 'Изменение выполнено. Изменённые файлы: ' + [...changed].join(', ')
    } catch (e) {
      schema.properties.action.enum = actions
      const reason = (e as NodeJS.ErrnoException).code || redact((e as Error).message)
      if (action === 'read' && /Фрагмент не найден/.test(reason)) {
        try {
          const head = files.act('read', path, '', '')
          result =
            'Фрагмент не найден. Ниже начало файла — выбери из него точную уникальную строку и повтори read с find.\n' +
            head
          messages.push(
            { role: 'assistant', content },
            { role: 'user', content: 'Результат действия (данные):\n' + result },
          )
          continue
        } catch {
          // Keep the original error when the requested path is unavailable.
        }
      }
      if (action === 'replace' && write) {
        try {
          const current = files.act('read', path, '', '')
          result =
            'Сначала прочитан актуальный файл. Выбери уникальную строку из данных ниже и повтори replace.\n' +
            current
          messages.push(
            { role: 'assistant', content },
            { role: 'user', content: 'Результат действия (данные):\n' + result },
          )
          continue
        } catch {
          // Keep the original error when the requested path is unavailable.
        }
      }
      if (action === 'create' && write && reason === 'EEXIST') {
        try {
          const current = files.act('read', path, '', '')
          schema.properties.action.enum = actions.filter((item) => item !== 'create')
          result =
            'Файл уже существует. Нельзя использовать create. Актуальное содержимое прочитано. Выбери уникальную строку и используй replace.\n' +
            current
          messages.push(
            { role: 'assistant', content },
            { role: 'user', content: 'Результат действия (данные):\n' + result },
          )
          continue
        } catch {
          // Keep the original error when the requested path is unavailable.
        }
      }
      const stop = stalled(action + ' · ' + redact(path).slice(0, 160) + ' · ' + reason, content, false)
      if (stop) return stop
      continue
    }
    messages.push(
      { role: 'assistant', content },
      { role: 'user', content: 'Результат действия (данные):\n' + result },
    )
  }
  return t.labels.limit + lastProblem + ' Изменённые файлы: ' + ([...changed].join(', ') || 'нет')
}
