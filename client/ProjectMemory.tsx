import { useEffect, useRef, useState } from 'react'
import { BookOpen, Pencil, RefreshCw, Save } from 'lucide-react'
import type { Job, Project, ProjectMemory, ProjectMemorySections, ProjectMemorySummary } from '../shared'
import type { Props } from './contract'
import {
  emptyMemory,
  memoryChars,
  memoryFields,
  memoryInfo,
  memoryRevision,
  memorySectionLimit,
  memoryTotalLimit,
  memoryValidation,
  readMemoryResponse,
  sameMemory,
} from './memoryUi'

const disclaimer =
  'Память хранится локально в базе Studio, без отдельного вызова модели. При создании новых задач сохранённая версия включается в контекст исполнителей; если модель облачная, эти инструкции получает подключённый поставщик. Не вставляйте пароли, API-ключи, токены или персональные данные.'
function Summary({ memory }: { memory?: ProjectMemorySummary | null }) {
  return (
    <small className="muted" title={memory?.revision}>
      {memoryInfo(memory)}
      {memory ? ' · обновлено ' + new Date(memory.updated).toLocaleString('ru-RU') : ''}
    </small>
  )
}
function SectionsView({ memory }: { memory: ProjectMemory }) {
  return (
    <div className="memorySections">
      {memoryFields.map((f) => (
        <div key={f.key} className="memoryField">
          <strong>{f.label}</strong>
          <div className="brief memoryText">{memory.sections[f.key] || '—'}</div>
        </div>
      ))}
    </div>
  )
}
export function ProjectMemorySummaryPanel({
  project,
  control,
  edit,
}: {
  project: Project
  control: boolean
  edit: () => void
}) {
  return (
    <section className="memoryPanel stack">
      <div className="row spread wrap">
        <h3>
          <BookOpen size={16} /> Память проекта
        </h3>
        <button type="button" disabled={!control} onClick={edit}>
          <Pencil size={14} /> Изменить память
        </button>
      </div>
      <Summary memory={project.memory} />
      <small>
        {project.memory?.chars
          ? 'Архитектура, стек, соглашения, решения и ошибки используются в новых задачах.'
          : 'Добавьте краткие проверенные факты о проекте, чтобы исполнителям было проще начать работу.'}
      </small>
      {!control && (
        <small className="muted">
          Для просмотра и редактирования содержимого откройте Studio через start.bat.
        </small>
      )}
      <small className="muted">Сохранённая память не обновляется по отчётам моделей автоматически.</small>
    </section>
  )
}

export function ProjectMemoryEditor({
  project,
  control,
  post,
  onDirtyChange,
}: {
  project: Project
  control: boolean
  post: Props['post']
  onDirtyChange?: (dirty: boolean) => void
}) {
  const postRef = useRef(post)
  postRef.current = post
  const serial = useRef(0)
  const [loaded, setLoaded] = useState(false)
  const [saved, setSaved] = useState<ProjectMemory | null>(null)
  const [draft, setDraft] = useState<ProjectMemorySections>(emptyMemory)
  const [latest, setLatest] = useState<ProjectMemory | null | undefined>(undefined)
  const [busy, wait] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const dirty = loaded && !sameMemory(draft, saved?.sections || emptyMemory())
  const invalid = memoryValidation(draft)
  const chars = memoryChars(draft)
  const current = useRef({ loaded, saved, draft, dirty })
  current.current = { loaded, saved, draft, dirty }
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange])
  const request = async (action: string, extra: Record<string, unknown> = {}) =>
    readMemoryResponse(
      await postRef.current('/api/project-memory', { action, project: project.id, ...extra }),
    )
  function apply(record: ProjectMemory | null, keepDraft = false) {
    setSaved(record)
    setLoaded(true)
    setLatest(undefined)
    if (!keepDraft) setDraft(record?.sections || emptyMemory())
  }
  async function checkVersion(initial = false) {
    if (!control || (!initial && busy)) return
    const n = ++serial.current
    wait(true)
    setError('')
    setNotice('')
    try {
      const record = await request('get')
      if (n !== serial.current) return
      if (
        current.current.loaded &&
        current.current.dirty &&
        memoryRevision(current.current.saved) !== memoryRevision(record)
      ) {
        setLatest(record)
        setNotice('На сервере уже другая версия. Ваш черновик сохранён в форме; проверьте различия.')
      } else if (!current.current.loaded || !current.current.dirty) {
        apply(record)
        setNotice(initial ? '' : 'Проверена актуальная версия.')
      } else {
        setLatest(undefined)
        setNotice('Версия актуальна; ваш несохранённый черновик оставлен.')
      }
    } catch (e) {
      if (n === serial.current)
        setError(e instanceof Error ? e.message : 'Не удалось загрузить память проекта.')
    } finally {
      if (n === serial.current) wait(false)
    }
  }
  useEffect(() => {
    if (control) void checkVersion(true)
    else {
      ++serial.current
      wait(false)
    }
    return () => {
      ++serial.current
    }
    // Project change remounts this component; authorization can be renewed without losing a draft.
  }, [project.id, control])
  async function save() {
    if (!control || busy || !loaded || !dirty || invalid || latest !== undefined) return
    if (
      chars === 0 &&
      (saved?.chars || 0) > 0 &&
      !confirm('Сохранить пустую память проекта? Предыдущие задачи сохранят свои версии.')
    )
      return
    const n = ++serial.current
    wait(true)
    setError('')
    setNotice('')
    try {
      const record = await request('save', {
        revision: memoryRevision(saved),
        sections: draft,
        confirm: true,
      })
      if (n !== serial.current) return
      if (!record) throw Error('Сохранение не подтверждено сервером.')
      apply(record)
      setNotice('Память проекта сохранена.')
    } catch (e) {
      if (n !== serial.current) return
      setError(e instanceof Error ? e.message : 'Память не сохранена.')
      // A stale revision must never overwrite another save. Compare the latest record
      // while retaining every character of the user's draft.
      try {
        const record = await request('get')
        if (n === serial.current && memoryRevision(record) !== memoryRevision(saved)) setLatest(record)
      } catch {
        /* Original error remains visible; draft is retained. */
      }
    } finally {
      if (n === serial.current) wait(false)
    }
  }
  return (
    <section className="memoryPanel stack">
      <div className="row spread wrap">
        <h3>
          <BookOpen size={16} /> Память проекта
        </h3>
        <button type="button" disabled={!control || busy} onClick={() => void checkVersion()}>
          <RefreshCw size={14} /> Проверить версию
        </button>
      </div>
      <Summary memory={loaded ? saved : project.memory} />
      <small className="brief">{disclaimer}</small>
      {!control && !loaded ? (
        <small>Содержимое и редактирование доступны в авторизованной вкладке Studio через start.bat.</small>
      ) : !loaded ? (
        <small role={error ? 'alert' : 'status'} className={error ? 'danger' : 'muted'}>
          {error || 'Загружаем память проекта…'}
        </small>
      ) : (
        <>
          {!control && (
            <small role="alert" className="warning">
              Право управления недоступно. Ваш черновик оставлен в форме; сохранение заблокировано.
            </small>
          )}
          <div className="memorySections">
            {memoryFields.map((f) => (
              <label key={f.key} className="memoryField">
                <span className="row spread wrap">
                  <strong>{f.label}</strong>
                  <small className={draft[f.key].length > memorySectionLimit ? 'danger' : 'muted'}>
                    {draft[f.key].length} / {memorySectionLimit}
                  </small>
                </span>
                <textarea
                  rows={3}
                  maxLength={memorySectionLimit}
                  readOnly={!control || busy}
                  value={draft[f.key]}
                  onChange={(e) => {
                    setDraft((s) => ({ ...s, [f.key]: e.target.value }))
                    setNotice('')
                  }}
                  placeholder={f.placeholder}
                />
              </label>
            ))}
          </div>
          <div className="row spread wrap">
            <small className={invalid ? 'danger' : 'muted'}>
              Всего: {chars} / {memoryTotalLimit} символов
            </small>
            <small className={dirty ? 'warning' : 'muted'}>
              {dirty ? 'Есть несохранённые изменения' : 'Нет несохранённых изменений'}
            </small>
          </div>
          {invalid && (
            <small role="alert" className="danger">
              {invalid}
            </small>
          )}
          {latest !== undefined && (
            <section className="memoryConflict stack">
              <strong role="alert">Конфликт версий памяти. Черновик не перезаписан.</strong>
              <Summary memory={latest} />
              {latest && (
                <details>
                  <summary>Посмотреть новую сохранённую версию</summary>
                  <SectionsView memory={latest} />
                </details>
              )}
              <button
                type="button"
                disabled={busy || !control}
                onClick={() => {
                  if (confirm('Заменить ваш черновик сохранённой версией?')) {
                    apply(latest)
                    setError('')
                    setNotice('Загружена актуальная версия.')
                  }
                }}
              >
                Загрузить сохранённую версию
              </button>
              <button
                type="button"
                disabled={busy || !control}
                onClick={() => {
                  if (
                    confirm(
                      'Оставить ваш черновик поверх актуальной версии? Проверьте и вручную объедините нужные изменения. Ничего ещё не сохраняется.',
                    )
                  ) {
                    apply(latest, true)
                    setError('')
                    setNotice('Актуальная базовая версия принята; проверьте черновик и сохраните отдельно.')
                  }
                }}
              >
                Оставить мой черновик
              </button>
            </section>
          )}
          <div className="row wrap">
            <button
              type="button"
              className="primary"
              disabled={!control || busy || !dirty || !!invalid || latest !== undefined}
              onClick={() => void save()}
            >
              <Save size={16} /> {busy ? 'Подождите…' : 'Сохранить память'}
            </button>
            <button
              type="button"
              disabled={busy || !dirty || latest !== undefined || !control}
              onClick={() => {
                if (confirm('Отменить несохранённые изменения памяти?')) {
                  setDraft(saved?.sections || emptyMemory())
                  setNotice('Черновик сброшен.')
                  setError('')
                }
              }}
            >
              Сбросить черновик
            </button>
          </div>
          {error && (
            <small role="alert" className="danger">
              {error}
            </small>
          )}
          {notice && (
            <small role="status" className="ok">
              {notice}
            </small>
          )}
        </>
      )}
      <small className="muted">
        Сохраняйте только проверенные факты. После приёмки задачи можно вручную добавить новое решение или
        ошибку. Уже созданные задачи и их повторные попытки используют прежнюю зафиксированную версию.
      </small>
    </section>
  )
}

export function TaskMemory({ job, control, post }: { job: Job; control: boolean; post: Props['post'] }) {
  const [visible, show] = useState(false),
    [memory, setMemory] = useState<ProjectMemory | null>(null),
    [busy, wait] = useState(false),
    [error, setError] = useState('')
  const serial = useRef(0)
  useEffect(
    () => () => {
      ++serial.current
    },
    [job.id],
  )
  const summary = job.projectMemory
  async function view() {
    if (!summary || !control || busy) return
    if (visible) {
      show(false)
      return
    }
    const n = ++serial.current
    wait(true)
    setError('')
    try {
      const record = readMemoryResponse(
        await post('/api/project-memory', { action: 'snapshot', project: job.project, job: job.id }),
      )
      if (!record || record.revision !== summary.revision || record.chars !== summary.chars)
        throw Error('Зафиксированная версия памяти не подтверждена.')
      if (n === serial.current) {
        setMemory(record)
        show(true)
      }
    } catch (e) {
      if (n === serial.current)
        setError(e instanceof Error ? e.message : 'Не удалось загрузить зафиксированную память.')
    } finally {
      if (n === serial.current) wait(false)
    }
  }
  return (
    <section className="memoryPanel stack taskMemory">
      <div className="row spread wrap">
        <h3>
          <BookOpen size={16} /> Память задачи
        </h3>
        {summary && (
          <button type="button" disabled={!control || busy} onClick={() => void view()}>
            {visible ? 'Скрыть версию' : 'Показать зафиксированную версию'}
          </button>
        )}
      </div>
      {summary ? (
        <>
          <Summary memory={summary} />
          <small>
            Зафиксирована при создании карточки; последующие изменения памяти проекта не меняют этот контекст
            для повторных попыток.
          </small>
        </>
      ) : (
        <small>
          Память не была зафиксирована при создании этой карточки. Новая память проекта не добавляется в
          старую задачу автоматически.
        </small>
      )}
      {error && (
        <small role="alert" className="danger">
          {error}
        </small>
      )}
      {visible && memory && control && <SectionsView memory={memory} />}
    </section>
  )
}
