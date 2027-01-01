import type { GraphifyContextSummary, GraphifyRefresh, Project } from '../shared.ts'

export type GraphAttachment = GraphifyContextSummary & { project: string; stale?: boolean }
export const graphBudgetMin = 500
export const graphBudgetMax = 1500
export const graphBudgetDefault = 1000
export const validGraphBudget = (value: string) =>
  /^\d+$/.test(value) &&
  Number.isInteger(Number(value)) &&
  Number(value) >= graphBudgetMin &&
  Number(value) <= graphBudgetMax
export function graphAttachmentId(attachment: GraphAttachment | undefined, project: string) {
  return attachment?.project === project && !attachment.stale ? attachment.id : undefined
}
export function contextMatches(
  context: GraphifyContextSummary | undefined,
  status:
    { enabled: boolean; state: string; indexDigest?: string; context?: GraphifyContextSummary } | undefined,
) {
  return (
    !!context &&
    !!status?.enabled &&
    status.state === 'ready' &&
    !!status.indexDigest &&
    status.indexDigest === context.indexDigest &&
    (!status.context || status.context.id === context.id)
  )
}

export const graphRefreshing = (refresh?: GraphifyRefresh) =>
  refresh?.state === 'queued' || refresh?.state === 'building'
export function graphBusyReason(project?: Project) {
  return graphRefreshing(project?.graphify?.refresh)
    ? 'Локальное обновление Graphify занимает проект. Дождитесь окончания; модель не запущена.'
    : ''
}
export function graphRefreshKey(project?: Project) {
  const r = project?.graphify?.refresh
  return JSON.stringify([
    project?.graphify?.enabled,
    r?.state,
    r?.queuedAt,
    r?.startedAt,
    r?.finishedAt,
    r?.index?.indexDigest,
    r?.index?.head,
  ])
}
export function graphRefreshLabel(refresh?: GraphifyRefresh) {
  if (refresh?.outcome === 'cancelled') return 'Автообновление отменено'
  if (!refresh || refresh.state === 'idle') return 'Обновление ещё не выполнялось'
  if (refresh.state === 'queued') return 'Обновление в очереди'
  if (refresh.state === 'building') return 'Строится локальный индекс'
  if (refresh.state === 'error') return 'Не удалось обновить индекс'
  if (refresh.outcome === 'unchanged') return 'Изменений нет — перестроение пропущено'
  if (refresh.outcome === 'built') return 'Локальный индекс обновлён'
  return 'Обновление завершено'
}
