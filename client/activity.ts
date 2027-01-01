import type { Job, Row } from '../shared.ts'

export type Span = {
  key: string
  project: string
  session: string
  role: string
  title: string
  job?: string
  from: number
  to: number
  status: string
  live: boolean
}

// A Desktop thread may contain multiple turns with idle gaps between them.
export function activity(events: Row[], jobs: Job[], now: number, since: number) {
  const spans: Span[] = []
  const pending = new Map<string, Span>()
  const byJob = new Map(jobs.map((j) => [j.id, j]))
  const seen = new Set<string>()
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (!e.session) continue
    const key = e.project + '|' + e.session
    const time = Date.parse(e.time)
    if (!Number.isFinite(time) || time > now) continue
    if (e.type === 'start') {
      const candidate = e.source?.startsWith('Студия · ') ? byJob.get(e.task || '') : undefined
      const job = candidate?.project === e.project ? candidate : undefined
      const span = {
        key: e.key,
        project: e.project,
        session: e.session,
        job: job?.id,
        role: e.role || e.name || 'Руководитель',
        title: job?.title || e.task || 'Сеанс Codex',
        from: time,
        to: time,
        status: 'Нет данных о завершении',
        live: false,
      }
      if (job) seen.add(key)
      pending.set(key, span)
      spans.push(span)
      continue
    }
    const s = pending.get(key)
    if (!s) continue
    s.to = Math.max(s.to, time)
    if (!s.job && ['assignment', 'prompt'].includes(e.type) && e.text) {
      s.title =
        e.text
          .replace(/^Message Type: NEW_TASK\s*Payload:\s*/i, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 100) || s.title
    }
    if (e.type === 'finish' || e.type === 'stop' || e.type === 'blocked' || e.type === 'question') {
      s.status =
        e.type === 'question'
          ? 'Ожидает ответа'
          : e.type === 'blocked'
            ? 'Заблокировано'
            : e.type === 'finish'
              ? 'Завершён'
              : 'Прервано'
      pending.delete(key)
    }
  }
  for (const s of pending.values()) {
    const j = byJob.get(s.job || '')
    if (
      j
        ? j.steps.some((step) => step.session === s.session && step.status === 'В работе') &&
          ['В работе', 'Остановка'].includes(j.status)
        : now - s.to < 900000
    ) {
      s.live = true
      s.to = now
      s.status = j?.status || 'Активность Codex'
    }
  }
  for (const j of jobs)
    for (const step of j.steps) {
      if (!step.started || (step.session && seen.has(j.project + '|' + step.session))) continue
      const live = !step.ended && ['В работе', 'Остановка'].includes(j.status)
      spans.push({
        key: j.id + j.steps.indexOf(step),
        project: j.project,
        session: step.session || '',
        role: step.name,
        title: j.title,
        job: j.id,
        from: Date.parse(step.started),
        to: Date.parse(step.ended || '') || (live ? now : Date.parse(j.updated)),
        live,
        status: live ? j.status : step.status,
      })
    }
  const rows = spans
    .filter((s) => s.to >= since && s.from <= now)
    .sort((a, b) => Number(b.live) - Number(a.live) || b.to - a.to)
  const loads = new Map<string, { count: number; ms: number; live: number }>()
  for (const s of rows) {
    const l = loads.get(s.role) || { count: 0, ms: 0, live: 0 }
    l.count++
    if (s.live) l.live++
    l.ms += Math.max(0, Math.min(now, s.to) - Math.max(since, s.from))
    loads.set(s.role, l)
  }
  return { rows, loads: [...loads].sort((a, b) => b[1].ms - a[1].ms) }
}
