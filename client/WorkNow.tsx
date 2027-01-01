import React, { useEffect, useState } from 'react'
import type { Job, Row } from '../shared'
import type { Props } from './contract'
import { acceptanceConfirmed, acceptanceLabel } from './acceptanceUi'
import { waitingForAnswer } from './questionUi'
import { currentStageActivity } from './jobObservation'

const running = (j: Job) => ['В работе', 'Остановка'].includes(j.status)
export function JobPulse({ job: j, events, open }: { job: Job; events: Row[]; open?: () => void }) {
  const live = running(j)
  const waiting = waitingForAnswer(j)
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    if (!live) return
    tick(Date.now())
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live, j.id])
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
  const last = Math.max(
    Date.parse(j.updated),
    ...events
      .filter((e) => e.task === j.id && e.project === j.project)
      .map((e) => Date.parse(e.time))
      .filter(Number.isFinite),
  )
  const elapsed = Math.max(0, Math.floor((Math.max(now, last) - last) / 1000))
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
            {waiting ? 'Открыть вопрос' : 'Открыть задачу'}
          </button>
        )}
      </div>
      {waiting && (
        <div className="questionPreview warning" role="status">
          <b>Требуется ваш ответ. Модель не выполняется.</b>
          {open && j.question?.text && <div>{j.question.text}</div>}
        </div>
      )}
      {live &&
        steps.map((s) => {
          const index = j.steps.indexOf(s),
            observed = currentStageActivity(j, index, events)
          return (
            <div key={index}>
              <b>{s.person || s.name}</b> · Последнее действие: {observed?.title || 'ещё не зарегистрировано'}{' '}
              · попытка {s.attempt}
            </div>
          )
        })}
      <div className="muted">
        {j.steps.filter((s) => s.status === 'Завершён').length} из {j.steps.length} этапов завершено ·{' '}
        {live ? 'Обновление ' + elapsed + ' с назад' : new Date(j.updated).toLocaleString('ru-RU')}
      </div>
      {live && j.status === 'Остановка' && <span>Запрошена остановка; файлы не откатываются.</span>}
      {live && j.status !== 'Остановка' && elapsed >= 90 && (
        <span>Давно нет новых событий. Ожидаем подтверждение от OpenCode.</span>
      )}
      {j.error && (
        <span role="alert" className="danger brief">
          {j.error}
        </span>
      )}
      {files.length > 0 && <div>Запись в файлы · {files.join(', ')}</div>}
      {j.acceptance && (
        <div className="acceptancePulse">
          HTML/JS · {acceptanceLabel(j)} · цикл {j.acceptance.attempts}/{j.acceptance.maxAttempts}
        </div>
      )}
      {j.status === 'На проверке' && (
        <div>
          {j.acceptance
            ? acceptanceConfirmed(j)
              ? 'Зафиксированные функциональные сценарии прошли локальную проверку.'
              : 'Функциональный результат не подтверждён.'
            : j.steps.some((s) => s.typeChecked)
              ? 'Проверка типов пройдена.'
              : j.steps.some((s) => s.checks?.length)
                ? 'Автоматические проверки перечислены в задаче; поведение приложения не подтверждено.'
                : 'Автоматические проверки не подтверждены.'}{' '}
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
  const waiting = jobs.filter(waitingForAnswer)
  if (!jobs.length) return null
  return (
    <section className="panel workNow">
      <strong role="status">
        {active.length ? 'В работе · ' + active.length : 'Сейчас нет активных задач студии'}
        {waiting.length > 0 && ' · Ожидают ответа: ' + waiting.length}
      </strong>
      {(active.length || waiting.length ? [...waiting, ...active] : jobs.slice(0, 1)).map((j) => (
        <JobPulse key={j.id} job={j} events={p.events} open={() => open(j)} />
      ))}
    </section>
  )
}
