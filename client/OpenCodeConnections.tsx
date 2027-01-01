import { useEffect, useRef, useState } from 'react'
import { Link2, RefreshCw, X } from 'lucide-react'
import type { Props } from './contract'
import {
  authNames,
  authPending,
  authReason,
  authProviders,
  authStatus,
  authStateLabel,
  type AuthProvider,
  type AuthStatus,
} from './opencodeAuthUi'

type AuthAction = 'status' | 'connect' | 'cancel'
type StatusMap = Partial<Record<AuthProvider, AuthStatus>>
type BusyMap = Partial<Record<AuthProvider, AuthAction>>
export function OpenCodeConnections({
  control,
  post,
  providers = authProviders,
  compact = false,
}: {
  control: boolean
  post: Props['post']
  providers?: readonly AuthProvider[]
  compact?: boolean
}) {
  const [statuses, setStatuses] = useState<StatusMap>({})
  const [busy, setBusy] = useState<BusyMap>({})
  const [errors, setErrors] = useState<Partial<Record<AuthProvider, string>>>({})
  const [cancelling, setCancelling] = useState<Partial<Record<AuthProvider, boolean>>>({})
  const locks = useRef(new Set<AuthProvider>()),
    alive = useRef(true),
    canControl = useRef(control)
  const send = useRef(post)
  canControl.current = control
  send.current = post
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (!control) {
      setStatuses({})
      setErrors({})
      setCancelling({})
    }
  }, [control])
  async function act(provider: AuthProvider, action: AuthAction) {
    if (
      !canControl.current ||
      !alive.current ||
      locks.current.has(provider) ||
      (action === 'cancel' && cancelling[provider])
    )
      return
    locks.current.add(provider)
    if (action === 'cancel') setCancelling((prev) => ({ ...prev, [provider]: true }))
    setBusy((prev) => ({ ...prev, [provider]: action }))
    setErrors((prev) => ({ ...prev, [provider]: undefined }))
    try {
      const raw = await send.current('/api/opencode-auth', {
        provider,
        action,
        ...(action !== 'status' ? { confirm: true } : {}),
      })
      if (!alive.current || !canControl.current) return
      const checked = authStatus(raw, provider)
      if (!checked) throw Error('Неподтверждённый ответ')
      setStatuses((prev) => ({ ...prev, [provider]: checked }))
      if (!authPending(checked)) setCancelling((prev) => ({ ...prev, [provider]: false }))
    } catch (e) {
      if (alive.current && canControl.current) {
        setErrors((prev) => ({
          ...prev,
          [provider]:
            authReason(e instanceof Error ? e.message : undefined) ||
            'Studio не подтвердила операцию. Проверьте состояние подключения; задача не перезапущена.',
        }))
        setStatuses((prev) => ({ ...prev, [provider]: undefined }))
        setCancelling((prev) => ({ ...prev, [provider]: false }))
      }
    } finally {
      locks.current.delete(provider)
      if (alive.current) setBusy((prev) => ({ ...prev, [provider]: undefined }))
    }
  }
  // Metadata polling is limited to an explicitly started/pending operation. Opening the panel alone never
  // performs login or starts a model. Returning to the panel later requires an explicit status check.
  const pending = providers.filter((p) => authPending(statuses[p])).join(',')
  useEffect(() => {
    if (!control || !pending) return
    const timer = window.setTimeout(() => {
      for (const p of authProviders) if (pending.split(',').includes(p)) void act(p, 'status')
    }, 1600)
    return () => window.clearTimeout(timer)
  }, [control, pending, statuses, busy])
  return (
    <section
      className={(compact ? 'stage' : 'panel') + ' stack openCodeConnections'}
      aria-label="Подключения OpenCode"
    >
      <h3>
        <Link2 size={16} /> {compact ? 'Восстановление подключения' : 'Подключения OpenCode'}
      </h3>
      <small className="muted">
        Вход осуществляется штатными средствами OpenCode. Нет новых платных API, автоматического выбора другой
        модели или запуска задачи. Проверка подключения не проверяет квоту генерацией.
      </small>
      {!control && (
        <small className="warning">
          Режим просмотра. Для управления подключениями откройте Studio через start.bat.
        </small>
      )}
      {providers.map((provider) => {
        const status = control ? statuses[provider] : undefined
        const loading = !!busy[provider]
        const progress = authPending(status)
        const kimi = provider === 'kimi-code-plan-global'
        const savedKey = status?.savedKey
        const otherBusy = providers.some((p) => p !== provider && (busy[p] || authPending(statuses[p])))
        return (
          <div className="stage stack authProvider" data-provider={provider} key={provider}>
            <div className="row spread wrap">
              <strong>
                {authNames[provider]} · {kimi ? 'подписка Code' : 'вход по OAuth'}
              </strong>
              <span
                aria-live="polite"
                className={
                  'badge ' +
                  (status?.state === 'ready'
                    ? 'ok'
                    : status?.state === 'error' || status?.state === 'needs-login'
                      ? 'warning'
                      : 'muted')
                }
              >
                {cancelling[provider]
                  ? 'Завершаем операцию…'
                  : loading && !progress
                    ? 'Проверка…'
                    : status?.state === 'unchecked' && status.configured
                      ? 'Запись входа найдена'
                      : authStateLabel[status?.state || 'unchecked']}
              </span>
            </div>
            {status && (
              <small className="muted">
                Учётная запись: {status.configured ? 'данные входа найдены' : 'не подтверждена'} ·{' '}
                {status.connection === 'oauth'
                  ? 'OAuth'
                  : status.connection === 'key'
                    ? kimi
                      ? 'ключ подписки'
                      : 'ключ (не OAuth)'
                    : status.connection === 'ambiguous'
                      ? 'неоднозначное подключение'
                      : 'тип входа не подтверждён'}
              </small>
            )}
            {kimi && (
              <small>
                <b>Сохранённый ключ Kimi для повторного подключения:</b>{' '}
                {savedKey === true
                  ? 'обнаружен (значение скрыто)'
                  : savedKey === false
                    ? 'не найден'
                    : 'не проверен'}
                . Если безопасное повторное подключение доступно, Studio использует штатный локальный механизм
                OpenCode без отображения ключа в браузере.
              </small>
            )}
            {status?.reason && (
              <small
                className={
                  status.state === 'error' || status.state === 'needs-login' ? 'warning brief' : 'muted brief'
                }
              >
                {status.reason}
              </small>
            )}
            {errors[provider] && (
              <small role="alert" className="danger">
                {errors[provider]}
              </small>
            )}
            {progress && (
              <small className="muted">
                {status?.state === 'checking'
                  ? 'Выполняется проверка метаданных подключения.'
                  : 'Дождитесь завершения штатного входа.'}{' '}
                Можно отменить ожидание; задача не запускается автоматически.
                {status?.operation?.startedAt
                  ? ' Начато: ' + new Date(status.operation.startedAt).toLocaleTimeString('ru-RU')
                  : ''}
              </small>
            )}
            <div className="row wrap">
              <button
                type="button"
                disabled={!control || loading}
                onClick={() => void act(provider, 'status')}
              >
                <RefreshCw size={15} /> Проверить {authNames[provider]}
              </button>
              {!progress && (
                <button
                  type="button"
                  disabled={!control || loading || otherBusy || status?.canConnect === false}
                  onClick={() => {
                    if (
                      window.confirm(
                        kimi
                          ? 'Подключить Kimi Code штатным способом OpenCode? Studio использует только проверенные данные подписки, не показывает ключ и не запускает задачу.'
                          : 'Открыть штатное подключение ChatGPT в браузере? Войдите в аккаунт самостоятельно. Studio не запустит задачу автоматически.',
                      )
                    )
                      void act(provider, 'connect')
                  }}
                >
                  {kimi ? 'Переподключить Kimi Code' : 'Подключить ChatGPT в браузере'}
                </button>
              )}
              {progress && (
                <button
                  type="button"
                  disabled={!control || loading || cancelling[provider]}
                  onClick={() => {
                    if (window.confirm('Отменить выполняемую операцию OpenCode?'))
                      void act(provider, 'cancel')
                  }}
                >
                  <X size={15} />{' '}
                  {status?.state === 'checking' ? 'Отменить проверку' : 'Отменить подключение'}{' '}
                  {authNames[provider]}
                </button>
              )}
            </div>
            {kimi && status?.canConnect === false && savedKey === false && (
              <small className="warning">
                Автоматическое подключение не подтверждено. Используйте штатный вход{' '}
                <code>opencode auth login</code> и выберите подписку Kimi Code (Global), затем нажмите
                «Проверить Kimi Code». Ключ не вводится в Studio.
              </small>
            )}
            {!kimi && (
              <small className="muted">
                Если браузер открыт, завершите вход ChatGPT там, затем проверьте подключение. Не вводите
                пароли или коды в Studio.
              </small>
            )}
          </div>
        )
      })}
    </section>
  )
}
