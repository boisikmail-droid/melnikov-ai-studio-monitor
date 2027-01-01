import type { OpenCodeAuthProvider, OpenCodeAuthStatus } from '../shared.ts'
import {
  createNativeAuthDriver,
  kimiSubscriptionKey,
  NativeAuthPublicError,
  type NativeAuthDriver,
} from './opencodeNativeAuth.ts'
import { InputError } from './apiInput.ts'

type Options = {
  driver?: NativeAuthDriver
  savedKimiKey: () => string
  studioBusy: () => boolean
  notify: () => void
  invalidate: () => void
}
type Operation = {
  provider: OpenCodeAuthProvider
  action: 'status' | 'connect'
  controller: AbortController
  value: OpenCodeAuthStatus
}
const isProvider = (p: unknown): p is OpenCodeAuthProvider => p === 'openai' || p === 'kimi-code-plan-global'

export function createOpenCodeAuthController(o: Options) {
  const driver = o.driver || createNativeAuthDriver()
  let active: Operation | undefined
  const latest = new Map<OpenCodeAuthProvider, OpenCodeAuthStatus>()
  const deliver = new Set<OpenCodeAuthProvider>()
  const notify = () => {
    try {
      o.notify()
    } catch {
      /* local UI notification cannot cause a second auth action */
    }
  }
  const key = (p: OpenCodeAuthProvider) =>
    p === 'kimi-code-plan-global' ? kimiSubscriptionKey(o.savedKimiKey()) : undefined
  const base = (p: OpenCodeAuthProvider): OpenCodeAuthStatus => ({
    provider: p,
    configured: false,
    connection: 'unknown',
    state: 'unchecked',
    ...(p === 'kimi-code-plan-global' ? { savedKey: !!key(p) } : {}),
    canConnect: p === 'openai' || !!key(p),
  })
  const saved = (p: OpenCodeAuthProvider, s: OpenCodeAuthStatus): OpenCodeAuthStatus => ({
    ...s,
    ...(p === 'kimi-code-plan-global' ? { savedKey: !!key(p) } : {}),
  })
  function metadata(
    p: OpenCodeAuthProvider,
    result: Awaited<ReturnType<NativeAuthDriver['inspect']>>,
    connected: boolean,
  ): OpenCodeAuthStatus {
    const data = base(p)
    const mixed = result.connection === 'ambiguous'
    const allowed = !!data.canConnect && !mixed
    return {
      ...data,
      configured: result.configured,
      connection: result.connection,
      state: connected && result.allowed ? 'ready' : result.allowed ? 'unchecked' : 'needs-login',
      canConnect: allowed,
      reason: mixed
        ? 'Найдены неподходящие или смешанные аккаунты OpenCode. Управляйте ими штатно в OpenCode; Studio не удаляет аккаунты автоматически.'
        : result.failure?.message ||
          (connected
            ? p === 'openai'
              ? 'Штатный вход ChatGPT завершён, сохранённое OAuth-подключение подтверждено. Работа модели и квота не проверялись.'
              : 'Ключ передан в штатное хранилище OpenCode. Его действительность и квота генерацией не проверялись.'
            : 'Найдена запись нужного способа входа. Действительность подключения и квота не подтверждены.'),
      ...(p === 'kimi-code-plan-global' && !data.savedKey
        ? {
            reason:
              'Сохранённого ключа подписки Kimi Code нет; используйте штатный вход в OpenCode. Наличие другой записи не подтверждает её действительность.',
          }
        : {}),
    }
  }
  function begin(provider: OpenCodeAuthProvider, action: 'status' | 'connect') {
    if (active || driver.unconfirmed())
      throw new InputError('Дождитесь завершения текущей операции авторизации OpenCode.')
    if (o.studioBusy())
      throw new InputError('Сначала завершите работающие задачи и локальные операции Studio.')
    const currentKey = key(provider)
    if (action === 'connect' && provider === 'kimi-code-plan-global' && !currentKey) {
      const result: OpenCodeAuthStatus = {
        ...base(provider),
        state: 'needs-login',
        canConnect: false,
        reason: 'Сохранённый ключ подписки Kimi Code не найден. Подключите его штатным способом в OpenCode.',
      }
      latest.set(provider, result)
      return result
    }
    const controller = new AbortController()
    const value: OpenCodeAuthStatus = {
      ...saved(provider, latest.get(provider) || base(provider)),
      state: action === 'connect' ? 'connecting' : 'checking',
      reason:
        action === 'connect'
          ? 'Штатное подключение OpenCode выполняется. Задачи не перезапускаются автоматически.'
          : 'Читаем только метаданные штатного подключения OpenCode.',
      operation: { startedAt: new Date().toISOString() },
    }
    const op: Operation = { provider, action, controller, value }
    active = op
    deliver.delete(provider)
    notify()
    // The browser click only starts this bounded operation. Its progress is
    // metadata; no user input or redirects are proxied and no task is replayed.
    void (async () => {
      let result: OpenCodeAuthStatus
      try {
        const native =
          action === 'connect'
            ? await driver.connect(provider, currentKey, controller.signal)
            : await driver.inspect(provider, controller.signal)
        result = metadata(provider, native, action === 'connect')
      } catch (e) {
        result = {
          ...base(provider),
          state: 'error',
          canConnect: !driver.unconfirmed() && (provider === 'openai' || !!key(provider)),
          reason: controller.signal.aborted
            ? 'Ожидание отменено. Если ключ или вход уже были сохранены, проверьте состояние подключения; Studio их не удаляет.'
            : e instanceof NativeAuthPublicError
              ? e.message
              : 'Штатная операция OpenCode не подтверждена. Проверьте доступность приложения и повторите проверку при необходимости.',
        }
      } finally {
        if (action === 'connect')
          try {
            o.invalidate()
          } catch {
            /* never trigger another auth action */
          }
      }
      latest.set(provider, result!)
      deliver.add(provider)
      if (active === op) active = undefined
      notify()
    })().catch(() => {
      latest.set(provider, {
        ...base(provider),
        state: 'error',
        canConnect: false,
        reason: 'Операция авторизации не подтверждена.',
      })
      deliver.add(provider)
      if (active === op) active = undefined
      notify()
    })
    return value
  }
  function command(data: Record<string, unknown>): OpenCodeAuthStatus {
    if (
      Object.keys(data).some((k) => !['provider', 'action', 'confirm'].includes(k)) ||
      !isProvider(data.provider)
    )
      throw new InputError('Выберите ChatGPT или Kimi Code в настройках OpenCode.')
    const provider = data.provider
    if (data.action === 'status') {
      if (active)
        return active.provider === provider
          ? active.value
          : {
              ...saved(provider, latest.get(provider) || base(provider)),
              state: 'unchecked',
              canConnect: false,
              reason: 'Сейчас выполняется другая операция авторизации OpenCode.',
            }
      if (deliver.delete(provider)) return saved(provider, latest.get(provider)!)
      if (driver.unconfirmed() || o.studioBusy())
        return {
          ...saved(provider, latest.get(provider) || base(provider)),
          state: 'unchecked',
          canConnect: false,
          reason: 'Проверка доступна после завершения рабочих задач/локальной операции OpenCode.',
        }
      return begin(provider, 'status')
    }
    if (data.confirm !== true) throw new InputError('Подтвердите действие авторизации OpenCode.')
    if (data.action === 'connect') return begin(provider, 'connect')
    if (data.action === 'cancel') {
      if (!active || active.provider !== provider)
        throw new InputError('Нет такой выполняющейся операции авторизации.')
      active.controller.abort()
      active.value = {
        ...active.value,
        reason: 'Завершаем штатную операцию OpenCode; сохранённые аккаунты не удаляются.',
      }
      notify()
      return active.value
    }
    throw new InputError('Неизвестная команда авторизации OpenCode.')
  }
  return { command, busy: () => !!active || driver.unconfirmed(), close: () => active?.controller.abort() }
}
