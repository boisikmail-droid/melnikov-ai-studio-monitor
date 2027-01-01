import type { Job, Row, Stage } from '../shared.ts'

export const timestamp = (value?: string) => {
  const n = value ? Date.parse(value) : NaN
  return Number.isFinite(n) ? n : undefined
}
export const newestFirst = (a: Row, b: Row) =>
  (timestamp(b.time) ?? -Infinity) - (timestamp(a.time) ?? -Infinity) || b.id - a.id
export const oldestFirst = (a: Row, b: Row) => -newestFirst(a, b)
const activeJob = (job: Job) => ['В работе', 'Остановка'].includes(job.status)
const activeStage = (stage: Stage) => ['В работе', 'Остановка'].includes(stage.status)
const positiveAttempt = (value?: number) => (Number.isSafeInteger(value) && value! > 0 ? value : undefined)
const belongs = (e: Row, j: Job) =>
  e.project === j.project && e.task === j.id && !!e.source?.startsWith('Студия · ')
const actionTypes = new Set([
  'assignment',
  'start',
  'prompt',
  'message',
  'reply',
  'tool',
  'file',
  'test',
  'error',
  'finish',
  'blocked',
  'stop',
  'question',
])
export const latestMeaningfulEvent = (events: Row[]) =>
  events
    .filter((e) => actionTypes.has(e.type) && !!e.title && timestamp(e.time) !== undefined)
    .sort(newestFirst)[0]

// Native stepId is a turn, not a Studio stage. Older data can be matched only by an exact session or a
// unique worker/attempt; where that cannot be established, leave the stage unknown rather than guessing.
export function observedStageIndex(job: Job, e: Row): number | undefined {
  if (Number.isSafeInteger(e.stageIndex) && e.stageIndex! >= 0 && e.stageIndex! < job.steps.length)
    return !e.workerId || job.steps[e.stageIndex!].id === e.workerId ? e.stageIndex : undefined
  const sessions = e.session
    ? job.steps.flatMap((s, i) =>
        s.session === e.session &&
        (!e.workerId || s.id === e.workerId) &&
        (e.attempt == null || s.attempt === e.attempt)
          ? [i]
          : [],
      )
    : []
  if (sessions.length === 1) return sessions[0]
  if (e.workerId && positiveAttempt(e.attempt)) {
    const candidates = job.steps.flatMap((s, i) =>
      s.id === e.workerId && s.attempt >= e.attempt! ? [i] : [],
    )
    if (candidates.length === 1) return candidates[0]
  }
  return undefined
}
export type ObservedAction = {
  time: string
  type: string
  title: string
  action?: string
  actionStatus?: string
  file?: string
  attempt: number
}
export function currentStageActivity(job: Job, index: number, events: Row[]): ObservedAction | undefined {
  const s = job.steps[index]
  if (!s || !activeJob(job) || !activeStage(s)) return undefined
  const started = timestamp(s.started)
  const a = s.activity
  if (
    a &&
    a.attempt === s.attempt &&
    !!a.title &&
    timestamp(a.time) !== undefined &&
    (started === undefined || timestamp(a.time)! >= started)
  )
    return a
  const e = latestMeaningfulEvent(
    events.filter(
      (e) =>
        belongs(e, job) &&
        observedStageIndex(job, e) === index &&
        (e.attempt === s.attempt || (!!s.session && e.session === s.session && e.attempt == null)) &&
        (started === undefined || (timestamp(e.time) ?? -Infinity) >= started),
    ),
  )
  return e
    ? {
        time: e.time,
        type: e.type,
        title: e.title,
        action: e.action,
        actionStatus: e.actionStatus,
        file: e.file,
        attempt: s.attempt,
      }
    : undefined
}
export type WorkerAssignment = { job: Job; index: number; stage: Stage; activity?: ObservedAction }
export function workerAssignments(jobs: Job[], events: Row[]) {
  const result = new Map<string, WorkerAssignment[]>()
  for (const job of jobs.filter(activeJob))
    job.steps.forEach((stage, index) => {
      if (!activeStage(stage)) return
      const item = { job, index, stage, activity: currentStageActivity(job, index, events) }
      const list = result.get(stage.id) || []
      list.push(item)
      result.set(stage.id, list)
    })
  return result
}
export type AttemptObservation = {
  key: string
  stage?: number
  worker: string
  attempt?: number
  status: string
  from?: number
  to?: number
  ms?: number
  live: boolean
  source: 'card' | 'journal'
}
const terminalStatus: Record<string, string> = {
  finish: 'Завершён',
  stop: 'Прервано',
  blocked: 'Заблокировано',
  question: 'Ожидает ответа',
}
function sameAttempt(a: Row, b: Row) {
  if (a.attempt != null && b.attempt != null && a.attempt !== b.attempt) return false
  if (a.stageIndex != null && b.stageIndex != null && a.stageIndex !== b.stageIndex) return false
  if (a.session && b.session) return a.session === b.session
  return (
    a.stageIndex != null &&
    a.stageIndex === b.stageIndex &&
    positiveAttempt(a.attempt)! > 0 &&
    a.attempt === b.attempt
  )
}
const span = (from?: number, to?: number) =>
  from !== undefined && to !== undefined && to >= from ? to - from : undefined
export function stageAttempts(job: Job, events: Row[], now = Date.now()): AttemptObservation[] {
  const ordered = events.filter((e) => belongs(e, job) && timestamp(e.time) !== undefined).sort(oldestFirst)
  const starts = ordered.filter((e) => e.type === 'start')
  const historical = starts.map((start): AttemptObservation => {
    const stage = observedStageIndex(job, start),
      from = timestamp(start.time)!
    const following = ordered.filter((e) => oldestFirst(start, e) < 0 && sameAttempt(start, e))
    const nextStart = following.find((e) => e.type === 'start')
    const terminal = following.find(
      (e) => !!terminalStatus[e.type] && (!nextStart || oldestFirst(e, nextStart) < 0),
    )
    const to = timestamp(terminal?.time)
    return {
      key: 'event:' + start.id,
      stage,
      worker: start.name || job.steps[stage ?? -1]?.person || start.role || 'Исполнитель не установлен',
      attempt: positiveAttempt(start.attempt),
      status: terminal ? terminalStatus[terminal.type] : 'Нет отметки завершения',
      from,
      to,
      ms: span(from, to),
      live: false,
      source: 'journal',
    }
  })
  const current: AttemptObservation[] = job.steps.map((s, index) => {
    const attempt = positiveAttempt(s.attempt)
    // Match persisted current attempt to the exact start observation, leaving prior attempts intact.
    const exact = historical.filter(
      (x) =>
        x.stage === index &&
        (x.attempt === attempt ||
          (x.attempt === undefined &&
            !!s.session &&
            starts.find((e) => 'event:' + e.id === x.key)?.session === s.session)),
    )
    const match = exact.at(-1)
    if (match) historical.splice(historical.indexOf(match), 1)
    const from = timestamp(s.started) ?? match?.from
    const live = activeJob(job) && activeStage(s) && from !== undefined
    const explicitEnd = timestamp(s.ended)
    const to = live && from !== undefined && now >= from ? now : (explicitEnd ?? match?.to)
    return {
      key: 'stage:' + index + ':' + (attempt ?? 0),
      stage: index,
      worker: s.person || s.name,
      attempt,
      status: live && job.status === 'Остановка' ? 'Остановка' : s.status,
      from,
      to,
      ms: span(from, to),
      live,
      source: timestamp(s.started) !== undefined ? 'card' : 'journal',
    }
  })
  return [...historical, ...current].sort(
    (a, b) =>
      (a.stage ?? Number.MAX_SAFE_INTEGER) - (b.stage ?? Number.MAX_SAFE_INTEGER) ||
      (a.attempt ?? 0) - (b.attempt ?? 0) ||
      (a.from ?? Infinity) - (b.from ?? Infinity),
  )
}
export function observedDuration(ms?: number, live = false) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return 'Нет данных о длительности'
  const sec = Math.floor(ms / 1000)
  const time =
    ms > 0 && ms < 1000
      ? 'Менее 1 с'
      : sec < 60
        ? sec + ' с'
        : sec < 3600
          ? Math.floor(sec / 60) + ' мин ' + (sec % 60) + ' с'
          : Math.floor(sec / 3600) + ' ч ' + Math.floor((sec % 3600) / 60) + ' мин'
  return live ? time + ' · идёт' : time
}
export function observedJobDuration(job: Job, events: Row[], now = Date.now()) {
  const rows = stageAttempts(job, events, now),
    starts = rows.flatMap((r) => (r.from === undefined ? [] : [r.from])),
    ends = rows.flatMap((r) => (r.to === undefined ? [] : [r.to]))
  if (!starts.length) return undefined
  const first = Math.min(...starts)
  if (activeJob(job)) return span(first, now)
  // Terminal cards with missing end marks must not use job.updated as an invented execution interval.
  if (rows.some((r) => r.from !== undefined && r.to === undefined) || !ends.length) return undefined
  return span(first, Math.max(...ends))
}
