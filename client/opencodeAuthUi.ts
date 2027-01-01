import {
  isOpenCodeProvider,
  type Job,
  type OpenCodeAuthProvider,
  type OpenCodeAuthFailure,
  type OpenCodeAuthStatus,
} from '../shared.ts'

export const authProviders = [
  'openai',
  'kimi-code-plan-global',
] as const satisfies readonly OpenCodeAuthProvider[]
export type AuthProvider = OpenCodeAuthProvider
export type AuthStatus = OpenCodeAuthStatus
export type AuthConnection = AuthStatus['connection']
export type AuthState = AuthStatus['state']
const connections = ['oauth', 'key', 'none', 'ambiguous', 'unknown'] as const
const states = ['unchecked', 'checking', 'ready', 'connecting', 'needs-login', 'error'] as const
export const authNames: Record<AuthProvider, string> = {
  openai: 'ChatGPT',
  'kimi-code-plan-global': 'Kimi Code',
}
export const authStateLabel: Record<AuthState, string> = {
  unchecked: 'Не проверено',
  checking: 'Проверяем подключение…',
  ready: 'Подключение обнаружено OpenCode',
  connecting: 'Ожидаем завершения подключения…',
  'needs-login': 'Требуется подключение',
  error: 'Подключение не подтверждено',
}
// Only server-redacted, bounded metadata is shown. No raw credential/URL or unknown response fields.
export function authReason(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 700) return undefined
  if (
    /https?:\/\/|(?:access|refresh)[_-]?token\s*[:=]|(?:api[_-]?key|authorization)\s*[:=]|sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{8,}/i.test(
      value,
    )
  )
    return undefined
  return value
}
export function authStatus(value: unknown, provider: AuthProvider): AuthStatus | undefined {
  if (!value || typeof value !== 'object') return undefined
  const x = value as Record<string, unknown>
  if (
    x.provider !== provider ||
    typeof x.configured !== 'boolean' ||
    typeof x.canConnect !== 'boolean' ||
    !connections.includes(x.connection as AuthConnection) ||
    !states.includes(x.state as AuthState)
  )
    return undefined
  return {
    provider,
    configured: x.configured,
    connection: x.connection as AuthConnection,
    state: x.state as AuthState,
    ...(authReason(x.reason) ? { reason: authReason(x.reason) } : {}),
    ...(typeof x.savedKey === 'boolean' ? { savedKey: x.savedKey } : {}),
    canConnect: x.canConnect,
    ...(x.operation &&
    typeof x.operation === 'object' &&
    'startedAt' in x.operation &&
    typeof x.operation.startedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(x.operation.startedAt) &&
    Number.isFinite(Date.parse(x.operation.startedAt))
      ? { operation: { startedAt: x.operation.startedAt } }
      : {}),
  }
}
export const authPending = (status?: AuthStatus) =>
  status?.state === 'checking' || status?.state === 'connecting'
const jobProvider = (model?: string): AuthProvider | undefined => {
  const id = model?.split('/')[0]
  return authProviders.find((p) => p === id)
}
// Structured diagnostics are authoritative. A historical generic CLI provider error is only a hint to check
// the known provider, never evidence of an expired credential.
export function jobAuthIssue(
  job: Job,
):
  | { provider: AuthProvider; message: string; confirmed: boolean; reason?: OpenCodeAuthFailure['reason'] }
  | undefined {
  if (!['Заблокировано', 'Ошибка'].includes(job.status)) return undefined
  const failedStage = (s: Job['steps'][number] | undefined) =>
    !!s && ['Заблокировано', 'Ошибка'].includes(s.status)
  const current = job.steps[job.index]
  const failed =
    (failedStage(current) && current.authFailure ? current : undefined) ||
    job.steps.find((s) => failedStage(s) && !!s.authFailure) ||
    (failedStage(current) ? current : job.steps.find(failedStage))
  if (!failed || !isOpenCodeProvider(failed.provider || job.provider)) return undefined
  const provider = jobProvider(failed.model || failed.preferredModel)
  if (!provider) return undefined
  const failure = failed.authFailure
  if (
    failure?.provider === provider &&
    ['expired', 'timeout', 'missing', 'ambiguous', 'provider-auth'].includes(failure.reason)
  ) {
    const message = authReason(failure.message)
    // Historical M66 timeout guidance encouraged fresh login. Timeout alone is not expiry.
    // Render current guidance without changing the saved historical error/event.
    const seconds = message?.match(/за (\d{1,3}) с(?:[. ]|$)/)?.[1]
    const wait =
      seconds && Number(seconds) >= 1 && Number(seconds) <= 600 ? 'за ' + seconds + ' с' : 'вовремя'
    return {
      provider,
      reason: failure.reason,
      message:
        failure.reason === 'timeout'
          ? provider === 'openai'
            ? 'ChatGPT · OpenCode не дождался обновления доступа ' +
              wait +
              '. Это не означает, что срок входа истёк. Подождите: обновление может завершиться позже (до 5 минут). Повторите текущий этап с тем же подключением, без нового входа. При повторном таймауте проверьте сеть/прокси.'
            : 'Kimi Code · OpenCode не получил ответ авторизации ' +
              wait +
              '. Проверьте сеть/прокси и повторите текущий этап с тем же подключением. Не меняйте ключ из-за одного таймаута.'
          : message || 'OpenCode сообщил об ошибке авторизации.',
      confirmed: true,
    }
  }
  if (job.status !== 'Заблокировано') return undefined
  const message = failed.result || job.error || ''
  if (
    provider === 'openai' &&
    /(?:ChatGPT sign-in expired or revoked|This ChatGPT sign-in has expired or was revoked\. Connect again\.)/i.test(
      message,
    )
  ) {
    return {
      provider,
      message: 'OpenCode: ChatGPT sign-in expired or revoked. Выполните вход повторно.',
      confirmed: true,
    }
  }
  if (message.startsWith('БЛОКИРОВКА. OpenCode: CLI сообщил ошибку провайдера или выполнения.')) {
    return {
      provider,
      message:
        'OpenCode сообщил общую ошибку провайдера или выполнения. Причина не уточнена; проверьте подключение перед ручным повтором.',
      confirmed: false,
    }
  }
  return undefined
}
