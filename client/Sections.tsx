import React, { useState } from 'react'
import { Bot, Copy, FileCode2, GitBranch, ArrowUpRight, MessagesSquare, Clock3 } from 'lucide-react'
import type { Row } from '../shared'
import type { Props } from './contract'
import { agents, alerts, kinds } from './model'
import Resources from './Resources'
import Settings from './Settings'
import { People } from './People'
import { latestMeaningfulEvent } from './jobObservation'
import AgentBuilder from './AgentBuilder'
import { timingText, usageText } from './economyMetrics'
const date = (s?: string) => (s ? new Date(s).toLocaleString('ru-RU') : '—')
const match = (v: any, q: string) => JSON.stringify(v).toLowerCase().includes(q.trim().toLowerCase())
const status = ['В плане', 'В работе', 'На проверке', 'Заблокировано', 'Готово']
const labels: Record<string, string> = {
  ...kinds,
  session: 'Сессия',
  start: 'Начало работы',
  finish: 'Завершение',
  tool: 'Инструмент',
  file: 'Файл',
  stop: 'Остановка',
  spawn: 'Запуск агента',
  usage: 'Токены',
  timing: 'Хронометраж',
  git: 'Git',
  skill: 'Навыки Studio',
  graph: 'Graphify',
  question: 'Вопрос исполнителя',
  answer: 'Ответ пользователя',
  questionCancelled: 'Вопрос отменён',
  limits: 'Лимиты',
  test: 'Проверка',
  prompt: 'Пользователь',
  assignment: 'Поручение',
  instruction: 'Указание',
  message: 'Ход работы',
  reply: 'Ответ',
  plan: 'План',
  task: 'Задача',
}
const stamp = (time: string) => new Date(time).toLocaleDateString('sv-SE')
const num = (n?: number) => (n == null ? '—' : n.toLocaleString('ru'))
function Tabs({ items, value, set }: { items: string[]; value: number; set: (n: number) => void }) {
  return (
    <div className="tabs">
      {items.map((s, i) => (
        <button key={s} className={value === i ? 'active' : ''} onClick={() => set(i)}>
          {s}
        </button>
      ))}
    </div>
  )
}
function Text({ text }: { text: string }) {
  const [copied, set] = useState(false)
  return (
    <>
      <pre>{text}</pre>
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            set(true)
          } catch {
            set(false)
          }
        }}
      >
        <Copy />
        {copied ? 'Скопировано' : 'Копировать'}
      </button>
    </>
  )
}
function Instructions({ projects }: Props) {
  return (
    <div className="stack">
      {projects.map((p) => (
        <section className="panel stack" key={p.id}>
          <h2>{p.name}</h2>
          {[['AGENTS.md', p.docs.AGENTS], ...Object.entries(p.roles)].map(
            ([name, s]) =>
              s && (
                <details key={name}>
                  <summary>{name}</summary>
                  <Text text={s} />
                </details>
              ),
          )}
          <div className="muted">Доступные навыки · {p.skills.join(', ') || 'Нет данных'}</div>
        </section>
      ))}
    </div>
  )
}
function Team(p: Props) {
  const [tab, set] = useState(p.search ? 0 : 3),
    [q, query] = useState(p.search),
    [filter, f] = useState('')
  const list = agents(p.events, p.state)
  const visible = list.filter(
    (a) =>
      (!filter || a.status === filter || a.events[0].documented?.status === filter) &&
      match([a.name, a.id, a.role, a.events.find((e) => e.type === 'assignment')?.text], q),
  )
  const card = (a: (typeof list)[number]) => {
    const es = a.events,
      latest = es[0],
      start = es.find((e) => e.type === 'start')?.time,
      end = es.find(
        (e) => ['finish', 'stop', 'question', 'blocked'].includes(e.type) && (!start || e.time >= start),
      )?.time
    const model = es.find((e) => e.model),
      job = es.find((e) => ['assignment', 'prompt'].includes(e.type))
    const linked = es
      .map((e) => p.state.studio?.jobs.find((j) => j.id === e.task && j.project === a.project))
      .find(Boolean)
    const action = latestMeaningfulEvent(es)
    const project = p.projects.find((x) => x.id === a.project)
    const state = a.status
    const docs =
      project?.tasks.filter((t) =>
        job?.task ? t.id === job.task : t.owner.toLowerCase().includes(a.role.toLowerCase()),
      ) || []
    const duration =
      start && (end || state === 'Работает')
        ? Math.max(0, Math.round(((end ? Date.parse(end) : Date.now()) - Date.parse(start)) / 1000)) + ' с'
        : '—'
    const totals = es.filter((e) => (e.localUsage || e.usage)?.total != null)
    const text = es.filter(
      (e) =>
        e.text &&
        [
          'assignment',
          'prompt',
          'instruction',
          'reply',
          'message',
          'question',
          'answer',
          'questionCancelled',
        ].includes(e.type),
    )
    return (
      <details className="panel agentCard" key={a.project + '/' + a.id} open={q === a.id || undefined}>
        <summary>
          <div className="row">
            <Bot />
            <b>{a.name}</b>
            <span className={'badge ' + (state === 'Работает' ? 'ok' : 'muted')}>{state}</span>
          </div>
          <p className="muted">
            {project?.name} · {a.role} · {model?.model || 'Модель неизвестна'}
          </p>
          <div className="agentTaskTitle">
            <small>Задача</small>
            <b>{linked?.title || job?.title || job?.text || 'Поручение недоступно'}</b>
          </div>
          <div className="workerAction stack">
            <small>Последнее подтверждённое действие</small>
            <strong>{action?.title || 'Нет зарегистрированного действия'}</strong>
            {action && (
              <small>
                {date(action.time)}
                {action.actionStatus ? ' · ' + action.actionStatus : ''}
                {action.file && !action.title.includes(action.file) ? ' · ' + action.file : ''}
              </small>
            )}
          </div>
        </summary>
        <div className="stack">
          <small>
            ID · {a.id}
            <br />
            Родитель · {a.parent || '—'}
            <br />
            Усилие · {model?.effort || '—'}
          </small>
          <span>
            Последний ход · {date(start)} → {date(end)} · {duration}
          </span>
          <span>
            Токены сессии ·{' '}
            {totals.length
              ? num(totals.reduce((n, e) => n + ((e.localUsage || e.usage)?.total || 0), 0))
              : '—'}
          </span>
          {latest.documented?.skills && <span>Навыки по документам · {latest.documented.skills}</span>}
          {latest.documented?.status && <span>Статус по документам · {latest.documented.status}</span>}
          {job?.documented?.assignment && (
            <small>
              Поручение описано руководителем в docs/MONITOR.json. Зашифрованный текст Codex не извлекался.
            </small>
          )}
          <details>
            <summary>Инструменты, файлы и проверки</summary>
            {es
              .filter((e) => ['file', 'test', 'tool', 'error'].includes(e.type))
              .map((e) => (
                <p key={e.id}>
                  {date(e.time)} · {e.title} {e.file}
                </p>
              ))}
          </details>
          <span>
            Зафиксировано возвратов ·{' '}
            {
              p.events.filter(
                (e) => e.type === 'rework' && e.project === a.project && docs.some((t) => t.id === e.task),
              ).length
            }
          </span>
          {a.parent && (
            <button onClick={() => query(a.parent)}>
              К руководителю <ArrowUpRight />
            </button>
          )}
          {docs.map((t) => (
            <button key={t.id} onClick={() => p.go('Задачи', a.project, t.id)}>
              По документам · {t.id} · {t.status}
            </button>
          ))}
          <details>
            <summary>История запусков · {es.filter((e) => e.type === 'start').length}</summary>
            {es
              .filter((e) =>
                ['start', 'finish', 'stop', 'error', 'question', 'answer', 'questionCancelled'].includes(
                  e.type,
                ),
              )
              .map((e) => (
                <p key={e.id}>
                  {date(e.time)} · {e.title}
                </p>
              ))}
          </details>
          {text.map((e) => (
            <details key={e.id}>
              <summary>
                {e.title} · {date(e.time)}
              </summary>
              <Text text={e.text!} />
            </details>
          ))}
          <button onClick={() => p.go('События', a.project, a.id)}>Действия и проверки</button>
          <button onClick={() => p.go('Файлы', a.project, a.id)}>Подтверждённые изменения</button>
        </div>
      </details>
    )
  }
  function branch(id: string, seen: string[], project?: string): React.ReactNode {
    return list
      .filter(
        (a) =>
          (!project || a.project === project) &&
          (a.parent === id || (!id && !list.some((b) => b.project === a.project && b.id === a.parent))),
      )
      .filter((a) => !seen.includes(a.project + '/' + a.id))
      .map((a) => (
        <div className="branch" key={a.project + '/' + a.id}>
          <button
            onClick={() => {
              set(0)
              query(a.id)
              f('')
            }}
          >
            <GitBranch />
            {a.name} · {a.role} · {a.status}{' '}
            {a.events[0].documented?.status && ' · По документам — ' + a.events[0].documented.status}
          </button>
          {branch(a.id, [...seen, a.project + '/' + a.id], a.project)}
        </div>
      ))
  }
  return (
    <div className="stack">
      <div className="toolbar">
        <Tabs
          items={['По проектам', 'Все запуски', 'Связи', 'Файлы ролей']}
          value={(tab + 1) % 4}
          set={(i) => set((i + 3) % 4)}
        />
        {!tab && (
          <>
            <input placeholder="Имя, роль, ID" value={q} onChange={(e) => query(e.target.value)} />
            <select value={filter} onChange={(e) => f(e.target.value)}>
              <option value="">Все состояния</option>
              {[
                ...new Set(list.flatMap((a) => [a.status, a.events[0].documented?.status].filter(Boolean))),
              ].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </>
        )}
      </div>
      {tab === 3 ? (
        <>
          <small className="muted">
            В составе показаны только назначенные участники. Прошлые сеансы доступны в истории каждого
            проекта.
          </small>
          {p.projects.map((project) => (
            <People key={project.id} p={p} project={project} />
          ))}
          {!p.projects.length && <p>Добавьте папку проекта и выберите команду.</p>}
        </>
      ) : tab === 2 ? (
        <Instructions {...p} />
      ) : tab === 1 ? (
        <section className="panel tree">
          <p className="muted">Родитель → исполнители · выберите узел для подробностей</p>
          {branch('', [])}
          {!list.length && 'Нет запусков'}
        </section>
      ) : (
        <div className="stack">
          {p.projects.map((project) => {
            const items = visible.filter((a) => a.project === project.id)
            return items.length ? (
              <section key={project.id} className="stack">
                <h2>
                  {project.name} · {items.length}
                </h2>
                <div className="agentGrid">{items.map(card)}</div>
              </section>
            ) : null
          })}
          {!visible.length && <div className="empty">Нет подходящих запусков</div>}
        </div>
      )}
      {tab === 0 && (
        <small className="muted">
          Состояния по журналу Codex. После 15 минут тишины открытый ход считается неподтверждённым. Этапы
          карточек указаны отдельно.
        </small>
      )}
    </div>
  )
}
function Tasks(p: Props) {
  const [tab, set] = useState(0),
    [q, query] = useState(p.search),
    [owner, o] = useState(''),
    [phase, s] = useState('')
  const all = p.projects.flatMap((x) => x.tasks)
  const stages = [...new Set([...status, ...all.map((t) => t.status)])]
  const linked = new Map<string, Row[]>()
  for (const e of p.events)
    if (e.task) {
      const key = e.project + '/' + e.task
      if (!linked.has(key)) linked.set(key, [])
      linked.get(key)!.push(e)
    }
  const [max, show] = useState(30)
  const rows = all.filter(
    (t) => match(t, q) && (!owner || t.owner === owner) && (!phase || t.status === phase),
  )
  return (
    <div className="stack">
      <div className="toolbar">
        <Tabs items={['Доска', 'Список']} value={tab} set={set} />
        <input placeholder="Поиск по задачам" value={q} onChange={(e) => query(e.target.value)} />
        <select value={owner} onChange={(e) => o(e.target.value)}>
          <option value="">Все исполнители</option>
          {[...new Set(all.map((t) => t.owner).filter(Boolean))].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select value={phase} onChange={(e) => s(e.target.value)}>
          <option value="">Все этапы</option>
          {stages.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </div>
      <div className={!tab ? 'kanban' : 'stack'}>
        {(tab ? ['Список'] : phase ? [phase] : stages).map((st, i) => {
          const items = rows.filter((t) => tab || t.status === st)
          return (
            <section className="lane" key={st}>
              <h3>
                <span
                  style={{
                    color: ['var(--muted)', 'var(--green)', 'var(--blue)', 'var(--red)', 'var(--accent)'][i],
                  }}
                >
                  ●
                </span>{' '}
                {st} · {items.length}
              </h3>
              {items.slice(0, max).map((t) => {
                const es = linked.get(t.project + '/' + t.id) || []
                const u = es.filter((e) => e.usage?.total != null)
                return (
                  <details className="panel" key={t.project + t.id}>
                    <summary>
                      <small>
                        {t.id} · {t.automatic ? 'Codex' : t.id.startsWith('MS-') ? 'Студия' : 'TASKS.md'} ·{' '}
                        {p.projects.find((x) => x.id === t.project)?.name}
                      </small>
                      <p>
                        <b>{t.title}</b>
                      </p>
                      <span className="muted">
                        {t.status} · {t.owner}
                      </span>
                      {t.activity && <p className="muted">Последнее событие Codex · {t.activity}</p>}
                    </summary>
                    <pre>{t.text}</pre>
                    {t.id.startsWith('MS-') && (
                      <button onClick={() => p.go('Студия', t.project, t.id)}>Открыть в студии</button>
                    )}
                    {t.session && (
                      <button onClick={() => p.go('Агенты', t.project, t.session!)}>Исполнитель</button>
                    )}
                    <p>Возвраты за время наблюдения · {es.filter((e) => e.type === 'rework').length}</p>
                    <p>
                      Связанные токены · {u.length ? num(u.reduce((a, e) => a + e.usage!.total!, 0)) : '—'}
                    </p>
                    <button onClick={() => p.go('События', t.project, t.id)}>К событиям</button>
                  </details>
                )
              })}
              {items.length > max && <button onClick={() => show(max + 30)}>Показать ещё</button>}
            </section>
          )
        })}
      </div>
      <small className="muted">
        TASKS.md — этапы проекта. Codex — поручения из журнала. Завершение хода не означает приёмку задачи.
      </small>
    </div>
  )
}
function Feed(p: Props) {
  const [q, query] = useState(p.search),
    [agent, a] = useState(''),
    [kind, k] = useState(''),
    [from, f] = useState(''),
    [to, t] = useState(''),
    [tab, set] = useState(0),
    [limit, more] = useState(40)
  const prompts = p.page === 'Поручения',
    files = p.page === 'Файлы',
    notes = p.page === 'Уведомления'
  const [diff, d] = useState<any>()
  const all = notes
    ? alerts(p.state).filter((e) => !p.project || e.project === p.project)
    : p.events.filter((e) =>
        prompts
          ? ['prompt', 'assignment', 'instruction', 'reply', 'message'].includes(e.type)
          : !files || e.type === 'file',
      )
  const rows = all.filter(
    (e) =>
      (!agent || agent === e.project + '/' + e.session) &&
      (!kind || kind === e.type) &&
      (!from || stamp(e.time) >= from) &&
      (!to || stamp(e.time) <= to) &&
      (!q ||
        match([e.title, e.text, e.name, e.task, e.session, e.file, e.role, labels[e.type], e.source], q)),
  )
  const chat = prompts && !tab
  return (
    <div className="stack">
      <div className="toolbar">
        {prompts && <Tabs items={['Диалог', 'Хронология', 'Постоянные инструкции']} value={tab} set={set} />}
        {files &&
          p.projects
            .filter((x) => x.git)
            .map((x) => (
              <button
                key={x.id}
                onClick={() =>
                  p
                    .post('/api/diff', { id: x.id })
                    .then(d)
                    .catch(() => d(null))
                }
              >
                <GitBranch /> Git diff · {x.name}
              </button>
            ))}
        {tab !== 2 && (
          <>
            <input placeholder="Поиск по содержимому" value={q} onChange={(e) => query(e.target.value)} />
            <select value={agent} onChange={(e) => a(e.target.value)}>
              <option value="">Все агенты</option>
              {agents(p.events, p.state).map((x) => (
                <option key={x.project + '/' + x.id} value={x.project + '/' + x.id}>
                  {x.name} · {x.id.slice(-6)}
                </option>
              ))}
            </select>
            <select value={kind} onChange={(e) => k(e.target.value)}>
              <option value="">Все типы</option>
              {[...new Set(all.map((e) => e.type))].map((x) => (
                <option key={x} value={x}>
                  {labels[x] || x}
                </option>
              ))}
            </select>
            <input aria-label="С даты" type="date" value={from} onChange={(e) => f(e.target.value)} />
            <input aria-label="По дату" type="date" value={to} onChange={(e) => t(e.target.value)} />
          </>
        )}
      </div>
      {diff && (
        <div className="panel">
          <button onClick={() => d(null)}>Закрыть</button> +{diff.added} / −{diff.removed}
          <pre>{diff.text || 'Отслеживаемые файлы без изменений'}</pre>
        </div>
      )}
      {tab === 2 ? (
        <Instructions {...p} />
      ) : (
        <>
          <div className="muted">
            {rows.length} записей · местное время
            {files && ' · события диска и подтверждённые операции Codex показаны раздельно'}
          </div>
          <div className={chat ? 'dialogue' : 'panel log'}>
            {(chat ? rows.slice(0, limit).reverse() : rows.slice(0, limit)).map((e) => {
              const name = p.state.projects.find((x) => x.id === e.project)?.name || 'Все проекты'
              const sender =
                e.type === 'prompt'
                  ? 'Пользователь'
                  : e.type === 'assignment'
                    ? 'Руководитель → ' + (e.name || e.role)
                    : e.session
                      ? e.name || e.role || 'Руководитель'
                      : e.source
              return (
                <details
                  className={chat ? 'panel ' + (['reply', 'message'].includes(e.type) ? 'answer' : '') : ''}
                  key={e.key + e.project}
                >
                  <summary>
                    <div className="row">
                      {files ? <FileCode2 /> : prompts ? <MessagesSquare /> : <Clock3 />}
                      <small>{date(e.time)}</small>
                      <span className={e.type === 'error' ? 'danger' : 'muted'}>
                        {name} · {sender}
                      </span>
                      <b>
                        {e.title} {e.file}
                      </b>
                      {(e.localUsage || e.usage) && (
                        <span className="badge">{num((e.localUsage || e.usage)?.total)}</span>
                      )}
                    </div>
                    {prompts && <p className="clamp">{e.text || 'Текст недоступен'}</p>}
                  </summary>
                  <div className="stack">
                    <small>
                      {e.source} · {e.session || 'Без сессии'} · {e.time}
                    </small>
                    {e.text && <Text text={e.text} />}
                    {e.timing && <p>{timingText(e.timing)}</p>}
                    {(e.localUsage || e.usage) && (
                      <p>{usageText((e.localUsage || e.usage)!) || 'Расход не сообщён'}</p>
                    )}
                    {e.limits && <pre>{JSON.stringify(e.limits, null, 2)}</pre>}
                    <div className="toolbar">
                      {e.project && <button onClick={() => p.go('Проекты', e.project)}>{name}</button>}
                      {e.session && (
                        <button onClick={() => p.go('Агенты', e.project, e.session)}>Агент</button>
                      )}
                      {e.target && (
                        <button onClick={() => p.go('Агенты', e.project, e.target)}>Исполнитель</button>
                      )}
                      {e.task && <button onClick={() => p.go('Задачи', e.project, e.task)}>{e.task}</button>}
                    </div>
                  </div>
                </details>
              )
            })}
            {!rows.length && <div className="empty">Нет записей по выбранным условиям</div>}
          </div>
          {limit < rows.length && <button onClick={() => more(limit + 40)}>Показать ещё</button>}
        </>
      )}
    </div>
  )
}
export default function Sections(p: Props) {
  switch (p.page) {
    case 'Агенты':
      return <Team {...p} />
    case 'Конструктор':
      return <AgentBuilder {...p} />
    case 'Задачи':
      return <Tasks {...p} />
    case 'Настройки':
      return <Settings {...p} />
    case 'Ресурсы':
      return <Resources {...p} />
    default:
      return <Feed {...p} />
  }
}
