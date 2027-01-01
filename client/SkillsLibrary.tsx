import { useRef, useState } from 'react'
import { BookOpen, Plus, Trash2 } from 'lucide-react'
import type { Job, SkillRef, StudioSkill, StudioSkillSummary, StudioRole } from '../shared'
import type { Props } from './contract'
import {
  sameSkill,
  selectSkill,
  skillCharLimit,
  skillKey,
  skillLimit,
  skillSelection,
  shortSkillHash,
} from './skillsUi'

const display = (s: StudioSkillSummary) => (s.id === 'ponytail' ? 'Ponytail' : s.name)
export function SkillInfo({ skill }: { skill: StudioSkillSummary }) {
  return (
    <div className="skillInfo stack">
      <strong>
        {display(skill)} · {skill.version}
      </strong>
      <small className="muted">
        {skill.id} · {skill.chars} симв. ·{' '}
        {skill.builtin ? 'Встроенный проверенный текст' : 'Локальный пользовательский текст'}
      </small>
      <small className="muted" title={skill.hash}>
        SHA-256 {shortSkillHash(skill)}
      </small>
      {skill.source && <small className="brief">Источник: {skill.source}</small>}
      {skill.license && <small>Лицензия: {skill.license}</small>}
      <div>{skill.description}</div>
      {skill.id === 'ponytail' && (
        <small>
          Компактный подход к работе: минимально достаточные изменения, без ненужной сложности и повторов. Не
          отменяет проверок, точных форматов и ограничений Studio. По умолчанию выключен.
        </small>
      )}
    </div>
  )
}
export function SkillSummary({ refs, catalog }: { refs?: SkillRef[]; catalog: StudioSkillSummary[] }) {
  if (!refs?.length) return <small className="muted">Навыки: нет</small>
  return (
    <span className="skillTags row wrap">
      {refs.map((r) => {
        const s = catalog.find((x) => sameSkill(x, r))
        return (
          <span key={skillKey(r)} className="badge" title={r.hash}>
            {s ? display(s) : r.id} · {r.version}
            {!s ? ' · версия недоступна' : ''}
          </span>
        )
      })}
    </span>
  )
}
export function SkillPicker({
  catalog,
  refs,
  change,
  disabled = false,
  roleDefaults,
}: {
  catalog: StudioSkillSummary[]
  refs: SkillRef[]
  change: (refs: SkillRef[]) => void
  disabled?: boolean
  roleDefaults?: SkillRef[]
}) {
  const { chars, error, selected } = skillSelection(refs, catalog)
  return (
    <section className="skillsPanel stack" aria-label="Навыки сотрудника">
      <div className="row spread wrap">
        <strong>
          Agent Skills · {refs.length} / {skillLimit}
        </strong>
        <small>
          {chars} / {skillCharLimit} симв.
        </small>
      </div>
      <small className="muted">
        Навык — проверенная текстовая процедура. Назначается независимо от роли и модели. При создании
        карточки версия фиксируется; следующие задачи используют выбранные версии. Не добавляет прав и не
        запускает скрипты.
      </small>
      {!!roleDefaults?.length && (
        <button
          type="button"
          disabled={disabled || !!skillSelection(roleDefaults, catalog).error}
          onClick={() => change(roleDefaults.map((r) => ({ ...r })))}
        >
          Взять навыки шаблона роли
        </button>
      )}
      {!catalog.length && <small>В каталоге пока нет доступных навыков.</small>}
      <div className="skillChoices">
        {catalog.map((s) => {
          const checked = refs.some((r) => sameSkill(r, s)),
            next = selectSkill(refs, s)
          const invalid = skillSelection(next, catalog).error
          return (
            <label className="skillChoice" key={skillKey(s)}>
              <input
                type="checkbox"
                checked={checked}
                disabled={disabled || (!checked && !!invalid)}
                onChange={() => change(next)}
                aria-label={(s.id === 'ponytail' ? 'Ponytail' : s.name) + ' · ' + s.version}
              />
              <span>
                <b>
                  {display(s)} · {s.version}
                </b>
                <small>{s.description}</small>
                <small>
                  {s.chars} симв. · {shortSkillHash(s)}
                  {s.id === 'ponytail' ? ' · выключен, пока не назначен' : ''}
                </small>
              </span>
            </label>
          )
        })}
        {selected
          .filter((s) => !s.item)
          .map(({ ref: r }) => (
            <div key={skillKey(r)} className="row wrap warning">
              <small>
                {r.id} · {r.version} не найден
              </small>
              <button
                type="button"
                disabled={disabled}
                onClick={() => change(refs.filter((x) => !sameSkill(x, r)))}
              >
                Убрать недоступный навык
              </button>
            </div>
          ))}
      </div>
      {!refs.length && <small>Без дополнительных навыков (обычная работа).</small>}
      {error && (
        <small role="alert" className="danger">
          {error}
        </small>
      )}
    </section>
  )
}
export function SkillsLibrary({
  catalog,
  roles,
  agents,
  control,
  post,
}: {
  catalog: StudioSkillSummary[]
  roles: StudioRole[]
  agents: StudioRole[]
  control: boolean
  post: Props['post']
}) {
  const [detail, setDetail] = useState<StudioSkill>()
  const [markdown, setMarkdown] = useState('')
  const [importing, setImporting] = useState(false)
  const [busy, wait] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const lock = useRef(false)
  async function perform(data: unknown, after: (result: any) => void) {
    if (!control || lock.current || busy) return
    lock.current = true
    wait(true)
    setError('')
    setNotice('')
    try {
      const result = await post('/api/skills', data)
      after(result)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Действие не подтверждено.')
    } finally {
      lock.current = false
      wait(false)
    }
  }
  const used = (s: SkillRef) => [...roles, ...agents].some((r) => r.skillRefs?.some((x) => sameSkill(s, x)))
  const show = (s: StudioSkillSummary) =>
    void perform({ action: 'get', id: s.id, version: s.version, hash: s.hash }, (r) => {
      if (!r?.skill || !sameSkill(r.skill, s)) throw Error('Сервер не подтвердил точную версию навыка.')
      setDetail(r.skill)
    })
  return (
    <section className="panel stack skillsLibrary">
      <div className="row spread wrap">
        <h2>
          <BookOpen size={18} /> Библиотека Agent Skills
        </h2>
        <small>{catalog.length} версий</small>
      </div>
      <small>
        Локальные текстовые инструкции в формате SKILL.md, без установки сторонних плагинов, MCP, скриптов или
        удалённых каталогов. Назначайте только проверенные навыки. Если исполнитель облачный, выбранный текст
        добавляется в его контекст при запуске задачи.
      </small>
      <small className="warning">
        Не сохраняйте пароли, ключи, токены или персональные данные. Навыки сами по себе не дают
        дополнительных прав и не гарантируют экономию токенов.
      </small>
      {!control && (
        <small className="muted">
          Содержимое навыков и управление доступны только в авторизованной вкладке Studio через start.bat.
        </small>
      )}
      {!catalog.length && <small>Каталог пуст.</small>}
      <div className="skillCards">
        {catalog.map((s) => (
          <article key={skillKey(s)} className="stage stack">
            <SkillInfo skill={s} />
            <div className="row wrap">
              <button type="button" disabled={!control || busy} onClick={() => show(s)}>
                Показать SKILL.md
              </button>
              {!s.builtin && (
                <button
                  type="button"
                  className="danger"
                  disabled={!control || busy || used(s)}
                  onClick={() => {
                    if (
                      !confirm(
                        'Удалить версию локального навыка ' +
                          s.id +
                          ' · ' +
                          s.version +
                          '? Снимки прежних задач сохранятся.',
                      )
                    )
                      return
                    void perform(
                      { action: 'delete', id: s.id, version: s.version, hash: s.hash, confirm: true },
                      () => {
                        if (detail && sameSkill(detail, s)) setDetail(undefined)
                        setNotice('Версия удалена из каталога.')
                      },
                    )
                  }}
                >
                  <Trash2 size={14} />
                  Удалить версию
                </button>
              )}
            </div>
            {s.builtin ? (
              <small>Встроенный навык не удаляется.</small>
            ) : used(s) ? (
              <small>Назначен сотруднику или роли; сначала снимите назначение.</small>
            ) : null}
            {control && detail && sameSkill(detail, s) && (
              <div className="stack">
                <strong>Точная версия · {detail.version}</strong>
                <pre className="skillText">{detail.markdown}</pre>
                <button type="button" onClick={() => setDetail(undefined)}>
                  Скрыть текст
                </button>
              </div>
            )}
          </article>
        ))}
      </div>
      {control &&
        (!importing ? (
          <button
            type="button"
            onClick={() => {
              setImporting(true)
              setNotice('')
            }}
            disabled={busy}
          >
            <Plus size={16} />
            Добавить локальный SKILL.md
          </button>
        ) : (
          <div className="stage stack skillImport">
            <h3>Импорт текстового навыка</h3>
            <small>
              Вставьте содержимое SKILL.md. Обязательные поля: name (уникальный id), description; версия —
              metadata.version, если указана. Только Markdown и безопасные метаданные. Импорт ничего
              автоматически не назначает.
            </small>
            <label>
              Текст SKILL.md
              <textarea
                rows={8}
                maxLength={5000}
                value={markdown}
                disabled={busy}
                onChange={(e) => setMarkdown(e.target.value)}
                placeholder={
                  '---\nname: my-workflow\ndescription: When to use this skill\nmetadata:\n  version: "1"\n---\nSteps…'
                }
              />
            </label>
            <small>{markdown.length} символов; тело навыка до 1800.</small>
            <div className="row wrap">
              <button
                type="button"
                className="primary"
                disabled={busy || !markdown.trim()}
                onClick={() => {
                  if (
                    !confirm(
                      'Добавить этот текстовый навык в локальную библиотеку Studio? Никакие файлы или команды выполнены не будут.',
                    )
                  )
                    return
                  void perform({ action: 'import', markdown, confirm: true }, (r) => {
                    if (!r?.skill) throw Error('Импорт не подтверждён сервером.')
                    setDetail(r.skill)
                    setMarkdown('')
                    setImporting(false)
                    setNotice('Навык сохранён; его ещё нужно назначить сотруднику.')
                  })
                }}
              >
                Импортировать навык
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!markdown.trim() || confirm('Закрыть форму импорта без сохранения?')) {
                    setImporting(false)
                    setMarkdown('')
                  }
                }}
              >
                Отмена
              </button>
            </div>
          </div>
        ))}
      {notice && (
        <small role="status" className="ok">
          {notice}
        </small>
      )}
      {error && (
        <small role="alert" className="danger">
          {error} Черновик импорта не сброшен.
        </small>
      )}
    </section>
  )
}
export function TaskSkills({ job, control, post }: { job: Job; control: boolean; post: Props['post'] }) {
  const [detail, setDetail] = useState<{ worker: string; skill: StudioSkill }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const tasks = Object.entries(job.skillSnapshots || {}).filter(([, list]) => list.length)
  if (!tasks.length) return null
  return (
    <section className="panel stack taskSkills">
      <h3>
        <BookOpen size={16} /> Навыки, зафиксированные в карточке
      </h3>
      <small>
        Точная версия для каждого сотрудника на момент создания, в том числе для планирования и повторных
        попыток. Новое назначение или версия не меняет эту задачу. Это инструкции, а не новые права и не
        измеренная экономия.
      </small>
      {tasks.map(([worker, skills]) => {
        const step = job.steps.find((s) => s.id === worker) || job.plan?.pool.find((s) => s.id === worker)
        return (
          <div key={worker} className="stage stack">
            <strong>{step?.person || step?.name || worker}</strong>
            {skills.map((s) => (
              <div className="stack" key={skillKey(s)}>
                <SkillInfo skill={s} />
                {control && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true)
                      setError('')
                      try {
                        const r = await post('/api/skills', {
                          action: 'snapshot',
                          project: job.project,
                          job: job.id,
                          workerId: worker,
                          id: s.id,
                          version: s.version,
                          hash: s.hash,
                        })
                        if (!r?.skill || !sameSkill(r.skill, s))
                          throw Error('Не удалось подтвердить снимок навыка.')
                        setDetail({ worker, skill: r.skill })
                      } catch (e) {
                        setError(e instanceof Error ? e.message : 'Снимок недоступен.')
                      } finally {
                        setBusy(false)
                      }
                    }}
                  >
                    Показать снимок SKILL.md
                  </button>
                )}
                {control && detail?.worker === worker && sameSkill(detail.skill, s) && (
                  <>
                    <pre className="skillText">{detail.skill.markdown}</pre>
                    <button type="button" onClick={() => setDetail(undefined)}>
                      Скрыть снимок
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        )
      })}
      {error && (
        <small role="alert" className="danger">
          {error}
        </small>
      )}
    </section>
  )
}
