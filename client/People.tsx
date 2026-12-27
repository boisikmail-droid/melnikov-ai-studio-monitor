import React, { useState } from 'react'
import { UsersRound, History } from 'lucide-react'
import type { State, Project } from '../shared'
import type { Props } from './contract'
import { workers, providers } from '../workers'
import { activity } from './activity'
import './people.css'
type Studio = NonNullable<State['studio']>
export function Picker({
  studio,
  ids,
  change,
}: {
  studio: Studio
  ids: string[]
  change: (ids: string[]) => void
}) {
  const all = workers([], studio.agents)
  return (
    <div className="peoplePicker">
      <div className="row spread">
        <strong>Команда проекта · {ids.length}</strong>
        <button type="button" className="link" onClick={() => change([])}>
          Только наблюдение
        </button>
      </div>
      <div className="pickGrid">
        {providers.map(
          (source) =>
            all.some((r) => r.provider === source) && (
              <div key={source}>
                <b>
                  {source === 'qwen'
                    ? 'Qwen · локально'
                    : source === 'kimi-code'
                      ? 'Kimi Code · CLI'
                      : source === 'kimi'
                        ? 'Kimi · API'
                        : 'GPT · лимит Codex'}
                </b>
                {all
                  .filter((r) => r.provider === source)
                  .map((r) => (
                    <label key={r.id} className="pickWorker">
                      <input
                        type="checkbox"
                        checked={ids.includes(r.id)}
                        disabled={ids.length >= 8 && !ids.includes(r.id)}
                        onChange={(e) =>
                          change(e.target.checked ? [...ids, r.id] : ids.filter((k) => k !== r.id))
                        }
                      />
                      <span>
                        {r.person}
                        <small>
                          {studio.roles.find((x) => x.id === r.roleId)?.name}
                          {r.write ? ' · запись' : ''}
                        </small>
                      </span>
                    </label>
                  ))}
              </div>
            ),
        )}
      </div>
      {!all.length && (
        <div className="empty">Собственных агентов пока нет. Создайте их в разделе «Конструктор».</div>
      )}
      <small>До 8 участников. Руководитель нужен только для отдельного поручения составить план.</small>
    </div>
  )
}
export function EditTeam({
  studio,
  project,
  post,
  onSave,
}: {
  studio: Studio
  project: string
  post: Props['post']
  onSave?: () => void
}) {
  const [draft, set] = useState<string[] | null>(null),
    [busy, wait] = useState(false)
  if (!studio.control) return <small>Для изменения команды откройте start.bat.</small>
  if (!draft)
    return (
      <button type="button" onClick={() => set(studio.teams[project] || [])}>
        <UsersRound />
        Изменить команду
      </button>
    )
  return (
    <div className="stack">
      <Picker studio={studio} ids={draft} change={set} />
      <small>Изменения действуют на новые задачи. У созданных задач сохраняются прежние исполнители.</small>
      <div className="row wrap">
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={async () => {
            wait(true)
            try {
              await post('/api/studio', { action: 'team', project, roles: draft })
              set(null)
              onSave?.()
            } catch {
            } finally {
              wait(false)
            }
          }}
        >
          Сохранить команду
        </button>
        <button type="button" disabled={busy} onClick={() => set(null)}>
          Отмена
        </button>
      </div>
    </div>
  )
}
const date = (ms: number) =>
  new Date(ms).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
export function People({
  p,
  project,
  historyOnly = false,
}: {
  p: Props
  project: Project
  historyOnly?: boolean
}) {
  const studio = p.state.studio
  const [limit, more] = useState(12),
    [person, filter] = useState('')
  if (!studio) return null
  const jobs = studio.jobs.filter((j) => j.project === project.id)
  const ids = studio.teams[project.id] || []
  const roster = workers([], studio.agents).filter((r) => ids.includes(r.id))
  const events = p.events.filter((e) => e.project === project.id)
  const bySession = new Map(events.filter((e) => e.session && e.type === 'start').map((e) => [e.session, e]))
  const rows = activity(events, jobs, Date.now(), 0).rows
  const who = (r: (typeof rows)[number]) => {
    const e = bySession.get(r.session)
    return e?.workerId
      ? e.name +
          ' · ' +
          e.role +
          ' · ' +
          (e.workerId.startsWith('qwen:') ? 'Qwen' : e.workerId.startsWith('kimi:') ? 'Kimi' : 'GPT')
      : e?.name || r.role
  }
  const filtered = rows.filter((r) => !person || who(r) === person)
  const jobMap = new Map(jobs.map((j) => [j.id, j]))
  const running = new Map(
    jobs.flatMap((j) => j.steps.filter((s) => s.status === 'В работе').map((s) => [s.id, j.title] as const)),
  )
  const history = (
    <div className="stack">
      <div className="row spread wrap">
        <h3>История работы · {filtered.length}</h3>
        {!!rows.length && (
          <select
            aria-label={'История по исполнителю · ' + project.name}
            value={person}
            onChange={(e) => {
              filter(e.target.value)
              more(12)
            }}
          >
            <option value="">Все исполнители</option>
            {[...new Set(rows.map(who))].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        )}
      </div>
      {!filtered.length && <small>Пока нет запусков.</small>}
      {filtered.slice(0, limit).map((r) => (
        <button
          key={r.key}
          className="personRun"
          onClick={() => (r.job ? p.go('Студия', project.id, r.job) : p.go('Агенты', project.id, r.session))}
        >
          <span>
            <b>{who(r)}</b>
            <small>
              {date(r.from)} →{' '}
              {r.live ? 'сейчас' : r.status === 'Нет данных о завершении' ? 'нет отметки' : date(r.to)}
            </small>
          </span>
          <span>
            {r.job ? jobMap.get(r.job)?.title || r.title : r.title}
            <small>
              {r.job || 'Сеанс Desktop'} · {r.status}
            </small>
          </span>
        </button>
      ))}
      {filtered.length > limit && <button onClick={() => more(limit + 20)}>Показать ещё</button>}
    </div>
  )
  if (historyOnly) return <section className="panel stack people">{history}</section>
  return (
    <section className="panel stack people">
      <div className="row spread wrap">
        <button className="link" onClick={() => p.go('Проекты', project.id)}>
          <h2>{project.name}</h2>
        </button>
        <small>
          В команде · {ids.length}　Qwen · {roster.filter((r) => r.provider === 'qwen').length}　Kimi Code ·{' '}
          {roster.filter((r) => r.provider === 'kimi-code').length}　Kimi ·{' '}
          {roster.filter((r) => r.provider === 'kimi').length}　GPT ·{' '}
          {roster.filter((r) => r.provider === 'codex').length}
        </small>
      </div>
      <small>{project.path}</small>
      <div className="roster">
        {roster.map((r) => (
          <div key={r.id} className="worker">
            <span className={'initial ' + r.provider}>{r.person.slice(0, 1)}</span>
            <span>
              <b>{r.person}</b>
              <small>
                {studio.roles.find((x) => x.id === r.roleId)?.name} ·{' '}
                {r.provider === 'qwen'
                  ? 'Qwen'
                  : r.provider === 'kimi-code'
                    ? 'Kimi Code'
                    : r.provider === 'kimi'
                      ? 'Kimi'
                      : 'GPT'}
              </small>
              <small>{running.get(r.id) || 'Нет активных задач'}</small>
            </span>
          </div>
        ))}
      </div>
      {!ids.length && <p>Агенты не назначены. Проект доступен для наблюдения.</p>}
      <EditTeam studio={studio} project={project.id} post={p.post} />
      <details>
        <summary>
          <History /> История работы · {rows.length}
        </summary>
        {history}
      </details>
    </section>
  )
}
