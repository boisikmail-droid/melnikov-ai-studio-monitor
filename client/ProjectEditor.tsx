import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { State, Project } from '../shared'
import { GraphifyPanel } from './GraphifyPanel'
import { graphBusyReason } from './graphifyUi'
import type { Props } from './contract'
import { Picker } from './People'
import { FolderBrowser } from './FolderBrowser'
import { ProjectGitPanel } from './GitPanels'
import { ProjectMemoryEditor } from './ProjectMemory'
import { unmergedJob } from './gitStatus'
import { activeJob } from './executionModels'
import { projectWaiting } from './questionUi'
import { Popup, type Modal, type Open } from './AppDialogs'

export default function ProjectEditor({
  studio,
  liveProject,
  modal,
  open,
  post,
  error,
}: {
  modal: Exclude<Modal, 'menu' | 'find' | { kind: 'event' }>
  studio: State['studio']
  liveProject?: Project
  open: Open
  post: Props['post']
  error: string
}) {
  const p = modal === 'add' ? null : liveProject?.id === modal.p.id ? liveProject : modal.p
  const remove = modal !== 'add' && modal.kind === 'remove'
  const [members, change] = useState<string[]>(p ? studio?.teams[p.id] || [] : [])
  const [path, setPath] = useState('')
  const [parent, setParent] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const active = !!p && !!studio?.jobs.some((j) => j.project === p.id && activeJob(j))
  const pending = p && unmergedJob(studio?.jobs || [], p.id)
  const waiting = p && projectWaiting(studio?.jobs || [], p.id)
  const graphBusy = graphBusyReason(p || undefined)
  const canRemove = !!studio?.control && confirmed && !active && !pending && !waiting && !graphBusy
  const [createNew, setCreateNew] = useState(modal === 'add')
  const [found, setFound] = useState<string[]>()
  const [busy, setBusy] = useState(false)
  const [memoryDirty, setMemoryDirty] = useState(false)
  function close() {
    if (!memoryDirty || confirm('Закрыть настройки без сохранения черновика памяти проекта?')) open()
  }
  async function submit(action: string, data: unknown) {
    if (busy || (action === 'remove' && !canRemove) || (action === 'project' && memoryDirty)) return
    setBusy(true)
    try {
      const result = await post('/api/' + action, data)
      if (action === 'discover') setFound(result)
      else open()
    } catch {
      /* Ошибку выводит форма. */
    } finally {
      setBusy(false)
    }
  }
  return (
    <Popup title={remove ? 'Убрать проект?' : p ? 'Изменить проект' : 'Добавить проект'} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (remove && !canRemove) return
          const form = Object.fromEntries(new FormData(e.currentTarget))
          const action = remove ? 'remove' : p ? 'project' : createNew ? 'create-project' : 'add'
          void submit(action, {
            ...(p
              ? { id: p.id, ...form, ...(remove ? { confirm: true } : {}) }
              : createNew
                ? { parent: String(form.parent || '').trim(), name: String(form.projectName || '').trim() }
                : { path: path.trim() }),
            ...(studio?.control && !remove ? { members } : {}),
          })
        }}
      >
        {remove ? (
          <>
            <p>
              Проект «{p?.name}», его карточки задач, команда, память и журнал событий будут удалены только из
              Studio. Папка и исходные файлы останутся на диске.
            </p>
            <p className="brief">{p?.path}</p>
            {active ? (
              <small role="alert" className="danger">
                Сначала остановите активные задачи проекта и дождитесь фактического завершения.
              </small>
            ) : waiting ? (
              <small role="alert" className="danger">
                Сначала отмените ожидание вопроса задачи {waiting.id}.
              </small>
            ) : graphBusy ? (
              <small role="alert" className="warning">
                {graphBusy}
              </small>
            ) : pending ? (
              <small role="alert" className="danger">
                Сначала слейте ветку задачи {pending.id}. Карточка и рабочая папка пока связаны.
              </small>
            ) : !studio?.control ? (
              <small role="alert" className="danger">
                Для удаления откройте Studio через start.bat.
              </small>
            ) : null}
            <label className="row">
              <input
                type="checkbox"
                checked={confirmed}
                disabled={active || !!pending || !!waiting || !!graphBusy || !studio?.control || busy}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{' '}
              Подтверждаю удаление карточек и истории из Studio (не файлов)
            </label>
          </>
        ) : p ? (
          <>
            <label>
              Название
              <input name="name" required maxLength={80} defaultValue={p.name} />
            </label>
            <div className="row">
              <label>
                Значок
                <input name="icon" placeholder="Например, ⚡" maxLength={4} defaultValue={p.icon} />
              </label>
              <label>
                Цвет
                <input name="color" type="color" defaultValue={p.color || '#41d9bc'} />
              </label>
            </div>
            <span className="muted">{p.path}</span>
          </>
        ) : (
          <>
            <div className="tabs">
              <button
                type="button"
                className={!createNew ? 'active' : ''}
                onClick={() => setCreateNew(false)}
              >
                Подключить папку
              </button>
              <button type="button" className={createNew ? 'active' : ''} onClick={() => setCreateNew(true)}>
                Создать проект
              </button>
            </div>
            {createNew ? (
              <div className="stack">
                <label>
                  Родительская папка
                  <input
                    name="parent"
                    required
                    placeholder="C:\Projects"
                    value={parent}
                    onChange={(e) => setParent(e.target.value)}
                  />
                </label>
                <FolderBrowser
                  post={post}
                  value={parent}
                  choose={setParent}
                  disabled={busy || !studio?.control}
                />
                <label>
                  Имя директории
                  <input name="projectName" required maxLength={80} placeholder="my-app" />
                </label>
              </div>
            ) : (
              <>
                <label>
                  Путь к папке
                  <input
                    name="path"
                    placeholder="C:\Projects\my-app"
                    required
                    value={path}
                    onChange={(e) => {
                      setPath(e.target.value)
                      setFound(undefined)
                    }}
                  />
                </label>
                <FolderBrowser
                  post={post}
                  value={path}
                  choose={(v) => {
                    setPath(v)
                    setFound(undefined)
                  }}
                  disabled={busy || !studio?.control}
                />
                <button
                  type="button"
                  disabled={busy || !path.trim()}
                  onClick={() => submit('discover', { path: path.trim() })}
                >
                  <FolderOpen />
                  Найти проекты в папке
                </button>
                {found && (
                  <div className="results">
                    {found.length ? (
                      found.map((v) => (
                        <button
                          type="button"
                          key={v}
                          onClick={() => {
                            setPath(v)
                            setFound(undefined)
                          }}
                        >
                          {v}
                        </button>
                      ))
                    ) : (
                      <span className="muted">Проекты не найдены</span>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
        {!remove && !p && (
          <small className="brief">
            При регистрации Studio проверит локальный Git. В новой пустой папке создаются .git и пустой
            начальный коммит, если настроена ваша Git-личность. Существующие файлы не коммитятся
            автоматически: при необходимости выберите их в настройках. Удалённый репозиторий не создаётся
            автоматически.
          </small>
        )}
        {!remove && studio?.control && <Picker studio={studio} ids={members} change={change} />}
        {error && (
          <span role="alert" className="danger">
            {error}
          </span>
        )}
        {memoryDirty && (
          <small className="warning">
            Сначала сохраните или сбросьте черновик памяти проекта в отдельном редакторе ниже.
          </small>
        )}
        <div className="row end">
          <button type="button" onClick={close}>
            Отмена
          </button>
          <button
            className={remove ? 'danger' : 'primary'}
            disabled={busy || (remove && !canRemove) || (!!p && !remove && memoryDirty)}
          >
            {busy
              ? 'Подождите…'
              : remove
                ? 'Удалить проект из Studio'
                : p
                  ? 'Сохранить'
                  : createNew
                    ? 'Создать проект'
                    : 'Подключить'}
          </button>
        </div>
      </form>
      {!remove && p && (
        <ProjectMemoryEditor
          key={p.id}
          project={p}
          control={!!studio?.control}
          post={post}
          onDirtyChange={setMemoryDirty}
        />
      )}
      {!remove && p && (
        <GraphifyPanel
          key={p.id + '-settings-graph'}
          project={p}
          control={!!studio?.control}
          post={post}
          showQuery={false}
          blocked={
            active || waiting
              ? 'Задача выполняется или ожидает ответа; построение карты недоступно.'
              : undefined
          }
        />
      )}
      {!remove && p && (
        <ProjectGitPanel project={p} jobs={studio?.jobs || []} control={!!studio?.control} post={post} />
      )}
    </Popup>
  )
}
