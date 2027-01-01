import { isAbsolute, relative } from 'node:path'
import type { Stage, StageActivity } from '../shared.ts'
import type { Signal } from './executionTypes.ts'
import { ignored, redactFull } from './projects.ts'

const controls = /[\u0000-\u001f\u007f-\u009f\p{Cf}]/gu
function clean(value: unknown, limit: number) {
  return typeof value === 'string'
    ? redactFull(value).replace(controls, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
    : ''
}
export function activityFile(root: string, value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 1000) return undefined
  const p = (isAbsolute(value) ? relative(root, value) : value).replaceAll('\\', '/')
  if (
    !p ||
    isAbsolute(p) ||
    p.startsWith('/') ||
    p.split('/').includes('..') ||
    ignored.test(p) ||
    /(^|\/)(?:\.env[^/]*|\.git(?:\/|$)|auth\.json|credential[^/]*|.*(?:private[-_]?key|password|secret|api[-_]?key).*)|\.(?:pem|key|pfx|p12|sqlite|db)$/i.test(
      p,
    ) ||
    clean(p, 500) !== p
  )
    return undefined
  return p
}
export function startStageActivity(step: Stage, title: string, type: 'prepare' | 'test' = 'prepare') {
  step.activity = { time: new Date().toISOString(), type, title: clean(title, 180), attempt: step.attempt }
}
export function observeStageActivity(step: Stage, root: string, event: Signal) {
  if (event.type === 'usage' || event.type === 'timing') return
  const file = activityFile(root, event.file)
  if (event.type === 'file' && !file) return
  const title =
    event.type === 'message'
      ? 'Получено сообщение исполнителя'
      : event.type === 'start'
        ? 'Сеанс исполнителя запущен'
        : clean(event.title, 180) || 'Зарегистрировано действие исполнителя'
  const action = clean(event.action, 50),
    actionStatus = clean(event.actionStatus, 50)
  const result: StageActivity = {
    time: new Date().toISOString(),
    type: event.type,
    title,
    attempt: step.attempt,
    ...(action ? { action } : {}),
    ...(actionStatus ? { actionStatus } : {}),
    ...(file ? { file } : {}),
  }
  step.activity = result
}
