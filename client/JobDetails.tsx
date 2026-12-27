import { ArrowRight, Bot, Check, Clock3, Pause, Play, RotateCcw } from 'lucide-react'
import type { Job } from '../shared'
import type { Props } from './contract'
import { channel } from '../workers'
import { JobPulse } from './WorkNow'
import { maxBudget, validBudgetExtension, badge, fmt, duration } from './studioFormat'

type Extension = { id: string; value: string }
interface DetailProps {
  j: Job
  p: Props
  control: boolean
  busy: boolean
  note: string
  N: (note: string) => void
  extension: Extension
  extend: (value: Extension) => void
  name: (id: string) => string | undefined
  run: (j: Job) => void
  budgetUpdate: (j: Job) => { budget?: number }
  submit: (data: unknown, success?: () => void) => Promise<void>
}

export default function JobDetails({
  j,
  p,
  control,
  busy,
  note,
  N,
  extension,
  extend,
  name,
  run,
  budgetUpdate,
  submit,
}: DetailProps) {
  const spent = j.steps.reduce((n, s) => n + (s.tokens || 0), j.priorSupervisionTokens || 0)
  const limited = j.status === 'Лимит токенов'
  const next = extension.id === j.id ? extension.value : ''
  const cannotResume = limited && !validBudgetExtension(next, spent)
  const unmetered = [...j.steps, ...(j.plan?.pool || [])].some(
    (s) => (s.provider || j.provider) === 'kimi-code',
  )
  const active = j.status === 'В работе' || j.status === 'Остановка'
  const planning = !!j.plan && !j.plan.approved
  const rework = ['На проверке', 'Заблокировано'].includes(j.status)
  const events = p.events.filter((e) => e.project === j.project && e.task === j.id)
  const timed = events.filter((e) => e.type === 'start')
  const first = Date.parse(timed.at(-1)?.time || j.created)
  const end = active ? Date.now() : Date.parse(j.updated)
  const total = Math.max(end - first, 1)
  return (
    <div className="stack">
      <section className="panel stack">
        <div className="row spread">
          <span className="muted">
            {name(j.project)} · {j.id} · {channel(j)}
          </span>
          <b style={{ color: badge(j.status) }}>{j.status}</b>
        </div>
        <JobPulse job={j} events={events} />
        <div className="brief">{j.description}</div>
        <div className="toolbar muted">
          <Bot />
          {j.steps
            .filter((s) => s.status === 'В работе')
            .map((s) => s.name)
            .join(', ') || j.steps[j.index].name}
          <Clock3 />
          {new Date(j.created).toLocaleString('ru-RU')} ·{' '}
          {j.steps.some((s) => s.tokens != null) ? fmt(spent) + ' токенов' : 'Расход пока неизвестен'}
        </div>
        <div className="loadItem">
          <div className="row spread">
            <span>
              {j.mode || 'Без режима'}
              {j.steps[0].supervision ? ' · проверка руководителем после каждого этапа' : ''}
            </span>
            <span>
              {j.budget ? 'Бюджет · ' + fmt(spent) + ' из ' + fmt(j.budget) : 'Без ограничения токенов'}
            </span>
          </div>
          {!!j.budget && (
            <progress aria-label="Использование бюджета" value={Math.min(spent, j.budget)} max={j.budget} />
          )}
        </div>
        {unmetered && (
          <small className="muted">
            Kimi Code CLI не сообщает токены: его расход не входит в бюджет задачи.
          </small>
        )}
        {limited && control && (
          <label>
            Новый общий бюджет
            <input
              type="number"
              min={0}
              max={maxBudget}
              value={next}
              placeholder={'0 или больше ' + fmt(spent)}
              onChange={(e) => extend({ id: j.id, value: e.target.value })}
            />
            <small className="muted">
              Укажите сумму за всю задачу с учётом потраченных токенов; 0 снимает ограничение.{' '}
              {planning ? 'Потребуется повторный анализ проекта.' : ''}
            </small>
          </label>
        )}

        {j.plan?.report && (
          <div className="stack">
            <h3>Итоговый отчёт</h3>
            <div className="brief">{j.plan.report}</div>
          </div>
        )}
        {planning && !active && (
          <div className="stack">
            {j.status === 'На утверждении' && (
              <>
                <h3>Предложенный план</h3>
                <p>{j.steps[0].result}</p>
                {j.steps.slice(1).map((s, i) => (
                  <div className="stage" key={i}>
                    <strong>
                      {i + 1}. {s.name}
                    </strong>
                    <div>{s.assignment}</div>
                    <small>
                      {s.write ? 'Изменение файлов' : 'Только чтение'} ·{' '}
                      {s.after?.length ? 'После шагов ' + s.after.join(', ') : 'Без зависимостей'}
                    </small>
                    <details>
                      <summary>Инструкция роли</summary>
                      <div className="brief">{s.instruction}</div>
                    </details>
                  </div>
                ))}
                <small>
                  {j.provider === 'qwen'
                    ? 'Этапы Qwen идут по очереди на этом компьютере.'
                    : j.provider === 'kimi-code'
                      ? 'Этапы Kimi Code идут через локальный CLI: файлы, команды и тесты доступны исполнителям.'
                      : j.provider === 'kimi'
                        ? 'Этапы Kimi идут по очереди через API.'
                        : 'Этапы запускаются с учётом зависимостей.'}{' '}
                  После утверждения запустится весь план.
                </small>
              </>
            )}
            {control && (
              <>
                <textarea
                  aria-label="Замечания к плану"
                  placeholder="Что изменить в плане?"
                  maxLength={2000}
                  value={note}
                  onChange={(e) => N(e.target.value)}
                />
                <div className="toolbar">
                  {j.status === 'На утверждении' && (
                    <button className="primary" disabled={busy || !!note.trim()} onClick={() => run(j)}>
                      <Play />
                      Утвердить и запустить
                    </button>
                  )}
                  <button
                    disabled={busy || cannotResume}
                    onClick={() => {
                      if (
                        confirm(
                          (j.steps[0].provider || j.provider) === 'qwen'
                            ? 'Повторить анализ локально в Qwen?'
                            : (j.steps[0].provider || j.provider) === 'kimi-code'
                              ? 'Повторить анализ через Kimi Code CLI?'
                              : (j.steps[0].provider || j.provider) === 'kimi'
                                ? 'Повторить анализ через Kimi API?'
                                : 'Повторно изучить проект без записи и составить новый план? Будет использован лимит Codex.',
                        )
                      )
                        void submit(
                          { action: 'replan', id: j.id, confirm: true, note, ...budgetUpdate(j) },
                          () => {
                            N('')
                            extend({ id: '', value: '' })
                          },
                        )
                    }}
                  >
                    Пересмотреть план
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        {control && j.status !== 'Готово' && (!planning || active) && (
          <>
            {!active && j.status !== 'В плане' && (
              <textarea
                placeholder={rework ? 'Что доработать?' : 'Уточнение для продолжения (необязательно)'}
                value={note}
                maxLength={2000}
                onChange={(e) => N(e.target.value)}
              />
            )}
            <div className="toolbar">
              {j.status === 'На проверке' && (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => submit({ action: 'accept', id: j.id })}
                >
                  <Check />
                  Принять работу
                </button>
              )}
              {active ? (
                <button
                  disabled={busy || j.status === 'Остановка'}
                  onClick={() => submit({ action: 'stop', id: j.id })}
                >
                  <Pause />
                  Остановить
                </button>
              ) : (
                <button
                  className={rework ? '' : 'primary'}
                  disabled={busy || cannotResume || (rework && !note.trim())}
                  onClick={() => run(j)}
                >
                  {rework ? <RotateCcw /> : <Play />}
                  {rework ? 'На доработку' : j.status === 'В плане' ? 'Запустить' : 'Продолжить'}
                </button>
              )}
            </div>
          </>
        )}
      </section>
      <section className="panel stack">
        <div className="row spread">
          <h2>Ход работы</h2>
          <button className="link" onClick={() => p.go('События', j.project, j.id)}>
            События <ArrowRight />
          </button>
        </div>
        {timed.length > 0 && (
          <div className="runChart">
            {timed
              .slice()
              .reverse()
              .map((e) => {
                const stop = events.find(
                  (x) => x.session === e.session && ['stop', 'finish'].includes(x.type),
                )
                const x = Math.max(0, (100 * (Date.parse(e.time) - first)) / total)
                const width = Math.max(
                  1,
                  (100 * ((stop ? Date.parse(stop.time) : end) - Date.parse(e.time))) / total,
                )
                return (
                  <div className="barRow" key={e.id}>
                    <small>{e.name}</small>
                    <div
                      className="barTrack"
                      title={new Date(e.time).toLocaleTimeString() + ' · ' + duration(e.time, stop?.time)}
                    >
                      <div
                        style={{
                          marginLeft: x + '%',
                          width: width + '%',
                          background:
                            stop?.type === 'stop' ? 'var(--yellow)' : stop ? 'var(--blue)' : 'var(--accent)',
                        }}
                      />
                    </div>
                    <small>{duration(e.time, stop?.time)}</small>
                  </div>
                )
              })}
          </div>
        )}
        {(planning ? j.steps.slice(0, 1) : j.steps).map((s, i) => (
          <div className="stage" key={i}>
            <div className="row spread">
              <b>
                {s.supervision === 'review'
                  ? 'Проверка · ' + s.name
                  : j.plan && !i
                    ? 'Планирование'
                    : (j.plan ? i : i + 1) + '. ' + s.name}
              </b>
              <span style={{ color: badge(s.status) }}>{s.status}</span>
            </div>
            <small className="muted">
              {s.finalReview && 'Финальная приёмка · '}
              {s.write ? 'Можно изменять файлы' : 'Только чтение'}
              {s.model && ' · ' + s.model}
              {s.tokens != null && ' · ' + fmt(s.tokens) + ' токенов'}
            </small>
            {s.assignment && <div>{s.assignment}</div>}
            {s.result ? <div className="brief">{s.result}</div> : <div>{s.summary || s.instruction}</div>}
            {!!s.session && (
              <button className="link" onClick={() => p.go('Агенты', j.project, s.session)}>
                Карточка исполнителя <ArrowRight />
              </button>
            )}
          </div>
        ))}
      </section>
      <section className="panel stack">
        <h2>Последние действия</h2>
        {events
          .filter((e) => !['usage', 'limits'].includes(e.type))
          .slice(0, 10)
          .map((e) => (
            <div key={e.id}>
              <small className="muted">
                {new Date(e.time).toLocaleTimeString()} · {e.name}
              </small>
              <div>{e.type === 'message' ? e.text || e.title : e.file || e.title}</div>
            </div>
          ))}
      </section>
    </div>
  )
}
