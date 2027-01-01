import { channel } from '../workers'
import { providerDisclosure } from './studioFormat'
import React, { useEffect, useMemo, useState } from 'react'
import { Activity, Play, Clock3 } from 'lucide-react'
import type { Job, Task } from '../shared'
import type { Props } from './contract'
import { activity } from './activity'
import { executableJob } from './executionModels'
import { branchState, gitOf, managed, projectActive, unmergedJob } from './gitStatus'
import { projectWaiting } from './questionUi'
import { graphBusyReason } from './graphifyUi'

function elapsed(ms: number) {
  const m = Math.floor(ms / 60000)
  return m >= 60
    ? Math.floor(m / 60) + ' ч ' + (m % 60) + ' мин'
    : m
      ? m + ' мин'
      : Math.floor(ms / 1000) + ' с'
}
const active = (j: Job) => ['В работе', 'Остановка'].includes(j.status)
export default function Center({
  p,
  jobs,
  open,
  launch,
  busy,
}: {
  p: Props
  jobs: Job[]
  open: (id: string) => void
  launch: (ids: string[]) => void
  busy: boolean
}) {
  const [hours, period] = useState(24),
    [clock, tick] = useState(Date.now),
    [selected, select] = useState<string[]>([]),
    [limit, more] = useState(10)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 5000)
    return () => clearInterval(timer)
  }, [])
  const now = Math.max(
    clock,
    Date.parse(p.events[0]?.time || '') || 0,
    Date.parse(jobs[0]?.updated || '') || 0,
  )
  const windowMs = hours * 3600000,
    since = now - windowMs
  const { rows, loads } = useMemo(
    () => activity(p.events, jobs, now, since),
    [p.events, p.state.studio?.jobs, p.project, now, since],
  )
  const allJobs = p.state.studio?.jobs || []
  const planned = jobs.filter(
    (j) =>
      j.status === 'В плане' &&
      executableJob(j) &&
      (!managed(p.projects.find((x) => x.id === j.project)) || !!j.gitManaged) &&
      !gitOf(j)?.merged &&
      !projectActive(allJobs, j.project, j.id) &&
      !projectWaiting(allJobs, j.project, j.id) &&
      !unmergedJob(allJobs, j.project, j.id) &&
      !graphBusyReason(p.projects.find((x) => x.id === j.project)),
  )
  const group = planned.filter((j) => selected.includes(j.id))
  const independent = new Set(group.map((j) => j.project)).size === group.length
  const free = 4 - (p.state.studio?.jobs.filter(active).reduce((n, j) => n + (j.slots || 1), 0) || 0)
  const name = (id: string) => p.projects.find((x) => x.id === id)?.name || id
  const label = (t: number) =>
    new Date(t).toLocaleString(
      'ru-RU',
      hours > 24 ? { day: '2-digit', month: 'short' } : { hour: '2-digit', minute: '2-digit' },
    )
  const tasks = p.projects.flatMap((project) => project.tasks)
  const groups: [string, Task[]][] = [
    ['В работе', tasks.filter((t) => ['В работе', 'Остановка'].includes(t.status))],
    ['В плане', tasks.filter((t) => t.status === 'В плане')],
    ['На проверке', tasks.filter((t) => t.status === 'На проверке')],
    ['Ожидают ответа', tasks.filter((t) => t.status === 'Ожидает ответа')],
    [
      'Нужны действия',
      tasks.filter(
        (t) =>
          ['На утверждении', 'Ошибка', 'Заблокировано', 'Ожидает решения', 'Лимит токенов'].includes(
            t.status,
          ) ||
          (!t.automatic && t.status === 'Прервано'),
      ),
    ],
  ]
  function start() {
    if (!independent) return
    const list = group
      .map(
        (j) =>
          channel(j) +
          ' — ' +
          j.title +
          '\n' +
          p.projects.find((x) => x.id === j.project)?.path +
          '\n' +
          (j.steps.some((s) => s.write)
            ? 'Запись — ' +
              j.steps
                .filter((s) => s.write)
                .map((s) => s.name)
                .join(', ')
            : 'Только чтение'),
      )
      .join('\n\n')
    if (
      confirm(
        'Запустить независимые задачи одновременно?\n' +
          providerDisclosure(group) +
          '\n' +
          'Остановка не отменяет изменения.\n\n' +
          list,
      )
    )
      launch(group.map((j) => j.id))
  }
  return (
    <div className="stack">
      <div className="centerStats">
        {groups.map(([label, items]) => {
          return (
            <section className="panel" key={String(label)}>
              <div className="row spread">
                <span>{String(label)}</span>
                <strong>{items.length}</strong>
              </div>
              {items.slice(0, 3).map((j) => (
                <button
                  key={j.project + j.id}
                  className="link"
                  onClick={() =>
                    jobs.some((job) => job.id === j.id && job.project === j.project)
                      ? open(j.id)
                      : p.go('Задачи', j.project, j.id)
                  }
                >
                  {j.title} · {j.owner}
                </button>
              ))}
            </section>
          )
        })}
      </div>
      {planned.length >= 2 && (
        <section className="panel stack">
          <div className="row spread">
            <h2>Параллельный запуск</h2>
            <button
              className="primary"
              onClick={start}
              disabled={
                busy || !p.state.studio?.control || group.length < 2 || group.length > free || !independent
              }
            >
              <Play />
              Запустить вместе · {group.length}
            </button>
          </div>
          <small>
            Свободно мест — {free} из 4. Выберите независимые задачи из разных проектов. В одном проекте
            допускается только одна активная задача, включая чтение.
          </small>
          <div className="parallelList">
            {planned.map((j) => (
              <label key={j.id} className="row">
                <input
                  type="checkbox"
                  checked={selected.includes(j.id)}
                  disabled={
                    !selected.includes(j.id) &&
                    (group.length >= free || group.some((x) => x.project === j.project))
                  }
                  onChange={(e) =>
                    select(e.target.checked ? [...selected, j.id] : selected.filter((id) => id !== j.id))
                  }
                />
                <span>
                  {j.title}
                  <small>
                    {name(j.project)} · {j.steps.some((s) => s.write) ? 'Изменение файлов' : 'Только чтение'}{' '}
                    · {branchState(j)}
                  </small>
                </span>
              </label>
            ))}
          </div>
        </section>
      )}
      <div className="row spread periodRow">
        <h2>Разработка во времени</h2>
        <select
          aria-label="Период разработки"
          value={hours}
          onChange={(e) => {
            period(Number(e.target.value))
            more(10)
          }}
        >
          <option value="1">За час</option>
          <option value="24">За сутки</option>
          <option value="168">За неделю</option>
          <option value="720">За 30 дней</option>
        </select>
      </div>
      <div className="centerGrid">
        <section className="panel stack">
          <h3>
            <Clock3 /> Запуски · {rows.length}
          </h3>
          {!rows.length ? (
            <p>За этот период запусков нет. Выберите больший период или запустите задачу.</p>
          ) : (
            <>
              <div className="spanAxis">
                {[0, 1, 2, 3, 4].map((i) => (
                  <small key={i}>{i === 4 ? 'Сейчас' : label(since + (i * windowMs) / 4)}</small>
                ))}
              </div>
              <div>
                {rows.slice(0, limit).map((s) => {
                  const start = Math.max(s.from, since)
                  const color = s.live
                    ? 'var(--accent)'
                    : s.status === 'Завершён'
                      ? 'var(--blue)'
                      : 'var(--muted)'
                  return (
                    <button
                      className="spanRow"
                      key={s.key}
                      onClick={() => (s.job ? open(s.job) : p.go('Агенты', s.project, s.session))}
                    >
                      <span className="row spread">
                        <strong>{s.title}</strong>
                        <small style={{ color }}>{s.status}</small>
                      </span>
                      <small>
                        {name(s.project)} · {s.role} ·{' '}
                        {new Date(s.from).toLocaleString('ru-RU', {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}{' '}
                        · {elapsed(s.to - s.from)}
                      </small>
                      <span className="spanTrack">
                        <span
                          style={{
                            left: Math.min(99, ((start - since) * 100) / windowMs) + '%',
                            width: ((s.to - start) * 100) / windowMs + '%',
                            background: color,
                          }}
                        />
                      </span>
                    </button>
                  )
                })}
              </div>
              {limit < rows.length && <button onClick={() => more(limit + 20)}>Ещё запуски</button>}
            </>
          )}
        </section>
        <section className="panel stack">
          <h3>
            <Activity /> Загрузка по ролям
          </h3>
          {loads.length === 0 && <small>Появится после первого запуска.</small>}
          {loads.map(([role, l]) => (
            <div key={role} className="loadItem">
              <div className="row spread">
                <strong>{role}</strong>
                <span>{elapsed(l.ms)}</span>
              </div>
              <div className="barTrack">
                <div
                  style={{
                    width: (l.ms * 100) / Math.max(1, loads[0][1].ms) + '%',
                    background: 'var(--accent)',
                  }}
                />
              </div>
              <small>
                Запусков · {l.count}　Активных · {l.live}
              </small>
            </div>
          ))}
          <small>
            Сумма времени запусков за период. Параллельные сеансы считаются отдельно. Длина полосы сравнивает
            роль с самой загруженной.
          </small>
          <small>Для Desktop активность оценивается по событиям за последние 15 минут.</small>
        </section>
      </div>
    </div>
  )
}
