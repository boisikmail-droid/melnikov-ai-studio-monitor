import { Bot, Plus } from 'lucide-react'
import type { JobDraft, Submit } from './useJobDraft'
import { modelAuth } from './executionModels'
import { openCodeWarning } from './studioFormat'

export function JobSubmission({
  draft,
  busy,
  control,
  gitReason,
  discardBlockingJobId,
  submit,
  openJob,
}: {
  draft: JobDraft
  busy: boolean
  control: boolean
  gitReason?: string
  discardBlockingJobId?: string
  submit: Submit
  openJob: (id: string) => void
}) {
  const {
    finalReview,
    setFinalReview,
    acceptanceEnabled,
    setAcceptanceEnabled,
    selectedTester,
    acceptanceReason,
    needsReviewParticipants,
    limitsOK,
    selected,
    ids,
    title,
    description,
    project,
    settings,
    leads,
    leader,
    setPlannerId,
    planWorkers,
    planProvider,
    pickedExecutors,
    setTitle,
    setDescription,
    setGraphAttachment,
    graphReason,
  } = draft
  // Explain the same validation rules without weakening the control ticket or enabling incomplete drafts.
  const commonReason = !control
    ? 'Нет права управления: запустите start.bat и используйте новую вкладку Studio. Останавливать работающий сервер не нужно.'
    : busy
      ? 'Дождитесь завершения предыдущего действия.'
      : !selected
        ? 'Выберите проект.'
        : selected.paused || selected.archived || !!selected.error
          ? 'Проект недоступен для исполнения.'
          : gitReason
            ? gitReason
            : graphReason
              ? graphReason
              : !description.trim()
                ? 'Заполните поле «Задание и критерии приёмки».'
                : !limitsOK
                  ? 'Укажите допустимый бюджет задачи.'
                  : ''
  const createReason =
    commonReason ||
    acceptanceReason ||
    (!ids.length
      ? 'Назначьте проекту и выберите хотя бы одного сотрудника OpenCode.'
      : needsReviewParticipants
        ? 'Для финальной приёмки выберите минимум двух участников.'
        : !title.trim()
          ? 'Заполните поле «Название».'
          : '')
  const planReason =
    commonReason ||
    acceptanceReason ||
    (!leader
      ? 'Добавьте руководителя в команду проекта.'
      : !planWorkers.length
        ? 'Добавьте хотя бы одного исполнителя для плана.'
        : '')
  function created({ id }: { id: string }) {
    openJob(id)
    setTitle('')
    setDescription('')
    setFinalReview(false)
    setAcceptanceEnabled(false)
    setGraphAttachment(undefined)
  }
  return (
    <>
      <label className="row">
        <input
          type="checkbox"
          checked={!acceptanceEnabled && finalReview}
          disabled={acceptanceEnabled}
          onChange={(e) => setFinalReview(e.target.checked)}
          aria-describedby={needsReviewParticipants ? 'final-review-participants' : undefined}
        />
        Финальная приёмка первым агентом
      </label>
      {acceptanceEnabled && (
        <small className="muted">Функциональные тесты заменяют отдельную финальную проверку моделью.</small>
      )}
      {needsReviewParticipants && (
        <small id="final-review-participants" className="muted">
          Для ручной задачи с финальной приёмкой выберите минимум двух участников.
        </small>
      )}
      <button
        className="primary"
        disabled={!!createReason}
        aria-describedby={createReason ? 'create-job-disabled-reason' : undefined}
        onClick={() =>
          submit(
            {
              action: 'create',
              project,
              title,
              description,
              roles: ids,
              ...settings,
              memoryRevision: selected?.memory?.revision ?? null,
            },
            created,
          )
        }
      >
        <Plus />
        Создать задачу
      </button>
      {createReason && (
        <small id="create-job-disabled-reason" className="muted">
          {createReason}
        </small>
      )}
      {discardBlockingJobId && gitReason && createReason === gitReason && (
        <button type="button" className="link" onClick={() => openJob(discardBlockingJobId)}>
          Открыть задачу {discardBlockingJobId} для удаления без слияния
        </button>
      )}
      {leads.length > 1 && (
        <label>
          Руководитель для составления плана
          <select value={leader?.id || ''} onChange={(e) => setPlannerId(e.target.value)}>
            {leads.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        disabled={!!planReason}
        aria-describedby={
          planReason
            ? planReason === createReason
              ? 'create-job-disabled-reason'
              : 'plan-job-disabled-reason'
            : undefined
        }
        onClick={() => {
          const participants = [
            'Руководитель — ' + leader.name,
            'Кандидаты на выполнение — ' + planWorkers.map((r) => r.name).join(', '),
            acceptanceEnabled
              ? 'Тестировщик — ' +
                selectedTester?.person +
                ' · ' +
                selectedTester?.preferredModel +
                ' · до 5 циклов локальной проверки.'
              : finalReview
                ? 'Финальная приёмка потребует ещё одного обращения к руководителю.'
                : 'Отдельной финальной приёмки не будет.',
          ].join('\n')
          if (
            !confirm(
              participants +
                '\n\n' +
                ('Составить план через OpenCode (' +
                  leader?.preferredModel +
                  ' · ' +
                  modelAuth(leader?.preferredModel) +
                  ')? До утверждения только чтение папки ' +
                  selected?.path +
                  '. ' +
                  openCodeWarning),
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
              provider: planProvider,
              planner: leader?.id,
              memoryRevision: selected?.memory?.revision ?? null,
            },
            created,
          )
        }}
      >
        <Bot />
        Поручить план руководителю
      </button>
      {planReason && planReason !== createReason && (
        <small id="plan-job-disabled-reason" className="muted">
          {planReason}
        </small>
      )}
      <small>
        {leader
          ? 'План составит ' +
            leader.person +
            '. ' +
            (pickedExecutors.length
              ? 'Кандидаты на выполнение — отмеченные исполнители.'
              : 'Руководитель сможет выбрать исполнителей из всей команды проекта.')
          : 'Чтобы поручить план, добавьте руководителя в команду проекта.'}
      </small>
      {finalReview && leader && <small>Финальную приёмку плана проведёт {leader.person}.</small>}
    </>
  )
}
