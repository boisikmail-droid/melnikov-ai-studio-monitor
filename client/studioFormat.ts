import type { Job } from '../shared.ts'

export const maxBudget = 1_000_000_000
export const validBudget = (value: string) => /^\d+$/.test(value) && Number(value) <= maxBudget
export const validBudgetExtension = (value: string, spent: number) =>
  validBudget(value) && (Number(value) === 0 || Number(value) > spent)

export function providerDisclosure(jobs: Job[]) {
  const sources = new Set(jobs.flatMap((j) => j.steps.map((s) => s.provider || j.provider || 'codex')))
  return [
    sources.has('codex') && 'GPT передаёт задание и контекст в Codex и использует лимит аккаунта.',
    sources.has('kimi') && 'Kimi передаёт задание и контекст в API Moonshot.',
    sources.has('kimi-code') && 'Kimi Code CLI обращается к API Kimi; его токены не входят в бюджет задачи.',
    sources.has('qwen') && 'Qwen выполняется локально.',
  ]
    .filter(Boolean)
    .join('\n')
}
export const fmt = (n: number) => n.toLocaleString('ru-RU')
export const duration = (start?: string, end?: string) => {
  if (!start) return '—'
  const s = Math.max(0, Math.floor(((end ? Date.parse(end) : Date.now()) - Date.parse(start)) / 1000))
  return s >= 60 ? Math.floor(s / 60) + ' мин ' + (s % 60) + ' с' : s + ' с'
}
export const badge = (s: string) =>
  s === 'Готово' || s === 'Завершён'
    ? 'var(--green)'
    : s === 'В работе'
      ? 'var(--accent)'
      : s === 'Ошибка' || s === 'Заблокировано' || s === 'Лимит токенов'
        ? 'var(--red)'
        : s === 'На проверке'
          ? 'var(--blue)'
          : 'var(--muted)'
