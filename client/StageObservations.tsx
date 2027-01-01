import { useEffect, useState } from 'react'
import type { Job, Row } from '../shared'
import { stageAttempts, observedDuration } from './jobObservation'
import { badge } from './studioFormat'

const clock = (ms?: number) =>
  ms === undefined
    ? '—'
    : new Date(ms).toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
export function StageObservations({ job, events }: { job: Job; events: Row[] }) {
  const live = ['В работе', 'Остановка'].includes(job.status)
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    if (!live) return
    tick(Date.now())
    const t = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(t)
  }, [job.id, live])
  const rows = stageAttempts(job, events, now)
  return (
    <section className="stack stageObservations" aria-label="Этапы и попытки">
      <h3>Этапы и попытки</h3>
      <small className="muted">
        Фактические отметки начала и окончания этапов/сеансов. Интервалы могут включать подготовку, ожидание и
        инструменты; это не время скрытого рассуждения или генерации. Если отметки нет, длительность
        неизвестна.
      </small>
      {!rows.length && <small>Нет этапов или зарегистрированных попыток.</small>}
      <div className="stageAttemptList">
        {rows.map((r) => (
          <article
            className="stageAttempt"
            key={r.key}
            data-stage={r.stage ?? 'unknown'}
            data-attempt={r.attempt ?? 'unknown'}
          >
            <div className="row spread wrap">
              <b>
                {r.stage === undefined
                  ? 'Этап не установлен'
                  : job.plan && r.stage === 0
                    ? 'Планирование'
                    : 'Этап ' + (job.plan ? r.stage : r.stage + 1)}{' '}
                · {r.worker}
              </b>
              <span className="badge" style={{ color: badge(r.status) }}>
                {r.status}
              </span>
            </div>
            <div className="row spread wrap">
              <small>
                {r.attempt === undefined ? 'Попытка не подтверждена' : 'Попытка ' + r.attempt} ·{' '}
                {r.source === 'card' ? 'по карточке' : r.from !== undefined ? 'по журналу' : 'нет отметок'}
              </small>
              <strong className="observedDuration">{observedDuration(r.ms, r.live)}</strong>
            </div>
            <small className="muted">
              Начало: {clock(r.from)} · {r.live ? 'Наблюдается сейчас' : 'Окончание: ' + clock(r.to)}
            </small>
          </article>
        ))}
      </div>
    </section>
  )
}
