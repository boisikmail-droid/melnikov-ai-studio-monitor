import type { Project, Row } from '../shared'

export const number = (n?: number) => (n == null ? '—' : n.toLocaleString('ru-RU'))
export const short = (n?: number) =>
  n == null ? '—' : n.toLocaleString('ru-RU', { notation: 'compact', maximumFractionDigits: 1 })
export const stamp = (s?: string) => (s ? new Date(s).toLocaleString('ru-RU') : 'Нет данных')
export const day = () => new Date().setHours(0, 0, 0, 0)
export function codexWindowName(minutes: number | undefined, index: number) {
  if (minutes === 300) return '5 часов'
  if (minutes === 10080) return '7 дней'
  if (minutes === 43200) return '30 дней'
  return minutes ? number(minutes) + ' мин' : index ? 'Дополнительное окно' : 'Основное окно'
}
export const tokenSum = (events: Row[]) =>
  events.reduce<number | undefined>(
    (sum, e) => (e.usage?.total == null ? sum : (sum ?? 0) + e.usage.total),
    undefined,
  )
export const enabled = (p: Project) => !p.error && !p.archived && !p.paused
export const status = (p: Project) =>
  p.error ? 'Недоступен' : p.archived ? 'В архиве' : p.paused ? 'На паузе' : 'Мониторинг'
