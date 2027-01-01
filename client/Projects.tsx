import { useState } from 'react'
import { Bot, ChevronRight, CircleAlert, Clock, FileCode2, Kanban } from 'lucide-react'
import type { Project } from '../shared'
import type { Props } from './contract'
import type { Open } from './AppDialogs'
import { agents } from './model'
import { Avatar, Status, Feed } from './Overview'
import { enabled, number, stamp, status, tokenSum } from './format'
import { People } from './People'
import { Actions, Progress } from './ProjectControls'
import { activeJob } from './executionModels'
import { ProjectGitPanel } from './GitPanels'
import { ProjectMemorySummaryPanel } from './ProjectMemory'
import { GraphifyPanel } from './GraphifyPanel'
import { graphBusyReason } from './graphifyUi'
import { managed, unmergedJob } from './gitStatus'
import { waitingForAnswer, projectWaiting } from './questionUi'
function removeBlocked(state: Props['state'], id: string) {
  return !state.studio?.control
    ? 'Нет права управления'
    : state.studio.jobs.some((j) => j.project === id && activeJob(j))
      ? 'Остановите активные задачи проекта перед удалением'
      : projectWaiting(state.studio.jobs, id)
        ? 'Сначала отмените ожидание ответа задачи'
        : unmergedJob(state.studio.jobs, id)
          ? 'Сначала завершите Git-ветку задачи слиянием'
          : graphBusyReason(state.projects.find((p) => p.id === id)) || undefined
}

type View = Props & { open: Open }
export const matchesProject = (p: Project, q: string) =>
  [p.name, p.path, ...p.stack].join(' ').toLowerCase().includes(q.trim().toLowerCase())
export default function Projects(props: View) {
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
        matchesProject(p, q) &&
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
            {projectWaiting(props.state.studio?.jobs || [], p.id) && (
              <small className="warning">Требуется ответ пользователя · проект зарезервирован</small>
            )}
            <small className="muted">
              {managed(p)
                ? 'Git · ветки задач включены'
                : p.git
                  ? 'Git обнаружен · управление не включено'
                  : 'Git · не настроен'}{' '}
              · remote в настройках проекта
            </small>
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
            <Actions p={p} post={post} open={open} removeBlocked={removeBlocked(props.state, p.id)} />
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
  const waiting = props.state.studio?.jobs.filter((j) => j.project === p.id && waitingForAnswer(j)) || []
  const current = p.tasks.filter((t) =>
    [
      'В работе',
      'На проверке',
      'Заблокировано',
      'Ожидает решения',
      'Ожидает ответа',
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
          <Actions p={p} post={post} open={open} removeBlocked={removeBlocked(props.state, p.id)} />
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
      {!!waiting.length && (
        <section className="panel stack">
          <h2>Ожидают вашего ответа · {waiting.length}</h2>
          {waiting.map((j) => (
            <div key={j.id} className="questionPreview stack">
              <strong>
                {j.title} · {j.id}
              </strong>
              <div>{j.question?.text || 'Требуется уточнение'}</div>
              <small>Генерация остановлена, проект зарезервирован.</small>
              <button type="button" className="primary" onClick={() => go('Студия', p.id, j.id)}>
                Открыть вопрос
              </button>
            </div>
          ))}
        </section>
      )}
      <section className="panel">
        <ProjectGitPanel
          project={p}
          jobs={props.state.studio?.jobs || []}
          control={!!props.state.studio?.control}
          post={post}
        />
      </section>
      <section className="panel">
        <ProjectMemorySummaryPanel
          project={p}
          control={!!props.state.studio?.control}
          edit={() => open({ kind: 'edit', p })}
        />
      </section>
      <section className="panel">
        <GraphifyPanel
          key={p.id}
          project={p}
          control={!!props.state.studio?.control}
          post={post}
          blocked={
            props.state.studio?.jobs.some(
              (j) => j.project === p.id && ['В работе', 'Остановка', 'Ожидает ответа'].includes(j.status),
            )
              ? 'Задача выполняется или ожидает ответа; операции графа отложены.'
              : undefined
          }
        />
      </section>
      <People key={p.id} p={props} project={p} historyOnly />
      <div className="dashlower">
        <div className="stack">
          <section className="panel">
            <h2>Текущая работа</h2>
            <div className="list">
              {team.map((a) => (
                <button
                  key={a.project + '/' + a.id}
                  className="feed"
                  onClick={() => go('Агенты', p.id, a.id)}
                >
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
