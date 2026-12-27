import type { Job, StudioAgent } from '../shared.ts'
import { providers } from '../workers.ts'
import { integer, modes, preference, type Mode } from './economy.ts'
import { InputError, object, requiredString } from './apiInput.ts'
import { redact } from './projects.ts'

export function input(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new InputError('Проверьте длину и заполнение полей')
  return redact(value.trim())
}

export type Limits = { mode?: Mode; budget?: number; parallelism?: number }
export type RoleCommand = {
  action: 'role'
  id?: string
  name: string
  instruction: string
  write?: boolean
  preferredModel?: string
}
export type AgentCommand = {
  action: 'agent'
  id?: string
  roleId: string
  person: string
  provider: StudioAgent['provider']
  model?: string
  instruction?: string
}
export type CatalogCommand =
  | RoleCommand
  | AgentCommand
  | { action: 'deleteAgent'; id: string }
  | { action: 'team'; project: string; roles: string[] }
export type NewJobCommand = Limits & {
  action: 'create' | 'plan' | 'estimate'
  project: string
  roles: string[]
  title: string
  description: string
  provider?: StudioAgent['provider']
  planner?: string
  confirm?: boolean
  finalReview?: boolean
}
export type ExistingJobCommand = Limits & {
  action: 'stop' | 'approve' | 'replan' | 'accept' | 'run'
  id: string
  confirm?: boolean
  revision?: string
  note?: string
}
export type ParallelCommand = { action: 'parallel'; ids: string[]; confirm?: boolean }
export type StudioCommand = CatalogCommand | NewJobCommand | ExistingJobCommand | ParallelCommand

function optionalString(value: unknown, field: string) {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new InputError('Проверьте поле «' + field + '»')
  return value
}
function optionalBoolean(value: unknown, field: string) {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new InputError('Проверьте поле «' + field + '»')
  return value
}
function ids(value: unknown, label: string) {
  if (!Array.isArray(value) || !value.every((id): id is string => typeof id === 'string' && !!id.trim()))
    throw new InputError(label)
  return value
}
function provider(value: unknown): StudioAgent['provider'] | undefined {
  if (value === undefined) return undefined
  const found = providers.find((p) => p === value)
  if (!found) throw new InputError('Неизвестный исполнитель')
  return found
}
export function readLimits(d: Record<string, unknown>): Limits {
  const patch: Limits = {}
  if (d.mode !== undefined) {
    const mode = modes.find((m) => m === d.mode)
    if (!mode) throw new InputError('Выберите режим ECO, STANDARD или MAX')
    patch.mode = mode
  }
  if (d.budget !== undefined) patch.budget = integer(d.budget, 0, 1_000_000_000)
  if (d.parallelism !== undefined) patch.parallelism = integer(d.parallelism, 1, 4)
  return patch
}
export function parseStudioCommand(value: unknown): StudioCommand {
  const d = object(value)
  switch (d.action) {
    case 'parallel':
      return {
        action: d.action,
        ids: ids(d.ids, 'Выберите задачи'),
        confirm: optionalBoolean(d.confirm, 'подтверждение'),
      }
    case 'role':
      return {
        action: d.action,
        id: optionalString(d.id, 'роль'),
        name: requiredString(d.name, 'название роли'),
        instruction: requiredString(d.instruction, 'инструкцию'),
        write: optionalBoolean(d.write, 'право записи'),
        preferredModel: preference(d.preferredModel),
      }
    case 'agent': {
      const engine = provider(d.provider)
      if (!engine) throw new InputError('Выберите доступный движок')
      return {
        action: d.action,
        id: optionalString(d.id, 'агент'),
        roleId: requiredString(d.roleId, 'роль'),
        person: requiredString(d.person, 'имя агента'),
        provider: engine,
        model: preference(d.model),
        instruction: optionalString(d.instruction, 'инструкция'),
      }
    }
    case 'deleteAgent':
      return { action: d.action, id: requiredString(d.id, 'агента') }
    case 'team':
      return {
        action: d.action,
        project: requiredString(d.project, 'проект'),
        roles: ids(d.roles, 'Выберите участников команды'),
      }
    case 'create':
    case 'plan':
    case 'estimate':
      return {
        action: d.action,
        project: requiredString(d.project, 'проект'),
        roles: ids(d.roles, 'Выберите участников'),
        title:
          d.action === 'estimate'
            ? (optionalString(d.title, 'название') ?? '')
            : requiredString(d.title, 'название задачи'),
        description: requiredString(d.description, 'описание задачи'),
        provider: provider(d.provider),
        planner: optionalString(d.planner, 'руководитель'),
        finalReview: optionalBoolean(d.finalReview, 'финальная приёмка'),
        confirm: optionalBoolean(d.confirm, 'подтверждение'),
        ...readLimits(d),
      }
    case 'stop':
    case 'approve':
    case 'replan':
    case 'accept':
    case 'run':
      return {
        action: d.action,
        id: requiredString(d.id, 'задачу'),
        confirm: optionalBoolean(d.confirm, 'подтверждение'),
        revision: optionalString(d.revision, 'версия плана'),
        note: optionalString(d.note, 'уточнение'),
        ...readLimits(d),
      }
    default:
      throw new InputError('Неизвестное действие студии')
  }
}
export function raiseBudget(j: Job, patch: Limits, spent: number) {
  if (j.status === 'Лимит токенов') {
    const next = patch.budget ?? j.budget ?? 0
    if (next !== 0 && next <= spent)
      throw new InputError('Новый бюджет должен быть больше уже потраченных токенов')
    j.budget = next
  } else if (patch.budget !== undefined) j.budget = patch.budget
  if (patch.mode) j.mode = patch.mode
  if (patch.parallelism) j.parallelism = patch.parallelism
}
