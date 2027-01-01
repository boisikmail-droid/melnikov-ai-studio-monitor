import type { Job, StudioRole } from '../shared'

export const acceptanceProfile = 'html-js-v1' as const
const developerRoles = new Set(['dev', 'fullstack', 'frontend', 'backend'])
export const acceptanceDeveloper = (r: StudioRole) => r.write && developerRoles.has(r.roleId || '')
export const acceptanceTester = (r: StudioRole) => !r.write && r.roleId === 'qa'

export const acceptanceStatus = {
  pending: 'Ожидает запуска',
  authoring: 'Тестировщик описывает проверки',
  baseline: 'Проверка исходного состояния',
  implementing: 'Разработчик исправляет код',
  testing: 'Локальная браузерная проверка',
  passed: 'Проверка пройдена',
  blocked: 'Цикл остановлен',
} as const

export const acceptanceRunStatus = {
  passed: 'Пройдено',
  failed: 'Не пройдено',
  unavailable: 'Среда недоступна',
  blocked: 'Проверка заблокирована',
  unverified: 'Не подтверждено',
} as const

// A model answer or a baseline result never establishes functional acceptance.
export function acceptanceConfirmed(job: Pick<Job, 'acceptance'>) {
  const a = job.acceptance
  const last = a?.runs?.at(-1)
  return !!(
    a &&
    a.status === 'passed' &&
    a.sha256 &&
    /^[a-f0-9]{64}$/i.test(a.sha256) &&
    a.count &&
    a.count > 0 &&
    last?.phase === 'verification' &&
    last.status === 'passed' &&
    last.attempt === a.attempts &&
    last.attempt > 0 &&
    last.attempt <= a.maxAttempts &&
    last.checks.length === a.count &&
    new Set(last.checks.map((c) => c.id)).size === a.count &&
    last.checks.every((c) => c.status === 'passed')
  )
}

export function acceptanceLabel(job: Pick<Job, 'acceptance'> & Partial<Pick<Job, 'status'>>) {
  const a = job.acceptance
  if (!a) return ''
  if (a.status !== 'passed' && a.status !== 'blocked') {
    const paused: Record<string, string> = {
      Остановка: 'Остановка запрошена',
      Прервано: 'Цикл приостановлен',
      'Ожидает ответа': 'Ожидает ответа пользователя',
      'Лимит токенов': 'Цикл приостановлен по бюджету',
      Ошибка: 'Этап завершился ошибкой',
      Заблокировано: 'Этап заблокирован',
      'На утверждении': 'Ожидает утверждения плана',
    }
    if (job.status && paused[job.status]) return paused[job.status]
  }
  return a.status === 'passed' && !acceptanceConfirmed(job)
    ? 'Результат не подтверждён журналом'
    : acceptanceStatus[a.status] || 'Состояние не установлено'
}
