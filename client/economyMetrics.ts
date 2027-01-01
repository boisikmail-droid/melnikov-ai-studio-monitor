import type { Row } from '../shared.ts'

export const usageKeys = ['total', 'input', 'freshInput', 'cached', 'write', 'output', 'reasoning'] as const
export type UsageKey = (typeof usageKeys)[number]
export const usageLabels: Record<UsageKey, string> = {
  total: 'Всего',
  input: 'Вход',
  freshInput: 'Новый вход',
  cached: 'Чтение кеша',
  write: 'Запись кеша',
  output: 'Выход',
  reasoning: 'Токены рассуждений',
}
type Usage = Partial<Record<UsageKey, number>>
export const measured = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
export const countLabel = (n: unknown) => (measured(n) ? n.toLocaleString('ru-RU') : '—')
export const msLabel = (n: unknown) =>
  !measured(n)
    ? '—'
    : n < 1000
      ? Math.round(n).toLocaleString('ru-RU') + ' мс'
      : (n / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' с'
export function hitShare(input: unknown, cached: unknown) {
  return measured(input) && measured(cached) && input > 0 && cached <= input
    ? ((100 * cached) / input).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + '%'
    : '—'
}
export const usageText = (u: Usage) =>
  usageKeys
    .filter((k) => measured(u[k]))
    .map((k) => usageLabels[k] + ' ' + countLabel(u[k]))
    .join(' · ')
const counters = (): Record<UsageKey, number> =>
  Object.fromEntries(usageKeys.map((key) => [key, 0])) as Record<UsageKey, number>
export const usageTotals = () => ({ usage: counters(), count: counters(), events: 0 })
export function addUsage(data: ReturnType<typeof usageTotals>, usage: Usage) {
  data.events++
  for (const k of usageKeys) {
    const value = usage[k]
    if (measured(value)) {
      data.usage[k] += value
      data.count[k]++
    }
  }
}
export function usageTotalLabel(data: ReturnType<typeof usageTotals>, key: UsageKey) {
  if (!data.count[key]) return '—'
  return (data.count[key] === data.events ? '' : '≥ ') + countLabel(data.usage[key])
}
export function median(values: number[]) {
  const valid = values.filter(measured).sort((a, b) => a - b)
  const middle = Math.floor(valid.length / 2)
  return !valid.length
    ? undefined
    : valid.length % 2
      ? valid[middle]
      : (valid[middle - 1] + valid[middle]) / 2
}
type Timing = NonNullable<Row['timing']>
export const timingLabels: Record<string, string> = {
  queue: 'Ожидание локального слота',
  prepare: 'Подготовка этапа',
  'first-event': 'До первого события CLI',
  'first-visible': 'До первого ответа/инструмента',
  turn: 'Интервал хода',
  complete: 'Работа CLI целиком',
  check: 'Синтаксическая проверка',
}
export const cacheLabel = (cache?: 'hit' | 'miss') =>
  cache === 'hit' ? 'Кеш: попадание' : cache === 'miss' ? 'Кеш: промах' : 'Кеш: —'
export const outcomeLabel = (o?: string) =>
  (
    ({
      checked: 'проверено',
      skipped: 'пропущено',
      failed: 'ошибка',
      stop: 'ответ завершён',
      'tool-calls': 'вызовы инструментов',
      length: 'ограничение длины',
    }) as Record<string, string>
  )[o || ''] ||
  o ||
  '—'
export function timingText(t: Timing) {
  return [
    (timingLabels[t.phase] || t.phase) + ': ' + msLabel(t.ms),
    t.cache ? cacheLabel(t.cache) : '',
    t.coalesced ? 'Общая параллельная подготовка' : '',
    measured(t.preflightMs) ? 'Preflight: ' + msLabel(t.preflightMs) : '',
    measured(t.tools) ? 'Инструменты: ' + countLabel(t.tools) : '',
    t.outcome ? 'Итог: ' + outcomeLabel(t.outcome) : '',
    t.incomplete ? 'Расход может быть неполным' : '',
    t.usageKnown === false ? 'Расход не сообщён' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
export function timingTotals(events: Row[], since: number) {
  const result = {
    preflight: { hits: 0, misses: 0, coalesced: 0, times: [] as number[] },
    checks: { hits: 0, misses: 0, skipped: 0, failed: 0, times: [] as number[] },
    queue: [] as number[],
    firstEvent: [] as number[],
    firstVisible: [] as number[],
    complete: [] as number[],
    prepare: [] as number[],
    turns: 0,
    turnTimes: [] as number[],
    missingUsageTurns: 0,
    incompleteAttempts: 0,
    knownUsageTurns: 0,
  }
  for (const e of events) {
    const at = Date.parse(e.time)
    if (e.type !== 'timing' || !e.task || !e.timing || !Number.isFinite(at) || at < since) continue
    const t = e.timing
    if (t.phase === 'prepare') {
      if (measured(t.ms)) result.prepare.push(t.ms)
      if (measured(t.preflightMs)) result.preflight.times.push(t.preflightMs)
      if (t.cache === 'hit') result.preflight.hits++
      if (t.cache === 'miss') result.preflight.misses++
      if (t.coalesced) result.preflight.coalesced++
    } else if (t.phase === 'queue' && measured(t.ms)) result.queue.push(t.ms)
    else if (t.phase === 'first-event' && measured(t.ms)) result.firstEvent.push(t.ms)
    else if (t.phase === 'first-visible' && measured(t.ms)) result.firstVisible.push(t.ms)
    else if (t.phase === 'complete') {
      if (measured(t.ms)) result.complete.push(t.ms)
      if (t.incomplete) result.incompleteAttempts++
    } else if (t.phase === 'turn') {
      result.turns++
      if (measured(t.ms)) result.turnTimes.push(t.ms)
      if (t.usageKnown === false) result.missingUsageTurns++
      else if (t.usageKnown === true) result.knownUsageTurns++
    } else if (t.phase === 'check') {
      if (measured(t.ms)) result.checks.times.push(t.ms)
      if (t.outcome === 'checked' && t.cache === 'hit') result.checks.hits++
      if (t.outcome === 'checked' && t.cache === 'miss') result.checks.misses++
      if (t.outcome === 'skipped') result.checks.skipped++
      if (t.outcome === 'failed') result.checks.failed++
    }
  }
  return result
}
