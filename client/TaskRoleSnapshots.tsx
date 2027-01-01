import type { Job, Stage, StudioRole } from '../shared'
import { TaskDisclosure } from './TaskDisclosure'
import { SkillSummary } from './SkillsLibrary'
const sourceLabel = {
  builtin: 'Базовая роль Studio',
  custom: 'Пользовательская роль',
  personal: 'Персональные инструкции сотрудника',
}
export function TaskRoleSnapshots({ job }: { job: Job }) {
  const entries: {
    key: string
    role: StudioRole
    stages: string[]
    model?: string
    planned: boolean
    acceptanceRole?: Stage['acceptanceRole']
  }[] = []
  const add = (
    role: StudioRole,
    stage: string,
    model: string | undefined,
    planned: boolean,
    acceptanceRole?: Stage['acceptanceRole'],
  ) => {
    const effective = role.instruction || ''
    const key = [
      role.id,
      role.person,
      role.prompt?.hash || effective,
      role.write,
      role.preferredModel,
      model,
      JSON.stringify(role.skillRefs || []),
      planned,
      acceptanceRole,
    ].join('|')
    const found = entries.find((x) => x.key === key)
    if (found) found.stages.push(stage)
    else entries.push({ key, role, model, stages: [stage], planned, acceptanceRole })
  }
  job.steps.forEach((s, i) =>
    add(
      s,
      job.plan && i === 0 ? 'Планирование' : 'Этап ' + (job.plan ? i : i + 1),
      s.model,
      false,
      s.acceptanceRole,
    ),
  )
  for (const r of job.plan?.pool || [])
    if (!job.steps.some((s) => s.id === r.id))
      add(r, 'Кандидат в команду (этап ещё не назначен)', undefined, true)
  return (
    <TaskDisclosure title={'Сотрудники и инструкции · ' + entries.length} className="taskRoleSnapshots">
      <small className="muted">
        Это снимок этой карточки и её этапов, а не текущие настройки Конструктора. Роль, права, модель, текст
        инструкций и выбранные навыки новых карточек могут отличаться.
      </small>
      {!entries.length && <small>Нет сохранённых исполнителей.</small>}
      {entries.map(({ key, role: r, model, stages, planned, acceptanceRole }) => {
        const p = r.prompt
        const roleName = p?.roleName || r.name
        const brief =
          p?.brief || r.instruction?.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Инструкция не сохранена'
        return (
          <article className="roleSnapshotEntry stack" key={key}>
            <div className="row spread wrap">
              <b>{r.person || r.name}</b>
              <span className="badge muted">{p ? sourceLabel[p.source] : 'Исторический снимок'}</span>
            </div>
            <small>
              <b>Роль:</b> {roleName} ·{' '}
              {acceptanceRole === 'tester'
                ? 'Подготовка только защищённого JSON тестов'
                : r.write
                  ? 'Можно изменять файлы'
                  : 'Только чтение'}
            </small>
            <small>
              <b>{model ? 'Модель по журналу:' : 'Назначенная модель:'}</b>{' '}
              {model || r.preferredModel || 'Не сохранена'}
              {model && r.preferredModel && model !== r.preferredModel
                ? ' · назначалась ' + r.preferredModel
                : ''}
            </small>
            <small className="muted">
              {stages.join(' · ')}
              {planned ? ' · ещё не исполнялась' : ''}
            </small>
            <p className="roleBrief">{brief}</p>
            {p ? (
              <small className="muted" title={p.hash}>
                Версия инструкции {p.version} · снимок {p.hash.slice(0, 12)}
              </small>
            ) : (
              <small className="muted">Историческая инструкция: версия роли не зафиксирована.</small>
            )}
            {!!r.skillRefs?.length ? (
              <SkillSummary refs={r.skillRefs} catalog={job.skillSnapshots?.[r.id] || []} />
            ) : (
              <small className="muted">Навыки в снимке: не указаны</small>
            )}
            {!!r.instruction && (
              <details className="roleFullInstruction">
                <summary>Полная зафиксированная инструкция</summary>
                <pre>{r.instruction}</pre>
              </details>
            )}
          </article>
        )
      })}
    </TaskDisclosure>
  )
}
