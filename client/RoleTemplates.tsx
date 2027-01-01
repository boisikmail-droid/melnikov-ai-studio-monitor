import { Plus, Save } from 'lucide-react'
import type { StudioRole, StudioSkillSummary } from '../shared'
import { SkillPicker } from './SkillsLibrary'
import { skillSelection } from './skillsUi'
import type { Submit } from './useJobDraft'

export function RoleTemplates({
  roles,
  skills,
  role,
  setRole,
  control,
  busy,
  submit,
  show,
}: {
  roles: StudioRole[]
  skills: StudioSkillSummary[]
  role?: StudioRole
  setRole: (role: StudioRole) => void
  control: boolean
  busy: boolean
  submit: Submit
  show: (message: string) => void
}) {
  return (
    <div className="studioLayout">
      <div className="stack jobList">
        {roles.map((r) => (
          <button key={r.id} className={r.id === role?.id ? 'selected' : ''} onClick={() => setRole(r)}>
            <strong>{r.name}</strong>
            <small>{r.write ? 'Изменение файлов' : 'Только чтение'}</small>
          </button>
        ))}
        <button onClick={() => setRole({ id: '', name: '', instruction: '', write: false })}>
          <Plus />
          Добавить роль
        </button>
      </div>
      {role ? (
        <section className="panel stack">
          <h2>{role.id ? 'Настроить роль' : 'Новая роль'}</h2>
          <label>
            Название роли
            <input
              value={role.name}
              maxLength={48}
              onChange={(e) => setRole({ ...role, name: e.target.value })}
            />
          </label>
          <label>
            Инструкции
            <textarea
              rows={8}
              value={role.instruction}
              maxLength={2400}
              onChange={(e) => setRole({ ...role, instruction: e.target.value })}
            />
          </label>
          <small className="muted">
            Модель выбирается в Конструкторе сотрудников. Роли не привязаны к поставщику.
          </small>
          <label className="row">
            <input
              type="checkbox"
              checked={role.write}
              onChange={(e) => setRole({ ...role, write: e.target.checked })}
            />
            Разрешить изменения в папке проекта
          </label>
          <SkillPicker
            catalog={skills}
            refs={role.skillRefs || []}
            change={(skillRefs) => setRole({ ...role, skillRefs })}
            disabled={busy || !control}
          />
          <small>
            Навыки шаблона — только исходный выбор для новых сотрудников. Можно изменить назначение в
            Конструкторе независимо от модели. Состав уже созданных задач зафиксирован.
          </small>
          <button
            className="primary"
            disabled={
              busy ||
              !control ||
              !role.name.trim() ||
              !role.instruction.trim() ||
              !!skillSelection(role.skillRefs || [], skills).error
            }
            onClick={() =>
              submit(
                {
                  action: 'role',
                  id: role.id,
                  name: role.name,
                  instruction: role.instruction,
                  write: role.write,
                  skillRefs: role.skillRefs || [],
                },
                (r: { id: string }) => {
                  setRole({ ...role, id: r.id })
                  show('Роль сохранена')
                },
              )
            }
          >
            <Save />
            Сохранить роль
          </button>
        </section>
      ) : (
        <div className="panel empty">Выберите роль для настройки или создайте новую.</div>
      )}
    </div>
  )
}
