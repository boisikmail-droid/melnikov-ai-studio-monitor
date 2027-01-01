import type { State, Row, Task } from '../shared'
type Link = { task?: string; assignment?: string; skills?: string; status?: string; mode?: string }
export function attach(s: State): State {
  const links = new Map<string, Link>()
  const prompts = new Map<string, string>()
  for (const p of s.projects) {
    if (!p.docs.MONITOR) continue
    try {
      for (const [key, record] of Object.entries(JSON.parse(p.docs.MONITOR))) {
        if (!record || typeof record !== 'object') continue
        const link: Link = {}
        for (const k of ['task', 'assignment', 'skills', 'status', 'mode'] as const) {
          const v = (record as any)[k]
          if (typeof v === 'string' && v.trim()) link[k] = v
        }
        links.set(p.id + '/' + key, link)
        if ('prompts' in record && record.prompts && typeof record.prompts === 'object') {
          for (const [time, id] of Object.entries(record.prompts))
            if (typeof id === 'string' && id.trim()) prompts.set(p.id + '/' + key + '/' + time, id)
        }
      }
    } catch {}
  }
  const projects = s.projects.map((p) => ({
    ...p,
    tasks: p.tasks.map((t) => ({ ...t })),
  }))
  const byProject = new Map(projects.map((p) => [p.id, p]))
  for (const j of s.studio?.jobs || []) {
    const step = j.steps[j.index]
    byProject.get(j.project)?.tasks.push({
      id: j.id,
      title: j.title,
      project: j.project,
      status: j.status,
      owner:
        j.steps
          .filter((s) => s.status === 'В работе')
          .map((s) => s.name)
          .join(', ') || step.name,
      text: j.description,
      session: step.session,
    })
  }
  const cards = new Map<string, Task>()
  for (const p of projects) for (const task of p.tasks) cards.set(p.id + '/' + task.id, task)
  const created = new Map<Task, number>()
  const open = new Map<string, Task>()
  const last = new Map<string, number>()
  const events = s.events.map((e): Row => {
    const link = links.get(e.project + '/' + e.session)
    if (!link) return e
    const documented =
      e.type === 'assignment' && link.assignment && (!e.text || e.text === 'Текст зашифрован Codex')
    return {
      ...e,
      task: e.task || link.task,
      documented: link,
      ...(documented
        ? {
            text: link.assignment,
            title: 'Поручение · по документам',
            source: 'docs/MONITOR.json · описание руководителя',
          }
        : {}),
    }
  })
  // Rebuild from immutable history, oldest first. A stopped turn is not proof of acceptance.
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i],
      p = byProject.get(e.project)
    if (!p || !e.session) continue
    const key = p.id + '/' + e.session
    last.set(key, Date.parse(e.time))
    if (e.type === 'start' || e.type === 'prompt' || e.type === 'assignment') {
      const previous = open.get(key)
      if (previous?.automatic && previous.status === 'В работе') previous.status = 'Нет подтверждения'
      open.delete(key)
    }
    if (e.type === 'prompt' || e.type === 'assignment') {
      const explicit = prompts.get(key + '/' + e.time) || e.task || e.text?.match(/^\s*([A-Z]+-\d+)\b/)?.[1]
      const id = explicit || 'CX-' + e.id
      let task = cards.get(p.id + '/' + id)
      if (!task) {
        const body = e.text?.trim() || ''
        task = {
          id,
          project: p.id,
          automatic: true,
          status: 'В работе',
          session: e.session,
          owner: e.name || e.role || (e.parent ? 'Агент ' + e.session.slice(-6) : 'Руководитель'),
          title: body.replace(/\s+/g, ' ').slice(0, 115) || e.title,
          text: body || 'Текст поручения недоступен',
        }
        cards.set(p.id + '/' + id, task)
        created.set(task, i)
        p.tasks.push(task)
      }
      if (task.automatic) {
        task.status = 'В работе'
        task.session = e.session
        task.owner = e.name || e.role || task.owner
      }
      if (!task.owner && e.type === 'assignment') task.owner = e.name || e.role || ''
      open.set(key, task)
    }
    const task = open.get(key)
    if (!task) continue
    events[i] = { ...e, task: task.id }
    if (!['limits', 'usage'].includes(e.type)) task.activity = e.title + (e.file ? ' · ' + e.file : '')
    if (task.automatic && task.session === e.session) {
      if (e.type === 'stop') task.status = 'Прервано'
      if (e.type === 'finish') task.status = 'Ход завершён'
      if (e.type === 'decision') task.status = 'Ожидает решения'
      if (e.type === 'question') task.status = 'Ожидает ответа'
      if (e.type === 'reply') task.status = 'Ответ получен'
    }
    if (e.type === 'finish' || e.type === 'stop' || e.type === 'question') open.delete(key)
  }
  for (const [key, task] of open) {
    const p = byProject.get(task.project)!
    if (
      task.automatic &&
      task.status === 'В работе' &&
      (p.error || p.archived || p.paused || s.diagnostics.Codex)
    )
      task.status = 'Нет связи'
    if (task.automatic && task.status === 'В работе' && Date.now() - last.get(key)! > 900000)
      task.status = 'Нет подтверждения'
  }
  for (const task of cards.values()) if (!task.owner) task.owner = 'Руководитель (по умолчанию)'
  for (const p of projects)
    p.tasks.sort((a, b) => (created.get(a) ?? Infinity) - (created.get(b) ?? Infinity))
  return { ...s, projects, events }
}
