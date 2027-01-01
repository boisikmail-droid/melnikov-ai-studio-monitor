import type { Props } from './contract'
import type { JobDraft, Submit } from './useJobDraft'
import { modelAuth } from './executionModels'

export function ProviderChecks({
  draft,
  control,
  busy,
  submit,
}: {
  draft: JobDraft
  post: Props['post']
  control: boolean
  busy: boolean
  wait: (value: boolean) => void
  submit: Submit
}) {
  const { chosenWorkers, ids, localName, setLocalName } = draft
  return (
    <div className="stage stack">
      <h3>Исполнители · {ids.length}</h3>
      {chosenWorkers.length ? (
        chosenWorkers.map((r) => (
          <div key={r.id}>
            <strong>{r.person}</strong> · {r.preferredModel}
            <small className="muted">{modelAuth(r.preferredModel)}</small>
          </div>
        ))
      ) : (
        <small>Выберите сотрудников OpenCode из команды проекта.</small>
      )}
      <button
        type="button"
        disabled={!control || busy}
        onClick={() => {
          setLocalName('')
          void submit({ action: 'checkOpenCode' }, (r: { name: string }) => setLocalName(r.name))
        }}
      >
        Проверить OpenCode (без генерации)
      </button>
      {localName && (
        <small role="status" className="muted">
          {localName}
        </small>
      )}
      <small className="muted">
        Используется выбранная модель, без автоматической замены поставщика. Карточка и отчёты сохраняются
        локально. Не вводите секреты.
      </small>
    </div>
  )
}
