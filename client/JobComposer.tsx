import { ChevronUp, FolderOpen, UsersRound } from 'lucide-react'
import { EditTeam } from './People'
import { AcceptanceComposer } from './AcceptancePanel'
import { acceptanceDeveloper, acceptanceTester } from './acceptanceUi'
import { ProviderChecks } from './ProviderChecks'
import { JobSubmission } from './JobSubmission'
import { openCodeWarning, maxBudget, validBudget } from './studioFormat'
import { modelAuth } from './executionModels'
import { useGitStatus } from './GitPanels'
import { memoryInfo } from './memoryUi'
import { SkillSummary } from './SkillsLibrary'
import { GraphifyPanel } from './GraphifyPanel'
import { projectWaiting } from './questionUi'
import { projectActive, unmergedJob } from './gitStatus'
import { canDiscardTask } from './discardTaskUi'
import { gitRevision, newGitTaskReason, managed } from './gitStatus'
import { modes, Suggestions, type Estimate } from './Economy'
import type { Props } from './contract'
import type { JobDraft, Submit } from './useJobDraft'

export function JobComposer({
  p,
  studio,
  draft,
  busy,
  wait,
  submit,
  show,
  openJob,
}: {
  p: Props
  studio: NonNullable<Props['state']['studio']>
  draft: JobDraft
  busy: boolean
  wait: (value: boolean) => void
  submit: Submit
  show: (message: string) => void
  openJob: (id: string) => void
}) {
  const { control } = studio
  const {
    project,
    setProject,
    graphAttachment,
    setGraphAttachment,
    graphReason,
    graphSettings,
    acceptanceEnabled,
    selectedTester,
    setTeam,
    setPlannerId,
    selected,
    title,
    setTitle,
    description,
    setDescription,
    mode,
    setMode,
    budget,
    setBudget,
    limitsOK,
    chosenWorkers,
    planWorkers,
    leader,
    ids,
    estimateKey,
    recommendation,
    recommend,
    roster,
    localIds,
    available,
    externalPlanner,
    finalReview,
  } = draft
  const git = useGitStatus(
    selected?.id,
    control,
    p.post,
    gitRevision(studio.jobs, selected?.id || '', selected),
  )
  const gitReason = newGitTaskReason(selected, studio.jobs, git.status, git.busy)
  const blockingTask = selected && unmergedJob(studio.jobs, selected.id)
  const writable = chosenWorkers.filter((r) => r.write).length
  return (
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
        {selected && (
          <div className="gitPanel stack">
            <div className="row spread wrap">
              <b>Git новой задачи</b>
              <button type="button" disabled={!control || git.busy} onClick={() => void git.refresh()}>
                Обновить Git
              </button>
            </div>
            <small>
              {managed(selected)
                ? 'При первом запуске будет создана отдельная ветка; повторные попытки работают в ней.'
                : 'Git workflow нужно включить в настройках проекта.'}
            </small>
            {git.status && (
              <small>
                Текущая ветка: {git.status.branch || '—'} ·{' '}
                {git.status.unborn
                  ? 'нет начального коммита'
                  : git.status.dirty
                    ? 'есть изменения'
                    : 'рабочая папка чистая'}{' '}
                · {git.status.remoteAttached ? 'remote привязан' : 'remote не привязан'}
              </small>
            )}
            {git.error && (
              <small role="alert" className="danger">
                {git.error}
              </small>
            )}
            {gitReason && <small className="warning">{gitReason}</small>}
          </div>
        )}
        {selected && (
          <div className="memoryPanel stack composerMemory">
            <div className="row spread wrap">
              <b>Память проекта в новой задаче</b>
              <small title={selected.memory?.revision}>{memoryInfo(selected.memory)}</small>
            </div>
            <small>
              {selected.memory?.chars
                ? 'Эта сохранённая версия будет зафиксирована при создании задачи. Облачные исполнители получат её текст.'
                : 'Нет сохранённого текста памяти для передачи исполнителям.'}{' '}
              Изменить можно в настройках проекта; автоматического обращения к модели при сохранении нет.
            </small>
          </div>
        )}
        {selected && (
          <GraphifyPanel
            key={selected.id}
            project={selected}
            control={control}
            post={p.post}
            blocked={
              projectActive(studio.jobs, selected.id) || projectWaiting(studio.jobs, selected.id)
                ? 'Задача выполняется или ожидает ответа: дождитесь её завершения.'
                : undefined
            }
            attachment={graphAttachment}
            attach={setGraphAttachment}
          />
        )}
        {graphReason && <small className="warning">{graphReason}</small>}
        <label>
          Название
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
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
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Что должно измениться и как проверить результат?"
          />
        </label>
        <AcceptanceComposer draft={draft} control={control} busy={busy} />
        <ProviderChecks
          draft={draft}
          post={p.post}
          control={control}
          busy={busy}
          wait={wait}
          submit={submit}
        />
        <div className="stage">
          <h3>Режим работы</h3>
          <div className="economySwitch" role="group" aria-label="Режим работы">
            {modes.map((m) => (
              <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>
                {m}
              </button>
            ))}
          </div>
          <small className="muted">
            {mode === 'ECO'
              ? 'Компактные поручения; рекомендуемый итог 80–150 токенов, не лимит кода или проверок.'
              : mode === 'MAX'
                ? 'Для сложных задач и дополнительных проверок.'
                : 'Для обычной разработки.'}{' '}
            Состав команды, разрешения и выбранная приёмка сохраняются. Локальные этапы ждут свободного слота
            без запуска второй модели.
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
            ? 'Общий лимит включает план, исполнение и приёмку, в том числе локальные токены Qwen. 0 снимает ограничение. При задержке данных возможен перерасход.'
            : 'Введите целый бюджет от 0 до 1 000 000 000.'}
        </small>
        {!!chosenWorkers.length && <small className="muted">{openCodeWarning}</small>}
        <button
          disabled={
            !control ||
            busy ||
            !selected ||
            !ids.length ||
            !description.trim() ||
            !!graphReason ||
            acceptanceEnabled
          }
          onClick={() =>
            void submit(
              { action: 'estimate', project, title, description, roles: ids, ...graphSettings },
              (estimate: Estimate) => recommend({ key: estimateKey, estimate }),
            )
          }
        >
          <UsersRound />
          Подобрать команду
        </button>
        {acceptanceEnabled && (
          <small className="muted">
            Для защищённого цикла состав команды выбирается вручную: тестировщик и разработчики. Подбор
            команды отключён.
          </small>
        )}
        {!acceptanceEnabled && recommendation?.key === estimateKey && (
          <Suggestions
            estimate={recommendation.estimate}
            roles={roster}
            busy={busy || !control}
            apply={(m, list) => {
              setMode(m)
              setTeam(list)
              show('Команда обновлена · ' + m)
            }}
          />
        )}
        <JobSubmission
          draft={draft}
          busy={busy}
          control={control}
          gitReason={gitReason}
          discardBlockingJobId={
            blockingTask && canDiscardTask(blockingTask) && gitReason.includes(blockingTask.id)
              ? blockingTask.id
              : undefined
          }
          submit={submit}
          openJob={openJob}
        />
      </section>
      <section className="panel stack">
        <h2>
          {acceptanceEnabled ? 'Разработчики' : 'На задачу'} · {ids.length} из{' '}
          {acceptanceEnabled ? roster.filter(acceptanceDeveloper).length : roster.length}
        </h2>
        <small>С правом записи · {writable}</small>
        {acceptanceEnabled && (
          <small>
            Тестировщик: {selectedTester?.person || 'не выбран'} · назначается отдельно в профиле проверки.
          </small>
        )}
        {!!ids.length && <div className="brief">{chosenWorkers.map((r) => r.person).join(' → ')}</div>}
        <small>
          Навыки выбранных сотрудников будут зафиксированы с версией и SHA при создании карточки. Облачные
          исполнители получат текст своих навыков.
        </small>
        {!ids.length && <small>Назначьте и выберите хотя бы одного сотрудника OpenCode.</small>}
        {!!localIds.length && (externalPlanner || localIds.length < available.length) && (
          <div className="row wrap">
            <button type="button" onClick={() => setTeam(localIds)}>
              {externalPlanner ? 'Локальные модели для исполнения' : 'Только локальные модели'}
            </button>
            {localIds.length < available.length && (
              <button type="button" onClick={() => setTeam(available)}>
                {acceptanceEnabled ? 'Все разработчики' : 'Вся команда'}
              </button>
            )}
          </div>
        )}
        {externalPlanner && !!localIds.length && (
          <small className="muted">
            При выборе «Поручить план руководителю» план составит {leader.name} отдельно от исполнителей.
            {finalReview && ' Финальная приёмка повторно использует лимит руководителя.'}
          </small>
        )}
        {[...ids, ...roster.map((r) => r.id).filter((k) => !ids.includes(k))].map((id) => {
          const r = roster.find((r) => r.id === id)!,
            i = ids.indexOf(id),
            eligible = !acceptanceEnabled || acceptanceDeveloper(r)
          return (
            <div key={id} className="row spread stage">
              <label className="row">
                <input
                  type="checkbox"
                  checked={i >= 0}
                  disabled={!eligible || (i < 0 && ids.length >= 8)}
                  onChange={() => setTeam(i >= 0 ? ids.filter((x) => x !== id) : [...ids, id])}
                />
                <span>
                  {i >= 0 ? i + 1 + '. ' : ''}
                  {r.name}
                  <br />
                  <small className="muted">
                    {!eligible
                      ? acceptanceTester(r)
                        ? 'QA выбирается отдельно в профиле проверки'
                        : 'Не участвует как разработчик в этом цикле'
                      : r.write
                        ? 'Изменение файлов'
                        : 'Только чтение'}
                    {r.preferredModel ? ' · ' + r.preferredModel + ' · ' + modelAuth(r.preferredModel) : ''}
                  </small>
                  {!!r.skillRefs?.length && <SkillSummary refs={r.skillRefs} catalog={studio.skills || []} />}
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
  )
}
