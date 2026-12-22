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
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  Coins,
  FileCode2,
  FolderGit2,
  FolderOpen,
  Folders,
  Gauge,
  Kanban,
  Menu,
  MessageSquareText,
  Moon,
  Pause,
  Pencil,
  Play,
  PanelsTopLeft,
  Plus,
  Search,
  Settings,
  Star,
  Sun,
  Terminal,
  Trash2,
  X,
} from 'lucide-react'
import type { State, Project, Row } from '../shared'
import { pages, type Props } from './contract'
import { agents, alerts } from './model'
import { Avatar, Status, Feed } from './Overview'
import { day, enabled, number, short, stamp, status, tokenSum } from './format'
import Sections from './Sections'
import { WorkNow } from './WorkNow'
import Studio from './Studio'
import { Picker, People } from './People'
import './style.css'
import { attach } from './links'

const icons = [
  PanelsTopLeft,
  Folders,
  Bot,
  Pencil,
  Kanban,
  Activity,
  MessageSquareText,
  FileCode2,
  Gauge,
  Bell,
  Settings,
]
const matches = (s: string, q: string) => s.toLowerCase().includes(q.trim().toLowerCase())
const projectText = (p: Project) => [p.name, p.path, ...p.stack].join(' ')
const eventText = (e: Row) => [e.title, e.session, e.file, e.name, e.role, e.task, e.text].join(' ')
const route = () => {
  const [index, project = ''] = location.hash.slice(1).split('/')
  return { page: pages[Number(index)] || pages[0], project, compose: history.state?.compose === true }
}
async function request(path: string, data?: unknown, signal?: AbortSignal) {
  const response = await fetch(path, {
    method: data === undefined ? 'GET' : 'POST',
    signal,
    headers: {
      'X-Monitor': '1',
      'Content-Type': 'application/json',
      'X-Studio': sessionStorage.getItem('studio-control') || '',
    },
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
  studio,
  modal,
  open,
  post,
  error,
}: {
  modal: Exclude<Modal, 'menu' | 'find' | { kind: 'event' }>
  studio: State['studio']
  open: Open
  post: Props['post']
  error: string
}) {
  const p = modal === 'add' ? null : modal.p
  const remove = modal !== 'add' && modal.kind === 'remove'
  const [members, change] = useState<string[]>(p ? studio?.teams[p.id] || [] : [])
  const [path, setPath] = useState('')
  const [createNew, setCreateNew] = useState(modal === 'add')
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
          const action = remove ? 'remove' : p ? 'project' : createNew ? 'create-project' : 'add'
          void submit(action, {
            ...(p ? { id: p.id, ...form } : createNew ? { parent: String(form.parent || '').trim(), name: String(form.projectName || '').trim() } : { path: path.trim() }),
            ...(studio?.control && !remove ? { members } : {}),
          })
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
            <div className="tabs"><button type="button" className={!createNew ? 'active' : ''} onClick={() => setCreateNew(false)}>Подключить папку</button><button type="button" className={createNew ? 'active' : ''} onClick={() => setCreateNew(true)}>Создать проект</button></div>
            {createNew ? <div className="formGrid"><label>Родительская папка<input name="parent" required placeholder="C:\Projects" /></label><label>Имя директории<input name="projectName" required maxLength={80} placeholder="my-app" /></label></div> : <>
              <label>Путь к папке<input name="path" placeholder="C:\Projects\my-app" required value={path} onChange={(e) => { setPath(e.target.value); setFound(undefined) }} /></label>
              <button type="button" disabled={busy || !path.trim()} onClick={() => submit('discover', { path: path.trim() })}><FolderOpen />Найти проекты в папке</button>
              {found && <div className="results">{found.length ? found.map((v) => <button type="button" key={v} onClick={() => { setPath(v); setFound(undefined) }}>{v}</button>) : <span className="muted">Проекты не найдены</span>}</div>}
            </>}
          </>
        )}
        {!remove && studio?.control && <Picker studio={studio} ids={members} change={change} />}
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
            {busy ? 'Подождите…' : remove ? 'Убрать из монитора' : p ? 'Сохранить' : createNew ? 'Создать проект' : 'Подключить'}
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
          <button onClick={() => go('Агенты')}>
            Команда · {props.state.studio?.teams[p.id]?.length || 0}
          </button>
          <button onClick={() => go('Задачи')}>Задачи · {p.tasks.length}</button>
          <button onClick={() => go('Файлы')}>Изменения · {files.length}</button>
          <button onClick={() => go('Ресурсы')}>Токены · {number(tokenSum(events))}</button>
        </div>
      </section>
      <People key={p.id} p={props} project={p} historyOnly />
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
        <Feed {...props} onEvent={(e) => open({ kind: 'event', e })} />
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
          <summary>Файлы ролей · {Object.keys(p.roles).length}</summary>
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
  const [{ page, project, compose }, setRoute] = useState(route)
  const [theme, setTheme] = useState(localStorage.getItem('theme') === 'light' ? 'light' : 'dark')
  const [modal, setModal] = useState<Modal>()
  const [search, setSearch] = useState('')
  const open: Open = (m) => {
    setError('')
    setModal(m)
  }
  const go: Props['go'] = (next, id = project, q = '', action) => {
    open()
    const hash = '#' + pages.indexOf(next) + '/' + id
    const create = action === 'compose'
    if (location.hash !== hash || create !== compose) history.pushState({ compose: create }, '', hash)
    setRoute({ page: next, project: id, compose: create })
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
      setRoute({ page, project: '', compose: false })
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
            {i === 9 && !!issues.length && <small>{issues.length}</small>}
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
            {(page === 'Задачи' || (page === 'Проекты' && project)) && (
              <button className="primary" onClick={() => go('Студия', project, '', 'compose')}>
                <Plus />
                Поставить задачу
              </button>
            )}
            {page === 'Студия' && add}
            {page === 'Проекты' && !project && add}
            {page === 'Проекты' && project && (
              <button onClick={() => go('Проекты', '')}>
                <ArrowLeft />
                Все проекты
              </button>
            )}
          </div>
          {online && (page === 'Задачи' || (page === 'Проекты' && project)) && (
            <WorkNow p={props} open={(j) => go('Студия', j.project, j.id)} />
          )}
          {page === 'Студия' ? (
            <Studio
              {...props}
              compose={compose}
              key={project + search + compose}
              onEvent={(e) => open({ kind: 'event', e })}
            />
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
        <Editor modal={modal} studio={state.studio} post={post} open={open} error={error} />
      ) : null}
    </div>
  )
}
