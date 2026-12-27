import React, { useEffect, useMemo, useState } from 'react'
import { Bot, Copy, Pencil, Plus, Trash2 } from 'lucide-react'
import type { Props } from './contract'
import type { StudioAgent } from '../shared'
import { sourceName, providers } from '../workers'

export default function AgentBuilder({ state, post }: Props) {
  const studio = state.studio
  const [selected, setSelected] = useState<StudioAgent>()
  const [models, setModels] = useState<Record<string, string[]>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [form, setForm] = useState({
    person: '',
    roleId: 'dev',
    provider: 'qwen',
    model: '',
    instruction: '',
  })
  const roles = studio?.roles || []
  const role = roles.find((item) => item.id === form.roleId)
  useEffect(() => {
    let active = true
    fetch('/api/models', { headers: { 'X-Monitor': '1' } })
      .then((response) => response.json())
      .then((data) => active && setModels(data))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])
  const modelOptions = useMemo(() => models[form.provider] || [], [models, form.provider])
  const providerHelp =
    form.provider === 'kimi'
      ? 'Kimi · API — запросы к Moonshot Coding API.'
      : form.provider === 'kimi-code'
        ? 'Kimi Code · CLI — локальный Kimi Code через подписку CLI.'
        : form.provider === 'qwen'
          ? 'Qwen — локальная модель Ollama.'
          : 'GPT — локальный Codex App Server.'
  if (!studio) return null
  const reset = () => {
    setSelected(undefined)
    setForm({ person: '', roleId: roles[0]?.id || 'dev', provider: 'qwen', model: '', instruction: '' })
    setMessage('')
  }
  const edit = (agent: StudioAgent) => {
    setSelected(agent)
    setForm({
      person: agent.person,
      roleId: agent.roleId || 'dev',
      provider: agent.provider,
      model: agent.preferredModel || '',
      instruction: agent.instruction,
    })
    setMessage('')
  }
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      await post('/api/studio', {
        action: 'agent',
        ...(selected ? { id: selected.id } : {}),
        ...form,
      })
      reset()
    } catch {
      setMessage('Не удалось сохранить агента')
    } finally {
      setBusy(false)
    }
  }
  const remove = async (agent: StudioAgent) => {
    if (!confirm(`Удалить агента «${agent.person}»?`)) return
    try {
      await post('/api/studio', { action: 'deleteAgent', id: agent.id })
      if (selected?.id === agent.id) reset()
    } catch {}
  }
  return (
    <div className="agentBuilder">
      <section className="panel stack">
        <div className="row spread">
          <div>
            <h2>Конструктор агентов</h2>
            <p className="muted">Создайте собственный профиль из готовой роли и доступного движка.</p>
          </div>
          {!selected && <Bot />}
        </div>
        {!studio.control && (
          <p className="warning">
            Для создания и редактирования агентов откройте приложение через start.bat.
          </p>
        )}
        {studio.control && (
          <form className="stack" onSubmit={save}>
            <div className="formGrid">
              <label>
                Имя агента
                <input
                  required
                  maxLength={64}
                  value={form.person}
                  onChange={(e) => setForm({ ...form, person: e.target.value })}
                  placeholder="Например, Олег"
                />
              </label>
              <label>
                Роль
                <select
                  value={form.roleId}
                  onChange={(e) => {
                    const next = roles.find((item) => item.id === e.target.value)
                    setForm({
                      ...form,
                      roleId: e.target.value,
                      instruction: selected ? form.instruction : next?.instruction || '',
                    })
                  }}
                >
                  {roles.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Движок
                <select
                  value={form.provider}
                  onChange={(e) => setForm({ ...form, provider: e.target.value, model: '' })}
                >
                  {providers.map((item) => (
                    <option key={item} value={item}>
                      {sourceName[item]}
                    </option>
                  ))}
                </select>
                <small className="muted">{providerHelp}</small>
              </label>
              <label>
                Модель
                <select
                  value={modelOptions.includes(form.model) ? form.model : ''}
                  disabled={!modelOptions.length}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                >
                  <option value="">
                    {modelOptions.length ? 'Выберите доступную модель' : 'Нет автоматического списка'}
                  </option>
                  {modelOptions.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
                <input
                  value={modelOptions.includes(form.model) ? '' : form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  placeholder={modelOptions.length ? 'Или укажите модель вручную' : 'Укажите модель вручную'}
                />
                <small className="muted">
                  {modelOptions.length
                    ? 'Список получен из текущей конфигурации.'
                    : 'Автоматический список для этого движка недоступен.'}
                </small>
              </label>
            </div>
            <label>
              Инструкции агента
              <textarea
                required
                value={form.instruction || role?.instruction || ''}
                onChange={(e) => setForm({ ...form, instruction: e.target.value })}
                rows={6}
              />
            </label>
            <div className="row wrap">
              <button className="primary" disabled={busy}>
                <Plus />
                {selected ? 'Сохранить агента' : 'Создать агента'}
              </button>
              {selected && (
                <button type="button" onClick={reset}>
                  Отмена
                </button>
              )}
              {message && <span className="danger">{message}</span>}
            </div>
          </form>
        )}
      </section>
      <section className="agentCards">
        {(studio.agents || []).map((agent) => (
          <article className="panel stack" key={agent.id}>
            <div className="row spread">
              <div>
                <h2>{agent.person}</h2>
                <p className="muted">
                  {agent.name} · {sourceName[agent.provider]}
                  {agent.preferredModel ? ` · ${agent.preferredModel}` : ''}
                </p>
              </div>
              <Bot />
            </div>
            <pre className="agentInstruction">{agent.instruction}</pre>
            <div className="row wrap">
              <button onClick={() => edit(agent)}>
                <Pencil />
                Изменить
              </button>
              <button onClick={() => navigator.clipboard.writeText(agent.instruction)}>
                <Copy />
                Копировать инструкции
              </button>
              <button className="danger" onClick={() => void remove(agent)}>
                <Trash2 />
                Удалить
              </button>
            </div>
          </article>
        ))}
        {!studio.agents?.length && (
          <div className="panel muted">Пока нет собственных агентов. Создайте первого выше.</div>
        )}
      </section>
    </div>
  )
}
