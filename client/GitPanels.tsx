import { useCallback, useEffect, useRef, useState } from 'react'
import { GitBranch, GitCommit, GitMerge, RefreshCw, Upload } from 'lucide-react'
import type { Job, Project } from '../shared'
import type { Props } from './contract'
import { acceptanceConfirmed } from './acceptanceUi'
import { activeJob } from './executionModels'
import { projectWaiting, waitingForAnswer } from './questionUi'
import { graphBusyReason } from './graphifyUi'
import { canDiscardTask } from './discardTaskUi'
import {
  gitOf,
  managed,
  gitRevision,
  projectActive,
  unmergedJob,
  gitPathList,
  taskGitReason,
  type GitProjectStatus,
} from './gitStatus'

type Transport = Props['post']
const briefHash = (hash?: string) => (hash ? hash.slice(0, 12) : '—')
export function useGitStatus(
  project: string | undefined,
  control: boolean,
  post: Transport,
  revision = '',
  job?: string,
) {
  const postRef = useRef(post)
  postRef.current = post
  const serial = useRef(0)
  const [value, setValue] = useState<GitProjectStatus>()
  const [busy, wait] = useState(false)
  const [error, setError] = useState('')
  const call = useCallback(
    async (action: string, extra: Record<string, unknown> = {}) => {
      if (!project || !control) return undefined
      const n = ++serial.current
      wait(true)
      setError('')
      if (action === 'status') setValue(undefined)
      try {
        const data = await postRef.current('/api/git', {
          action,
          project,
          ...(job && action === 'status' ? { job } : {}),
          ...extra,
        })
        if (
          !data ||
          typeof data.enabled !== 'boolean' ||
          !Array.isArray(data.files) ||
          !Array.isArray(data.remotes)
        )
          throw Error('Некорректный статус Git.')
        if (n === serial.current) setValue(data)
        return data as GitProjectStatus
      } catch (e) {
        if (n === serial.current) {
          setValue(undefined)
          setError(e instanceof Error ? e.message : 'Не удалось получить статус Git.')
        }
        return undefined
      } finally {
        if (n === serial.current) wait(false)
      }
    },
    [project, control, job],
  )
  useEffect(() => {
    setValue(undefined)
    setError('')
    wait(false)
    if (project && control) void call('status')
    return () => {
      ++serial.current
    }
  }, [project, control, revision, call])
  return { status: value, busy, error, call, refresh: () => call('status') }
}

function GitFiles({ status }: { status: GitProjectStatus }) {
  return (
    <details className="gitDetails" open={status.files.length > 0}>
      <summary>
        Изменения · {status.files.length}
        {status.omitted ? ' + скрытые: ' + status.omitted : ''}
      </summary>
      {!status.files.length && (
        <small className="muted">
          {status.omitted ? 'Безопасный список недоступен.' : 'Нет отображаемых изменений.'}
        </small>
      )}
      {status.files.map((f, i) => (
        <div className="gitFile" key={f.path + '/' + i}>
          <code>{f.status}</code>
          <span>{f.path}</span>
        </div>
      ))}
      {!!status.omitted && (
        <small className="warning">
          Некоторые пути не отображены по ограничениям безопасности. Операции могут быть заблокированы;
          проверьте репозиторий вручную.
        </small>
      )}
      {!!status.diff?.text && (
        <details>
          <summary>Предпросмотр diff{status.diff.truncated ? ' (частичный)' : ''}</summary>
          <pre>{status.diff.text}</pre>
        </details>
      )}
      <small className="muted">
        Список отражает Git status, не подтверждение работоспособности. U — конфликт; ?? — новый файл.{' '}
        {status.files.length && !status.diff?.text
          ? 'Безопасный текстовый diff не получен; показаны пути и статусы.'
          : ''}
      </small>
    </details>
  )
}
function StatusSummary({ status, waiting = false }: { status: GitProjectStatus; waiting?: boolean }) {
  return (
    <>
      <div className="row wrap">
        <span className="badge">
          {status.kind === 'repo'
            ? 'Git · репозиторий'
            : status.kind === 'none'
              ? 'Git · нет репозитория'
              : 'Git · небезопасный репозиторий'}
        </span>
        <span className={status.enabled ? 'badge' : 'muted'}>
          {status.enabled ? 'Управление ветками включено' : 'Управление ветками не включено'}
        </span>
        {status.kind === 'unsafe' ? (
          <span className="badge">Remote не проверен</span>
        ) : status.remoteAttached ? (
          <span className="badge">Удалённый репозиторий привязан</span>
        ) : (
          <span className="badge">Удалённый репозиторий не привязан</span>
        )}
      </div>
      <div className="gitSummary">
        <div>
          <small>Текущая ветка</small>
          <strong>{status.branch || '—'}</strong>
        </div>
        <div>
          <small>HEAD</small>
          <strong title={status.head}>
            {status.unborn ? 'Нет начального коммита' : briefHash(status.head)}
          </strong>
        </div>
        <div>
          <small>Рабочая папка</small>
          <strong>{status.kind !== 'repo' ? '—' : status.dirty ? 'Есть изменения' : 'Чистая'}</strong>
        </div>
        <div>
          <small>Индекс</small>
          <strong>{status.kind !== 'repo' ? '—' : status.staged ? 'Есть staged' : 'Чистый'}</strong>
        </div>
      </div>
      {status.blocked && <small className="warning">{status.blocked}</small>}
      {waiting ? (
        <small className="warning">
          Задача ожидает ответа; модель не работает. Git-операции недоступны до ответа или отмены.
        </small>
      ) : (
        status.active && (
          <small className="warning">
            Проект занят задачей или Git-операцией; изменения временно недоступны.
          </small>
        )
      )}
    </>
  )
}
function GitHeader({
  title,
  loading,
  refresh,
  control,
}: {
  title: string
  loading: boolean
  refresh: () => unknown
  control: boolean
}) {
  return (
    <div className="row spread wrap">
      <h3>
        <GitBranch size={16} /> {title}
      </h3>
      <button type="button" disabled={loading || !control} onClick={() => void refresh()}>
        <RefreshCw size={14} /> Обновить Git
      </button>
    </div>
  )
}

export function ProjectGitPanel({
  project,
  jobs,
  post,
  control,
}: {
  project: Project
  jobs: Job[]
  post: Transport
  control: boolean
}) {
  const { status, busy, error, call, refresh } = useGitStatus(
    project.id,
    control,
    post,
    gitRevision(jobs, project.id, project),
  )
  const [selected, select] = useState<string[]>([])
  const [message, setMessage] = useState('Начальное состояние проекта')
  const [remote, setRemote] = useState('')
  const [feedback, report] = useState('')
  const waiting = !!projectWaiting(jobs, project.id)
  const graphBusy = graphBusyReason(project)
  const active = waiting || !!projectActive(jobs, project.id) || !!status?.active || !!graphBusy
  const pending = unmergedJob(jobs, project.id)
  const files = (status?.files || []).filter((f) => selected.includes(f.path)).map((f) => f.path)
  const remoteChoice =
    status?.remotes.find((r) => r.name === remote) ||
    (status?.remotes.length === 1 ? status.remotes[0] : undefined)
  const pushReason = !control
    ? 'Нет права управления.'
    : busy
      ? 'Дождитесь проверки.'
      : !status
        ? 'Статус Git не подтверждён.'
        : waiting
          ? 'Сначала ответьте на вопрос задачи или отмените ожидание.'
          : active
            ? graphBusy || 'Проект занят задачей или Git-операцией.'
            : pending
              ? 'Сначала завершите ветку задачи ' + pending.id + '.'
              : !status.enabled
                ? 'Включите управление Git.'
                : status.kind !== 'repo' || status.unborn
                  ? 'Сначала создайте начальный коммит.'
                  : status.dirty || status.staged || status.omitted
                    ? 'Рабочая папка не чистая.'
                    : !status.remoteAttached
                      ? 'Удалённый репозиторий не привязан.'
                      : !remoteChoice
                        ? 'Выберите точный remote.'
                        : !remoteChoice.pushable
                          ? 'Для этого remote push недоступен: нужен безопасный HTTPS.'
                          : !status.branch || !status.head
                            ? 'Ветка или HEAD не подтверждены.'
                            : status.blocked || ''
  const baselineReason =
    !status?.enabled || status.kind !== 'repo' || !status.unborn
      ? 'Начальный коммит недоступен.'
      : active
        ? graphBusy || 'Сначала остановите задачу.'
        : status.staged
          ? 'В индексе уже есть изменения; проверьте их вручную.'
          : !message.trim()
            ? 'Введите сообщение коммита.'
            : status.files.length && !files.length
              ? 'Отметьте файлы начального коммита.'
              : !status.files.length && status.omitted
                ? 'Нельзя создавать пустой коммит при скрытых изменениях.'
                : ''
  async function mutate(action: string, data: Record<string, unknown>, text: string) {
    report('')
    if (await call(action, data)) report(text)
  }
  return (
    <section className="gitPanel stack">
      <GitHeader title="Git проекта" loading={busy} refresh={refresh} control={control} />
      {!control ? (
        <small className="muted">
          {managed(project) ? 'Управление Git включено.' : 'Управление Git не включено.'} Для проверки ветки и
          remote откройте Studio через start.bat.
        </small>
      ) : !status ? (
        <small role={error ? 'alert' : 'status'} className={error ? 'danger' : 'muted'}>
          {error || 'Проверяем Git…'}
        </small>
      ) : (
        <>
          <StatusSummary status={status} waiting={waiting} />
          {!status.enabled && status.kind !== 'unsafe' && (
            <div className="stack">
              <small>
                Включение Git не коммитит исходники, не переключает ветку и не отправляет файлы удалённо.
              </small>
              <button
                type="button"
                disabled={busy || active}
                onClick={() => {
                  if (
                    confirm(
                      'Включить Git workflow для «' +
                        project.name +
                        '»? Если репозитория нет, создаётся только локальная .git. Ни коммита исходников, ни push не будет.',
                    )
                  )
                    void mutate('enable', { confirm: true }, 'Управление Git включено.')
                }}
              >
                Включить Git
              </button>
            </div>
          )}
          {status.enabled && status.unborn && (
            <div className="stage stack">
              <b>Начальный коммит необходим</b>
              <small>
                Выберите только нужные файлы. Studio не будет автоматически добавлять все файлы. Для
                действительно пустого репозитория допустим пустой начальный коммит.
              </small>
              {status.files.map((f) => (
                <label key={f.path} className="row gitFile">
                  <input
                    type="checkbox"
                    checked={files.includes(f.path)}
                    disabled={busy || active || status.staged}
                    onChange={(e) =>
                      select(e.target.checked ? [...files, f.path] : files.filter((x) => x !== f.path))
                    }
                  />
                  <code>{f.status}</code>
                  <span>{f.path}</span>
                </label>
              ))}
              <label>
                Сообщение начального коммита
                <input value={message} maxLength={200} onChange={(e) => setMessage(e.target.value)} />
              </label>
              <button
                type="button"
                className="primary"
                disabled={busy || !!baselineReason}
                onClick={() => {
                  if (
                    confirm(
                      'Создать начальный коммит в ' +
                        (status.branch || 'текущей ветке') +
                        '?\nСообщение: ' +
                        message.trim() +
                        '\n' +
                        (files.length ? files.join('\n') : 'Пустой репозиторий, без файлов.') +
                        '\nТолько локальный коммит; без push.',
                    )
                  )
                    void mutate(
                      'baseline',
                      { files, message: message.trim(), confirm: true },
                      'Начальный коммит создан.',
                    )
                }}
              >
                <GitCommit /> Создать начальный коммит
              </button>
              {baselineReason && <small className="muted">{baselineReason}</small>}
            </div>
          )}
          <GitFiles status={status} />
          {pending && (
            <small>
              Открыта ветка задачи {pending.id}: {gitOf(pending)?.taskBranch} → {gitOf(pending)?.baseBranch}.
              {canDiscardTask(pending)
                ? 'Следующая задача после слияния или удаления карточки без слияния. Push без слияния не включает результат отказанной задачи.'
                : 'Следующая задача и push после слияния.'}
            </small>
          )}
          <div className="stack">
            <b>Удалённый репозиторий</b>
            <small className="muted">
              Studio выполняет обычный HTTPS push без встроенного логина/токена и без запроса пароля. Может
              использоваться поддерживаемая сохранённая авторизация Git for Windows; если вход отсутствует,
              понадобится авторизоваться через Git отдельно.
            </small>
            {status.remotes.length ? (
              <>
                <label>
                  Remote для push
                  <select value={remoteChoice?.name || ''} onChange={(e) => setRemote(e.target.value)}>
                    <option value="">Выберите remote</option>
                    {status.remotes.map((r) => (
                      <option key={r.name} value={r.name}>
                        {r.name} · {r.url}
                        {!r.pushable ? ' (push недоступен)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                {remoteChoice && <small className="muted">Назначение: {remoteChoice.url}</small>}
              </>
            ) : (
              <small>Не привязан. Добавьте remote в Git проекта вручную и обновите статус.</small>
            )}
            {status.remoteAttached && (
              <button
                type="button"
                disabled={!!pushReason}
                onClick={() => {
                  if (!remoteChoice || !status.branch || !status.head || pushReason) return
                  if (
                    confirm(
                      'Отправить коммиты в выбранный удалённый репозиторий?\nRemote: ' +
                        remoteChoice.name +
                        '\nАдрес: ' +
                        remoteChoice.url +
                        '\nВетка: ' +
                        status.branch +
                        '\nHEAD: ' +
                        status.head +
                        '\nБудут переданы коммиты и их доступная история, а не только файлы текущей задачи. Проверьте содержимое и адрес. Без force push.',
                    )
                  )
                    void mutate(
                      'push',
                      {
                        remote: remoteChoice.name,
                        branch: status.branch,
                        head: status.head,
                        remoteUrl: remoteChoice.url,
                        confirm: true,
                      },
                      'Push подтверждён Git.',
                    )
                }}
              >
                <Upload /> Push на удалённый репозиторий
              </button>
            )}
            {pushReason && <small className="muted">{pushReason}</small>}
          </div>
        </>
      )}
      {error && status && (
        <small role="alert" className="danger">
          {error}
        </small>
      )}
      {feedback && (
        <small role="status" className="ok">
          {feedback}
        </small>
      )}
      <small className="muted">
        Git-операции выполняются только по вашему подтверждению; Studio не делает merge или push
        автоматически.
      </small>
    </section>
  )
}

export function JobGitPanel({
  job,
  project,
  post,
  control,
}: {
  job: Job
  project?: Project
  post: Transport
  control: boolean
}) {
  const g = gitOf(job)
  const revision = gitRevision([job], job.project, project)
  const { status, busy, error, refresh, call } = useGitStatus(
    g && !g.merged ? job.project : undefined,
    control,
    post,
    revision,
    job.id,
  )
  const [message, setMessage] = useState(job.title.slice(0, 120))
  const [feedback, result] = useState('')
  if (!g)
    return (
      <div className="gitPanel stack">
        <h3>
          <GitBranch size={16} /> Ветка задачи
        </h3>
        <small>
          {!job.gitManaged
            ? 'Историческая карточка без отдельной Git-ветки. История сохранена.'
            : managed(project)
              ? 'Отдельная ветка будет создана при первом запуске; повторные попытки используют её.'
              : 'Для новых задач включите Git workflow в настройках проекта.'}
        </small>
      </div>
    )
  const commitReason =
    graphBusyReason(project) ||
    taskGitReason(job, status, 'commit', busy, control) ||
    (!message.trim() ? 'Введите сообщение коммита.' : '')
  const acceptanceMergeReason =
    job.acceptance && (!acceptanceConfirmed(job) || job.status !== 'Готово')
      ? 'Сначала завершите защищённые тесты и примите работу. Непройденный цикл не сливается.'
      : ''
  const mergeReason =
    graphBusyReason(project) || acceptanceMergeReason || taskGitReason(job, status, 'merge', busy, control)
  async function mutate(action: string, data: Record<string, unknown>, text: string) {
    result('')
    if (await call(action, data)) result(text)
  }
  return (
    <section className="gitPanel stack">
      <GitHeader title="Ветка задачи" loading={busy} refresh={refresh} control={control && !g.merged} />
      <div className="gitSummary">
        <div>
          <small>Базовая ветка</small>
          <strong>{g.baseBranch}</strong>
        </div>
        <div>
          <small>Ветка задачи</small>
          <strong>{g.taskBranch}</strong>
        </div>
        <div>
          <small>Начальный коммит</small>
          <strong title={g.baseCommit}>{briefHash(g.baseCommit)}</strong>
        </div>
        <div>
          <small>Последний HEAD</small>
          <strong title={g.taskHead}>{briefHash(g.taskHead || g.baseCommit)}</strong>
        </div>
      </div>
      {g.merged ? (
        <span className="ok">
          Слито в {g.baseBranch} · {briefHash(g.merged.hash)} ·{' '}
          {new Date(g.merged.time).toLocaleString('ru-RU')}
        </span>
      ) : (
        <>
          {status ? (
            <>
              <StatusSummary status={status} waiting={waitingForAnswer(job)} />
              <GitFiles status={status} />
            </>
          ) : (
            <small className={error ? 'danger' : 'muted'}>
              {control ? error || 'Проверяем Git…' : 'Для управления веткой откройте Studio через start.bat.'}
            </small>
          )}
          <small>
            Коммит сохраняет подтверждённые изменения локально и не означает принятие функциональности. Merge
            — только чистое слияние в базовую ветку, без автоматического push.
          </small>
          <label>
            Сообщение коммита
            <input
              value={message}
              maxLength={200}
              disabled={!control || busy}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          <div className="row wrap">
            <button
              type="button"
              disabled={!!commitReason}
              onClick={() => {
                if (!status || commitReason) return
                if (
                  confirm(
                    'Создать локальный коммит задачи ' +
                      job.id +
                      '?\nВетка: ' +
                      g.taskBranch +
                      '\nСообщение: ' +
                      message.trim() +
                      '\nИзменения:\n' +
                      gitPathList(status) +
                      '\nНичего не отправляется удалённо.',
                  )
                )
                  void mutate(
                    'commit',
                    { job: job.id, message: message.trim(), confirm: true },
                    'Локальный коммит создан.',
                  )
              }}
            >
              <GitCommit /> Коммит
            </button>
            <button
              type="button"
              disabled={!!mergeReason}
              onClick={() => {
                if (mergeReason || !status) return
                if (
                  confirm(
                    'Слить задачу ' +
                      job.id +
                      '?\n' +
                      g.taskBranch +
                      ' → ' +
                      g.baseBranch +
                      '\nHEAD: ' +
                      (status.head || g.taskHead || g.baseCommit) +
                      '\nТолько fast-forward при чистой рабочей папке. Ветка задачи сохранится; push не выполняется.',
                  )
                )
                  void mutate(
                    'merge',
                    { job: job.id, baseBranch: g.baseBranch, taskBranch: g.taskBranch, confirm: true },
                    'Слияние выполнено локально.',
                  )
              }}
            >
              <GitMerge /> Merge в базовую ветку
            </button>
          </div>
          {commitReason && <small>Коммит: {commitReason}</small>}
          {mergeReason && <small>Merge: {mergeReason}</small>}
        </>
      )}
      {!!g.commits?.length && (
        <details>
          <summary>Коммиты задачи · {g.commits.length}</summary>
          {g.commits.map((c) => (
            <small className="gitFile" key={c.hash}>
              <code title={c.hash}>{briefHash(c.hash)}</code> {new Date(c.time).toLocaleString('ru-RU')}
            </small>
          ))}
        </details>
      )}
      {!!g.files?.length && (
        <details>
          <summary>Подтверждённые файлы задачи · {g.files.length}</summary>
          {g.files.map((f) => (
            <div key={f.path} className="gitFile">
              <span>{f.path}</span>
              <small title={f.sha256}>{briefHash(f.sha256)}</small>
            </div>
          ))}
        </details>
      )}
      {feedback && (
        <small role="status" className="ok">
          {feedback}
        </small>
      )}
    </section>
  )
}
