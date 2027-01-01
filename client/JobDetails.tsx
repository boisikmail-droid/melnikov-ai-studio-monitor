import { useState, useRef } from 'react'
import { ArrowRight, Bot, Check, Clock3, FolderOpen, Pause, Play, RotateCcw, Trash2 } from 'lucide-react'
import { isOpenCodeProvider, localProvider, retryableAuthStage, type Job } from '../shared'
import type { Props } from './contract'
import { channel, sourceName } from '../workers'
import { JobPulse } from './WorkNow'
import { StageEconomy } from './StageEconomy'
import { JobTimeline } from './JobTimeline'
import { JobGitPanel } from './GitPanels'
import { TaskMemory } from './ProjectMemory'
import { TaskSkills, SkillSummary } from './SkillsLibrary'
import { TaskGraphify, GraphRefreshView } from './GraphifyPanel'
import { graphBusyReason } from './graphifyUi'
import { QuestionPanel, QuestionHistory } from './QuestionPanel'
import { waitingForAnswer, projectWaiting } from './questionUi'
import { gitOf, managed, projectActive, unmergedJob } from './gitStatus'
import { executableJob, legacyJobReason } from './executionModels'
import { OpenCodeConnections } from './OpenCodeConnections'
import { jobAuthIssue } from './opencodeAuthUi'
import { TaskDisclosure, TaskDisclosureContext, type DisclosureCommand } from './TaskDisclosure'
import { StageObservations } from './StageObservations'
import { AcceptanceDetails } from './AcceptancePanel'
import { acceptanceConfirmed } from './acceptanceUi'
import { TaskRoleSnapshots } from './TaskRoleSnapshots'
import { DiscardTaskPanel } from './DiscardTaskPanel'
import { canDiscardTask, type DiscardResult } from './discardTaskUi'
import {
  kimiCliBudgetWarning,
  openCodeWarning,
  maxBudget,
  validBudgetExtension,
  badge,
  fmt,
  providerDisclosure,
  planEconomyWarnings,
} from './studioFormat'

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
  submit: (data: unknown, success?: (result: { id: string }) => void) => Promise<void>
  submitQuestion: (data: unknown) => Promise<unknown>
  openJob: (id: string) => void
  discarded: (job: Job, result: DiscardResult) => void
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
  submitQuestion,
  openJob,
  discarded,
}: DetailProps) {
  const binding = gitOf(j)
  const projectModel = p.projects.find((x) => x.id === j.project)
  const oldCard = managed(projectModel) && !j.gitManaged
  const activeOther = projectActive(p.state.studio?.jobs || [], j.project, j.id)
  const unmergedOther = unmergedJob(p.state.studio?.jobs || [], j.project, j.id)
  const waitingOther = projectWaiting(p.state.studio?.jobs || [], j.project, j.id)
  const graphBusy = graphBusyReason(projectModel)
  const discardRunReason = oldCard
    ? 'Старая карточка не переводится на Git автоматически. Создайте новую задачу.'
    : binding?.merged
      ? 'Ветка уже слита. Для дальнейших изменений создайте новую задачу.'
      : activeOther
        ? 'В этом проекте уже работает ' + activeOther.id + '.'
        : waitingOther
          ? 'Сначала ответьте на вопрос задачи ' + waitingOther.id + '.'
          : unmergedOther
            ? 'Сначала завершите ветку ' +
              unmergedOther.id +
              (canDiscardTask(unmergedOther) ? ' или удалите её карточку без слияния.' : '.')
            : graphBusy
  const gitRunReason = binding?.discardPending
    ? 'Незавершённое удаление: завершите операцию «Удалить задачу без слияния».'
    : discardRunReason
  const executable = executableJob(j) && !binding?.merged
  const spent = j.steps.reduce((n, s) => n + (s.tokens || 0), j.priorSupervisionTokens || 0)
  const localSpent = j.steps.reduce(
    (n, s) => n + (localProvider(s.provider || j.provider, s.model || s.preferredModel) ? s.tokens || 0 : 0),
    0,
  )
  const limited = j.status === 'Лимит токенов'
  const next = extension.id === j.id ? extension.value : ''
  const cannotResume = limited && !validBudgetExtension(next, spent)
  const unmetered = [...j.steps, ...(j.plan?.pool || [])].some(
    (s) => (s.provider || j.provider) === 'kimi-code',
  )
  const openCode = [...j.steps, ...(j.plan?.pool || [])].some((s) =>
    isOpenCodeProvider(s.provider || j.provider),
  )
  const active = j.status === 'В работе' || j.status === 'Остановка'
  const waiting = waitingForAnswer(j)
  const planning = !!j.plan && !j.plan.approved
  const rework = ['На проверке', 'Заблокировано'].includes(j.status)
  const acceptanceEnded = !!j.acceptance && (j.acceptance.status === 'passed' || !!j.acceptance.stopReason)
  const authIssue = jobAuthIssue(j)
  const authRetry = !acceptanceEnded && !!authIssue && retryableAuthStage(j)
  const authTimeout = authIssue?.reason === 'timeout'
  const authStage = j.steps[j.index]
  const retryLock = useRef(false)
  async function retryAuth() {
    if (
      !control ||
      busy ||
      retryLock.current ||
      !authRetry ||
      !executable ||
      gitRunReason ||
      (j.budget && spent >= j.budget)
    )
      return
    if (
      !confirm(
        'Повторить только этот этап через ' +
          (authStage.preferredModel || authStage.model) +
          '? Завершённые этапы, ветка, команда и бюджет сохранятся. Новый вход не запускается. Повтор может расходовать лимит модели.',
      )
    )
      return
    retryLock.current = true
    try {
      await submit({
        action: 'retryAuth',
        id: j.id,
        stepIndex: j.index,
        attempt: authStage.attempt,
        confirm: true,
      })
    } finally {
      retryLock.current = false
    }
  }
  const events = p.events.filter((e) => e.project === j.project && e.task === j.id)
  const [disclosure, setDisclosure] = useState<DisclosureCommand>({ revision: 0, action: 'expand' })
  const [folderBusy, setFolderBusy] = useState(false),
    [folderMessage, setFolderMessage] = useState('')
  const folderLock = useRef(false)
  async function openFolder() {
    if (!control || folderLock.current || !projectModel || j.status !== 'На проверке') return
    folderLock.current = true
    setFolderBusy(true)
    setFolderMessage('')
    try {
      const result = await p.post('/api/open-project-folder', { project: j.project, confirm: true })
      if (result?.ok !== true) throw Error('Проводник не подтвердил открытие папки.')
      setFolderMessage('Папка проекта открыта в Проводнике.')
    } catch (e) {
      setFolderMessage(e instanceof Error ? e.message : 'Не удалось открыть папку проекта.')
    } finally {
      folderLock.current = false
      setFolderBusy(false)
    }
  }
  return (
    <TaskDisclosureContext.Provider value={disclosure}>
      <div className="stack jobDetails">
        <section className="panel stack">
          <div className="row spread">
            <span className="muted">
              {name(j.project)} · {j.id} · {channel(j)}
            </span>
            <b style={{ color: badge(j.status) }}>{j.status}</b>
          </div>
          <JobPulse job={j} events={events} />
          <div className="row wrap detailToggles">
            <button
              type="button"
              className="link"
              onClick={() => setDisclosure((d) => ({ revision: d.revision + 1, action: 'collapse' }))}
            >
              Свернуть подробности
            </button>
            <button
              type="button"
              className="link"
              onClick={() => setDisclosure((d) => ({ revision: d.revision + 1, action: 'expand' }))}
            >
              Развернуть подробности
            </button>
          </div>
          {!executable && (
            <small className="warning">{binding?.merged ? gitRunReason : legacyJobReason}</small>
          )}
          {gitRunReason && !binding?.merged && <small className="warning">{gitRunReason}</small>}
          <TaskDisclosure title="Описание, режим и бюджет" nested className="taskDescription">
            <div className="brief">{j.description}</div>
            <div className="toolbar muted">
              <Bot />
              {j.steps
                .filter((s) => s.status === 'В работе')
                .map((s) => s.name)
                .join(', ') ||
                j.steps[j.index]?.name ||
                '—'}
              <Clock3 />
              {new Date(j.created).toLocaleString('ru-RU')} ·{' '}
              {j.steps.some((s) => s.tokens != null) ? fmt(spent) + ' токенов' : 'Расход пока неизвестен'}
            </div>
            <div className="loadItem">
              <div className="row spread">
                <span>
                  {j.mode || 'Без режима'}
                  {j.steps[0]?.supervision ? ' · проверка руководителем после каждого этапа' : ''}
                </span>
                <span>
                  {j.budget ? 'Бюджет · ' + fmt(spent) + ' из ' + fmt(j.budget) : 'Без ограничения токенов'}
                </span>
              </div>
              {!!j.budget && (
                <progress
                  aria-label="Использование бюджета"
                  value={Math.min(spent, j.budget)}
                  max={j.budget}
                />
              )}
              {localSpent > 0 && (
                <small className="muted">В том числе локальные токены — {fmt(localSpent)}.</small>
              )}
            </div>
            {unmetered && <small className="danger">{kimiCliBudgetWarning}</small>}
            {openCode && <small className="danger">{openCodeWarning}</small>}
          </TaskDisclosure>
          {authIssue && (
            <TaskDisclosure
              title={
                authTimeout
                  ? 'Таймаут авторизации OpenCode'
                  : authIssue.confirmed
                    ? 'Ошибка авторизации OpenCode'
                    : 'Проверьте подключение OpenCode'
              }
              nested
              className="authJobIssue"
            >
              <div className="brief">{authIssue.message}</div>
              {!authTimeout && (
                <OpenCodeConnections
                  key={j.id + ':' + authIssue.provider}
                  control={control}
                  post={p.post}
                  providers={[authIssue.provider]}
                  compact
                />
              )}
              <small>
                {authRetry
                  ? authTimeout
                    ? 'Можно вручную повторить только этот этап, без нового входа и без сброса завершённых этапов.'
                    : 'После проверки нужного подключения можно вручную повторить только этот этап. Автоматического запуска нет.'
                  : 'Этап уже выполнял работу или недостаточно данных для безопасного повтора. Проверьте записанные файлы и отправьте его на доработку вручную.'}
              </small>
            </TaskDisclosure>
          )}
          {authRetry && (
            <div className="stack authRetryAction">
              <button
                className="primary"
                disabled={
                  !control || busy || !executable || !!gitRunReason || (!!j.budget && spent >= j.budget)
                }
                onClick={() => void retryAuth()}
              >
                <RotateCcw /> Повторить только этап
              </button>
              <small className="muted">
                {authTimeout ? 'Без повторного входа. ' : 'После проверки подключения. '}
                {authStage.name} · попытка {authStage.attempt + 1}; та же модель и ветка задачи.
                {!control && ' Доступно в управляющей вкладке Studio.'}
              </small>
            </div>
          )}
          {limited && control && executable && (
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

          <QuestionPanel
            key={j.id}
            job={j}
            control={control}
            busy={busy}
            runReason={gitRunReason || (!executable ? legacyJobReason : '')}
            submit={submitQuestion}
            refresh={p.refresh}
            spent={spent}
          />
          {j.status === 'На проверке' && (
            <div className="reviewFolder stack">
              <button
                type="button"
                disabled={!control || folderBusy || !projectModel}
                title={!control ? 'Для управления откройте Studio через start.bat' : undefined}
                onClick={() => void openFolder()}
              >
                <FolderOpen size={17} />
                {folderBusy ? 'Открываем папку…' : 'Открыть папку проекта'}
              </button>
              {!control && (
                <small className="muted">Открытие папки доступно в авторизованной вкладке Studio.</small>
              )}
              {folderMessage && <small role="status">{folderMessage}</small>}
            </div>
          )}
          {j.plan?.report && (
            <TaskDisclosure title="Итоговый отчёт" nested>
              <div className="brief">{j.plan.report}</div>
            </TaskDisclosure>
          )}
          {planning && !active && !waiting && (
            <div className="stack">
              {j.status === 'На утверждении' && (
                <TaskDisclosure title="Предложенный план" nested>
                  <p>{j.steps[0].result}</p>
                  {planEconomyWarnings(j).map((warning) => (
                    <small key={warning} className="danger">
                      {warning}
                    </small>
                  ))}
                  {j.steps.slice(1).map((s, i) => (
                    <div className="stage" key={i}>
                      {s.phase && s.phase !== j.steps[i].phase && <h3>{s.phase}</h3>}
                      <strong>
                        {i + 1}. {s.finalReview && 'Финальная приёмка · '}
                        {s.name}
                      </strong>
                      <div>{s.assignment}</div>
                      {s.contract && <small>Контракт · {s.contract}</small>}
                      <small>
                        {s.acceptanceRole === 'tester'
                          ? 'Запись только файла проверок'
                          : s.write
                            ? 'Изменение файлов'
                            : 'Только чтение'}{' '}
                        · {s.after?.length ? 'После шагов ' + s.after.join(', ') : 'Без зависимостей'}
                      </small>
                      <details>
                        <summary>Инструкция роли</summary>
                        <div className="brief">{s.instruction}</div>
                      </details>
                    </div>
                  ))}
                  <small className="brief">
                    После утверждения запустятся все перечисленные этапы.{' '}
                    {providerDisclosure([{ ...j, steps: j.steps.slice(1) }])}
                  </small>
                </TaskDisclosure>
              )}
              {control && executable && (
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
                      <button
                        className="primary"
                        disabled={busy || !!note.trim() || !!gitRunReason}
                        onClick={() => run(j)}
                      >
                        <Play />
                        Утвердить и запустить
                      </button>
                    )}
                    <button
                      disabled={busy || cannotResume || !!gitRunReason}
                      onClick={() => {
                        if (
                          confirm(
                            isOpenCodeProvider(j.steps[0].provider || j.provider)
                              ? 'Повторить анализ только чтением через ' +
                                  sourceName[(j.steps[0].provider || j.provider)!] +
                                  '? ' +
                                  openCodeWarning
                              : (j.steps[0].provider || j.provider) === 'qwen'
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
          {control && !waiting && j.status !== 'Готово' && (!planning || active) && (
            <>
              {!active && executable && !acceptanceEnded && j.status !== 'В плане' && (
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
                    disabled={busy || (!!j.acceptance && !acceptanceConfirmed(j))}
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
                    {j.status === 'Остановка' ? 'Остановка…' : 'Остановить'}
                  </button>
                ) : executable && !acceptanceEnded ? (
                  <button
                    className={rework ? '' : 'primary'}
                    disabled={busy || cannotResume || !!gitRunReason || (rework && !note.trim())}
                    onClick={() => run(j)}
                  >
                    {rework ? <RotateCcw /> : <Play />}
                    {rework ? 'На доработку' : j.status === 'В плане' ? 'Запустить' : 'Продолжить'}
                  </button>
                ) : null}
              </div>
            </>
          )}
          {acceptanceEnded && (
            <small className="muted">
              Этот защищённый цикл завершён. Повторный запуск в этой карточке недоступен. Для новых требований
              создайте отдельную задачу после завершения текущей Git-ветки.
            </small>
          )}
          {canDiscardTask(j) && (
            <DiscardTaskPanel
              key={j.id + '-discard'}
              job={j}
              control={control}
              busy={busy}
              blocked={discardRunReason}
              post={p.post}
              discarded={(result) => discarded(j, result)}
            />
          )}
          {control && !active && !canDiscardTask(j) && (
            <div className="row end">
              {waiting && <small className="warning">Сначала отмените ожидание ответа.</small>}
              {binding && !binding.merged && (
                <small className="muted">
                  Сначала завершите Git-ветку слиянием. Карточка сохраняет связь с веткой.
                </small>
              )}
              <button
                className="danger"
                disabled={busy || waiting || !!graphBusy || (!!binding && !binding?.merged)}
                onClick={() => {
                  if (
                    confirm(
                      `Удалить карточку задачи «${j.title}» (${j.id})? Файлы проекта и журнал событий останутся.`,
                    )
                  )
                    void submit({ action: 'deleteJob', id: j.id, confirm: true }, () => openJob(''))
                }}
              >
                <Trash2 /> Удалить задачу
              </button>
            </div>
          )}
        </section>
        <AcceptanceDetails job={j} />
        <TaskDisclosure title="Git · ветка и изменения" className="taskGitSection">
          <JobGitPanel key={j.id} job={j} project={projectModel} post={p.post} control={control} />
        </TaskDisclosure>
        <TaskRoleSnapshots job={j} />
        <TaskDisclosure title="Память проекта · снимок задачи">
          <TaskMemory key={j.id} job={j} control={control} post={p.post} />
        </TaskDisclosure>
        {j.graphRefresh && (
          <TaskDisclosure title="Graphify · обновление после задачи" className="taskGraphRefresh">
            <GraphRefreshView refresh={j.graphRefresh} task />
          </TaskDisclosure>
        )}
        {j.graphContext && (
          <TaskDisclosure title="Graphify · контекст карточки">
            <TaskGraphify
              key={j.id + '-graph'}
              job={j}
              control={control}
              post={p.post}
              submit={submitQuestion}
              busy={busy}
            />
          </TaskDisclosure>
        )}
        {Object.values(j.skillSnapshots || {}).some((list) => list.length > 0) && (
          <TaskDisclosure title="Навыки · снимки карточки">
            <TaskSkills key={j.id + '-skills'} job={j} control={control} post={p.post} />
          </TaskDisclosure>
        )}
        {j.steps.some((s) => s.questions?.some((q) => q.answer || q.cancelledAt)) && (
          <TaskDisclosure title="История уточнений">
            <QuestionHistory job={j} />
          </TaskDisclosure>
        )}
        <JobTimeline key={j.id} job={j} events={events} open={() => p.go('События', j.project, j.id)} />
        <TaskDisclosure title="Ход работы" className="taskWorkSection">
          <div className="row spread">
            <button className="link" onClick={() => p.go('События', j.project, j.id)}>
              События <ArrowRight />
            </button>
          </div>
          <StageObservations job={j} events={events} />
          {(planning ? j.steps.slice(0, 1) : j.steps).map((s, i) => (
            <TaskDisclosure
              nested
              className="taskStageDetail"
              key={i}
              title={
                <span className="stageDisclosureTitle">
                  <span>
                    {s.supervision === 'review'
                      ? 'Проверка · ' + s.name
                      : j.plan && !i
                        ? 'Планирование'
                        : (j.plan ? i : i + 1) + '. ' + s.name}
                  </span>
                  <small style={{ color: badge(s.status) }}>
                    {s.status} · {s.attempt > 0 ? 'попытка ' + s.attempt : 'нет запуска'}
                  </small>
                </span>
              }
            >
              {s.phase && s.phase !== j.steps[i - 1]?.phase && <h3>{s.phase}</h3>}
              {s.contract && <small>Контракт · {s.contract}</small>}
              <small className="muted">
                {s.finalReview && 'Финальная приёмка · '}
                {s.acceptanceRole === 'tester'
                  ? 'Подготовка защищённых тестов · '
                  : s.acceptanceRole === 'developer'
                    ? 'Реализация · '
                    : ''}
                {s.acceptanceRole === 'tester'
                  ? 'Запись только файла проверок'
                  : s.write
                    ? 'Можно изменять файлы'
                    : 'Только чтение'}
                {s.model && ' · ' + s.model}
                {s.tokens != null && ' · ' + fmt(s.tokens) + ' токенов'}
              </small>
              {!!s.skillRefs?.length && (
                <SkillSummary refs={s.skillRefs} catalog={j.skillSnapshots?.[s.id] || []} />
              )}
              {isOpenCodeProvider(s.provider || j.provider) && s.attempt > 0 && <StageEconomy step={s} />}
              {s.assignment && <div>{s.assignment}</div>}
              {s.result ? <div className="brief">{s.result}</div> : <div>{s.summary || s.instruction}</div>}
              {!!s.checks?.length && (
                <details>
                  <summary>Проверки и рекомендации · {s.checks.length}</summary>
                  <ul>
                    {s.checks.map((check, n) => (
                      <li className="brief" key={n}>
                        {check}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {!!s.session && (
                <button className="link" onClick={() => p.go('Агенты', j.project, s.session)}>
                  Карточка исполнителя <ArrowRight />
                </button>
              )}
            </TaskDisclosure>
          ))}
        </TaskDisclosure>
      </div>
    </TaskDisclosureContext.Provider>
  )
}
