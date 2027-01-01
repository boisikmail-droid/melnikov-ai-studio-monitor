import { useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { Job } from '../shared'
import type { Props } from './contract'
import { Popup } from './AppDialogs'
import {
  canDiscardTask,
  parseDiscardPreview,
  parseDiscardResult,
  type DiscardPreview,
  type DiscardResult,
} from './discardTaskUi'

export function DiscardTaskPanel({
  job,
  control,
  busy,
  blocked,
  post,
  discarded,
}: {
  job: Job
  control: boolean
  busy: boolean
  blocked?: string
  post: Props['post']
  discarded: (result: DiscardResult) => void
}) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [preview, setPreview] = useState<DiscardPreview>()
  const [error, setError] = useState('')
  const serial = useRef(0)
  const locked = useRef(false)
  const applyingLock = useRef(false)
  const reason = !control
    ? 'Для удаления откройте управляющую вкладку Studio через start.bat.'
    : busy
      ? 'Дождитесь завершения предыдущей операции.'
      : blocked || ''
  async function load() {
    if (!control || reason || !canDiscardTask(job) || locked.current) return
    locked.current = true
    const n = ++serial.current
    setOpen(true)
    setLoading(true)
    setPreview(undefined)
    setError('')
    try {
      const value = await post('/api/git', { action: 'discardPreview', project: job.project, job: job.id })
      const checked = parseDiscardPreview(value, job)
      if (!checked)
        throw Error('Состояние задачи не совпало с ответом Git. Обновите карточку и повторите проверку.')
      if (n === serial.current) setPreview(checked)
    } catch (e) {
      if (n === serial.current)
        setError(e instanceof Error ? e.message : 'Не удалось проверить возможность удаления.')
    } finally {
      if (n === serial.current) {
        setLoading(false)
        locked.current = false
      }
    }
  }
  function close() {
    if (applyingLock.current) return
    ++serial.current
    locked.current = false
    setOpen(false)
    setLoading(false)
    setPreview(undefined)
    setError('')
  }
  async function apply() {
    if (!preview || !control || reason || !canDiscardTask(job) || applyingLock.current || loading) return
    // Revalidate the displayed preview against the current card; server independently rechecks
    // the revision and the complete Git/file proof just before making any change.
    if (!parseDiscardPreview(preview, job)) {
      setPreview(undefined)
      setError('Карточка изменилась. Выполните новую проверку возможности удаления.')
      return
    }
    applyingLock.current = true
    setApplying(true)
    setError('')
    try {
      const result = await post('/api/git', {
        action: 'discard',
        project: job.project,
        job: job.id,
        confirm: true,
        revision: preview.revision,
      })
      const checked = parseDiscardResult(result, preview)
      if (!checked) throw Error('Сервер не подтвердил итог операции. Обновите карточку перед повтором.')
      setOpen(false)
      discarded(checked)
    } catch (e) {
      setPreview(undefined)
      setError(e instanceof Error ? e.message : 'Операция не подтверждена. Проверьте состояние проекта.')
    } finally {
      applyingLock.current = false
      setApplying(false)
    }
  }
  if (!canDiscardTask(job)) return null
  return (
    <div className="discardTaskAction stack">
      <button
        type="button"
        className="danger"
        disabled={!!reason || applying}
        aria-describedby="discard-task-help"
        onClick={() => void load()}
      >
        <Trash2 /> Удалить задачу без слияния
      </button>
      <small id="discard-task-help" className={reason ? 'warning' : 'muted'}>
        {reason ||
          'Откажитесь от результата задачи, не вливая его в базовую ветку. Сначала покажем, какие изменения затронет операция.'}
      </small>
      {open && (
        <Popup title="Удалить задачу без слияния" close={close}>
          <div className="stack discardTaskPreview" data-testid="discard-task-preview">
            <b>
              {job.title} · {job.id}
            </b>
            <small>
              Карточка задачи будет удалена; журнал событий и уже учтённый расход токенов останутся.
            </small>
            {loading && <small role="status">Проверяем состояние Git и файлы задачи…</small>}
            {error && (
              <div role="alert" className="warning">
                {error}
              </div>
            )}
            {preview && (
              <>
                <div className="stage stack discardBranchSummary">
                  <small className="muted">Рабочая папка вернётся в базовую ветку</small>
                  <code>
                    {preview.baseBranch} · {preview.baseHead}
                  </code>
                  <small className="muted">Локальная ветка задачи останется для восстановления</small>
                  <code>
                    {preview.taskBranch} · {preview.taskHead}
                  </code>
                  <p>
                    {preview.recoveryReady
                      ? 'Предыдущая попытка уже сохранила результат локально. Studio завершит возврат без повторного коммита.'
                      : preview.needsCommit
                        ? 'Подтверждённые незакоммиченные правки задачи будут сохранены отдельным локальным коммитом в её ветке.'
                        : 'Ветка задачи и существующий локальный коммит останутся без слияния.'}
                  </p>
                </div>
                <b>Незакоммиченные правки для восстановительного коммита · {preview.paths.length}</b>
                {preview.paths.length ? (
                  <ul className="discardPathList">
                    {preview.paths.map((f) => (
                      <li key={f.path} className="gitFile">
                        <code>{f.status}</code>
                        <span>{f.path}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <small>Незакоммиченных изменений нет.</small>
                )}
                {preview.committedPaths !== undefined && (
                  <>
                    <b>Уже закоммиченные изменения задачи · {preview.committedPaths.length}</b>
                    {preview.committedPaths.length ? (
                      <ul className="discardPathList">
                        {preview.committedPaths.map((f) => (
                          <li className="gitFile" key={f.path}>
                            <code>{f.status}</code>
                            <span>{f.path}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <small>
                        Отдельных коммитов с изменениями нет. Ранее удалённые вручную файлы эта операция не
                        восстанавливает.
                      </small>
                    )}
                  </>
                )}
                <small>
                  Слияния, push, удаления ветки или отправки файлов не будет. Если обнаружатся неизвестные или
                  изменённые вручную файлы, Studio остановит операцию.
                </small>
                <small className="warning">
                  До завершения не меняйте файлы и не выполняйте Git-команды вне Studio.
                </small>
              </>
            )}
            <div className="row end wrap">
              <button type="button" disabled={applying} onClick={close}>
                Отмена
              </button>
              {!preview && !loading && (
                <button type="button" disabled={!!reason || applying} onClick={() => void load()}>
                  Повторить проверку
                </button>
              )}
              {preview && (
                <button
                  type="button"
                  className="danger"
                  disabled={applying || loading || !!reason || !parseDiscardPreview(preview, job)}
                  onClick={() => void apply()}
                >
                  <Trash2 /> {applying ? 'Удаляем задачу…' : 'Удалить и вернуться в базовую ветку'}
                </button>
              )}
            </div>
          </div>
        </Popup>
      )}
    </div>
  )
}
