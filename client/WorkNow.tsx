import React from 'react'
import type { Job, Row } from '../shared'
import type { Props } from './contract'

const running = (j: Job) => ['В работе', 'Остановка'].includes(j.status)
export function JobPulse({ job: j, events, open }: { job: Job; events: Row[]; open?: () => void }) {
  const live = running(j)
  const sessions = new Set(j.steps.map((s) => s.session).filter(Boolean))
  const files = [
    ...new Set(
      events
        .filter(
          (e) =>
            e.task === j.id &&
            e.project === j.project &&
            e.type === 'file' &&
            e.file &&
            sessions.has(e.session),
        )
        .map((e) => e.file),
    ),
  ]
  const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(j.updated)) / 1000))
  const steps = j.steps.filter((s) => s.status === 'В работе')
  return (
    <div className="jobPulse">
      <div className="row spread">
        {open ? (
          <strong>
            {j.title} · {j.status}
          </strong>
        ) : (
          <h2>{j.title}</h2>
        )}
        {open && (
          <button className="link" onClick={open}>
            Открыть задачу
          </button>
        )}
      </div>
      {live &&
        steps.map((s) => (
          <div key={s.session || s.id}>
            <b>{s.person || s.name}</b> · {s.summary || 'Запуск'} · попытка {s.attempt}
          </div>
        ))}
      <div className="muted">
        {j.steps.filter((s) => s.status === 'Завершён').length} из {j.steps.length} этапов завершено ·{' '}
        {live ? 'Обновление ' + elapsed + ' с назад' : new Date(j.updated).toLocaleString('ru-RU')}
      </div>
      {live && elapsed >= 90 && <span>Давно нет новых событий. Ожидаем ответ исполнителя.</span>}
      {j.error && <span className="danger">{j.error}</span>}
      {files.length > 0 && <div>Запись в файлы · {files.join(', ')}</div>}
      {j.status === 'На проверке' && (
        <div>
          {j.steps.some((s) => s.typeChecked)
            ? 'Проверка типов пройдена.'
            : 'Автоматическая проверка типов не подтверждена.'}{' '}
          Проверьте результат перед приёмкой. Изменения в исходниках сами по себе не обновляют запущенное
          приложение.
        </div>
      )}
    </div>
  )
}
export function WorkNow({ p, open }: { p: Props; open: (job: Job) => void }) {
  const jobs = p.state.studio?.jobs.filter((j) => !p.project || p.project === j.project) || []
  const active = jobs.filter(running)
  if (!jobs.length) return null
  return (
    <section className="panel workNow">
      <strong role="status">
        {active.length ? 'В работе · ' + active.length : 'Сейчас нет активных задач студии'}
      </strong>
      {(active.length ? active : jobs.slice(0, 1)).map((j) => (
        <JobPulse key={j.id} job={j} events={p.events} open={() => open(j)} />
      ))}
    </section>
  )
}
