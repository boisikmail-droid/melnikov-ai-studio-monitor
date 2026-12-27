import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Job, Stage, StudioRole, Project, Event } from '../shared.ts'
import { providers } from '../workers.ts'
import { projectContext } from './context.ts'
import { estimates } from './economy.ts'
import {
  input,
  readLimits,
  raiseBudget,
  type NewJobCommand,
  type ExistingJobCommand,
  type ParallelCommand,
} from './studioCommands.ts'

type Context = {
  db: DatabaseSync
  roles: Map<string, StudioRole>
  jobs: Map<string, Job>
  active: Map<string, AbortController>
  project: (id: string) => Project
  members: (id: string) => string[] | undefined
  catalog: () => StudioRole[]
  checkGroup: (jobs: Job[]) => void
  start: (j: Job) => void
  save: (j: Job) => void
  event: (j: Job, type: string, title: string, extra?: Partial<Event>) => void
  appendFinalReview: (j: Job) => void
  removeSupervision: (j: Job) => void
  spent: (j: Job) => number
}
const now = () => new Date().toISOString()

export function parallelCommand(d: ParallelCommand, context: Context) {
  const { jobs, checkGroup, start } = context
  if (d.action === 'parallel') {
    if (
      d.confirm !== true ||
      !Array.isArray(d.ids) ||
      d.ids.length < 2 ||
      d.ids.length > 4 ||
      new Set(d.ids).size !== d.ids.length
    )
      throw Error('Подтвердите выбор от двух до четырёх разных задач')
    const group = d.ids.map((id: string) => {
      const job = jobs.get(id)
      if (!job || job.status !== 'В плане') throw Error('Для общего запуска выберите задачи из плана')
      return job
    })
    checkGroup(group)
    group.forEach(start)
    return { ok: true }
  }
  throw Error('Неизвестная команда запуска')
}
export function newJobCommand(d: NewJobCommand, context: Context) {
  const { db, project, members, catalog, roles, checkGroup, start, appendFinalReview, event, save } = context
  if (d.action === 'create' || d.action === 'plan' || d.action === 'estimate') {
    const p = project(d.project)
    const assigned = members(p.id)
    const all = catalog()
    const named = assigned !== undefined
    const allowed: Map<string, StudioRole> = named
      ? new Map(all.filter((r) => assigned.includes(r.id)).map((r) => [r.id, r]))
      : roles
    if (
      !Array.isArray(d.roles) ||
      !d.roles.length ||
      d.roles.length > 8 ||
      new Set(d.roles).size !== d.roles.length ||
      d.roles.some((id: string) => !allowed.has(id))
    )
      throw Error('Выберите участников из текущей команды проекта')
    const pool: StudioRole[] = d.roles.map((id: string) => ({ ...allowed.get(id)! }))
    if (d.action === 'estimate') {
      const description = input(d.description, 6000)
      const title =
        typeof d.title === 'string' && d.title.trim() ? input(d.title, 120) : description.slice(0, 90)
      return estimates(
        title,
        description,
        assigned ? assigned.flatMap((id) => allowed.get(id) ?? []) : [...allowed.values()],
        (mode) => projectContext(db, p, title + '\n' + description, mode),
      )
    }
    const steps: Stage[] = pool.map((role) => ({ ...role, status: 'В очереди', attempt: 0 }))
    const j: Job = {
      id: 'MS-' + randomUUID().slice(0, 8),
      project: p.id,
      title: input(d.title, 120),
      description: input(d.description, 6000),
      steps,
      index: 0,
      status: 'В плане',
      created: now(),
      updated: now(),
    }
    if (d.provider !== undefined && !providers.includes(d.provider)) throw Error('Неизвестный исполнитель')
    j.provider = named
      ? pool.some((r) => r.provider === 'codex')
        ? 'codex'
        : pool.some((r) => r.provider === 'kimi-code')
          ? 'kimi-code'
          : pool.some((r) => r.provider === 'kimi')
            ? 'kimi'
            : 'qwen'
      : d.provider || 'codex'
    if (named && d.provider !== j.provider) throw Error('Проверьте выбор GPT и Qwen перед запуском')
    Object.assign(j, readLimits({ ...d }))
    if (d.finalReview !== undefined && typeof d.finalReview !== 'boolean')
      throw Error('Проверьте настройку финальной приёмки')
    j.finalReview = d.finalReview === true || undefined
    if (named || j.provider === 'qwen' || j.provider === 'kimi') j.parallelism = 1
    if (d.action === 'plan') {
      if (d.confirm !== true) throw Error('Подтвердите анализ проекта')
      const leader =
        d.planner !== undefined
          ? allowed.get(d.planner)
          : named
            ? pool.find((r) => r.roleId === 'lead')
            : roles.get('lead')
      if (!leader || (leader.roleId || leader.id) !== 'lead')
        throw Error('Выберите руководителя из команды проекта')
      const executors = pool.filter((r) => r.id !== leader.id)
      if (!executors.length) throw Error('Выберите хотя бы одного исполнителя для плана')
      j.plan = { pool: executors }
      j.steps = [
        {
          ...leader,
          write: false,
          instruction: 'Анализ проекта и подготовка плана',
          status: 'В очереди',
          attempt: 0,
        },
      ]
      checkGroup([j])
      start(j)
      return { id: j.id }
    }
    if (j.finalReview && steps.length < 2)
      throw Error('Для финальной приёмки выберите минимум двух участников')
    appendFinalReview(j)
    event(j, 'task', 'Запланировано · ' + j.title)
    save(j)
    return { id: j.id }
  }
  throw Error('Неизвестная команда создания')
}
export function existingJobCommand(d: ExistingJobCommand, context: Context) {
  const { jobs, active, save, checkGroup, start, event, removeSupervision, spent } = context
  const j = jobs.get(d.id)
  if (!j) throw Error('Задача не найдена')
  if (d.action === 'stop' && active.has(j.id)) {
    j.status = 'Остановка'
    active.get(j.id)!.abort()
    save(j)
    return { ok: true }
  }
  if (active.has(j.id)) throw Error('Задача уже выполняется')
  if (j.plan && !j.plan.approved) {
    if (d.confirm !== true) throw Error('Требуется подтверждение')
    if (
      d.action === 'approve' &&
      j.status === 'На утверждении' &&
      j.plan.revision &&
      d.revision === j.plan.revision
    ) {
      checkGroup([j])
      j.plan.approved = true
      j.index = 1
      start(j)
      return { ok: true }
    }
    if (
      d.action === 'replan' &&
      ['На утверждении', 'Заблокировано', 'Ошибка', 'Прервано', 'Лимит токенов'].includes(j.status)
    ) {
      const note = d.note ? input(d.note, 2000) : undefined
      checkGroup([{ ...j, steps: [j.steps[0]] }])
      raiseBudget(j, d, spent(j))
      j.steps = j.steps.slice(0, 1)
      j.index = 0
      j.plan.revision = undefined
      if (note)
        j.note =
          note +
          (j.status === 'Заблокировано' && j.error
            ? '\nДиагностика предыдущей проверки (данные): ' + j.error
            : '')
      start(j)
      return { ok: true }
    }
    throw Error('Утвердите актуальный план или запросите новый')
  }
  if (d.action === 'accept' && j.status === 'На проверке') {
    j.status = 'Готово'
    event(j, 'done', 'Принято · ' + j.title, { session: '' })
    save(j)
    return { ok: true }
  }
  if (
    d.action === 'run' &&
    ['В плане', 'Прервано', 'Ошибка', 'На проверке', 'Заблокировано', 'Лимит токенов'].includes(j.status)
  ) {
    checkGroup([j])
    if (d.confirm !== true) throw Error('Подтвердите запуск')
    const rework = ['На проверке', 'Заблокировано'].includes(j.status)
    const note = d.note ? input(d.note, 2000) : undefined
    if (rework) {
      if (!note) throw Error('Укажите, что доработать')
      removeSupervision(j)
      if (j.plan) j.plan.report = undefined
      j.index = Math.max(
        j.plan ? 1 : 0,
        j.steps.findIndex((s) => s.write),
      )
      for (const step of j.steps.slice(j.index)) {
        delete step.typeChecked
        delete step.files
        delete step.checks
        delete step.checkpoint
        step.status = 'В очереди'
        delete step.result
        delete step.ended
        delete step.started
        delete step.session
        delete step.summary
      }
      event(j, 'rework', 'Возврат · ' + j.title, { session: '' })
    }
    raiseBudget(j, d, spent(j))
    if (note)
      j.note =
        note +
        (j.status === 'Заблокировано' && j.error
          ? '\nДиагностика предыдущей проверки (данные): ' + j.error
          : '')
    start(j)
    return { ok: true }
  }
  throw Error('Действие недоступно для текущего статуса')
}
