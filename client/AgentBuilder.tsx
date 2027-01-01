import React, { useEffect, useState } from 'react'
import { Bot, Copy, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { Props } from './contract'
import { type SkillRef, type StudioAgent } from '../shared'
import { SkillPicker, SkillSummary, SkillsLibrary } from './SkillsLibrary'
import { skillSelection } from './skillsUi'
import { sourceName } from '../workers'
import { executable, modelAuth } from './executionModels'

export default function AgentBuilder({ state, post, go }: Props) {
  const studio = state.studio
  const roles = studio?.roles || []
  const skills = studio?.skills || []
  const [selected, setSelected] = useState<StudioAgent>()
  const [models, setModels] = useState<string[]>([])
  const [unavailable, setUnavailable] = useState<string[]>([])
  const [catalog, setCatalog] = useState<'loading' | 'ready' | 'error'>('loading')
  const [revision, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const blank = () => ({
    person: '',
    roleId: roles.find((r) => r.id === 'dev')?.id || roles[0]?.id || '',
    model: '',
    instruction: '',
    skillRefs: [...((roles.find((r) => r.id === 'dev') || roles[0])?.skillRefs || [])] as SkillRef[],
  })
  const [form, setForm] = useState(blank)
  const [skillOverride, setSkillOverride] = useState(false)
  const [filter, setFilter] = useState('')
  const role = roles.find((item) => item.id === form.roleId)
  useEffect(() => {
    const c = new AbortController()
    setCatalog('loading')
    fetch('/api/models', { headers: { 'X-Monitor': '1' }, signal: c.signal })
      .then(async (response) => {
        if (!response.ok) throw Error()
        const data = await response.json()
        if (!Array.isArray(data.opencode)) throw Error()
        if (!c.signal.aborted) {
          setModels([...new Set<string>(data.opencode.filter((m: unknown) => typeof m === 'string'))].sort())
          setUnavailable(
            Array.isArray(data.opencodeUnavailable)
              ? data.opencodeUnavailable.filter((m: unknown) => typeof m === 'string')
              : [],
          )
          setCatalog('ready')
        }
      })
      .catch(() => {
        if (!c.signal.aborted) {
          setModels([])
          setUnavailable([])
          setCatalog('error')
        }
      })
    return () => c.abort()
  }, [revision])
  if (!studio) return null
  const reset = () => {
    setSelected(undefined)
    setForm(blank())
    setSkillOverride(false)
    setFilter('')
    setMessage('')
  }
  const edit = (agent: StudioAgent) => {
    setSelected(agent)
    setSkillOverride(true)
    setFilter('')
    setForm({
      person: agent.person,
      roleId: agent.roleId || 'dev',
      model: executable(agent) ? agent.preferredModel || '' : '',
      instruction: agent.instruction,
      skillRefs: [...(agent.skillRefs || [])],
    })
    setMessage('')
  }
  const available = catalog === 'ready' && models.includes(form.model)
  const skillError = skillSelection(form.skillRefs, skills).error
  const canSave =
    studio.control &&
    !busy &&
    !!form.person.trim() &&
    !!role &&
    !!(form.instruction.trim() || role.instruction.trim()) &&
    available &&
    !skillError
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!canSave) return
    setBusy(true)
    setMessage('')
    try {
      await post('/api/studio', {
        action: 'agent',
        ...(selected ? { id: selected.id } : {}),
        ...form,
        provider: 'opencode',
        instruction: form.instruction || role?.instruction || '',
      })
      reset()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Не удалось сохранить сотрудника')
    } finally {
      setBusy(false)
    }
  }
  const remove = async (agent: StudioAgent) => {
    if (!studio.control || busy || !confirm(`Удалить профиль «${agent.person}»? История задач останется.`))
      return
    setBusy(true)
    try {
      await post('/api/studio', { action: 'deleteAgent', id: agent.id })
      if (selected?.id === agent.id) reset()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Не удалось удалить сотрудника')
    } finally {
      setBusy(false)
    }
  }
  const visible = models.filter(
    (m) => !filter.trim() || m.toLowerCase().includes(filter.trim().toLowerCase()) || m === form.model,
  )
  return (
    <div className="agentBuilder">
      <section className="panel stack">
        <div className="row spread">
          <div>
            <h2>Сотрудники OpenCode</h2>
            <p className="muted">
              Роль определяет обязанности и права, модель — кто выполняет работу. Любая доступная модель
              подходит для любой роли.
            </p>
          </div>
          <Bot />
        </div>
        <div className="stage stack">
          <div className="row spread wrap">
            <strong>Каталог моделей</strong>
            <button type="button" disabled={catalog === 'loading'} onClick={() => refresh((v) => v + 1)}>
              <RefreshCw /> Обновить список
            </button>
          </div>
          <small role="status" className={catalog === 'error' ? 'danger' : 'muted'}>
            {catalog === 'loading'
              ? 'Проверяем подключения без генерации…'
              : catalog === 'error'
                ? 'Не удалось получить каталог. Повторите проверку.'
                : models.length
                  ? `Моделей в каталоге: ${models.length}, недоступно сейчас: ${unavailable.length}. Генерация здесь не запускается.`
                  : 'Нет доступных моделей. Проверьте подключения в OpenCode и обновите список.'}
          </small>
          <button type="button" onClick={() => go('Настройки')}>
            Подключения ChatGPT и Kimi
          </button>
          <small className="muted">
            Оплачиваемые API и новые подключения не включаются автоматически. Доступность каталога не означает
            наличие оставшейся квоты.
          </small>
        </div>
        <section
          className={'stage stack constructorAccess ' + (!studio.control ? 'warning' : '')}
          aria-label="Доступ к конструктору"
        >
          <strong className={studio.control ? 'ok' : 'warning'}>
            {studio.control
              ? 'Режим управления активен'
              : 'Режим просмотра · создание и редактирование заблокированы'}
          </strong>
          {!studio.control && (
            <>
              <small>
                В этой вкладке нет действующего разрешения на управление Studio. Так бывает после перезапуска
                сервера или открытия обычной ссылки. Сотрудники не удалены: форма ниже показана в режиме
                просмотра.
              </small>
              <small>
                <b>Как восстановить управление:</b> запустите <code>start.bat</code> из папки Studio и
                перейдите в «Конструктор» в открывшейся вкладке. Обычное обновление страницы само по себе не
                восстанавливает разрешение.
              </small>
            </>
          )}
        </section>
        <form
          className="stack"
          onSubmit={save}
          aria-label={selected ? 'Редактирование сотрудника' : 'Создание сотрудника'}
        >
          <fieldset className="stack agentFields" disabled={!studio.control || busy}>
            <legend>{selected ? 'Редактирование сотрудника' : 'Создание сотрудника'}</legend>
            {selected && !executable(selected) && (
              <p className="warning">
                Старый профиль доступен для истории. Сохранение переведёт его на выбранную модель OpenCode;
                ранее созданные задачи не изменятся.
              </p>
            )}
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
                      skillRefs: selected || skillOverride ? form.skillRefs : [...(next?.skillRefs || [])],
                    })
                  }}
                >
                  {roles.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <small className="muted">{role?.write ? 'Изменение файлов' : 'Только чтение'}</small>
              </label>
              <label>
                Поиск модели
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Название или поставщик"
                />
              </label>
              <label>
                Модель
                <select
                  required
                  value={form.model}
                  disabled={catalog !== 'ready' || !models.length}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                >
                  <option value="">Выберите доступную модель</option>
                  {!!form.model && !models.includes(form.model) && (
                    <option value={form.model} disabled>
                      {form.model} · недоступна
                    </option>
                  )}
                  {visible.map((item) => (
                    <option key={item} value={item}>
                      {item}
                      {unavailable.includes(item) ? ' · сейчас недоступна' : ''}
                    </option>
                  ))}
                </select>
                <small className={form.model && !available ? 'danger' : 'muted'}>
                  {modelAuth(form.model)}
                  {form.model
                    ? available
                      ? unavailable.includes(form.model)
                        ? ' · сейчас недоступна; проверка перед запуском'
                        : ' · доступна в каталоге'
                      : ' · доступ не подтверждён'
                    : ''}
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
            <SkillPicker
              catalog={skills}
              refs={form.skillRefs}
              change={(skillRefs) => {
                setSkillOverride(true)
                setForm({ ...form, skillRefs })
              }}
              disabled={!studio.control || busy}
              roleDefaults={role?.skillRefs}
            />
            <div className="row wrap">
              <button className="primary" disabled={!canSave}>
                <Plus />
                {selected ? 'Сохранить агента' : 'Создать агента'}
              </button>
              {selected && (
                <button type="button" onClick={reset}>
                  Отмена
                </button>
              )}
            </div>
            {!canSave && !busy && studio.control && (
              <small className="muted">
                {!form.person.trim()
                  ? 'Укажите имя.'
                  : !role
                    ? 'Выберите роль.'
                    : !available
                      ? 'Выберите доступную модель из каталога.'
                      : skillError || 'Укажите инструкции.'}
              </small>
            )}
          </fieldset>
        </form>
        {message && (
          <small role="alert" className="danger">
            {message}
          </small>
        )}
      </section>
      <SkillsLibrary
        catalog={skills}
        roles={roles}
        agents={studio.agents || []}
        control={studio.control}
        post={post}
      />
      <section className="agentCards">
        {(studio.agents || []).map((agent) => (
          <article className="panel stack" key={agent.id}>
            <div className="row spread">
              <div>
                <h2>{agent.person}</h2>
                <p className="muted">
                  {agent.name} ·{' '}
                  {executable(agent) ? modelAuth(agent.preferredModel) : sourceName[agent.provider]}
                </p>
                {agent.preferredModel && <small className="brief">{agent.preferredModel}</small>}
                <small
                  className={
                    executable(agent) &&
                    catalog === 'ready' &&
                    models.includes(agent.preferredModel || '') &&
                    !unavailable.includes(agent.preferredModel || '')
                      ? 'ok'
                      : 'muted'
                  }
                >
                  {!executable(agent)
                    ? 'Исторический профиль · только история'
                    : catalog !== 'ready'
                      ? 'Доступ не проверен'
                      : models.includes(agent.preferredModel || '')
                        ? unavailable.includes(agent.preferredModel || '')
                          ? 'Сейчас недоступна · проверка перед запуском'
                          : 'Доступна в каталоге'
                        : 'Модель недоступна'}
                </small>
              </div>
              <Bot />
            </div>
            {agent.prompt && (
              <div className="stage stack currentRolePrompt">
                <small>
                  <b>Текущий профиль</b> · {agent.prompt.roleName} · версия {agent.prompt.version}
                </small>
                <small>{agent.prompt.brief}</small>
                <small className="muted">
                  Изменения действуют на новые карточки; прежние снимки инструкций не заменяются.
                </small>
              </div>
            )}
            <SkillSummary refs={agent.skillRefs} catalog={skills} />
            <pre className="agentInstruction">{agent.instruction}</pre>
            <div className="row wrap">
              <button
                disabled={!studio.control || busy}
                title={!studio.control ? 'Для изменения запустите start.bat' : undefined}
                onClick={() => edit(agent)}
              >
                <Pencil />
                {executable(agent) ? 'Изменить' : 'Перевести на OpenCode'}
              </button>
              <button onClick={() => navigator.clipboard.writeText(agent.instruction)}>
                <Copy />
                Копировать инструкции
              </button>
              <button
                disabled={!studio.control || busy}
                className="danger"
                onClick={() => void remove(agent)}
              >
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
