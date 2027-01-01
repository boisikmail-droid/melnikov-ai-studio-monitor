import type { OpenCodeAuthFailure, OpenCodeAuthProvider } from '../shared.ts'

export function authProvider(model: string): OpenCodeAuthProvider | undefined {
  const prefix = model.split('/')[0]
  return prefix === 'openai' || prefix === 'kimi-code-plan-global' ? prefix : undefined
}

// OpenCode 2.7.0 Credential.refresh lets a caller wait 30s while its
// globally owned native refresh may be completing later (bound 5 minutes).
// A typed wait timeout is not evidence that the stored grant was revoked.
function timeoutMessage(provider: OpenCodeAuthProvider, seconds?: number) {
  const wait = seconds === undefined ? 'за отведённое время' : 'за ' + seconds + ' с'
  return provider === 'openai'
    ? 'ChatGPT · OpenCode не дождался обновления доступа ' +
        wait +
        '. Это не означает, что срок входа истёк. Нативное обновление может завершиться позже (до 5 минут). Подождите и повторите текущий этап с тем же подключением, без нового входа. При повторном таймауте проверьте сеть/прокси.'
    : 'Kimi Code · OpenCode не получил ответ авторизации ' +
        wait +
        '. Проверьте сеть/прокси, затем повторите текущий этап с тем же подключением. Не меняйте сохранённый ключ из-за одного таймаута.'
}

export function authFailure(
  provider: OpenCodeAuthProvider,
  reason: OpenCodeAuthFailure['reason'],
): OpenCodeAuthFailure {
  const label = provider === 'openai' ? 'ChatGPT' : 'Kimi Code'
  const message =
    reason === 'expired'
      ? label +
        ' · срок входа истёк или доступ отозван. Подключитесь заново в настройках авторизации OpenCode.'
      : reason === 'timeout'
        ? timeoutMessage(provider)
        : reason === 'missing'
          ? label +
            ' · не подтверждено подключение нужной подписки. Подключите её в настройках авторизации OpenCode.'
          : reason === 'ambiguous'
            ? label +
              ' · несколько или неподходящие способы входа. Проверьте активное подключение в OpenCode; автоматической замены не будет.'
            : label +
              ' · провайдер сообщил ошибку авторизации. Проверьте подключение в настройках авторизации OpenCode.'
  return { provider, reason, message }
}

// This is intentionally based on the native typed error envelope, never a
// generic "timeout", HTTP status, raw tool output, provider body or arbitrary text.
export function classifyAuthError(model: string, error: unknown): OpenCodeAuthFailure | undefined {
  const provider = authProvider(model)
  if (!provider || !error || typeof error !== 'object') return undefined
  const v = error as {
    type?: unknown
    message?: unknown
    data?: { type?: unknown; message?: unknown }
  }
  const native = v.type === 'provider.auth' ? v : v.data?.type === 'provider.auth' ? v.data : undefined
  if (!native) return undefined
  const reason =
    provider === 'openai' &&
    native.message === 'This ChatGPT sign-in has expired or was revoked. Connect again.'
      ? 'expired'
      : typeof native.message === 'string' && /^Operation timed out after '[0-9]+s'$/.test(native.message)
        ? 'timeout'
        : 'provider-auth'
  const failure = authFailure(provider, reason)
  if (reason === 'timeout' && typeof native.message === 'string') {
    const match = /^Operation timed out after '([0-9]+)s'$/.exec(native.message)
    const seconds = Number(match?.[1])
    if (Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 600)
      failure.message = timeoutMessage(provider, seconds)
  }
  return failure
}

export class OpenCodeAuthError extends Error {
  readonly failure: OpenCodeAuthFailure
  constructor(failure: OpenCodeAuthFailure) {
    super(
      (failure.reason === 'timeout'
        ? 'OpenCode: временное ожидание доступа превышено. '
        : 'OpenCode: не подтверждена авторизация нужной подписки. ') +
        failure.message +
        ' Переключения на API-ключ или другую модель не будет.',
    )
    this.failure = failure
  }
}
