import { useState } from 'react'
import { Folder, FolderOpen, ArrowUp, X } from 'lucide-react'
import type { Props } from './contract'

type FolderListing = { path: string; parent?: string; folders: { name: string; path: string }[] }
export function FolderBrowser({
  post,
  value,
  choose,
  disabled,
}: {
  post: Props['post']
  value: string
  choose: (path: string) => void
  disabled?: boolean
}) {
  const [shown, show] = useState(false)
  const [listing, list] = useState<FolderListing>()
  const [loading, wait] = useState(false)
  const [error, fail] = useState('')
  async function browse(path?: string) {
    if (loading || disabled) return
    show(true)
    wait(true)
    fail('')
    try {
      const next = await post('/api/folders', path?.trim() ? { path: path.trim() } : {})
      if (typeof next?.path !== 'string' || !Array.isArray(next?.folders))
        throw Error('Некорректный список папок')
      list(next)
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Не удалось открыть папку')
    } finally {
      wait(false)
    }
  }
  return (
    <div className="stack">
      {!shown ? (
        <button type="button" disabled={disabled} onClick={() => void browse(value)}>
          <FolderOpen /> Выбрать папку на компьютере
        </button>
      ) : (
        <div className="folderBrowser stack">
          <div className="row spread wrap">
            <strong>Папки на компьютере</strong>
            <button
              type="button"
              className="icon"
              aria-label="Закрыть выбор папки"
              onClick={() => show(false)}
            >
              <X />
            </button>
          </div>
          <div className="row wrap">
            <button type="button" disabled={loading || disabled} onClick={() => void browse()}>
              Домашняя папка
            </button>
            {listing?.parent && (
              <button
                type="button"
                disabled={loading || disabled}
                onClick={() => void browse(listing.parent)}
              >
                <ArrowUp /> Выше
              </button>
            )}
          </div>
          {listing?.path && <div className="brief">{listing.path}</div>}
          {loading && <small role="status">Читаем список папок…</small>}
          {error && (
            <small role="alert" className="danger">
              {error} · Можно указать путь вручную.
            </small>
          )}
          {!loading && listing && (
            <div className="folderList">
              {listing.folders.length ? (
                listing.folders.map((f) => (
                  <button type="button" key={f.path} disabled={disabled} onClick={() => void browse(f.path)}>
                    <Folder /> <span>{f.name}</span>
                  </button>
                ))
              ) : (
                <small className="muted">Нет доступных вложенных папок.</small>
              )}
            </div>
          )}
          <button
            className="primary"
            type="button"
            disabled={loading || disabled || !listing?.path}
            onClick={() => {
              if (!listing?.path) return
              choose(listing.path)
              show(false)
            }}
          >
            Выбрать эту папку
          </button>
          <small className="muted">
            Просмотр не создаёт и не изменяет папки; путь также можно ввести вручную.
          </small>
        </div>
      )}
    </div>
  )
}
