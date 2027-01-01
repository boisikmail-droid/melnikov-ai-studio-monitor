import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import type { Job, Row } from '../shared'
import { TaskDisclosure } from './TaskDisclosure'
import { newestFirst, latestMeaningfulEvent, observedJobDuration, observedDuration } from './jobObservation'
import { timingText, usageText } from './economyMetrics'
import { activeJob } from './executionModels'
import { waitingForAnswer } from './questionUi'

const labels: Record<string, string> = {
  assignment: 'Задание исполнителю',
  prompt: 'Запрос к модели',
  message: 'Ответ модели',
  reply: 'Итоговый ответ',
  tool: 'Инструмент',
  file: 'Запись файла',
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
  start: 'Начало этапа',
  finish: 'Этап завершён',
  stop: 'Остановка',
  blocked: 'Заблокировано',
  error: 'Ошибка',
  task: 'Карточка задачи',
}
export function JobTimeline({ job, events, open }: { job: Job; events: Row[]; open: () => void }) {
  const [limit, setLimit] = useState(60)
  const list = events
    .filter((e) => e.project === job.project && e.task === job.id && !!labels[e.type])
    .sort(newestFirst)
  const last = list[0],
    lastAction = latestMeaningfulEvent(list),
    active = activeJob(job)
  const observed = observedJobDuration(job, list)
  return (
    <TaskDisclosure title={'Взаимодействия с моделью · ' + list.length} className="jobTimeline">
      <div className="row spread wrap">
        <small>
          <b>Новые события сверху</b> · старые загружаются ниже
        </small>
        <button className="link" onClick={open}>
          События <ArrowRight />
        </button>
      </div>
      <small className="muted">
        Наблюдаемый интервал этапов · {observedDuration(observed, active)} · Последнее событие:{' '}
        {last ? new Date(last.time).toLocaleTimeString('ru-RU') : 'нет'}
      </small>
      <small className="muted">
        Показаны зарегистрированные запросы, ответы, действия, проверки и технические интервалы. Скрытые
        рассуждения, ключи и сырые данные инструментов не отображаются. Токены — сообщённые поставщиком, не
        остаток квоты.
      </small>
      {waitingForAnswer(job) && (
        <div role="status" className="brief">
          Обращение завершено. Новые запросы к модели не выполняются до вашего ответа.
        </div>
      )}
      {active && (
        <div role="status" className="brief">
          {job.status === 'Остановка'
            ? 'Запрошена остановка; ждём завершения исполнителя.'
            : lastAction
              ? `Последнее подтверждённое действие: ${lastAction.title}. Ожидаются следующие события.`
              : 'Действие модели ещё не зарегистрировано.'}
        </div>
      )}
      {!list.length && <div className="empty">Событий модели пока нет.</div>}
      {!!list.length && (
        <div
          className="timelineScroll"
          role="region"
          aria-label="Журнал взаимодействий, новые события сверху"
          tabIndex={0}
        >
          {list.slice(0, limit).map((e) => {
            const u = e.localUsage || e.usage
            const metrics = u ? usageText(u) : ''
            const body =
              e.text &&
              [
                'assignment',
                'prompt',
                'message',
                'reply',
                'tool',
                'test',
                'blocked',
                'error',
                'question',
                'answer',
                'questionCancelled',
              ].includes(e.type)
                ? e.text
                : ''
            return (
              <article className="timelineEntry" key={e.id} data-event-id={e.id} data-event-time={e.time}>
                <div className="row spread wrap">
                  <strong>{labels[e.type]}</strong>
                  <small className="muted">{new Date(e.time).toLocaleTimeString('ru-RU')}</small>
                </div>
                <small className="muted">
                  {[
                    e.name,
                    e.model,
                    e.attempt != null ? 'попытка ' + e.attempt : '',
                    e.stageIndex != null
                      ? 'этап ' +
                        (job.plan ? (e.stageIndex === 0 ? 'планирования' : e.stageIndex) : e.stageIndex + 1)
                      : '',
                    e.stepId ? 'ход ' + e.stepId : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
                <div className="brief">
                  {e.title}
                  {e.file && e.file !== e.title ? ' · ' + e.file : ''}
                </div>
                {(e.action || e.actionStatus) && (
                  <small className="muted">{[e.action, e.actionStatus].filter(Boolean).join(' · ')}</small>
                )}
                {!!e.timing && <small>{timingText(e.timing)}</small>}
                {!!metrics && (
                  <small>
                    {e.localUsage ? 'Локальные токены · ' : 'Сообщённые токены · '}
                    {metrics}
                  </small>
                )}
                {!!body && (
                  <details>
                    <summary>Открыть текст</summary>
                    <pre>{body}</pre>
                  </details>
                )}
              </article>
            )
          })}
          {list.length > limit && (
            <button className="timelineOlder" onClick={() => setLimit((n) => n + 60)}>
              Показать предыдущие события ({list.length - limit})
            </button>
          )}
        </div>
      )}
    </TaskDisclosure>
  )
}
