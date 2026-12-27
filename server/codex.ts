import { createHash } from 'node:crypto'
import { watch, realpath as resolvePath, type FSWatcher } from 'node:fs'
import { promisify } from 'node:util'
import { open, readdir } from 'node:fs/promises'
import { join, normalize, relative, isAbsolute, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Event } from '../shared.ts'

type Project = { id: string; path: string }
type Usage = NonNullable<Event['usage']>
type Cursor = {
  offset: number
  line: number
  inode: string
  skip: number
  session: string
  parent?: string
  role?: string
  name?: string
  model?: string
  effort?: string
  window?: number
  task?: string
  records?: boolean
  total?: Usage
  limits?: string
  discarding?: boolean
}
// The native Windows realpath may require permissions beyond read access.
const realpath = promisify(resolvePath)
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export function normalizeCodexLimits(payload: any) {
  const raw =
    payload?.rate_limits ?? payload?.rateLimits ?? payload?.info?.rate_limits ?? payload?.info?.rateLimits
  if (!raw) return undefined
  const normalizeWindow = (w: any) => {
    if (!w) return undefined
    const used = w.used_percent ?? w.usedPercent
    if (typeof used !== 'number') return undefined
    return {
      used_percent: used,
      window_minutes: count(w.window_minutes ?? w.windowMinutes),
      resets_at: count(w.resets_at ?? w.resetsAt),
    }
  }
  const limits = {
    plan_type: id(raw.plan_type ?? raw.planType),
    primary: normalizeWindow(raw.primary),
    secondary: normalizeWindow(raw.secondary),
    credits:
      raw.credits && /^\d+(\.\d+)?$/.test(String(raw.credits.balance))
        ? { balance: String(raw.credits.balance) }
        : undefined,
  }
  return limits.primary || limits.secondary || limits.credits ? limits : undefined
}
const pathKey = (s: string) => {
  const p = normalize(s.replace(/^\\\\\?\\/, '')).replace(/[\\/]$/, '')
  return process.platform === 'win32' ? p.toLowerCase() : p
}
const count = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined)
const id = (v: unknown) => (typeof v === 'string' && /^[\w.-]{1,160}$/.test(v) ? v : undefined)
function usage(u: any): Usage {
  return {
    input: count(u?.input_tokens),
    output: count(u?.output_tokens),
    cached: count(u?.cached_input_tokens),
    reasoning: count(u?.reasoning_output_tokens),
    write: count(u?.cache_write_input_tokens),
    total: count(u?.total_tokens),
  }
}
function content(a: any): string {
  return Array.isArray(a)
    ? a
        .filter((c) => typeof c?.text === 'string')
        .map((c) => c.text)
        .join('\n')
    : ''
}
// Older builds only report cumulative thread counters. Cached and reasoning
// values are subsets, never additional billable tokens.
function delta(current: Usage, previous?: Usage): Usage | undefined {
  if (current.total === undefined || current.total <= (previous?.total ?? 0)) return
  const u: Usage = {}
  for (const k of Object.keys(current) as (keyof Usage)[]) {
    const now = current[k],
      then = previous ? previous[k] : 0
    if (now !== undefined && then !== undefined && now >= then) u[k] = now - then
  }
  return u
}

export function createCollector(
  db: DatabaseSync,
  emit: (project: string, event: Event) => void,
  redact: (text: string) => string,
  home: string,
  canRead: (project: string) => boolean = () => true,
  accountOnly = false,
) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS codex_cursor (file TEXT PRIMARY KEY, project TEXT NOT NULL, state TEXT NOT NULL)',
  )
  const find = db.prepare('SELECT state, project FROM codex_cursor WHERE file=?')
  const save = db.prepare('INSERT OR REPLACE INTO codex_cursor VALUES (?,?,?)')
  const root = join(home, 'sessions')
  let watcher: FSWatcher | undefined
  let refresh = 0,
    signature = '',
    stopped = false
  const pending = new Set<string>()
  const unrelated = new Set<string>()
  const safe = (v: any) => (typeof v === 'string' ? redact(v) : undefined)

  function parse(c: Cursor, project: Project, record: any, offset: number) {
    const a = record.payload
    const ms = Date.parse(record.timestamp)
    if (!a || !Number.isFinite(ms)) return
    if (
      accountOnly &&
      record.type !== 'token_usage_record' &&
      !(record.type === 'event_msg' && a.type === 'token_count')
    )
      return
    const send = (type: string, title: string, extra: Partial<Event> = {}) => {
      const { session, parent, role, name, model, effort, task } = c
      emit(project.id, {
        key: 'codex:' + session + ':' + offset + ':' + type,
        time: new Date(ms).toISOString(),
        session,
        parent,
        role,
        name,
        model,
        effort,
        task,
        type,
        title,
        source: 'Codex JSONL',
        ...extra,
      })
    }
    if (record.type === 'session_meta') {
      if (c.line === 0) send('session', c.parent ? 'Сессия субагента' : 'Сессия руководителя')
    } else if (record.type === 'turn_context') {
      c.model = safe(id(a.model))
      c.effort = id(a.effort)
    } else if (record.type === 'token_usage_record' && a.thread_id === c.session && id(a.response_id)) {
      c.records = true
      const u = usage(a.usage)
      if (u.total !== undefined || u.input !== undefined || u.output !== undefined)
        send('usage', 'Расход токенов', {
          key: 'usage:' + c.session + ':' + hash(a.response_id),
          usage: { ...u, window: c.window, context: u.input },
        })
    } else if (record.type === 'response_item' && a.type === 'agent_message') {
      const raw = content(a.content)
      const assignment = raw.startsWith('Message Type: NEW_TASK')
      const text =
        safe(raw.replace(/^Message Type:[^]*?\r?\nPayload:\s*/, '').trim()) ||
        (Array.isArray(a.content) && a.content.some((x: any) => x.type === 'encrypted_content')
          ? 'Текст зашифрован Codex'
          : undefined)
      if (assignment) c.task = text?.match(/\b[A-Z]+-\d+\b/)?.[0]
      send(
        assignment ? 'assignment' : 'instruction',
        assignment ? 'Получено поручение' : 'Сообщение агента',
        { text },
      )
    } else if (record.type === 'event_msg') {
      const item = a.item
      if (a.type === 'task_started') {
        c.window = count(a.model_context_window) ?? c.window
        send('start', 'Начало работы')
      } else if (a.type === 'task_complete') send('finish', 'Работа завершена')
      else if (a.type === 'turn_aborted') send('stop', 'Работа остановлена')
      else if (a.type === 'error') send('error', 'Ошибка Codex', { text: safe(a.message) })
      else if (a.type === 'user_message') send('prompt', 'Задание пользователя', { text: safe(a.message) })
      else if (a.type === 'agent_message')
        send(a.phase === 'commentary' ? 'message' : 'reply', 'Сообщение агента', { text: safe(a.message) })
      else if (a.type === 'token_count') {
        c.window = count(a.info?.model_context_window) ?? c.window
        if (!c.records && a.info?.total_token_usage) {
          const current = usage(a.info.total_token_usage)
          const diff = delta(current, c.total)
          if (diff) {
            send('usage', 'Расход токенов · разность счётчиков', {
              key: 'counter:' + c.session + ':' + current.total,
              source: 'Codex JSONL · расчёт',
              usage: { ...diff, window: c.window, context: count(a.info.last_token_usage?.input_tokens) },
            })
            c.total = current
          }
        }
        const limits = normalizeCodexLimits(a)
        if (!limits) return
        const fingerprint = hash(JSON.stringify(limits))
        if (c.limits !== fingerprint) send('limits', 'Лимиты подписки', { limits })
        c.limits = fingerprint
      } else if (a.type === 'item_completed' && item) {
        if (item.type === 'UserMessage')
          send('prompt', 'Задание пользователя', { text: safe(content(item.content)) })
        if (item.type === 'AgentMessage') {
          const final = item.phase === 'final_answer'
          send(final ? 'reply' : 'message', final ? 'Ответ агента' : 'Ход работы', {
            text: safe(content(item.content)),
          })
        }
        if (item.type === 'SubAgentActivity' && item.kind === 'started')
          send('spawn', 'Запуск субагента', { target: id(item.agent_thread_id) })
        if (item.type === 'Plan') send('plan', 'План работы', { text: safe(item.text) })
        if (item.type === 'McpToolCall' || item.type === 'DynamicToolCall')
          send(
            item.status === 'failed' ? 'error' : 'tool',
            'Инструмент · ' + (safe(id(item.tool)) || item.type),
          )
        if (item.type === 'CommandExecution') {
          const failed =
            item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0)
          const test =
            Array.isArray(item.command) &&
            /\b(npm(?:\.cmd)? (?:run )?test|node --test|pytest|vitest|playwright test)\b/i.test(
              item.command.join(' '),
            )
          send(
            failed ? 'error' : test ? 'test' : 'tool',
            (test ? 'Тестирование' : 'Команда терминала') +
              (typeof item.exit_code === 'number' ? ' · код ' + item.exit_code : ''),
          )
        }
        if (item.type === 'FileChange' && item.status === 'completed') {
          for (const [file, change] of Object.entries<any>(item.changes ?? {})) {
            const name = isAbsolute(file) ? relative(project.path, file) : normalize(file)
            if (isAbsolute(name) || name === '..' || name.startsWith('..' + sep)) continue
            send(
              'file',
              change?.type === 'add'
                ? 'Создан файл'
                : change?.type === 'delete'
                  ? 'Удалён файл'
                  : 'Изменён файл',
              { file: safe(name), key: 'patch:' + c.session + ':' + offset + ':' + hash(name) },
            )
          }
        }
      }
    }
  }

  async function read(file: string, projects: Map<string, Project>) {
    if ((!accountOnly && !projects.size) || unrelated.has(file)) return
    if (pathKey(await realpath(file)) !== pathKey(file)) return
    const key = hash((accountOnly ? 'account:' : '') + pathKey(file))
    const row = find.get(key)
    let c: Cursor | undefined = row && JSON.parse(String(row.state))
    const account = accountOnly ? { id: 'codex-account', path: '' } : undefined
    let project = account ?? (row && [...projects.values()].find((p) => p.id === row.project))
    if (c && !project) c = undefined
    const handle = await open(file, 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) return
      const inode = stat.ino + ':' + stat.birthtimeMs
      if (c && (c.inode !== inode || stat.size < c.offset)) c = undefined
      let offset = c?.offset ?? 0,
        chunk = 128 * 1024
      const start = offset
      while (!stopped && offset < stat.size) {
        const buf = Buffer.allocUnsafe(Math.min(stat.size - offset, chunk))
        const { bytesRead } = await handle.read(buf, 0, buf.length, offset)
        if (!bytesRead || stopped) break
        if (project && !canRead(project.id)) {
          pending.add(file)
          return
        }
        db.exec('SAVEPOINT import_chunk')
        try {
          let pos = 0
          while (pos < bytesRead) {
            const end = buf.indexOf(10, pos)
            if (end < 0 || end >= bytesRead) break
            let record
            if (c?.discarding) c.discarding = false
            else if (!c || c.line >= c.skip) {
              try {
                record = JSON.parse(buf.toString('utf8', pos, end))
              } catch {}
            }
            if (!c) {
              const m = record?.payload
              if (record?.type !== 'session_meta' || !id(m?.id) || typeof m.cwd !== 'string') return
              project = account ?? projects.get(pathKey(m.cwd))
              // Internal approval reviews can contain copies of other threads.
              if (
                !project ||
                m.thread_source === 'guardian_review' ||
                m.source?.subagent?.other === 'guardian'
              ) {
                unrelated.add(file)
                return
              }
              if (!canRead(project.id)) {
                pending.add(file)
                return
              }
              const spawn = m.source?.subagent?.thread_spawn
              c = {
                inode,
                offset: 0,
                line: 0,
                skip: count(m.subagent_history_start_ordinal) ?? 0,
                session: m.id,
                parent: id(m.parent_thread_id ?? spawn?.parent_thread_id),
                name: accountOnly ? undefined : safe(m.agent_nickname ?? spawn?.agent_nickname),
                role: accountOnly ? undefined : safe(m.agent_role ?? spawn?.agent_role),
              }
            }
            if (record && project && (!c.line || c.line >= c.skip)) parse(c, project, record, offset + pos)
            c.line++
            pos = end + 1
          }
          if (!pos) {
            if (offset + bytesRead >= stat.size) break // keep partial UTF-8 bytes for next scan
            if (chunk < 8 * 1024 * 1024 && !c?.discarding) {
              chunk *= 2
              continue
            }
            if (!c) throw new Error('Invalid header')
            c.discarding = true
            pos = bytesRead
          }
          chunk = 128 * 1024
          offset += pos
          if (c && project) {
            c.offset = offset
            save.run(key, project.id, JSON.stringify(c))
          }
        } catch (e) {
          db.exec('ROLLBACK TO import_chunk')
          throw e
        } finally {
          db.exec('RELEASE import_chunk')
        }
        if (offset - start >= 8 * 1024 * 1024) {
          pending.add(file)
          break
        }
      }
    } finally {
      await handle.close()
    }
  }

  async function discover(dir: string, depth = 0) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory() && depth < 3 && /^\d{2,4}$/.test(e.name))
        await discover(join(dir, e.name), depth + 1)
      if (e.isFile() && /^rollout-[\w.-]+\.jsonl$/.test(e.name)) pending.add(join(dir, e.name))
    }
  }
  return {
    async scan(projects: Project[]): Promise<string> {
      if (stopped) return ''
      try {
        if (pathKey(await realpath(root)) !== pathKey(root)) return 'Каталог сессий перенаправлен'
        if (!watcher && process.platform === 'win32') {
          try {
            watcher = watch(root, { recursive: true, persistent: false }, (_, file) => {
              if (file && /^(?:\d{2,4}[\\/]){0,3}rollout-[\w.-]+\.jsonl$/.test(file)) {
                if (_ === 'rename') unrelated.delete(join(root, file))
                pending.add(join(root, file))
              } else refresh = 0
            })
            watcher.on('error', () => {
              watcher?.close()
              watcher = undefined
              refresh = 0
            })
          } catch {
            refresh = 0
          }
        }
        const sig = JSON.stringify(projects.map((p) => [p.id, p.path]))
        if (sig !== signature || Date.now() >= refresh) {
          if (sig !== signature) unrelated.clear()
          refresh = Date.now() + (watcher ? 120000 : 0)
          await discover(root)
          signature = sig
        }
        const paths = new Map(projects.map((p) => [pathKey(p.path), p]))
        let error = ''
        for (const file of [...pending]) {
          if (stopped) break
          pending.delete(file)
          try {
            await read(file, paths)
          } catch (e: any) {
            if (e.code !== 'ENOENT') {
              error = 'Не удалось прочитать журнал Codex'
              pending.add(file)
            }
          }
        }
        return error
      } catch {
        refresh = 0
        watcher?.close()
        watcher = undefined
        return 'Каталог сессий Codex недоступен'
      }
    },
    close() {
      stopped = true
      watcher?.close()
      pending.clear()
      unrelated.clear()
    },
  }
}
