import type { Job, Project, GitProjectStatus as NativeGitProjectStatus } from '../shared.ts'
import { activeJob } from './executionModels.ts'
import { canDiscardTask } from './discardTaskUi.ts'
import { waitingForAnswer, projectWaiting } from './questionUi.ts'
import { graphBusyReason, graphRefreshKey } from './graphifyUi.ts'

// Shared server contract; optional scoped diff has no effect when absent.
export type GitJob = Job
export type GitProjectStatus = NativeGitProjectStatus & {
  diff?: { text: string; added?: number; removed?: number; truncated?: boolean }
}
export const gitOf = (job: Job) => job.git
export const managed = (project?: Project) => !!project?.gitWorkflow
export const branchState = (job: Job) => {
  const g = gitOf(job)
  return !g
    ? !job.gitManaged
      ? 'Без ветки · история'
      : 'Ветка при запуске'
    : g.merged
      ? 'Слито в ' + g.baseBranch
      : g.commits?.length
        ? 'Есть коммит · ' + g.taskBranch
        : 'Ветка · ' + g.taskBranch
}
export const unmergedJob = (jobs: Job[], project: string, except?: string) =>
  jobs.find((j) => j.project === project && j.id !== except && !!gitOf(j) && !gitOf(j)?.merged)
export const projectActive = (jobs: Job[], project: string, except?: string) =>
  jobs.find((j) => j.project === project && j.id !== except && activeJob(j))
export const gitRevision = (jobs: Job[], project: string, projectState?: Project) =>
  JSON.stringify(
    jobs
      .filter((j) => j.project === project)
      .map((j) => [j.id, j.status, gitOf(j)?.taskHead, gitOf(j)?.merged?.hash, gitOf(j)?.commits?.length]),
  ) + graphRefreshKey(projectState)
export function newGitTaskReason(
  project: Project | undefined,
  jobs: Job[],
  status?: GitProjectStatus,
  loading = false,
) {
  if (!project || !managed(project))
    return project ? 'Включите Git в настройках проекта перед созданием новой задачи.' : ''
  const waiting = projectWaiting(jobs, project.id)
  if (waiting)
    return 'Задача ' + waiting.id + ' ожидает вашего ответа. Проект зарезервирован до ответа или отмены.'
  const active = projectActive(jobs, project.id)
  if (active)
    return 'В проекте уже выполняется задача ' + active.id + '. Дождитесь её остановки или завершения.'
  const graphBusy = graphBusyReason(project)
  if (graphBusy) return graphBusy
  const pending = unmergedJob(jobs, project.id)
  if (pending)
    return (
      'Завершите Git-ветку задачи ' +
      pending.id +
      ' (коммит и слияние)' +
      (canDiscardTask(pending) ? ' или откройте её карточку и выберите «Удалить задачу без слияния»' : '') +
      ' перед следующей задачей.'
    )
  if (loading) return 'Проверяем Git проекта…'
  if (!status) return 'Не подтверждён статус Git. Обновите его перед созданием задачи.'
  if (status.active) return 'В проекте уже выполняется задача.'
  if (!status.enabled || status.kind !== 'repo') return status.blocked || 'Git проекта не готов.'
  if (status.branch?.startsWith('studio/'))
    return 'Выбрана незавершённая ветка Studio. Завершите её или вручную выберите базовую ветку.'
  if (status.unborn) return 'Сделайте начальный коммит в настройках проекта.'
  if (status.staged || status.dirty || status.omitted)
    return 'Рабочая папка содержит незакоммиченные/скрытые изменения. Проверьте Git в настройках проекта.'
  return (
    status.blocked || (!status.branch || !status.head ? 'Не подтверждена текущая базовая ветка Git.' : '')
  )
}
export const gitPathList = (s: GitProjectStatus) => s.files.map((f) => f.status + ' ' + f.path).join('\n')
export function taskGitReason(
  job: Job,
  status: GitProjectStatus | undefined,
  action: 'commit' | 'merge',
  busy: boolean,
  control: boolean,
) {
  const g = gitOf(job)
  if (!control) return 'Нет права управления.'
  if (busy) return 'Дождитесь завершения операции.'
  if (!g || g.merged) return 'Ветка задачи отсутствует или уже слита.'
  if (g.discardPending)
    return 'Незавершённое удаление: сначала завершите операцию «Удалить задачу без слияния».'
  if (waitingForAnswer(job)) return 'Задача ожидает ответа: сначала ответьте или отмените ожидание.'
  if (activeJob(job) || status?.active) return 'Остановите задачу и дождитесь фактического завершения.'
  if (!status || !status.enabled || status.kind !== 'repo') return 'Статус Git не подтверждён.'
  if (status.branch !== g.taskBranch) return 'Текущая ветка не совпадает с веткой задачи.'
  if (!status.head || status.head !== (g.taskHead || g.baseCommit))
    return 'HEAD отличается от записанной истории задачи.'
  if (status.files.some((f) => f.status.includes('U') || ['DD', 'AA'].includes(f.status.trim())))
    return 'Есть конфликт Git; разрешите его вручную.'
  if (status.staged) return 'В индексе уже есть изменения. Разрешите их вручную, без автоматического сброса.'
  if (status.omitted)
    return 'Обнаружены скрытые или запрещённые изменения; автоматическая операция недоступна.'
  if (action === 'commit') {
    if (!status.dirty || !status.files.length) return 'Нет новых изменений для коммита.'
    if (status.files.some((f) => !['??', ' M'].includes(f.status)))
      return 'Есть неподдерживаемые удаления, переименования или изменения индекса; действуйте вручную.'
    const safe = new Set((g.files || []).map((f) => f.path))
    if (status.files.some((f) => !safe.has(f.path)))
      return 'Есть изменения вне подтверждённых файлов задачи. Проверьте их вручную.'
  } else {
    if (status.dirty) return 'Сначала закоммитьте изменения задачи или устраните конфликт вручную.'
  }
  return ''
}
