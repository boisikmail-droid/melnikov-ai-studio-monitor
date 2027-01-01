import { useState } from 'react'
import { Archive, ArchiveRestore, Pause, Pencil, Play, Star, Trash2 } from 'lucide-react'
import type { Project } from '../shared'
import type { Props } from './contract'
import type { Open } from './AppDialogs'

export function Actions({
  p,
  post,
  open,
  removeBlocked,
}: {
  p: Project
  post: Props['post']
  open: Open
  removeBlocked?: string
}) {
  const [busy, setBusy] = useState(false)
  const patch = async (delta: Partial<Project>) => {
    setBusy(true)
    try {
      await post('/api/project', { id: p.id, ...delta })
    } catch {
      /* Общая ошибка вверху страницы */
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="row actions">
      <button
        className="icon"
        title={p.favorite ? 'Убрать из избранного' : 'В избранное'}
        disabled={busy}
        onClick={() => patch({ favorite: !p.favorite })}
      >
        <Star className={p.favorite ? 'favorite' : ''} />
      </button>
      <button className="icon" title="Изменить проект" onClick={() => open({ kind: 'edit', p })}>
        <Pencil />
      </button>
      <button
        className="icon"
        title={p.paused ? 'Возобновить' : 'Приостановить'}
        disabled={busy || p.archived}
        onClick={() => patch({ paused: !p.paused })}
      >
        {p.paused ? <Play /> : <Pause />}
      </button>
      <button
        className="icon"
        title={p.archived ? 'Восстановить' : 'В архив'}
        disabled={busy}
        onClick={() => patch({ archived: !p.archived })}
      >
        {p.archived ? <ArchiveRestore /> : <Archive />}
      </button>
      <button
        className="icon"
        title={removeBlocked || 'Удалить проект из Studio (файлы останутся)'}
        aria-label="Удалить проект из Studio"
        disabled={!!removeBlocked || busy}
        onClick={() => open({ kind: 'remove', p })}
      >
        <Trash2 />
      </button>
    </div>
  )
}
export function Progress({ p }: { p: Project }) {
  const documented = p.tasks.filter((t) => !t.automatic)
  const done = documented.filter((t) => t.status === 'Готово').length
  return documented.length ? (
    <div>
      <div className="row spread muted">
        Готово по плану{' '}
        <strong>
          {done} / {documented.length}
        </strong>
      </div>
      <div className="track">
        <div style={{ width: (100 * done) / documented.length + '%' }} />
      </div>
    </div>
  ) : (
    <span className="muted">Нет плана в TASKS.md</span>
  )
}
