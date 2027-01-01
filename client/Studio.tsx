import { WorkNow } from './WorkNow'
import { executableJob, legacyJobReason } from './executionModels'
import { branchState, gitOf, managed, projectActive, unmergedJob } from './gitStatus'
import { waitingForAnswer, projectWaiting } from './questionUi'
import { graphBusyReason } from './graphifyUi'
import JobDetails from './JobDetails'
import { acceptanceLabel } from './acceptanceUi'
import { canDiscardTask } from './discardTaskUi'
import { badge, providerDisclosure } from './studioFormat'
import { channel, reworkStart } from '../workers'
import { useState, useRef } from 'react'
import { ClipboardList, Clock3, Gauge, LayoutDashboard, LockKeyhole, Plus, UsersRound } from 'lucide-react'
import type { Job, Row, StudioRole } from '../shared'
import type { Props } from './contract'
import './studio.css'
import Center from './Center'
import Overview from './Overview'
import Economy from './Economy'
import { useJobDraft } from './useJobDraft'
import { JobComposer } from './JobComposer'
import { RoleTemplates } from './RoleTemplates'

export default function Studio(p: Props & { compose: boolean; onEvent: (e: Row) => void }) {
  const studio = p.state.studio
  const [tab, setTab] = useState(p.compose ? 'Новая задача' : p.search ? 'Задачи' : 'Обзор'),
    [chosen, choose] = useState(p.search)
  const draft = useJobDraft(p)
  const [busy, wait] = useState(false),
    [message, show] = useState(''),
    [note, N] = useState('')
  const pending = useRef(false)
  const [role, setRole] = useState<StudioRole>()
  const [extension, extend] = useState({ id: '', value: '' })
  if (!studio) return <div className="panel">Обновите сервер через stop.bat и start.bat.</div>
  const { roles, control } = studio
  const jobs = studio.jobs.filter((j) => !p.project || j.project === p.project)
  const job = jobs.find((j) => j.id === chosen) || jobs[0]
  const name = (id: string) => p.projects.find((x) => id === x.id)?.name
  function budgetUpdate(j: Job) {
    return j.status === 'Лимит токенов' && extension.id === j.id ? { budget: Number(extension.value) } : {}
  }
  async function postStudio<T = unknown>(data: unknown): Promise<T> {
    if (pending.current) {
      show('Дождитесь завершения предыдущего действия')
      throw Error('Дождитесь завершения предыдущего действия.')
    }
    pending.current = true
    wait(true)
    show('')
    try {
      return (await p.post('/api/studio', data)) as T
    } finally {
      pending.current = false
      wait(false)
    }
  }
  async function submit<T>(data: unknown, success?: (r: T) => void) {
    try {
      const result = await postStudio<T>(data)
      success?.(result)
    } catch {
      /* p.post показывает исходную ошибку. */
    }
  }
  function page(s: string) {
    setTab(s)
    show('')
  }
  function openJob(id: string) {
    choose(id)
    N('')
    page('Задачи')
  }
  function run(j: Job) {
    if (j.acceptance && (j.acceptance.status === 'passed' || j.acceptance.stopReason)) {
      show(
        'Защищённый цикл завершён. Для новых требований создайте отдельную задачу после завершения Git-ветки.',
      )
      return
    }
    if (waitingForAnswer(j)) {
      show('Сначала ответьте на вопрос исполнителя или отмените ожидание.')
      return
    }
    const binding = gitOf(j)
    if (binding?.discardPending) {
      show('Незавершённое удаление: завершите операцию «Удалить задачу без слияния».')
      return
    }
    if (managed(p.projects.find((x) => x.id === j.project)) && !j.gitManaged) {
      show('Старая карточка не переведена на Git автоматически. Создайте новую задачу.')
      return
    }
    const activeOther = projectActive(p.state.studio?.jobs || [], j.project, j.id)
    const pendingOther = unmergedJob(p.state.studio?.jobs || [], j.project, j.id)
    const waitingOther = projectWaiting(p.state.studio?.jobs || [], j.project, j.id)
    const graphBusy = graphBusyReason(p.projects.find((x) => x.id === j.project))
    if (binding?.merged || activeOther || pendingOther || waitingOther || graphBusy) {
      show(
        binding?.merged
          ? 'Ветка уже слита; создайте новую задачу.'
          : activeOther
            ? 'В проекте уже работает ' + activeOther.id
            : waitingOther
              ? 'Сначала ответьте на вопрос задачи ' + waitingOther.id
              : graphBusy ||
                'Сначала завершите ветку ' +
                  pendingOther?.id +
                  (pendingOther && canDiscardTask(pendingOther)
                    ? ' или удалите её карточку без слияния.'
                    : '.'),
      )
      return
    }
    if (!executableJob(j)) {
      show(legacyJobReason)
      return
    }
    const scope = p.projects.find((x) => x.id === j.project)?.path
    const steps = ['Заблокировано', 'На проверке'].includes(j.status)
      ? j.steps.slice(reworkStart(j))
      : j.status === 'На утверждении'
        ? j.steps.slice(1)
        : j.plan?.approved
          ? j.steps.slice(1).filter((s) => s.status !== 'Завершён')
          : j.steps.slice(j.index)
    const writes = steps.filter((s) => s.write).map((s) => s.name)
    const ask =
      'Запустить?\n' +
      providerDisclosure([{ ...j, steps }]) +
      '\n' +
      (binding
        ? 'Ветка задачи: ' + binding.taskBranch + ' → ' + binding.baseBranch
        : j.gitManaged
          ? 'Для новой Git-задачи отдельная ветка создаётся перед выполнением.'
          : 'Историческая карточка без отдельной Git-ветки.') +
      '\n\n'
    if (
      !confirm(
        ask +
          steps.map((s) => (s.finalReview ? 'Финальная приёмка · ' : '') + s.name).join(' → ') +
          '\n' +
          j.title +
          '\n' +
          scope +
          '\n' +
          (writes.length ? 'Могут менять файлы — ' + writes.join(', ') : 'Только чтение') +
          (j.acceptance
            ? '\nЗащищённый цикл HTML/JS: тестировщик ' +
              (j.acceptance.tester.person || j.acceptance.tester.name) +
              ', фиксированный набор тестов, до ' +
              j.acceptance.maxAttempts +
              ' проверок. Обращения к модели могут расходовать лимит.'
            : '') +
          '\n\nРабота ведётся прямо в этой папке. Остановка не отменяет внесённые изменения.',
      )
    )
      return
    void submit(
      {
        action: j.status === 'На утверждении' ? 'approve' : 'run',
        revision: j.plan?.revision,
        ...budgetUpdate(j),
        id: j.id,
        note,
        confirm: true,
      },
      () => {
        N('')
        extend({ id: '', value: '' })
      },
    )
  }

  return (
    <div className="stack studio">
      <div className="toolbar">
        <div className="tabs">
          {['Обзор', 'Центр', 'Задачи', 'Новая задача', 'Шаблоны ролей', 'Экономия'].map((s, i) => (
            <button key={s} className={s === tab ? 'active' : ''} onClick={() => page(s)}>
              {i === 0 ? (
                <LayoutDashboard />
              ) : i === 1 ? (
                <Clock3 />
              ) : i === 2 ? (
                <ClipboardList />
              ) : i === 3 ? (
                <Plus />
              ) : i === 4 ? (
                <UsersRound />
              ) : (
                <Gauge />
              )}
              {s}
            </button>
          ))}
        </div>
        <span className="muted">Задачи студии · {jobs.length}</span>
      </div>
      {!control && (
        <div className="panel">
          <LockKeyhole /> Режим наблюдения. Запустите start.bat в папке приложения и работайте в новой
          вкладке. Если монитор уже работает, перезапуск не нужен. Черновик в старой вкладке можно
          скопировать.
        </div>
      )}
      {message && (
        <div role="status" className="ok">
          {message}
        </div>
      )}
      {(tab === 'Обзор' || tab === 'Центр') && <WorkNow p={p} open={(j) => openJob(j.id)} />}
      {tab === 'Обзор' && <Overview {...p} onEvent={p.onEvent} />}
      {tab === 'Экономия' && (
        <Economy
          events={p.events.filter((e) => !p.project || e.project === p.project)}
          jobs={jobs}
          quota={p.state.kimiQuota}
        />
      )}
      {tab === 'Центр' && (
        <Center
          p={p}
          jobs={jobs}
          busy={busy}
          open={openJob}
          launch={(ids) =>
            void submit({ action: 'parallel', ids, confirm: true }, () =>
              show('Запущено задач — ' + ids.length),
            )
          }
        />
      )}
      {tab === 'Задачи' &&
        (job ? (
          <div className="studioLayout">
            <div className="stack jobList">
              {jobs.map((j) => (
                <button
                  key={j.id}
                  className={job.id === j.id ? 'selected' : ''}
                  onClick={() => {
                    choose(j.id)
                    N('')
                  }}
                >
                  <small>
                    {name(j.project)} · {j.id}
                  </small>
                  <strong>{j.title}</strong>
                  <small>{channel(j)}</small>
                  <small>{branchState(j)}</small>
                  {j.acceptance && (
                    <small>
                      HTML/JS · {acceptanceLabel(j)} · {j.acceptance.attempts}/{j.acceptance.maxAttempts}
                    </small>
                  )}
                  {waitingForAnswer(j) && (
                    <small className="questionPreview warning">
                      {j.question?.text || 'Требуется ответ пользователя'}
                    </small>
                  )}
                  <small style={{ color: badge(j.status) }}>
                    {j.status} · {j.steps[j.index]?.name || '—'}
                  </small>
                </button>
              ))}
            </div>
            <JobDetails
              key={job.id}
              j={job}
              openJob={(id) => {
                choose(id)
                N('')
              }}
              p={p}
              control={control}
              busy={busy}
              note={note}
              N={N}
              extension={extension}
              extend={extend}
              name={name}
              run={run}
              budgetUpdate={budgetUpdate}
              submit={submit}
              submitQuestion={postStudio}
              discarded={(removed, result) => {
                choose('')
                N('')
                draft.setProject(removed.project)
                setTab('Новая задача')
                show(
                  'Задача ' +
                    removed.id +
                    ' удалена. Рабочая папка вернулась в ' +
                    result.baseBranch +
                    '. Локальная ветка задачи сохранена: ' +
                    result.recoveryBranch +
                    ' · ' +
                    result.recoveryCommit.slice(0, 12) +
                    '. Слияния и push не было.',
                )
              }}
            />
          </div>
        ) : (
          <section className="panel empty">
            <ClipboardList />
            <h2>Поставьте первую задачу</h2>
            <p>Выберите папку проекта и команду. Работа начнётся после подтверждения запуска.</p>
            <button className="primary" onClick={() => page('Новая задача')}>
              <Plus />
              Создать первую задачу
            </button>
          </section>
        ))}
      {tab === 'Новая задача' && (
        <JobComposer
          p={p}
          studio={studio}
          draft={draft}
          busy={busy}
          wait={wait}
          submit={submit}
          show={show}
          openJob={openJob}
        />
      )}
      {tab === 'Шаблоны ролей' && (
        <RoleTemplates
          roles={roles}
          skills={studio.skills || []}
          role={role}
          setRole={setRole}
          control={control}
          busy={busy}
          submit={submit}
          show={show}
        />
      )}
    </div>
  )
}
