import { useEffect, useRef, useState } from 'react'
import { Network, RefreshCw, Search, Plus, X } from 'lucide-react'
import type {
  GraphifyContext,
  GraphifyContextSummary,
  GraphifyRefresh,
  GraphifyStatus,
  Job,
  Project,
} from '../shared'
import type { Props } from './contract'
import {
  graphBudgetMin,
  graphBudgetMax,
  graphBudgetDefault,
  validGraphBudget,
  contextMatches,
  graphBusyReason,
  graphRefreshing,
  graphRefreshLabel,
  type GraphAttachment,
} from './graphifyUi'

type GraphStatus = GraphifyStatus
const labels: Record<GraphStatus['state'], string> = {
  disabled: 'Выключен',
  unavailable: 'Зависимость недоступна',
  missing: 'Индекс ещё не построен',
  ready: 'Индекс актуален на момент проверки',
  stale: 'Индекс устарел — перестройте его',
  busy: 'Выполняется локальная операция',
}
function isStatus(value: any): value is GraphStatus {
  return (
    !!value &&
    typeof value.enabled === 'boolean' &&
    typeof value.available === 'boolean' &&
    Object.hasOwn(labels, value.state)
  )
}
const refreshCauses: Record<NonNullable<GraphifyRefresh['cause']>, string> = {
  task: 'после успешной задачи',
  commit: 'после коммита',
  merge: 'после слияния',
  manual: 'ручное построение',
}
const timeLabel = (value?: string) => (value ? new Date(value).toLocaleString('ru-RU') : undefined)
export function GraphRefreshView({ refresh, task = false }: { refresh?: GraphifyRefresh; task?: boolean }) {
  const index = refresh?.index
  return (
    <div
      className="graphRefreshState stack"
      aria-label={task ? 'Обновление карты после задачи' : 'Состояние локального обновления графа'}
    >
      <strong className={refresh?.state === 'ready' ? 'ok' : refresh?.state === 'error' ? 'warning' : ''}>
        {graphRefreshLabel(refresh)}
      </strong>
      {task && (
        <small>
          Это локальное обновление карты после завершения исполнения, отдельно от результата и приёмки задачи.
          Модель не вызывается.
        </small>
      )}
      {refresh?.cause && (
        <small>
          Причина: {refreshCauses[refresh.cause]}
          {refresh.task ? ' · ' + refresh.task : ''}
        </small>
      )}
      {(refresh?.queuedAt || refresh?.startedAt || refresh?.finishedAt) && (
        <small>
          {refresh.queuedAt ? 'В очереди: ' + timeLabel(refresh.queuedAt) : ''}
          {refresh.startedAt ? ' · Начато: ' + timeLabel(refresh.startedAt) : ''}
          {refresh.finishedAt ? ' · Окончено: ' + timeLabel(refresh.finishedAt) : ''}
        </small>
      )}
      {graphRefreshing(refresh) && (
        <small className="muted">
          Файлы проекта временно зарезервированы для локальной операции (не слот модели).
        </small>
      )}
      {refresh?.error && (
        <small className="warning brief">
          {refresh.error}. Результат задачи сохранён; можно построить карту заново вручную.
        </small>
      )}
      {index?.indexDigest && (
        <div className="stack graphLastIndex">
          <b>Последний подтверждённый индекс</b>
          <small title={index.indexDigest}>
            Ревизия {index.indexDigest.slice(0, 12)}
            {index.builtAt ? ' · построен ' + timeLabel(index.builtAt) : ''}
          </small>
          <small>
            {index.branch ? 'Ветка ' + index.branch : 'Ветка не подтверждена'}
            {index.head ? ' · HEAD ' + index.head.slice(0, 12) : ''}
          </small>
          <small>
            Файлы: {index.files ?? '—'} · Узлы: {index.nodes ?? '—'} · Связи: {index.edges ?? '—'}
          </small>
          <small className="muted">
            Состояние зафиксировано при последнем обновлении; текущие файлы могут измениться. Проверка
            свежести — по запросу.
          </small>
        </div>
      )}
    </div>
  )
}
function summary(value: GraphifyContextSummary) {
  return `${value.chars} симв. · Graphify ${value.version} · индекс ${value.indexDigest.slice(0, 12)} · ${new Date(value.created).toLocaleString('ru-RU')}`
}
function ContextView({ context }: { context: GraphifyContext }) {
  return (
    <div className="graphContext stack">
      <strong>Результат запроса · {context.query}</strong>
      <small className="muted" title={context.indexDigest}>
        {summary(context)}
      </small>
      <pre className="skillText">{context.text}</pre>
      <small>
        Проверьте указанные файлы и строки. Это локальная карта связей кода, не доказательство корректности
        программы.
      </small>
    </div>
  )
}
export function GraphifyPanel({
  project,
  control,
  post,
  blocked,
  attachment,
  attach,
  buildAllowed = true,
  showQuery = true,
}: {
  project: Project
  control: boolean
  post: Props['post']
  blocked?: string
  attachment?: GraphAttachment
  attach?: (value: GraphAttachment | undefined) => void
  buildAllowed?: boolean
  showQuery?: boolean
}) {
  const [status, setStatus] = useState<GraphStatus>()
  const [checkedAt, setCheckedAt] = useState(0)
  const [preview, setPreview] = useState<GraphifyContext>()
  const [query, setQuery] = useState('')
  const [budget, setBudget] = useState(String(graphBudgetDefault))
  const [busy, wait] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const lock = useRef(false),
    alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const enabled = project.graphify?.enabled === true
  const autoRefresh = enabled && project.graphify?.autoRefresh === true
  const refresh = project.graphify?.refresh
  const refreshing = graphRefreshing(refresh)
  const operationBlocked = blocked || graphBusyReason(project)
  const attached = attachment?.project === project.id ? attachment : undefined
  const lastRefreshAt = Date.parse(refresh?.finishedAt || refresh?.startedAt || refresh?.queuedAt || '') || 0
  const currentState = status && status.enabled === enabled && checkedAt >= lastRefreshAt ? status : undefined
  // Do not invoke status automatically. The server-published index only describes the last
  // completed local refresh; a query revalidates the current source before returning anything.
  const passiveState: GraphStatus | undefined =
    enabled && refresh?.state === 'ready' && refresh.index
      ? { ...refresh.index, enabled, autoRefresh, refresh }
      : undefined
  const effectiveState = refreshing ? undefined : currentState || passiveState
  const usable = contextMatches(preview, effectiveState)
  const attachedStale =
    !!attached &&
    (attached.stale ||
      !enabled ||
      (!!effectiveState && !contextMatches(attached, effectiveState)) ||
      !!(refresh?.state === 'error' && lastRefreshAt > checkedAt))
  useEffect(() => {
    const index = refresh?.index
    if (
      preview &&
      ((refresh?.state === 'ready' && index?.indexDigest !== preview.indexDigest) ||
        (refresh?.state === 'error' && lastRefreshAt > checkedAt) ||
        !enabled)
    )
      setPreview(undefined)
    if (
      attached &&
      !attached.stale &&
      (!enabled ||
        (refresh?.state === 'ready' && !!index?.indexDigest && index.indexDigest !== attached.indexDigest) ||
        (refresh?.state === 'error' && lastRefreshAt > checkedAt))
    )
      attach?.({ ...attached, stale: true })
  }, [
    enabled,
    refresh?.state,
    refresh?.index?.indexDigest,
    lastRefreshAt,
    checkedAt,
    attached?.id,
    attached?.stale,
    preview?.id,
  ])
  async function act(
    action: 'status' | 'enable' | 'autoRefresh' | 'build' | 'query',
    extra: Record<string, unknown> = {},
  ) {
    if (!control || lock.current || busy) return
    if (action !== 'status' && action !== 'autoRefresh' && operationBlocked) return
    lock.current = true
    wait(action)
    setError('')
    setNotice('')
    try {
      const value = await post('/api/graphify', { action, project: project.id, ...extra })
      if (!alive.current) return
      if (action === 'query') {
        const c = value?.context as GraphifyContext | undefined
        if (
          !c ||
          typeof c.id !== 'string' ||
          typeof c.text !== 'string' ||
          c.chars !== c.text.length ||
          c.chars > 4000 ||
          c.chars > Number(budget) ||
          !c.indexDigest ||
          !c.version ||
          !c.query
        )
          throw Error('Сервер не подтвердил ограниченный результат Graphify.')
        setPreview(c)
        setNotice('Локальный результат готов; пока он не включён в задачу.')
        if (attached && attached.id !== c.id) attach?.({ ...attached, stale: true })
        if (effectiveState?.indexDigest !== c.indexDigest) setStatus(undefined)
        else if (effectiveState) {
          setStatus({ ...effectiveState, context: c })
          setCheckedAt(Date.now())
        }
      } else {
        if (action === 'autoRefresh') {
          if (typeof value?.enabled !== 'boolean' || typeof value?.autoRefresh !== 'boolean')
            throw Error('Сервер не подтвердил настройку автообновления.')
          setNotice(
            value.autoRefresh
              ? 'Автообновление после успешных задач включено.'
              : 'Автообновление выключено; ручное построение остаётся доступным.',
          )
          return
        }
        if (!isStatus(value)) throw Error('Сервер не подтвердил состояние индекса Graphify.')
        setStatus(value)
        setCheckedAt(Date.now())
        if (action === 'enable' && !value.enabled) setPreview(undefined)
        else if (action === 'build' || (preview && !contextMatches(preview, value))) setPreview(undefined)
        if (
          action === 'status' &&
          value.context &&
          contextMatches(value.context, value) &&
          typeof value.context.text === 'string'
        )
          setPreview(value.context)
        if (
          attached &&
          (action === 'build' || (action === 'status' && !value.context) || !contextMatches(attached, value))
        )
          attach?.({ ...attached, stale: true })
        if (action === 'build')
          setNotice(
            value.state === 'ready'
              ? 'Индекс построен локально.'
              : 'Построение не подтверждено; проверьте состояние.',
          )
        if (action === 'enable')
          setNotice(
            value.enabled
              ? value.autoRefresh
                ? 'Graphify включён. Автообновление после успешных задач включено; сейчас построение не запускается.'
                : 'Graphify включён. Автообновление выключено.'
              : 'Graphify выключен. Новые задачи не получают контекст графа.',
          )
      }
    } catch (e) {
      if (alive.current) {
        setError(e instanceof Error ? e.message : 'Действие Graphify не подтверждено.')
        if (action === 'build' || action === 'query' || action === 'status') {
          setStatus(undefined)
          setPreview(undefined)
          if (attached) attach?.({ ...attached, stale: true })
        }
      }
    } finally {
      lock.current = false
      if (alive.current) wait('')
    }
  }
  return (
    <section className="graphifyPanel stack" aria-label="Graphify проекта">
      <div className="row spread wrap">
        <h3>
          <Network size={16} /> Graphify · карта кода
        </h3>
        <span className={'badge ' + (enabled ? 'ok' : 'muted')}>{enabled ? 'Включён' : 'Выключен'}</span>
      </div>
      <small>
        Кодовые связи собираются локально, без облака и вызовов моделей. Обновление возможно вручную или после
        успешного исполнения задач, если вы включили автообновление. Открытие проекта не сканирует файлы. Граф
        не меняет исходники или Git-ветку; передача в новую задачу всегда отдельным выбором.
      </small>
      {!control && (
        <small>
          Откройте Studio через start.bat для управления Graphify. Открытие этой карточки не запускает
          сканирование.
        </small>
      )}
      {!!operationBlocked && <small className="warning">{operationBlocked}</small>}
      <div className="row wrap">
        <button type="button" disabled={!control || !!busy} onClick={() => void act('status')}>
          <RefreshCw size={15} />
          Проверить индекс Graphify
        </button>
        <button
          type="button"
          disabled={!control || !!busy || !!operationBlocked}
          onClick={() => {
            if (
              confirm(
                (enabled ? 'Выключить' : 'Включить') +
                  ' Graphify для проекта «' +
                  project.name +
                  '»? ' +
                  (enabled
                    ? 'Новые карточки не смогут использовать его контекст. Снимки истории останутся.'
                    : 'Автообновление после успешных задач будет включено. Включение сейчас не строит карту проекта; первый индекс можно построить вручную.'),
              )
            ) {
              void act('enable', { enabled: !enabled, confirm: true })
            }
          }}
        >
          {enabled ? 'Выключить Graphify' : 'Включить Graphify'}
        </button>
      </div>
      {enabled && (
        <div className="stage stack graphAutoSetting">
          <div className="row spread wrap">
            <b>Автообновление после успешных задач</b>
            <span className={'badge ' + (autoRefresh ? 'ok' : 'muted')}>
              {autoRefresh ? 'Автообновление включено' : 'Автообновление выключено'}
            </span>
          </div>
          <small>
            После завершения работы исполнителя Studio проверит локальную карту и перестроит при изменениях
            или отсутствии индекса; неизменный граф не пересчитывается. Прерванные, заблокированные задачи и
            ожидание ответа не запускают обновление. Ошибка графа не меняет статус завершённой задачи.
          </small>
          <button
            type="button"
            disabled={!control || !!busy}
            onClick={() => {
              if (
                confirm(
                  (autoRefresh ? 'Выключить' : 'Включить') +
                    ' автообновление Graphify для проекта «' +
                    project.name +
                    '»? ' +
                    (autoRefresh
                      ? 'Ожидающие автоматические операции будут отменены; уже начатая операция может завершиться. Ручное построение сохранится.'
                      : 'После успешного выполнения задач Studio будет локально проверять и при необходимости обновлять карту. Сканирование сейчас не запускается.'),
                )
              )
                void act('autoRefresh', { enabled: !autoRefresh, confirm: true })
            }}
          >
            {autoRefresh ? 'Выключить автообновление Graphify' : 'Включить автообновление Graphify'}
          </button>
        </div>
      )}
      {(enabled || refresh) && <GraphRefreshView refresh={refresh} />}
      {!currentState ? (
        <small className="muted">
          {busy
            ? 'Проверяем состояние локальной операции…'
            : 'Индекс не проверялся в этой форме. Нажмите «Проверить индекс Graphify».'}
        </small>
      ) : (
        <div className="stage stack">
          <strong
            className={
              currentState.state === 'ready'
                ? 'ok'
                : currentState.state === 'stale' || currentState.state === 'unavailable'
                  ? 'warning'
                  : ''
            }
          >
            {labels[currentState.state]}
          </strong>
          <small>
            Локальный Graphify: {currentState.available ? 'доступен' : 'не подтверждён'}
            {currentState.version ? ' · ' + currentState.version : ''}
          </small>
          {currentState.reason && <small className="brief">{currentState.reason}</small>}
          {currentState.indexDigest && (
            <small title={currentState.indexDigest}>
              Индекс {currentState.indexDigest.slice(0, 12)}
              {currentState.builtAt ? ' · ' + new Date(currentState.builtAt).toLocaleString('ru-RU') : ''}
            </small>
          )}
          {(currentState.files != null || currentState.nodes != null || currentState.edges != null) && (
            <small>
              Файлы: {currentState.files ?? '—'} · Узлы: {currentState.nodes ?? '—'} · Связи:{' '}
              {currentState.edges ?? '—'}
            </small>
          )}
        </div>
      )}
      {buildAllowed && enabled && (
        <button
          type="button"
          disabled={
            !control ||
            !!busy ||
            !!operationBlocked ||
            currentState?.state === 'busy' ||
            effectiveState?.state === 'unavailable'
          }
          onClick={() => {
            if (
              confirm(
                'Построить кодовый граф проекта «' +
                  project.name +
                  '»?\n' +
                  project.path +
                  '\nЛокальные разрешённые исходники всей поддерживаемой кодовой части будут прочитаны, индекс сохранится в служебном хранилище Studio. Это принудительное полное построение даже без изменений; исключённые/защищённые файлы не читаются. Облако, модели, изменение проекта и Git не используются.',
              )
            )
              void act('build', { confirm: true })
          }}
        >
          {!showQuery
            ? 'Построить карту всего проекта'
            : effectiveState?.state === 'ready' || effectiveState?.state === 'stale'
              ? 'Перестроить индекс Graphify'
              : 'Построить индекс Graphify'}
        </button>
      )}
      {!!busy && (
        <small role="status" className="muted">
          {busy === 'build'
            ? 'Строим локальный индекс…'
            : busy === 'query'
              ? 'Выполняем локальный запрос…'
              : 'Ожидаем подтверждение Graphify…'}
        </small>
      )}
      {enabled && showQuery && (
        <div className="graphQuery stack">
          <label>
            Запрос по символам кода
            <input
              value={query}
              maxLength={180}
              placeholder="Например: contactSummary, UserService"
              onChange={(e) => {
                setQuery(e.target.value)
                setPreview(undefined)
              }}
              disabled={!control || !!busy}
            />
          </label>
          <label>
            Размер результата (символов)
            <input
              type="number"
              min={graphBudgetMin}
              max={graphBudgetMax}
              value={budget}
              onChange={(e) => {
                setBudget(e.target.value)
                setPreview(undefined)
              }}
              disabled={!control || !!busy}
            />
          </label>
          <button
            type="button"
            disabled={
              !control ||
              !!busy ||
              !!operationBlocked ||
              !effectiveState?.available ||
              effectiveState.state !== 'ready' ||
              !query.trim() ||
              !validGraphBudget(budget)
            }
            onClick={() => void act('query', { query: query.trim(), budget: Number(budget), confirm: true })}
          >
            <Search size={16} />
            Запросить Graphify
          </button>
          <small>
            Введите имя функции, класса или файла, до 180 символов. Только локальный поиск символов и связей.
            Результат ограничен {graphBudgetMin}–{graphBudgetMax} символами. Никакой скрытой передачи
            контекста.
          </small>
        </div>
      )}
      {showQuery && preview && (
        <>
          <ContextView context={preview} />
          {attach && (
            <button
              type="button"
              className="primary"
              disabled={
                !control ||
                !!busy ||
                !!operationBlocked ||
                !usable ||
                (attached?.id === preview.id && !attached.stale)
              }
              onClick={() => {
                if (!usable) return
                if (
                  confirm(
                    'Приложить показанные ' +
                      preview.chars +
                      ' символов Graphify к новой задаче проекта «' +
                      project.name +
                      '»? Текст получат выбранные исполнители, включая облачные модели. Перед использованием Studio проверит актуальность индекса; после изменения исходников ранее выбранный граф пропускается; последующее автообновление не заменяет вложение этой карточки.',
                  )
                ) {
                  const { text, ...ref } = preview
                  attach({ ...ref, project: project.id })
                  setNotice('Контекст приложен только к черновику новой задачи.')
                }
              }}
            >
              <Plus size={16} />
              {attached?.id === preview.id && !attached.stale ? 'Приложено к задаче' : 'Приложить к задаче'}
            </button>
          )}
          {!attach && (
            <small>
              Чтобы передать этот результат, выполните запрос в форме новой задачи и явно приложите его.
            </small>
          )}
        </>
      )}
      {attached && (
        <div className="stage stack graphAttached">
          <strong>
            {attachedStale ? 'Контекст устарел / не подтверждён' : 'Контекст выбран для новой задачи'}
          </strong>
          <small>
            {attached.query} · {summary(attached)}
          </small>
          <small>
            Только начальная ориентация: контекст передаётся при подтверждённом актуальном индексе; после
            изменения кода устаревший граф пропускается с отметкой в журнале; автообновление не меняет снимок
            этой карточки. Если результат устарел до запуска, задача будет остановлена до решения.
          </small>
          <button type="button" disabled={!control || !!busy} onClick={() => attach?.(undefined)}>
            <X size={15} />
            Исключить Graphify из задачи
          </button>
        </div>
      )}
      {error && (
        <small className="danger" role="alert">
          {error} Автоматических повторов нет.
        </small>
      )}
      {notice && (
        <small className="ok" role="status">
          {notice}
        </small>
      )}
    </section>
  )
}
export function TaskGraphify({
  job,
  control,
  post,
  submit,
  busy: studioBusy,
}: {
  job: Job
  control: boolean
  post: Props['post']
  submit: (data: unknown) => Promise<unknown>
  busy: boolean
}) {
  const [context, setContext] = useState<GraphifyContext>(),
    [busy, wait] = useState(false),
    [error, setError] = useState('')
  if (!job.graphContext) return null
  const ref = job.graphContext
  const canDrop =
    control &&
    !studioBusy &&
    !busy &&
    !ref.disabledAt &&
    !['В работе', 'Остановка', 'Ожидает ответа'].includes(job.status)
  return (
    <section className="panel stack taskGraphify">
      <h3>
        <Network size={16} /> Graphify · выбранный контекст карточки
      </h3>
      <strong>{ref.query}</strong>
      <small title={ref.indexDigest}>{summary(ref)}</small>
      <small>
        Зафиксирован при создании по явному выбору, только начальная ориентация. При изменении исходников
        устаревший граф пропускается с отметкой в журнале; автоматически не перестраивается.
      </small>
      {ref.disabledAt ? (
        <small className="warning">
          Исключён из дальнейшего исполнения {new Date(ref.disabledAt).toLocaleString('ru-RU')}; снимок
          сохранён.
        </small>
      ) : ref.lastState === 'stale' ? (
        <small className="warning">Индекс устарел; контекст не используется.</small>
      ) : ref.lastState === 'disabled' ? (
        <small className="warning">Graphify выключен; контекст не используется.</small>
      ) : ref.usedAt ? (
        <small className="ok">Контекст передавался {new Date(ref.usedAt).toLocaleString('ru-RU')}.</small>
      ) : (
        <small>Передача контекста ещё не подтверждена.</small>
      )}
      {control && (
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            if (context) {
              setContext(undefined)
              return
            }
            wait(true)
            setError('')
            try {
              const d = await post('/api/graphify', { action: 'snapshot', project: job.project, job: job.id })
              if (!d?.context || d.context.id !== ref.id || d.context.indexDigest !== ref.indexDigest)
                throw Error('Сервер не подтвердил точный снимок Graphify.')
              setContext(d.context)
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Снимок недоступен.')
            } finally {
              wait(false)
            }
          }}
        >
          {context ? 'Скрыть контекст Graphify' : 'Показать снимок Graphify'}
        </button>
      )}
      {control && context && <ContextView context={context} />}
      {control && !ref.disabledAt && (
        <button
          type="button"
          disabled={!canDrop}
          onClick={async () => {
            if (
              !canDrop ||
              !confirm(
                'Исключить Graphify из дальнейшего выполнения этой карточки? Снимок останется в истории. Модель не запустится.',
              )
            )
              return
            wait(true)
            setError('')
            try {
              await submit({ action: 'dropGraphContext', id: job.id, confirm: true })
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Исключение не подтверждено.')
            } finally {
              wait(false)
            }
          }}
        >
          Исключить граф из выполнения
        </button>
      )}
      {error && (
        <small className="danger" role="alert">
          {error}
        </small>
      )}
    </section>
  )
}
