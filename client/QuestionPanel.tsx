import { useEffect, useRef, useState } from 'react'
import { CircleHelp, MessageSquare, Pause, Play, RefreshCw } from 'lucide-react'
import type { Job, StudioQuestion } from '../shared'
import { modelAuth } from './executionModels'
import {
  waitingForAnswer,
  emptyAnswer,
  answerLimit,
  answerInput,
  questionAnswerPayload,
  questionAnswerText,
  draftHasAnswer,
  type AnswerDraft,
} from './questionUi'

type SubmitQuestion = (data: unknown) => Promise<unknown>
const displayDraft = (d: AnswerDraft) => (d.mode === 'option' ? d.optionLabel || d.optionId : d.text)
function DraftNotice({ draft, onDismiss }: { draft: AnswerDraft; onDismiss: () => void }) {
  return (
    <div className="questionDraft stack">
      <strong>Черновик предыдущего ответа не подтверждён в этой форме</strong>
      <small>
        Вопрос изменился или уже решён. Этот черновик не будет автоматически применён к другому вопросу.
      </small>
      <div className="brief">{displayDraft(draft) || draft.text}</div>
      <button type="button" onClick={onDismiss}>
        Убрать черновик
      </button>
    </div>
  )
}
function questionStage(job: Job, q: StudioQuestion) {
  const step = job.steps[q.stepIndex]
  return {
    step,
    model: step?.model || step?.preferredModel,
    actor: [step?.person, step?.name]
      .filter(Boolean)
      .filter((value, i, all) => all.indexOf(value) === i)
      .join(' · '),
  }
}
export function QuestionPanel({
  job,
  control,
  busy,
  runReason,
  submit,
  refresh,
  spent,
}: {
  job: Job
  control: boolean
  busy: boolean
  runReason?: string
  submit: SubmitQuestion
  refresh?: () => Promise<void>
  spent: number
}) {
  const waiting = waitingForAnswer(job),
    q = waiting ? job.question : undefined
  const [draft, setDraft] = useState<AnswerDraft>(() => emptyAnswer(q?.id))
  const [previous, setPrevious] = useState<AnswerDraft>()
  const [error, setError] = useState('')
  const [requesting, wait] = useState(false)
  const lock = useRef(false)
  const draftRef = useRef(draft)
  draftRef.current = draft
  useEffect(() => {
    if (!q || draftRef.current.questionId === q.id) return
    if (draftHasAnswer(draftRef.current)) setPrevious(draftRef.current)
    setDraft(emptyAnswer(q.id))
    setError('')
  }, [q?.id])
  const current = q && draft.questionId === q.id ? draft : emptyAnswer(q?.id)
  const preserve = draftHasAnswer(draft) && (!q || draft.questionId !== q.id) ? draft : previous
  const loading = busy || requesting
  const reason = !control
    ? 'Для ответа откройте Studio через start.bat.'
    : loading
      ? 'Дождитесь завершения предыдущего действия.'
      : runReason ||
        (!q
          ? 'Не удалось получить вопрос. Обновите карточку.'
          : job.budget && spent >= job.budget
            ? 'Лимит токенов достигнут. Остановите ожидание и при необходимости измените бюджет обычным запуском.'
            : !answerInput(q, current)
              ? 'Выберите вариант или явно введите свой ответ.'
              : '')
  async function send(action: 'answer' | 'stop') {
    if (lock.current || loading || !control) return
    let data: unknown
    if (action === 'answer') {
      if (reason || !q) return
      const payload = questionAnswerPayload(job, current),
        text = questionAnswerText(q, current)
      if (!payload || !text) return
      const { actor, model } = questionStage(job, q)
      const ask =
        'Продолжить задачу ' +
        job.id +
        '?\nВопрос: ' +
        q.text +
        '\nОтвет: ' +
        text +
        '\nИсполнитель: ' +
        (actor || 'этап ' + (q.stepIndex + 1)) +
        '\nМодель: ' +
        (model || 'не указана') +
        (model ? ' · ' + modelAuth(model) : '') +
        '\nБудет новый запрос к той же модели в прежней роли. Он может расходовать токены/лимит подписки. ' +
        (job.plan && !job.plan.approved ? 'План всё равно нужно будет отдельно утвердить. ' : '') +
        'Файлы проекта и разрешения не сбрасываются.'
      if (!confirm(ask)) return
      data = payload
    } else {
      if (!waiting) return
      if (
        !confirm(
          'Отменить ожидание ответа и остановить задачу ' +
            job.id +
            '? Модель не продолжит работу. Уже внесённые изменения и расход сохранятся.',
        )
      )
        return
      data = { action: 'stop', id: job.id, confirm: true }
    }
    lock.current = true
    wait(true)
    setError('')
    try {
      await submit(data)
      setDraft(emptyAnswer(q?.id))
      setPrevious(undefined)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Действие не подтверждено.')
      // Reload the authoritative question without silently retrying or losing
      // an unsent answer. A different question gets a fresh blank form.
      await refresh?.().catch(() => {})
    } finally {
      lock.current = false
      wait(false)
    }
  }
  if (!waiting) {
    return preserve ? (
      <DraftNotice
        draft={preserve}
        onDismiss={() => {
          setDraft(emptyAnswer())
          setPrevious(undefined)
          setError('')
        }}
      />
    ) : null
  }
  const stage = q ? questionStage(job, q) : undefined
  const files = stage?.step?.files || []
  return (
    <section className="questionPanel stack" aria-label="Запрос решения пользователю">
      <div className="row spread wrap">
        <h3>
          <CircleHelp size={18} /> Ожидает ответа
        </h3>
        <button type="button" disabled={loading} onClick={() => void refresh?.()}>
          <RefreshCw size={14} /> Обновить карточку
        </button>
      </div>
      <div className="questionState" role="status">
        Модель завершила обращение и не генерирует ответ, пока вы не решите вопрос. Проект зарезервирован до
        ответа или отмены; новые задачи и Git-операции недоступны.
      </div>
      {q ? (
        <>
          <small className="muted">
            Этап {q.stepIndex + 1} · {stage?.actor || 'Исполнитель'} · попытка {q.attempt} ·{' '}
            {stage?.model || 'Модель не указана'} · {new Date(q.askedAt).toLocaleString('ru-RU')}
          </small>
          <strong className="questionText">{q.text}</strong>
          {q.reason && <div className="brief">{q.reason}</div>}
          {job.plan && !job.plan.approved && (
            <small>
              Ответ возвращает руководителя к составлению плана. Утверждение плана остаётся отдельным
              действием.
            </small>
          )}
          {files.length > 0 && (
            <div className="warning brief">
              Уже записаны файлы: {files.join(', ')}. Они не откатываются автоматически; проверьте частичный
              результат.
            </div>
          )}
          {job.git?.taskBranch && (
            <small className="muted">
              Ветка задачи: {job.git.taskBranch} → {job.git.baseBranch}. Commit/Merge/Push заблокированы до
              ответа или отмены.
            </small>
          )}
          {control ? (
            <fieldset className="questionOptions" disabled={loading || !!runReason}>
              <legend>Выберите ровно один ответ</legend>
              {q.options.map((option) => (
                <label key={option.id} className="questionOption row">
                  <input
                    type="radio"
                    name={'question-' + job.id + '-' + q.id}
                    checked={current.mode === 'option' && current.optionId === option.id}
                    onChange={() =>
                      setDraft({ ...current, mode: 'option', optionId: option.id, optionLabel: option.label })
                    }
                  />
                  <span>{option.label}</span>
                </label>
              ))}
              <label className="questionOption row">
                <input
                  type="radio"
                  name={'question-' + job.id + '-' + q.id}
                  checked={current.mode === 'text'}
                  onChange={() => setDraft({ ...current, mode: 'text', optionId: '', optionLabel: '' })}
                />{' '}
                Свой ответ
              </label>
              {current.mode === 'text' && (
                <label>
                  Ваш ответ · {current.text.length} / {answerLimit}
                  <textarea
                    maxLength={answerLimit}
                    rows={3}
                    value={current.text}
                    placeholder="Уточните только то, что нужно исполнителю"
                    onChange={(e) => setDraft({ ...current, text: e.target.value })}
                  />
                </label>
              )}
            </fieldset>
          ) : (
            <div className="stack">
              <b>Предложенные варианты</b>
              {q.options.map((o) => (
                <div className="brief" key={o.id}>
                  {o.label}
                </div>
              ))}
              <small>Свой ответ также допускается в авторизованной вкладке.</small>
            </div>
          )}
        </>
      ) : (
        <small role="alert" className="danger">
          Вопрос пока не получен. Обновите карточку; не запускайте задачу повторно.
        </small>
      )}
      {control && (
        <div className="row wrap">
          <button type="button" className="primary" disabled={!!reason} onClick={() => void send('answer')}>
            <Play /> Продолжить задачу
          </button>
          <button type="button" disabled={loading} onClick={() => void send('stop')}>
            <Pause /> Остановить ожидание
          </button>
        </div>
      )}
      {reason && <small className="muted">{reason}</small>}
      {error && (
        <small role="alert" className="danger">
          {error} Ответ не будет повторно отправлен автоматически.
        </small>
      )}
      {preserve && (
        <DraftNotice
          draft={preserve}
          onDismiss={() => {
            setPrevious(undefined)
            if (draft.questionId !== q?.id) setDraft(emptyAnswer(q?.id))
          }}
        />
      )}
      <small className="muted">
        Не указывайте пароли, токены или персональные данные. Продолжение может использовать подписочный
        лимит. Остановка не отменяет записанные файлы и расход.
      </small>
    </section>
  )
}

export function QuestionHistory({ job }: { job: Job }) {
  const records = job.steps.flatMap((step, index) =>
    (step.questions || []).filter((r) => !!r.answer || !!r.cancelledAt).map((r) => ({ step, index, ...r })),
  )
  if (!records.length) return null
  return (
    <section className="panel stack questionHistory">
      <h3>
        <MessageSquare size={16} /> История уточнений · {records.length}
      </h3>
      {records.map(({ step, index, question, answer, cancelledAt }) => (
        <details key={question.id} className="questionHistoryEntry">
          <summary>
            Этап {index + 1} · {step.person && step.person !== step.name ? step.person + ' · ' : ''}
            {step.name} · попытка {question.attempt} · {answer ? 'Ответ получен' : 'Отменён'}
          </summary>
          <strong>{question.text}</strong>
          <small className="muted">Задан {new Date(question.askedAt).toLocaleString('ru-RU')}</small>
          {question.reason && <div>{question.reason}</div>}
          {answer ? (
            <div className="brief">
              <b>Ответ пользователя:</b> {answer.text}
              <br />
              <small>
                {new Date(answer.answeredAt).toLocaleString('ru-RU')}
                {answer.optionId ? ' · выбран вариант' : ' · свой ответ'}
              </small>
            </div>
          ) : (
            <small className="warning">
              Ожидание отменено {new Date(cancelledAt!).toLocaleString('ru-RU')}. Модель не продолжена на
              основании этого вопроса.
            </small>
          )}
        </details>
      ))}
    </section>
  )
}
