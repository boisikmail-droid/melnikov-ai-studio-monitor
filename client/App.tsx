import React, { useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  Activity,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowUpRight,
  Bell,
  Bot,
  CalendarDays,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  Coins,
  Cpu,
  FileCode2,
  FolderGit2,
  FolderOpen,
  Folders,
  Gauge,
  HardDrive,
  Kanban,
  LayoutDashboard,
  Menu,
  MessageSquareText,
  Moon,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Settings,
  Star,
  Sun,
  Terminal,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { State, Project, Row } from '../shared'
import { pages, type Props } from './contract'
import { agents, alerts } from './model'
import Sections from './Sections'
import './style.css'
import { attach } from './links'

const icons = [
  LayoutDashboard,
  Folders,
  Bot,
  Kanban,
  Activity,
  MessageSquareText,
  FileCode2,
  Gauge,
  Bell,
  Settings,
]
const number = (n?: number) => (n == null ? '—' : n.toLocaleString('ru-RU'))
const short = (n?: number) =>
  n == null ? '—' : n.toLocaleString('ru-RU', { notation: 'compact', maximumFractionDigits: 1 })
const stamp = (s?: string) => (s ? new Date(s).toLocaleString('ru-RU') : 'Нет данных')
const day = () => new Date().setHours(0, 0, 0, 0)
const tokenSum = (events: Row[]) =>
  events.reduce<number | undefined>(
    (sum, e) => (e.usage?.total == null ? sum : (sum ?? 0) + e.usage.total),
    undefined,
  )
const matches = (s: string, q: string) => s.toLowerCase().includes(q.trim().toLowerCase())
const enabled = (p: Project) => !p.error && !p.archived && !p.paused
const status = (p: Project) =>
  p.error ? 'Недоступен' : p.archived ? 'В архиве' : p.paused ? 'На паузе' : 'Мониторинг'
const projectText = (p: Project) => [p.name, p.path, ...p.stack].join(' ')
const eventText = (e: Row) => [e.title, e.session, e.file, e.name, e.role, e.task, e.text].join(' ')
const route = () => {
  const [index, project = ''] = location.hash.slice(1).split('/')
  return { page: pages[Number(index)] || pages[0], project }
}
async function request(path: string, data?: unknown, signal?: AbortSignal) {
  const response = await fetch(path, {
    method: data === undefined ? 'GET' : 'POST',
    signal,
    headers: { 'X-Monitor': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  const json = await response.json()
  if (!response.ok) throw new Error(json.error || 'Ошибка локального сервера')
  return json
}

function useMonitor() {
  const [state, setState] = useState<State>()
  const [online, setOnline] = useState(false)
  const [error, setError] = useState('')
  const [last, setLast] = useState('')
  const refresh = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    const stream = new EventSource('/api/live')
    const control = new AbortController()
    let active: Promise<void> | undefined
    let again = false
    let previous: State | undefined
    let high = 0
    const seen = new Set<string>()
    const load = async () => {
      do {
        again = false
        try {
          const next: State = await request('/api/sync', { after: high }, control.signal)
          const delta = next.events
          if (previous && previous.events.length + delta.length === next.count) {
            next.events = delta.length ? [...delta, ...previous.events] : previous.events
          } else if (delta.length !== next.count) {
            let before = Number.MAX_SAFE_INTEGER
            const history: Row[] = []
            do {
              const part: Row[] = await request('/api/history', { before }, control.signal)
              history.push(...part)
              if (part.length < 2000) break
              before = part.at(-1)!.id
            } while (!control.signal.aborted)
            next.events = history
          }
          if (next.events !== previous?.events) {
            next.events.sort((a, b) => b.time.localeCompare(a.time) || b.id - a.id)
            high = next.events.reduce((n, e) => Math.max(n, e.id), 0)
          }
          for (const e of alerts(next).slice(0, 100)) {
            if (
              previous &&
              next.settings.desktop &&
              !seen.has(e.key) &&
              'Notification' in window &&
              Notification.permission === 'granted'
            ) {
              try {
                new Notification('Melnikov AI Studio Monitor', { body: e.title, tag: e.key })
              } catch {}
            }
            seen.add(e.key)
          }
          previous = next
          setState(attach(next))
          setLast(new Date().toLocaleTimeString('ru-RU'))
          setOnline(stream.readyState === EventSource.OPEN)
        } catch {
          if (!control.signal.aborted) setOnline(false)
        }
      } while (again && !control.signal.aborted)
      active = undefined
    }
    const update = () => {
      if (active) again = true
      return (active ??= load())
    }
    refresh.current = update
    stream.onopen = update
    stream.onmessage = update
    stream.addEventListener('update', update)
    stream.onerror = () => setOnline(false)
    void update()
    const retry = setInterval(() => {
      if (stream.readyState !== EventSource.OPEN) void update()
    }, 15000)
    return () => {
      control.abort()
      stream.close()
      clearInterval(retry)
    }
  }, [])
  const post: Props['post'] = async (path, data) => {
    try {
      setError('')
      const result = await request(path, data)
      await refresh.current()
      return result
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось сохранить')
      throw e
    }
  }
  return { state, post, online, last, error, setError, refresh }
}

type Modal = 'add' | 'menu' | 'find' | { kind: 'edit' | 'remove'; p: Project } | { kind: 'event'; e: Row }
type Open = (modal?: Modal) => void
function Popup({ title, children, close }: { title: string; children: React.ReactNode; close: () => void }) {
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="veil" />
        <Dialog.Content className="popup stack" aria-describedby={undefined}>
          <div className="row spread">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close className="icon" aria-label="Закрыть">
              <X />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Editor({
  modal,
  open,
  post,
  error,
}: {
  modal: Exclude<Modal, 'menu' | 'find' | { kind: 'event' }>
  open: Open
  post: Props['post']
  error: string
}) {
  const p = modal === 'add' ? null : modal.p
  const remove = modal !== 'add' && modal.kind === 'remove'
  const [path, setPath] = useState('')
  const [found, setFound] = useState<string[]>()
  const [busy, setBusy] = useState(false)
  async function submit(action: string, data: unknown) {
    if (busy) return
    setBusy(true)
    try {
      const result = await post('/api/' + action, data)
      if (action === 'discover') setFound(result)
      else open()
    } catch {
      /* Ошибку выводит форма. */
    } finally {
      setBusy(false)
    }
  }
  return (
    <Popup title={remove ? 'Убрать проект?' : p ? 'Изменить проект' : 'Добавить проект'} close={() => open()}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const form = Object.fromEntries(new FormData(e.currentTarget))
          void submit(
            remove ? 'remove' : p ? 'project' : 'add',
            p ? { id: p.id, ...form } : { path: path.trim() },
          )
        }}
      >
        {remove ? (
          <p>
            Проект «{p?.name}» и его история будут удалены из монитора. Исходные файлы останутся на диске.
          </p>
        ) : p ? (
          <>
            <label>
              Название
              <input name="name" required maxLength={80} defaultValue={p.name} />
            </label>
            <div className="row">
              <label>
                Значок
                <input name="icon" placeholder="Например, ⚡" maxLength={4} defaultValue={p.icon} />
              </label>
              <label>
                Цвет
                <input name="color" type="color" defaultValue={p.color || '#41d9bc'} />
              </label>
            </div>
            <span className="muted">{p.path}</span>
          </>
        ) : (
          <>
            <label>
              Путь к папке
              <input
                name="path"
                placeholder="C:\Projects\my-app"
                required
                value={path}
                onChange={(e) => {
                  setPath(e.target.value)
                  setFound(undefined)
                }}
              />
            </label>
            <button
              type="button"
              disabled={busy || !path.trim()}
              onClick={() => submit('discover', { path: path.trim() })}
            >
              <FolderOpen />
              Найти проекты в папке
            </button>
            {found && (
              <div className="results">
                {found.length ? (
                  found.map((v) => (
                    <button
                      type="button"
                      key={v}
                      onClick={() => {
                        setPath(v)
                        setFound(undefined)
                      }}
                    >
                      {v}
                    </button>
                  ))
                ) : (
                  <span className="muted">Проекты не найдены</span>
                )}
              </div>
            )}
          </>
        )}
        {error && (
          <span role="alert" className="danger">
            {error}
          </span>
        )}
        <div className="row end">
          <button type="button" onClick={() => open()}>
            Отмена
          </button>
          <button className={remove ? 'danger' : 'primary'} disabled={busy}>
            {busy ? 'Подождите…' : remove ? 'Убрать из монитора' : p ? 'Сохранить' : 'Добавить'}
          </button>
        </div>
      </form>
    </Popup>
  )
}

function Find({ state, go, open }: { state: State; go: Props['go']; open: Open }) {
  const [q, setQ] = useState('')
  const projects = state.projects.filter((p) => matches(projectText(p), q)).slice(0, 6)
  const tasks = state.projects
    .flatMap((p) => p.tasks)
    .filter((t) => matches([t.title, t.id, t.text, t.owner].join(' '), q))
    .slice(0, 6)
  const team = agents(state.events)
    .filter((a) => matches(a.name + ' ' + a.role + ' ' + a.id, q))
    .slice(0, 6)
  const entries = state.events.filter((e) => matches(eventText(e), q)).slice(0, 12)
  return (
    <Popup title="Глобальный поиск" close={() => open()}>
      <input
        autoFocus
        aria-label="Поиск"
        placeholder="Проекты, агенты, задачи, события…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="results">
        {projects.map((p) => (
          <button key={p.id} onClick={() => go('Проекты', p.id)}>
            <Folders />
            {p.name}
          </button>
        ))}
        {team.map((a) => (
          <button key={a.id} onClick={() => go('Агенты', a.project, a.id)}>
            <Bot />
            {a.name} · {a.role}
          </button>
        ))}
        {tasks.map((t) => (
          <button key={t.project + t.id} onClick={() => go('Задачи', t.project, t.id)}>
            <Kanban />
            {t.id} · {t.title}
          </button>
        ))}
        {entries.map((e) => (
          <button key={e.id} onClick={() => open({ kind: 'event', e })}>
            <Activity />
            {e.title} · {stamp(e.time)}
          </button>
        ))}
        {!projects.length && !team.length && !tasks.length && !entries.length && (
          <div className="empty">Ничего не найдено</div>
        )}
      </div>
    </Popup>
  )
}

function Detail({ e, state, go, open }: { e: Row; state: State; go: Props['go']; open: Open }) {
  return (
    <Popup title={e.title} close={() => open()}>
      <div className="muted">
        {stamp(e.time)} · {e.source}
      </div>
      <div className="row wrap">
        <button onClick={() => go('Проекты', e.project)}>
          <Folders />
          {state.projects.find((p) => p.id === e.project)?.name}
        </button>
        {e.session && (
          <button onClick={() => go('Агенты', e.project, e.session)}>
            <Bot />
            {e.name || e.role || 'Руководитель'}
          </button>
        )}
        {e.task && (
          <button onClick={() => go('Задачи', e.project, e.task)}>
            <Kanban />
            {e.task}
          </button>
        )}
        {e.file && (
          <button onClick={() => go('Файлы', e.project, e.file)}>
            <FileCode2 />
            {e.file}
          </button>
        )}
      </div>
      {e.text && <pre>{e.text}</pre>}
      {e.session && <small className="muted">Сессия {e.session}</small>}
      <button onClick={() => go('События', e.project, e.title)}>
        К событиям проекта <ArrowUpRight />
      </button>
    </Popup>
  )
}

function Brand() {
  return (
    <div className="brand row" aria-label="Melnikov AI Studio Monitor">
      <svg
        width="44"
        height="44"
        viewBox="0 -6 120 120"
        aria-hidden="true"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          stroke="var(--text)"
          strokeWidth="5"
          d="M47 85L40 103H80L73 85M22 103H98M56 103V94Q60 88 64 94V103"
        />
        <g className="mill-rotor" stroke="currentColor" strokeWidth="4">
          {[45, 135, 225, 315].map((angle) => (
            <path key={angle} transform={`rotate(${angle} 60 40)`} d="M60 40V1H71V24H60M61 9H70M61 17H70" />
          ))}
        </g>
        <circle cx="60" cy="40" r="6" fill="var(--text)" />
      </svg>
      <div>
        Melnikov<small>AI Studio Monitor</small>
      </div>
    </div>
  )
}
type View = Props & { open: Open }
type Team = ReturnType<typeof agents>
function Metric({
  title,
  value,
  detail,
  icon: Icon,
  color,
  click,
  hint,
}: {
  title: string
  value: string
  detail: string
  icon: LucideIcon
  color: string
  click: () => void
  hint?: string
}) {
  return (
    <button className="panel metric" onClick={click} title={hint || title}>
      <span className="row">
        <span className="mark" style={{ color }}>
          <Icon />
        </span>
        {title}
      </span>
      <b>{value}</b>
      <small>{detail}</small>
    </button>
  )
}

function Trend({ events, minutes, change }: { events: Row[]; minutes: number; change: (n: number) => void }) {
  const [tokens, setTokens] = useState(false)
  const step = (minutes * 60000) / 30
  const start = Date.now() - step * 30
  const data = useMemo(() => {
    const bins = Array.from({ length: 30 }, (_, i) => {
      const t = new Date(start + i * step)
      const label =
        minutes > 1440
          ? t.toLocaleString('ru-RU', {
              day: '2-digit',
              month: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            })
          : t.toLocaleTimeString('ru-RU', {
              hour: '2-digit',
              minute: '2-digit',
              second: minutes < 30 ? '2-digit' : undefined,
            })
      return { label, value: 0 }
    })
    for (const e of events) {
      const bin = bins[Math.min(29, Math.floor((Date.parse(e.time) - start) / step))]
      if (bin) bin.value += tokens ? (e.usage?.total ?? 0) : 1
    }
    return bins
  }, [events, start, step, minutes, tokens])
  return (
    <section className="panel trend">
      <div className="toolbar">
        <h2>Активность</h2>
        <div className="tabs">
          {['События', 'Токены'].map((name, i) => (
            <button key={name} className={+tokens === i ? 'active' : ''} onClick={() => setTokens(!!i)}>
              {name}
            </button>
          ))}
        </div>
        <div className="period row">
          <CalendarDays />
          <select
            aria-label="Период активности"
            value={minutes}
            onChange={(e) => change(Number(e.target.value))}
          >
            <option value="15">15 минут</option>
            <option value="60">1 час</option>
            <option value="360">6 часов</option>
            <option value="1440">24 часа</option>
            <option value="10080">7 дней</option>
          </select>
        </div>
      </div>
      <div className="plot">
        {!events.length || (tokens && tokenSum(events) == null) ? (
          <div className="empty">Нет данных за период</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="tint" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.35} />
                  <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
              <XAxis
                dataKey="label"
                axisLine={false}
                tickLine={false}
                minTickGap={30}
                tickMargin={10}
                tick={{ fontSize: 11, fill: 'var(--muted)' }}
              />
              <YAxis
                width={tokens ? 60 : 34}
                tickFormatter={short}
                allowDecimals={false}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: 'var(--muted)' }}
              />
              <Tooltip
                contentStyle={{
                  background: 'var(--panel2)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                }}
                formatter={(value) => number(Number(value))}
              />
              <Area
                dataKey="value"
                type="monotone"
                name={tokens ? 'Токены' : 'События'}
                stroke="var(--accent)"
                strokeWidth={2.2}
                fill="url(#tint)"
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  )
}

function Meter({
  label,
  value,
  color,
  icon: Icon,
}: {
  label: string
  value?: number
  color: string
  icon: LucideIcon
}) {
  return (
    <div>
      <div className="row spread">
        <span className="row muted">
          <Icon />
          {label}
        </span>
        <strong>{value == null ? '—' : Math.round(value) + '%'}</strong>
      </div>
      <div className="track">
        {value != null && (
          <div style={{ width: Math.max(0, Math.min(value, 100)) + '%', background: color }} />
        )}
      </div>
    </div>
  )
}

function Resources({ state, go }: Props) {
  const sys = state.system
  const latest = state.events.find((e) => e.limits?.primary)
  const pct = latest?.limits?.primary?.used_percent
  return (
    <section className="panel host">
      <div className="row spread">
        <h2>Ресурсы</h2>
        <button className="link" onClick={() => go('Ресурсы')}>
          Подробнее <ChevronRight />
        </button>
      </div>
      <Meter label="Процессор" icon={Cpu} color="var(--accent)" value={sys.cpu} />
      <Meter label="Память" icon={Gauge} color="var(--blue)" value={sys.ram} />
      <div title={latest ? 'Codex · ' + stamp(latest.time) : 'Нет сведений о лимите'}>
        <Meter label="Лимит Codex" icon={Coins} color="var(--purple)" value={pct} />
      </div>
      <div className="row spread muted">
        <span className="row">
          <HardDrive />
          Свободно на диске
        </span>
        {sys.free == null ? '—' : short(Math.round(sys.free / 2 ** 30)) + ' ГБ'}
      </div>
    </section>
  )
}

function Feed({ events, projects, go, open }: View) {
  const recent = events.filter((e) => !['usage', 'limits'].includes(e.type)).slice(0, 6)
  return (
    <section className="panel">
      <div className="row spread">
        <h2>Последние события</h2>
        <button className="link" onClick={() => go('События')}>
          Все <ChevronRight />
        </button>
      </div>
      <div className="list">
        {recent.map((e) => {
          const Icon =
            e.type === 'error'
              ? CircleAlert
              : e.type === 'finish'
                ? CircleCheck
                : e.type === 'file'
                  ? FileCode2
                  : e.type === 'tool'
                    ? Terminal
                    : e.type === 'test'
                      ? CheckCheck
                      : Bot
          return (
            <button className="feed" key={e.id} onClick={() => open({ kind: 'event', e })}>
              <Icon className={e.type === 'error' ? 'danger' : e.type === 'finish' ? 'ok' : 'muted'} />
              <span className="truncate">
                {e.title}
                <small>
                  {[projects.find((p) => p.id === e.project)?.name, e.name || e.role, e.file]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              <time title={stamp(e.time)}>{new Date(e.time).toLocaleTimeString('ru-RU')}</time>
            </button>
          )
        })}
        {!recent.length && <div className="empty">Нет событий</div>}
      </div>
    </section>
  )
}

function Dashboard(props: View & { active: Team; today?: number }) {
  const { projects, events, go, active, today } = props
  const [minutes, setMinutes] = useState(15)
  const period = events.filter((e) => Date.parse(e.time) >= Date.now() - minutes * 60000)
  const tasks = projects.flatMap((p) => p.tasks)
  const ongoing = tasks.filter((t) =>
    ['В работе', 'На проверке', 'Заблокировано', 'Ожидает решения'].includes(t.status),
  )
  const count = (status: string) => tasks.filter((t) => t.status === status).length
  const issues = period.filter((e) => e.type === 'error' || e.type === 'decision')
  const attention = projects.filter(
    (p) =>
      p.error || p.tasks.some((t) => t.status === 'Заблокировано') || issues.some((e) => e.project === p.id),
  )
  const ordered = [...projects].sort(
    (a, b) => Number(b.favorite) - Number(a.favorite) || Number(enabled(b)) - Number(enabled(a)),
  )
  return (
    <div className="stack">
      <div className="metrics">
        <Metric
          icon={Folders}
          title="Проекты"
          value={number(projects.length)}
          color="var(--blue)"
          detail={'Под наблюдением · ' + projects.filter(enabled).length}
          click={() => go('Проекты')}
        />
        <Metric
          icon={Bot}
          title="Активные агенты"
          value={number(active.length)}
          color="var(--accent)"
          detail={'Запусков · ' + agents(events).length}
          click={() => go('Агенты')}
        />
        <Metric
          icon={Kanban}
          title="Задачи в работе"
          value={number(count('В работе'))}
          color="var(--purple)"
          detail={'Готово · ' + count('Готово') + '   /   Блокировки · ' + count('Заблокировано')}
          click={() => go('Задачи')}
        />
        <Metric
          icon={Coins}
          title="Токены сегодня"
          value={short(today)}
          hint={'Сегодня · ' + number(today) + '; за период · ' + number(tokenSum(period))}
          color="var(--yellow)"
          detail={'За период графика · ' + short(tokenSum(period))}
          click={() => go('Ресурсы')}
        />
      </div>
      <div className="dashgrid">
        <Trend events={period} minutes={minutes} change={setMinutes} />
        <Resources {...props} />
      </div>
      <div className="dashlower">
        <div className="stack">
          {!!ongoing.length && (
            <section className="panel">
              <div className="row spread">
                <h2>Текущие задачи</h2>
                <button className="link" onClick={() => go('Задачи')}>
                  Все <ChevronRight />
                </button>
              </div>
              <div className="list">
                {ongoing.slice(0, 4).map((t) => (
                  <button
                    className="feed"
                    key={t.project + t.id}
                    onClick={() => go('Задачи', t.project, t.id)}
                  >
                    <Kanban />
                    <span className="truncate">
                      {t.title}
                      <small>
                        {t.status} · {t.owner}
                      </small>
                      {t.activity && <small>{t.activity}</small>}
                    </span>
                    <ChevronRight />
                  </button>
                ))}
              </div>
            </section>
          )}
          <section className="panel">
            <div className="row spread">
              <h2>Проекты</h2>
              <button className="link" onClick={() => go('Проекты', '')}>
                Все проекты <ChevronRight />
              </button>
            </div>
            <div className="list">
              {ordered.slice(0, 4).map((p) => (
                <button key={p.id} className="projectLine" onClick={() => go('Проекты', p.id)}>
                  <Avatar p={p} />
                  <span className="truncate">
                    {p.name}
                    <small>{p.stack.join(' · ') || p.path}</small>
                  </span>
                  <Status p={p} />
                  <ChevronRight />
                </button>
              ))}
            </div>
            {!projects.length && <div className="empty">Добавьте проект для наблюдения</div>}
          </section>
          <section className="panel">
            <div className="row spread">
              <h2>Требуют внимания</h2>
              <button className="link" onClick={() => go('События', '' + props.project, 'Ошибка')}>
                Ошибки · {issues.filter((e) => e.type === 'error').length}
                <ChevronRight />
              </button>
            </div>
            {!attention.length ? (
              <p className="muted">Нет блокировок и ошибок за период</p>
            ) : (
              <div className="list">
                {attention.slice(0, 5).map((p) => (
                  <button className="feed" key={p.id} onClick={() => go('Проекты', p.id)}>
                    <CircleAlert className="warn" />
                    <span className="truncate">
                      {p.name}
                      <small>
                        {p.error ||
                          p.tasks.find((t) => t.status === 'Заблокировано')?.title ||
                          issues.find((e) => e.project === p.id)?.title}
                      </small>
                    </span>
                    <ChevronRight />
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
        <Feed {...props} />
      </div>
    </div>
  )
}

function Avatar({ p }: { p: Project }) {
  return (
    <span className="mark" style={{ color: p.color || 'var(--accent)' }}>
      {p.icon || <FolderGit2 />}
    </span>
  )
}
function Status({ p }: { p: Project }) {
  return (
    <span className={'badge ' + (enabled(p) ? 'ok' : p.error ? 'danger' : 'muted')}>
      <i className="dot" />
      {status(p)}
    </span>
  )
}
function Actions({ p, post, open }: { p: Project; post: Props['post']; open: Open }) {
  const [busy, setBusy] = useState(false)
  const patch = async (delta: Partial<Project>) => {
    setBusy(true)
    try {
      await post('/api/project', { id: p.id, ...delta })
    } catch {
      /* Общая ошибка вверху страницы */
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="row actions">
      <button
        className="icon"
        title={p.favorite ? 'Убрать из избранного' : 'В избранное'}
        disabled={busy}
        onClick={() => patch({ favorite: !p.favorite })}
      >
        <Star className={p.favorite ? 'favorite' : ''} />
      </button>
      <button className="icon" title="Изменить проект" onClick={() => open({ kind: 'edit', p })}>
        <Pencil />
      </button>
      <button
        className="icon"
        title={p.paused ? 'Возобновить' : 'Приостановить'}
        disabled={busy || p.archived}
        onClick={() => patch({ paused: !p.paused })}
      >
        {p.paused ? <Play /> : <Pause />}
      </button>
      <button
        className="icon"
        title={p.archived ? 'Восстановить' : 'В архив'}
        disabled={busy}
        onClick={() => patch({ archived: !p.archived })}
      >
        {p.archived ? <ArchiveRestore /> : <Archive />}
      </button>
      <button className="icon" title="Убрать из монитора" onClick={() => open({ kind: 'remove', p })}>
        <Trash2 />
      </button>
    </div>
  )
}
function Progress({ p }: { p: Project }) {
  const documented = p.tasks.filter((t) => !t.automatic)
  const done = documented.filter((t) => t.status === 'Готово').length
  return documented.length ? (
    <div>
      <div className="row spread muted">
        Готово по плану{' '}
        <strong>
          {done} / {documented.length}
        </strong>
      </div>
      <div className="track">
        <div style={{ width: (100 * done) / documented.length + '%' }} />
      </div>
    </div>
  ) : (
    <span className="muted">Нет плана в TASKS.md</span>
  )
}
function Projects(props: View) {
  const { project, projects, go, post, open, events } = props
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('Все')
  const [sort, setSort] = useState('По имени')
  if (project && projects[0]) return <ProjectPage {...props} p={projects[0]} />
  const latest = new Map<string, string>()
  for (const e of events) if (!latest.has(e.project)) latest.set(e.project, e.time)
  const list = projects
    .filter(
      (p) =>
        matches(projectText(p), q) &&
        (filter === 'Все' || (filter === 'Избранные' && p.favorite) || filter === status(p)),
    )
    .sort((a, b) =>
      sort === 'По активности'
        ? (latest.get(b.id) || '').localeCompare(latest.get(a.id) || '')
        : Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name, 'ru'),
    )
  return (
    <div className="stack">
      <div className="toolbar">
        <input
          aria-label="Поиск проектов"
          placeholder="Название, путь или стек"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select aria-label="Статус проекта" value={filter} onChange={(e) => setFilter(e.target.value)}>
          {['Все', 'Избранные', 'Мониторинг', 'На паузе', 'В архиве', 'Недоступен'].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <select aria-label="Сортировка" value={sort} onChange={(e) => setSort(e.target.value)}>
          <option>По имени</option>
          <option>По активности</option>
        </select>
      </div>
      <div className="grid">
        {list.map((p) => (
          <section className="panel stack" key={p.id}>
            <div className="row spread wrap">
              <button className="projectName" onClick={() => go('Проекты', p.id)}>
                <Avatar p={p} />
                {p.name}
              </button>
              <Status p={p} />
            </div>
            <div className="muted">{p.path}</div>
            {p.error && <span className="danger">{p.error}</span>}
            {!!p.stack.length && (
              <div className="row wrap">
                {p.stack.map((v) => (
                  <span className="badge" key={v}>
                    {v}
                  </span>
                ))}
              </div>
            )}
            <Progress p={p} />
            <small className="muted">Активность · {stamp(latest.get(p.id))}</small>
            <Actions p={p} post={post} open={open} />
          </section>
        ))}
      </div>
      {!list.length && (
        <div className="panel empty">
          {projects.length ? 'Ничего не найдено' : 'Добавьте проект по пути к папке'}
        </div>
      )}
    </div>
  )
}

function ProjectPage(props: View & { p: Project }) {
  const { p, post, open, events, go } = props
  const first = events.at(-1)?.time,
    last = events[0]?.time
  const team = agents(events, props.state).filter((a) => a.status === 'Работает' && enabled(p))
  const duration = first && last ? Math.floor((Date.parse(last) - Date.parse(first)) / 60000) : null
  const mode =
    events.find((e) => e.documented?.mode)?.documented?.mode ||
    (p.docs.STATE || '').match(/(?:режим|mode)\s*[:—-]?\s*(ECO|MAX|STANDARD)\b/i)?.[1]
  const current = p.tasks.filter((t) =>
    [
      'В работе',
      'На проверке',
      'Заблокировано',
      'Ожидает решения',
      'Прервано',
      'Нет связи',
      'Нет подтверждения',
    ].includes(t.status),
  )
  const fails = events.filter((e) => e.type === 'error')
  const files = events.filter((e) => e.type === 'file')
  return (
    <div className="stack">
      <section className="panel stack">
        <div className="toolbar">
          <Avatar p={p} />
          <span>{p.path}</span>
          <Status p={p} />
          {mode && <span className="badge">{mode}</span>}
          <Actions p={p} post={post} open={open} />
        </div>
        {p.error && <span className="danger">{p.error}</span>}
        <div className="row wrap">
          {p.stack.map((v) => (
            <span key={v} className="badge">
              {v}
            </span>
          ))}
          {p.git && <span className="badge">Git</span>}
        </div>
        <div className="row wrap muted">
          <Clock />
          Первое событие · {stamp(first)}　 Последнее · {stamp(last)}　 Интервал ·{' '}
          {duration == null ? '—' : Math.floor(duration / 60) + ' ч ' + (duration % 60) + ' мин'}
        </div>
        <Progress p={p} />
        <div className="row wrap">
          <button onClick={() => go('Агенты')}>Работают · {team.length}</button>
          <button onClick={() => go('Задачи')}>Задачи · {p.tasks.length}</button>
          <button onClick={() => go('Файлы')}>Изменения · {files.length}</button>
          <button onClick={() => go('Ресурсы')}>Токены · {number(tokenSum(events))}</button>
        </div>
      </section>
      <div className="dashlower">
        <div className="stack">
          <section className="panel">
            <h2>Текущая работа</h2>
            <div className="list">
              {team.map((a) => (
                <button key={a.id} className="feed" onClick={() => go('Агенты', p.id, a.id)}>
                  <Bot />
                  <span className="truncate">
                    {a.name} · {a.role}
                    <small>
                      {a.events.find((e) => e.type === 'assignment' || e.type === 'prompt')?.text || a.status}
                    </small>
                  </span>
                  <ChevronRight />
                </button>
              ))}
              {current.map((t) => (
                <button className="feed" key={t.id} onClick={() => go('Задачи', p.id, t.id)}>
                  <Kanban />
                  <span className="truncate">
                    {t.id} · {t.title}
                    <small>
                      {t.status} · {t.owner}
                    </small>
                  </span>
                  <ChevronRight />
                </button>
              ))}
              {!team.length && !current.length && <div className="empty">Нет активных агентов и задач</div>}
            </div>
          </section>
          <section className="panel">
            <h2>Изменения и ошибки</h2>
            <div className="list">
              {[...fails.slice(0, 3), ...files.slice(0, 3)].map((e) => (
                <button key={e.id} className="feed" onClick={() => open({ kind: 'event', e })}>
                  {e.type === 'error' ? <CircleAlert className="danger" /> : <FileCode2 />}
                  <span className="truncate">
                    {e.file || e.title}
                    <small>{stamp(e.time)}</small>
                  </span>
                  <ChevronRight />
                </button>
              ))}
              {!files.length && !fails.length && <div className="empty">Нет записей</div>}
            </div>
          </section>
        </div>
        <Feed {...props} />
      </div>
      <section className="panel stack">
        <h2>Данные проекта</h2>
        {p.docs.PROJECT && (
          <details open>
            <summary>Описание проекта</summary>
            <pre>{p.docs.PROJECT}</pre>
          </details>
        )}
        {p.docs.STATE && (
          <details open>
            <summary>Текущий этап и следующий шаг</summary>
            <pre>{p.docs.STATE}</pre>
          </details>
        )}
        <details>
          <summary>Структура папки</summary>
          <pre>{p.structure.join('\n') || 'Нет данных'}</pre>
        </details>
        <details>
          <summary>Навыки · {p.skills.length}</summary>
          <pre>{p.skills.join('\n') || 'Нет данных'}</pre>
        </details>
        <details>
          <summary>Настроенные агенты · {Object.keys(p.roles).length}</summary>
          {Object.entries(p.roles).map(([k, v]) => (
            <details key={k}>
              <summary>{k}</summary>
              <pre>{v}</pre>
            </details>
          ))}
        </details>
        {Object.entries(p.docs)
          .filter(([k]) => k !== 'MONITOR')
          .filter(([k]) => !['STATE', 'PROJECT'].includes(k))
          .map(([k, v]) => (
            <details key={k}>
              <summary>{k}.md</summary>
              <pre>{v}</pre>
            </details>
          ))}
      </section>
    </div>
  )
}

export default function App() {
  const { state, post, last, error, setError, online, refresh } = useMonitor()
  const [{ page, project }, setRoute] = useState(route)
  const [theme, setTheme] = useState(localStorage.getItem('theme') === 'light' ? 'light' : 'dark')
  const [modal, setModal] = useState<Modal>()
  const [search, setSearch] = useState('')
  const open: Open = (m) => {
    setError('')
    setModal(m)
  }
  const go: Props['go'] = (next, id = project, q = '') => {
    open()
    const hash = '#' + pages.indexOf(next) + '/' + id
    if (location.hash !== hash) history.pushState(null, '', hash)
    setRoute({ page: next, project: id })
    setSearch(q)
    window.scrollTo(0, 0)
  }
  useEffect(() => {
    const pop = () => {
      setRoute(route())
      setModal(undefined)
      setSearch('')
    }
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setModal('find')
      }
    }
    window.addEventListener('popstate', pop)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('popstate', pop)
      window.removeEventListener('keydown', key)
    }
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('theme', theme)
  }, [theme])
  useEffect(() => {
    if (state && project && !state.projects.some((p) => p.id === project)) {
      history.replaceState(null, '', '#' + pages.indexOf(page) + '/')
      setRoute({ page, project: '' })
    }
  }, [state, page, project])
  if (!state)
    return (
      <div className="waiting stack">
        <Brand />
        <p>Подключение к локальному монитору…</p>
        <button onClick={() => refresh.current()}>Повторить</button>
      </div>
    )
  const projects = project ? state.projects.filter((p) => p.id === project) : state.projects
  const events = project ? state.events.filter((e) => e.project === project) : state.events
  const props: Props = { state, project, projects, events, page, go, post, search, theme, setTheme }
  const active = agents(events, state).filter(
    (a) => a.status === 'Работает' && projects.some((p) => p.id === a.project && enabled(p)),
  )
  const issues = alerts(state).filter((e) => !project || e.project === project)
  const today = tokenSum(events.filter((e) => Date.parse(e.time) >= day()))
  const nav = (
    <nav aria-label="Основное меню">
      {pages.map((title, i) => {
        const Icon = icons[i]
        return (
          <button
            key={title}
            aria-current={page === title ? 'page' : undefined}
            title={title}
            onClick={() => go(title, i === 1 ? '' : project)}
          >
            <Icon />
            <span>{title}</span>
            {i === 2 && !!active.length && <small>{active.length}</small>}
            {i === 8 && !!issues.length && <small>{issues.length}</small>}
          </button>
        )
      })}
    </nav>
  )
  const themeToggle = (
    <button
      className="icon"
      title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
      onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
    >
      {theme === 'dark' ? <Sun /> : <Moon />}
    </button>
  )
  const add = (
    <button className="primary" onClick={() => open('add')}>
      <Plus />
      Добавить проект
    </button>
  )
  return (
    <div className="shell">
      <aside className="sidebar">
        <Brand />
        {nav}
        <div className="sideFoot row">
          <Terminal />
          <span>Локально · v{state.version}</span>
          {themeToggle}
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar row">
          <button className="icon mobile" aria-label="Меню" onClick={() => open('menu')}>
            <Menu />
          </button>
          <div className="switcher row">
            <FolderGit2 />
            <select aria-label="Выбор проекта" value={project} onChange={(e) => go(page, e.target.value)}>
              <option value="">Все проекты</option>
              {state.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <ChevronDown />
          </div>
          <button className="finder" title="Поиск" onClick={() => open('find')}>
            <Search />
            <span>Поиск</span>
            <kbd>Ctrl K</kbd>
          </button>
          <div className="row summary">
            <span
              className={online ? 'ok' : 'danger'}
              title={online ? 'Сервер подключён' : 'Потеряно соединение'}
            >
              <i className="dot" />
              {online ? 'В сети' : 'Нет связи'}
            </span>
            <button title="Работающие агенты" onClick={() => go('Агенты')}>
              <Bot />
              {active.length}
            </button>
            <button title={'Токены сегодня · ' + number(today)} onClick={() => go('Ресурсы')}>
              <Coins />
              {short(today)}
            </button>
          </div>
          <button className="icon bell" title="Уведомления" onClick={() => go('Уведомления')}>
            <Bell />
            {!!issues.length && <i className="dot" />}
          </button>
        </header>
        <main>
          {!online && (
            <div className="toolbar panel" role="status">
              Нет связи · Последнее обновление {last}
              <button onClick={() => refresh.current()}>Повторить</button>
            </div>
          )}
          {error && !modal && (
            <div role="alert" className="toolbar panel danger">
              {error}
              <button onClick={() => setError('')}>Закрыть</button>
            </div>
          )}
          <div className="heading row spread">
            <h1>{page === 'Проекты' && project ? projects[0]?.name : page}</h1>
            {(page === 'Обзор' || (page === 'Проекты' && !project)) && add}
            {page === 'Проекты' && project && (
              <button onClick={() => go('Проекты', '')}>
                <ArrowLeft />
                Все проекты
              </button>
            )}
          </div>
          {page === 'Обзор' ? (
            <Dashboard {...props} open={open} active={active} today={today} />
          ) : page === 'Проекты' ? (
            <Projects {...props} open={open} />
          ) : (
            <Sections key={page + project + search} {...props} />
          )}
        </main>
      </div>
      {modal === 'menu' ? (
        <Popup title="Меню" close={() => open()}>
          <Brand />
          {nav}
          {themeToggle}
        </Popup>
      ) : modal === 'find' ? (
        <Find {...props} open={open} />
      ) : modal && modal !== 'add' && modal.kind === 'event' ? (
        <Detail {...props} open={open} e={modal.e} />
      ) : modal ? (
        <Editor modal={modal} post={post} open={open} error={error} />
      ) : null}
    </div>
  )
}
