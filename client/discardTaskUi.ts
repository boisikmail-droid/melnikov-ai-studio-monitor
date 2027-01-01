import type { Job, GitDiscardPreview, GitDiscardResult } from '../shared.ts'

export const discardStatuses = ['Ошибка', 'Заблокировано', 'Прервано', 'Лимит токенов'] as const
export const canDiscardTask = (job: Job) =>
  !!(job.gitManaged && job.git && !job.git.merged && discardStatuses.some((s) => s === job.status))
export type DiscardPreview = GitDiscardPreview
export type DiscardResult = GitDiscardResult
const hash = (v: unknown): v is string => typeof v === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(v)
const safeString = (v: unknown, max: number): v is string =>
  typeof v === 'string' && !!v.trim() && v.length <= max && !/[\x00-\x1f\x7f]/.test(v)
export function parseDiscardPreview(value: unknown, job: Job): DiscardPreview | undefined {
  if (!canDiscardTask(job) || !value || typeof value !== 'object') return undefined
  const v = value as Partial<DiscardPreview>,
    g = job.git!
  if (
    v.job !== job.id ||
    v.project !== job.project ||
    v.taskBranch !== g.taskBranch ||
    v.baseBranch !== g.baseBranch ||
    v.taskHead !== (g.taskHead || g.baseCommit) ||
    !hash(v.taskHead) ||
    !hash(v.baseHead) ||
    !safeString(v.revision, 256) ||
    typeof v.needsCommit !== 'boolean' ||
    (v.recoveryReady !== undefined && typeof v.recoveryReady !== 'boolean') ||
    (v.recoveryReady === true && v.needsCommit) ||
    !Array.isArray(v.paths) ||
    !Array.isArray(v.committedPaths)
  )
    return undefined
  const paths = v.paths
  const validPaths = (list: DiscardPreview['paths']) =>
    list.length <= 5000 &&
    list.every((f) => !!f && safeString(f.path, 1000) && safeString(f.status, 40)) &&
    new Set(list.map((f) => f.path)).size === list.length
  if (!validPaths(paths) || !validPaths(v.committedPaths)) return undefined
  return {
    job: v.job,
    project: v.project,
    taskBranch: v.taskBranch,
    taskHead: v.taskHead,
    baseBranch: v.baseBranch,
    baseHead: v.baseHead,
    paths: paths.map((f) => ({ path: f.path, status: f.status })),
    committedPaths: v.committedPaths.map((f) => ({ path: f.path, status: f.status })),
    ...(v.recoveryReady !== undefined ? { recoveryReady: v.recoveryReady } : {}),
    needsCommit: v.needsCommit,
    revision: v.revision,
  }
}
export function parseDiscardResult(value: unknown, preview: DiscardPreview): DiscardResult | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Partial<DiscardResult>
  if (
    v.ok !== true ||
    v.recoveryBranch !== preview.taskBranch ||
    v.baseBranch !== preview.baseBranch ||
    !hash(v.recoveryCommit)
  )
    return undefined
  return {
    ok: true,
    recoveryBranch: v.recoveryBranch,
    recoveryCommit: v.recoveryCommit,
    baseBranch: v.baseBranch,
  }
}
