import { WorkNow, JobPulse } from './WorkNow'
import { workers, channel } from '../workers'
import { EditTeam } from './People'
import React, { useState } from 'react'
import {
  ArrowRight,
  Bot,
  Check,
  ChevronUp,
  ClipboardList,
  Clock3,
  FolderOpen,
  Gauge,
  LayoutDashboard,
  LockKeyhole,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  UsersRound,
} from 'lucide-react'
import type { Job, Row, StudioRole } from '../shared'
import type { Props } from './contract'
import './studio.css'
import Center from './Center'
import Overview from './Overview'
import Economy, { modes, Suggestions, type Mode, type Estimate } from './Economy'

const maxBudget = 1_000_000_000
const validBudget = (value: string) => /^\d+$/.test(value) && Number(value) <= maxBudget
const modelPattern = /^[a-zA-Z0-9._:-]{1,120}$/
const taskProvider = (workers: StudioRole[]) =>
  (['codex', 'kimi-code', 'kimi', 'qwen'] as const).find(
    (provider) => workers.some((worker) => worker.provider === provider),
  ) ?? 'qwen'
const fmt = (n: number) => n.toLocaleString('ru-RU')
const duration = (start?: string, end?: string) => {
  if (!start) return '—'
  const s = Math.max(0, Math.floor(((end ? Date.parse(end) : Date.now()) - Date.parse(start)) / 1000))
  return s >= 60 ? Math.floor(s / 60) + ' мин ' + (s % 60) + ' с' : s + ' с'
}
const badge = (s: string) =>
  s === 'Готово' || s === 'Завершён'
    ? 'var(--green)'
    : s === 'В работе'
      ? 'var(--accent)'
      : s === 'Ошибка' || s === 'Заблокировано' || s === 'Лимит токенов'
        ? 'var(--red)'
        : s === 'На проверке'
          ? 'var(--blue)'
          : 'var(--muted)'
export default function Studio(p: Props & { compose: boolean; onEvent: (e: Row) => void }) {
  const studio = p.state.studio
  const [tab, setTab] = useState(p.compose ? 'Новая задача' : p.search ? 'Задачи' : 'Обзор'),
    [chosen, choose] = useState(p.search)
  const [project, setProject] = useState(
    p.project || p.projects.find((x) => !x.paused && !x.archived && !x.error)?.id || '',
  )
  const [team, setTeam] = useState<string[] | null>(null)
  const [plannerId, setPlannerId] = useState('')
  const [busy, wait] = useState(false),
    [message, show] = useState(''),
    [note, N] = useState('')
  const [role, R] = useState<StudioRole>()
  const [title, T] = useState(''),
    [description, D] = useState('')
  const [finalReview, setFinalReview] = useState(false)
  const [mode, setMode] = useState<Mode>('ECO')
  const [localName, setLocalName] = useState('')
  const [starting, setStarting] = useState(false)
  const [localError, setLocalError] = useState(false)
  const [budget, setBudget] = useState('0')

  const [extension, extend] = useState({ id: '', value: '' })
  const [recommendation, recommend] = useState<{ key: string; estimate: Estimate }>()
  if (!studio) return <div className="panel">Обновите сервер через stop.bat и start.bat.</div>
  const { roles, teams, control } = studio
  const jobs = studio.jobs.filter((j) => !p.project || j.project === p.project)
  const job = jobs.find((j) => j.id === chosen) || jobs[0]
  const members = teams[project] || []
  const roster = workers([], studio.agents)
    .filter((r) => members.includes(r.id))
    .sort((a, b) => Number(b.roleId === 'lead') - Number(a.roleId === 'lead'))
  const localIds = roster.filter((r) => r.provider === 'qwen' && r.roleId !== 'lead').map((r) => r.id)
  const leads = roster.filter((r) => r.roleId === 'lead')
  const available = roster.filter((r) => r.roleId !== 'lead').map((r) => r.id)
  const ids = [...new Set(team ?? leads.slice(0, 1).map((r) => r.id))].filter(
    (id) => roster.some((r) => r.id === id),
  )
  const chosenWorkers = ids.map((id) => roster.find((r) => r.id === id)!).filter(Boolean)
  const leader = leads.find((r) => r.id === plannerId) || leads[0]
  const pickedExecutors = chosenWorkers.filter((r) => r.roleId !== 'lead')
  const planWorkers = pickedExecutors.length ? pickedExecutors : roster.filter((r) => r.roleId !== 'lead')
  const provider = taskProvider(chosenWorkers)
  const hasQwen = chosenWorkers.some((r) => r.provider === 'qwen')
  const hasKimi = chosenWorkers.some((r) => r.provider === 'kimi')
  const hasKimiCode = chosenWorkers.some((r) => r.provider === 'kimi-code')
  const selected = p.projects.find((x) => x.id === project)
  const name = (id: string) => p.projects.find((x) => id === x.id)?.name
  const writable = chosenWorkers.filter((r) => r.write).length
  const estimateKey = JSON.stringify([project, title, description, ids, roles])
  const settings = {
    mode,
    provider,
    budget: Number(budget),
    parallelism: 1,
    finalReview,
  }
  const needsReviewParticipants = finalReview && ids.length < 2
  const limitsOK = validBudget(budget)
  function selectMode(value: Mode) {
    setMode(value)
  }
  function budgetUpdate(j: Job) {
    return j.status === 'Лимит токенов' && extension.id === j.id ? { budget: Number(extension.value) } : {}
  }
  async function submit(data: any, success?: (r: any) => void) {
    if (busy) return
    wait(true)
    show('')
    try {
      const result = await p.post('/api/studio', data)
      success?.(result)
    } catch {
    } finally {
      wait(false)
    }
  }
  function page(s: string) {
    setTab(s)
    show('')
  }
  function run(j: Job) {
    const scope = p.projects.find((x) => x.id === j.project)?.path
    const writes = j.steps.filter((s) => s.write).map((s) => s.name)
    const sources = new Set(j.steps.map((s) => s.provider || j.provider || 'codex'))
    const ask = sources.has('codex')
      ? 'Этапы GPT получат задание и связанные отчёты через Codex и используют лимит. Запустить?\n\n'
      : sources.has('kimi-code')
        ? 'Этапы Kimi Code получат задание и связанные отчёты через локальный CLI Kimi Code. Запустить?\n\n'
        : sources.has('kimi')
          ? 'Этапы Kimi получат задание и связанные отчёты через API Moonshot. Запустить?\n\n'
          : 'Запустить локально в Qwen без Codex?\n\n'
    if (
      !confirm(
        ask +
          j.steps.map((s) => s.name).join(' → ') +
          '\n' +
          j.title +
          '\n' +
          scope +
          '\n' +
          (writes.length ? 'Могут менять файлы — ' + writes.join(', ') : 'Только чтение') +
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
  function details(j: Job) {
    const spent = j.steps.reduce((n, s) => n + (s.tokens || 0), j.priorSupervisionTokens || 0)
    const limited = j.status === 'Лимит токенов'
    const next = extension.id === j.id ? extension.value : ''
    const cannotResume = limited && (!validBudget(next) || Number(next) <= spent)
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
          {limited && control && (
            <label>
              Новый общий бюджет
              <input
                type="number"
                min={spent + 1}
                max={maxBudget}
                value={next}
                placeholder={'Больше ' + fmt(spent)}
                onChange={(e) => extend({ id: j.id, value: e.target.value })}
              />
              <small className="muted">
                Укажите сумму за всю задачу с учётом потраченных токенов.{' '}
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
                              stop?.type === 'stop'
                                ? 'var(--yellow)'
                                : stop
                                  ? 'var(--blue)'
                                  : 'var(--accent)',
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
          <LockKeyhole /> Режим наблюдения. Для управления откройте студию через start.bat в папке приложения.
        </div>
      )}
      {message && (
        <div role="status" className="ok">
          {message}
        </div>
      )}
      {tab === 'Обзор' && (
        <>
          <WorkNow
            p={p}
            open={(j) => {
              choose(j.id)
              N('')
              page('Задачи')
            }}
          />
          <Overview {...p} onEvent={p.onEvent} />
        </>
      )}
      {tab === 'Центр' && (
        <WorkNow
          p={p}
          open={(j) => {
            choose(j.id)
            N('')
            page('Задачи')
          }}
        />
      )}
      {tab === 'Экономия' && <Economy events={p.events} jobs={jobs} quota={p.state.kimiQuota} />}
      {tab === 'Центр' && (
        <Center
          p={p}
          jobs={jobs}
          busy={busy}
          open={(id) => {
            choose(id)
            N('')
            page('Задачи')
          }}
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
                  <small style={{ color: badge(j.status) }}>
                    {j.status} · {j.steps[j.index].name}
                  </small>
                </button>
              ))}
            </div>
            {details(job)}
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
        <div className="studioLayout composer">
          <section className="panel stack">
            <h2>Что нужно сделать?</h2>
            <label>
              Проект
              <select
                value={project}
                onChange={(e) => {
                  setProject(e.target.value)
                  setTeam(null)
                  setPlannerId('')
                }}
              >
                <option value="">Выберите проект</option>
                {p.projects.map((x) => (
                  <option key={x.id} value={x.id} disabled={x.paused || x.archived || !!x.error}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
            {selected && (
              <small className="muted">
                <FolderOpen /> {selected.path}
              </small>
            )}
            <label>
              Название
              <input
                value={title}
                onChange={(e) => T(e.target.value)}
                placeholder="Например, добавить поиск по товарам"
                maxLength={120}
              />
            </label>
            <label>
              Задание и критерии приёмки
              <textarea
                rows={7}
                maxLength={6000}
                value={description}
                onChange={(e) => D(e.target.value)}
                placeholder="Что должно измениться и как проверить результат?"
              />
            </label>
            <div className="stage">
              <h3>Исполнители · {ids.length}</h3>
              {chosenWorkers.length ? (
                <div>{chosenWorkers.map((r) => r.name).join(', ')}</div>
              ) : (
                <small>Выберите участников в команде проекта.</small>
              )}
              <div className="stack">
                <div className="row wrap">
                  <button
                    type="button"
                    disabled={!control || busy}
                    onClick={async () => {
                      setStarting(true)
                      setLocalError(false)
                      setLocalName('Запускаю Ollama и загружаю Qwen в память…')
                      wait(true)
                      try {
                        const r = await p.post('/api/studio', { action: 'startLocal' })
                        setLocalName('Ollama в сети · Qwen ответила · ' + r.name)
                      } catch (e) {
                        setLocalError(true)
                        setLocalName(e instanceof Error ? e.message : 'Не удалось запустить Qwen')
                      } finally {
                        setStarting(false)
                        wait(false)
                      }
                    }}
                  >
                    {starting ? 'Загрузка Qwen…' : 'Запустить Ollama и Qwen'}
                  </button>
                  <button
                    type="button"
                    disabled={!control || busy}
                    onClick={() => {
                      setLocalName('')
                      setLocalError(false)
                      void submit({ action: 'checkLocal' }, (r) => setLocalName('Доступна · ' + r.name))
                    }}
                  >
                    Проверить Ollama
                  </button>
                  <button
                    type="button"
                    disabled={!control || busy}
                    onClick={() => {
                      setLocalName('')
                      setLocalError(false)
                      void submit({ action: 'checkKimi' }, (r) => setLocalName('Kimi ответила · ' + r.name))
                    }}
                  >
                    Проверить Kimi
                  </button>
                  <button
                    type="button"
                    disabled={!control || busy}
                    onClick={() => {
                      setLocalName('')
                      setLocalError(false)
                      void submit({ action: 'checkKimiCode' }, (r) =>
                        setLocalName('Kimi Code готов · ' + r.name),
                      )
                    }}
                  >
                    Проверить Kimi Code
                  </button>
                </div>
                {localName && (
                  <small role="status" className={localError ? 'danger' : 'muted'}>
                    {localName}
                  </small>
                )}
                <small className="muted">
                  Запуск загружает локальную модель и проверяет ответ. Задача останется в форме.
                </small>
                {hasQwen && <small>Qwen читает и правит текст. Запуск команд недоступен.</small>}
                {hasKimiCode && (
                  <small>
                    Kimi Code работает через локальный CLI: исполнители правят файлы и запускают команды
                    без передачи данных сторонним сервисам, кроме API Kimi для ответов модели.
                  </small>
                )}
                {hasKimi && (
                  <small>
                    Kimi работает через API Moonshot. Ключ хранится в настройках, данные задания передаются
                    в API.
                  </small>
                )}
              </div>
              {provider === 'codex' && (
                <small>
                  GPT использует лимит Codex. Ему передаются задание и связанные отчёты. Чтобы остаться
                  локально, снимите отметки GPT.
                </small>
              )}
              <small className="muted">Карточка и отчёты сохраняются локально. Не вводите секреты.</small>
            </div>
            <div className="stage">
              <h3>Режим работы</h3>
              <div className="economySwitch" role="group" aria-label="Режим работы">
                {modes.map((m) => (
                  <button key={m} aria-pressed={mode === m} onClick={() => selectMode(m)}>
                    {m}
                  </button>
                ))}
              </div>
              <small className="muted">
                {mode === 'ECO'
                  ? 'Для небольших правок и коротких поручений.'
                  : mode === 'MAX'
                    ? 'Для сложных задач и дополнительных проверок.'
                    : 'Для обычной разработки.'}{' '}
                Состав команды сохраняется до применения рекомендаций.
              </small>
            </div>
            <div className="economyFields">
              <label>
                Бюджет задачи в токенах
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={maxBudget}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  aria-invalid={!validBudget(budget)}
                />
              </label>
            </div>
            <small className={limitsOK ? 'muted' : 'danger'}>
              {limitsOK
                ? '0 снимает ограничение. Студия остановит задачу, когда получит данные о достижении бюджета. Из-за задержки возможен перерасход.'
                : 'Введите целый бюджет от 0 до 1 000 000 000.'}
            </small>
            <button
              disabled={!control || busy || !selected || !ids.length || !description.trim()}
              onClick={() =>
                void submit(
                  { action: 'estimate', project, title, description, roles: ids },
                  (estimate: Estimate) => recommend({ key: estimateKey, estimate }),
                )
              }
            >
              <UsersRound />
              Подобрать команду
            </button>
            {recommendation?.key === estimateKey && (
              <Suggestions
                estimate={recommendation.estimate}
                roles={roster}
                busy={busy || !control}
                apply={(m, list) => {
                  selectMode(m)
                  setTeam(list)
                  show('Команда обновлена · ' + m)
                }}
              />
            )}
            <label className="row">
              <input
                type="checkbox"
                checked={finalReview}
                onChange={(e) => setFinalReview(e.target.checked)}
                aria-describedby={needsReviewParticipants ? 'final-review-participants' : undefined}
              />
              Финальная приёмка первым агентом
            </label>
            {needsReviewParticipants && (
              <small id="final-review-participants" className="muted">
                Для ручной задачи с финальной приёмкой выберите минимум двух участников.
              </small>
            )}
            <button
              className="primary"
              disabled={
                !control ||
                busy ||
                !limitsOK ||
                !selected ||
                !ids.length ||
                needsReviewParticipants ||
                !title.trim() ||
                !description.trim()
              }
              onClick={() =>
                submit({ action: 'create', project, title, description, roles: ids, ...settings }, (r) => {
                  choose(r.id)
                  page('Задачи')
                  N('')
                  T('')
                  D('')
                  setFinalReview(false)
                })
              }
            >
              <Plus />
              Создать задачу
            </button>
            {leads.length > 1 && (
              <label>
                Руководитель для составления плана
                <select value={leader?.id || ''} onChange={(e) => setPlannerId(e.target.value)}>
                  {leads.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </label>
            )}
            <button
              disabled={
                !control || busy || !limitsOK || !selected || !leader || !planWorkers.length || !description.trim()
              }
              onClick={() => {
                if (
                  !confirm(
                    leader?.provider === 'qwen'
                      ? 'Составить план локально в Qwen? До утверждения доступно только чтение папки ' +
                          selected?.path
                      : leader?.provider === 'kimi-code'
                        ? 'Составить план через Kimi Code CLI? До утверждения доступно только чтение папки ' +
                          selected?.path +
                          '. Исполнители получат руки: файлы, команды и тесты.'
                        : leader?.provider === 'kimi'
                          ? 'Составить план через Kimi API? До утверждения доступно только чтение папки ' +
                            selected?.path +
                            '. Задание и контекст передаются в API Moonshot.'
                        : 'Передать описание и контекст в Codex для анализа? Руководитель только читает папку ' +
                          selected?.path +
                          '. Будет использован лимит аккаунта. Исполнители начнут работу после утверждения.',
                  )
                )
                  return
                void submit(
                  {
                    action: 'plan',
                    ...settings,
                    confirm: true,
                    project,
                    title: title.trim() || description.trim().replace(/\s+/g, ' ').slice(0, 90),
                    description,
                    roles: planWorkers.map((r) => r.id),
                    provider: taskProvider(planWorkers),
                    planner: leader?.id,
                  },
                  (r) => {
                    choose(r.id)
                    page('Задачи')
                    N('')
                    T('')
                    D('')
                    setFinalReview(false)
                  },
                )
              }}
            >
              <Bot />
              Поручить план руководителю
            </button>
            <small>
              {leader
                ? 'План составит ' + leader.person + '. ' + (pickedExecutors.length
                  ? 'Кандидаты на выполнение — отмеченные исполнители.'
                  : 'Руководитель сможет выбрать исполнителей из всей команды проекта.')
                : 'Чтобы поручить план, добавьте руководителя в команду проекта.'}
            </small>
            {finalReview && leader && <small>Финальную приёмку плана проведёт {leader.person}.</small>}
          </section>
          <section className="panel stack">
            <h2>
              На задачу · {ids.length} из {roster.length}
            </h2>
            <small>С правом записи · {writable}</small>
            {!!ids.length && <div className="brief">{chosenWorkers.map((r) => r.person).join(' → ')}</div>}
            {!ids.length && <small>Выберите хотя бы одного исполнителя.</small>}
            {!!localIds.length && localIds.length < available.length && (
              <div className="row wrap">
                <button type="button" onClick={() => setTeam(localIds)}>
                  Только Qwen
                </button>
                <button
                  type="button"
                  onClick={() => setTeam(available)}
                >
                  Вся команда
                </button>
              </div>
            )}
            {[...ids, ...roster.map((r) => r.id).filter((k) => !ids.includes(k))].map((id) => {
              const r = roster.find((r) => r.id === id)!,
                i = ids.indexOf(id)
              return (
                <div key={id} className="row spread stage">
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={i >= 0}
                      disabled={i < 0 && ids.length >= 8}
                      onChange={() =>
                        setTeam(
                          i >= 0 ? ids.filter((x) => x !== id) : [...ids, id],
                        )
                      }
                    />
                    <span>
                      {i >= 0 ? i + 1 + '. ' : ''}
                      {r.name}
                      <br />
                      <small className="muted">
                        {r.write ? 'Изменение файлов' : 'Только чтение'}
                        {r.provider !== 'qwen' && r.preferredModel ? ' · ' + r.preferredModel : ''}
                      </small>
                    </span>
                  </label>
                  {i > 0 && (
                    <button
                      title="Переместить выше"
                      onClick={() => {
                        const l = ids.slice()
                        l.splice(i, 1)
                        l.splice(i - 1, 0, id)
                        setTeam(l)
                      }}
                    >
                      <ChevronUp />
                    </button>
                  )}
                </div>
              )
            })}
            {project && (
              <EditTeam
                key={project}
                studio={studio}
                project={project}
                post={p.post}
                onSave={() => setTeam(null)}
              />
            )}
          </section>
        </div>
      )}
      {tab === 'Шаблоны ролей' && (
        <div className="studioLayout">
          <div className="stack jobList">
            {roles.map((r) => (
              <button key={r.id} className={r.id === role?.id ? 'selected' : ''} onClick={() => R(r)}>
                <strong>{r.name}</strong>
                <small>{r.write ? 'Изменение файлов' : 'Только чтение'}</small>
              </button>
            ))}
            <button onClick={() => R({ id: '', name: '', instruction: '', write: false })}>
              <Plus />
              Добавить роль
            </button>
          </div>
          {role ? (
            <section className="panel stack">
              <h2>{role.id ? 'Настроить роль' : 'Новая роль'}</h2>
              <label>
                Название роли
                <input
                  value={role.name}
                  maxLength={48}
                  onChange={(e) => R({ ...role, name: e.target.value })}
                />
              </label>
              <label>
                Инструкции
                <textarea
                  rows={8}
                  value={role.instruction}
                  maxLength={2400}
                  onChange={(e) => R({ ...role, instruction: e.target.value })}
                />
              </label>
              <label>
                Модель роли
                <input
                  type="text"
                  maxLength={120}
                  placeholder="По умолчанию в Codex"
                  value={role.preferredModel || ''}
                  onChange={(e) => R({ ...role, preferredModel: e.target.value.trim() })}
                />
              </label>
              {role.preferredModel && !modelPattern.test(role.preferredModel) ? (
                <small className="danger">Допустимы латинские буквы, цифры и знаки . _ : -</small>
              ) : (
                <small className="muted">
                  Необязательный идентификатор модели. Студия проверит доступ при запуске роли.
                </small>
              )}
              <label className="row">
                <input
                  type="checkbox"
                  checked={role.write}
                  onChange={(e) => R({ ...role, write: e.target.checked })}
                />
                Разрешить изменения в папке проекта
              </label>
              <small>Изменения применяются к новым задачам. Состав уже созданных задач зафиксирован.</small>
              <button
                className="primary"
                disabled={
                  busy ||
                  !control ||
                  !role.name.trim() ||
                  !role.instruction.trim() ||
                  (!!role.preferredModel && !modelPattern.test(role.preferredModel))
                }
                onClick={() =>
                  submit({ action: 'role', ...role }, (r) => {
                    R({ ...role, id: r.id })
                    show('Роль сохранена')
                  })
                }
              >
                <Save />
                Сохранить роль
              </button>
            </section>
          ) : (
            <div className="panel empty">Выберите роль для настройки или создайте новую.</div>
          )}
        </div>
      )}
    </div>
  )
}
