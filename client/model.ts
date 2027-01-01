import type { State, Row } from '../shared'
export function agents(events: Row[], state?: State) {
  const groups = new Map<string, Row[]>()
  for (const e of events)
    if (e.session) {
      const key = e.project + '/' + e.session
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(e)
    }
  return Array.from(groups, ([, events]) => {
    const id = events[0].session
    const e = events[0],
      last = events.find((e) =>
        ['start', 'finish', 'stop', 'blocked', 'decision', 'question', 'questionCancelled'].includes(e.type),
      )
    const p = state?.projects.find((p) => p.id === e.project)
    const job = state?.studio?.jobs.find((j) => j.id === e.task && j.project === e.project)
    const pending =
      job?.status === 'Ожидает ответа' && job.question && job.steps[job.question.stepIndex]?.session === id
    const status =
      last?.type === 'question'
        ? pending
          ? 'Требуется решение пользователя'
          : 'Обращение завершено'
        : last?.type === 'questionCancelled'
          ? 'Остановлен'
          : pending
            ? 'Требуется решение пользователя'
            : last?.type === 'blocked'
              ? 'Заблокировано'
              : last?.type === 'finish'
                ? 'Завершил работу'
                : last?.type === 'stop'
                  ? 'Остановлен'
                  : last?.type === 'decision'
                    ? 'Требуется решение пользователя'
                    : !last ||
                        state?.diagnostics.Codex ||
                        p?.paused ||
                        p?.archived ||
                        p?.error ||
                        Date.now() - Date.parse(e.time) > 900000
                      ? 'Состояние неизвестно'
                      : 'Работает'
    return {
      id,
      events,
      project: e.project,
      parent: e.parent || '',
      name: e.name || e.role || 'Руководитель',
      role: e.role || 'Руководитель',
      status,
    }
  })
}
export const kinds: Record<string, string> = {
  done: 'Задача завершена',
  complete: 'Проект завершён',
  error: 'Ошибка',
  decision: 'Нужно решение',
  question: 'Ожидает ответа',
  blocked: 'Задача заблокирована',
  budget: 'Бюджет',
  anomaly: 'Аномалия',
  limit: 'Лимит',
  lost: 'Потеря источника',
  rework: 'Доработка',
}
export function alerts(s: State) {
  const rows = s.events.filter((e) => Object.hasOwn(kinds, e.type))
  const now = new Date(),
    date = now.toLocaleDateString('ru')
  const today = s.events.filter(
    (e) => e.usage?.total != null && Date.parse(e.time) >= new Date().setHours(0, 0, 0, 0),
  )
  const add = (type: string, project: string, title: string, key: string, e?: Row) =>
    rows.push({
      key: type + project + key,
      id: -rows.length - 1,
      project,
      type,
      title,
      time: e?.time || now.toISOString(),
      session: e?.session || '',
      source: 'Монитор · расчёт',
    })
  for (const p of [...s.projects, { id: '', budget: s.settings.budget }]) {
    if (!p.budget) continue
    const list = today.filter((e) => !p.id || p.id === e.project)
    const total = list.reduce((n, e) => n + e.usage!.total!, 0)
    const level = Math.max(...s.settings.thresholds.filter((l) => total * 100 >= l * p.budget))
    if (level > 0)
      add(
        'budget',
        p.id,
        'Достигнуто ' +
          level +
          '% суточного бюджета · ' +
          total.toLocaleString('ru') +
          ' из ' +
          p.budget.toLocaleString('ru'),
        date + level,
        list[0],
      )
  }
  for (const p of s.projects) {
    if (p.error && !rows.some((e) => e.type === 'lost' && e.project === p.id))
      add('lost', p.id, p.error, 'path')
    for (const t of p.tasks)
      if (
        t.status === 'Заблокировано' &&
        !rows.some((e) => e.project === p.id && e.task === t.id && e.type === 'blocked')
      )
        add('blocked', p.id, t.id + ' · ' + t.title, t.id)
  }
  if (s.settings.codex && s.diagnostics.Codex && !s.diagnostics.Codex.includes('Проверка'))
    add('lost', '', s.diagnostics.Codex, 'codex')
  const l = s.events.find((e) => e.limits)
  for (const k of ['primary', 'secondary']) {
    const v = l?.limits[k]
    if (v?.used_percent >= 90 && (!v.resets_at || v.resets_at * 1000 > Date.now()))
      add(
        'limit',
        '',
        'Лимит ' + v.window_minutes + ' мин · использовано ' + v.used_percent + '%',
        k + v.resets_at,
        l,
      )
  }
  const recent = today.filter((e) => Date.now() - Date.parse(e.time) < 600000)
  const n = recent.reduce((a, e) => a + e.usage!.total!, 0)
  const prev = today
    .filter((e) => Date.now() - Date.parse(e.time) >= 600000 && Date.now() - Date.parse(e.time) < 1200000)
    .reduce((a, e) => a + e.usage!.total!, 0)
  if (prev && n > prev * 3)
    add(
      'anomaly',
      '',
      'Гипотеза · за 10 минут расход вырос более чем втрое (' + prev + ' → ' + n + ')',
      String(Math.floor(Date.now() / 600000)),
      recent[0],
    )
  return rows
    .filter(
      (e) =>
        !s.settings.muted.includes(e.type) &&
        !s.projects.find((p) => p.id === e.project)?.muted.includes(e.type),
    )
    .sort((a, b) => b.time.localeCompare(a.time))
}
