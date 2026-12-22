import type { KimiQuota, KimiQuotaWindow } from '../shared.ts'

// Остаток квоты подписки Kimi Code. Кодинг-API заголовки квоты не отдаёт,
// но endpoint /usages (тот же, что использует команда /usage в CLI) принимает
// ключ подписки как Bearer и возвращает окна 5ч / 7д / месяц.
const DEFAULT_BASE = 'https://api.kimi.com/coding/v1'

function entry(label: string, raw: unknown): KimiQuotaWindow | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const ratio = typeof r.used_ratio === 'number' ? r.used_ratio : undefined
  const reset = typeof r.reset_time === 'string' && r.reset_time ? r.reset_time : undefined
  if (ratio === undefined && !reset) return undefined
  return { label, ratio, reset }
}

export async function fetchKimiQuota(apiKey: string, baseOverride?: string): Promise<KimiQuota> {
  const base = (baseOverride ?? (apiKey.startsWith('sk-kimi-') ? DEFAULT_BASE : '')).replace(/\/+$/, '')
  if (!base) throw new Error('Квота доступна только для ключа подписки Kimi Code (sk-kimi-)')
  const res = await fetch(base + '/usages', {
    headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const data = (await res.json()) as Record<string, any>
  const windows: KimiQuotaWindow[] = []
  const usages = data?.usages
  for (const [key, label] of [
    ['limit_5h', '5 часов'],
    ['limit_7d', '7 дней'],
    ['limit_month_total', 'Месяц · общий'],
    ['limit_month_code', 'Месяц · код'],
  ] as const) {
    const w = entry(label, usages?.[key])
    if (w) windows.push(w)
  }
  if (Array.isArray(data?.limits)) {
    for (const item of data.limits) {
      const detail = item?.detail
      if (!detail) continue
      const unit = item?.window?.timeUnit === 'TIME_UNIT_MINUTE' ? item.window.duration : 0
      windows.push({
        label: unit ? 'Запросы · ' + unit + ' мин' : 'Запросы',
        used: Number(detail.used) || 0,
        remaining: Number(detail.remaining) || 0,
        limit: Number(detail.limit) || 0,
        reset: typeof detail.resetTime === 'string' ? detail.resetTime : undefined,
      })
    }
  }
  return { time: new Date().toISOString(), windows }
}
