import {
  isOpenCodeProvider,
  type Job,
  type StudioAgent,
  type SkillRef,
  type AcceptanceSelection,
} from '../shared.ts'
import { selectedOpenCodeModel } from './opencodePolicy.ts'
import { providers } from '../workers.ts'
import { integer, modes, preference, type Mode } from './economy.ts'
import { InputError, object, requiredString } from './apiInput.ts'
import { redact } from './projects.ts'
import { memoryRevision } from './projectMemory.ts'
import { skillReferences } from './managedSkills.ts'

export function input(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new InputError('Проверьте длину и заполнение полей')
  return redact(value.trim())
}

export type Limits = { mode?: Mode; budget?: number; parallelism?: number }
export type RoleCommand = {
  action: 'role'
  skillRefs?: SkillRef[]
  id?: string
  name: string
  instruction: string
  write?: boolean
  preferredModel?: string
}
export type AgentCommand = {
  action: 'agent'
  skillRefs?: SkillRef[]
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
  diagnostic?: boolean
  confirm?: boolean
  finalReview?: boolean
  memoryRevision?: string | null
  graphContextId?: string
  graphPolicy?: 'initial-orientation'
  acceptance?: AcceptanceSelection
}
export type ExistingJobCommand = Limits & {
  action: 'stop' | 'approve' | 'replan' | 'accept' | 'run' | 'deleteJob' | 'dropGraphContext' | 'retryAuth'
  id: string
  confirm?: boolean
  revision?: string
  note?: string
  stepIndex?: number
  attempt?: number
}
export type AnswerQuestionCommand = {
  action: 'answerQuestion'
  id: string
  project: string
  questionId: string
  attempt: number
  optionId?: string
  text?: string
  confirm?: boolean
}
export type ParallelCommand = { action: 'parallel'; ids: string[]; confirm?: boolean }
export type StudioCommand =
  CatalogCommand | NewJobCommand | ExistingJobCommand | ParallelCommand | AnswerQuestionCommand

function optionalString(value: unknown, field: string) {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new InputError('Проверьте поле «' + field + '»')
  return value
}
function acceptanceSelection(value: unknown): AcceptanceSelection | undefined {
  if (value === undefined) return undefined
  const v = object(value)
  if (Object.keys(v).some((k) => !['profile', 'testerId'].includes(k)) || v.profile !== 'html-js-v1')
    throw new InputError('Выберите поддерживаемый профиль автоматической приёмки HTML/JS.')
  return { profile: 'html-js-v1', testerId: requiredString(v.testerId, 'тестировщик') }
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
        skillRefs: skillReferences(d.skillRefs),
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
        model: isOpenCodeProvider(engine) ? selectedOpenCodeModel(engine, d.model) : preference(d.model),
        instruction: optionalString(d.instruction, 'инструкция'),
        skillRefs: skillReferences(d.skillRefs),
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
        diagnostic: optionalBoolean(d.diagnostic, 'разбор остановки'),
        finalReview: optionalBoolean(d.finalReview, 'финальная приёмка'),
        acceptance: acceptanceSelection(d.acceptance),
        memoryRevision: memoryRevision(d.memoryRevision, true),
        graphContextId: optionalString(d.graphContextId, 'снимок Graphify'),
        graphPolicy:
          d.graphPolicy === undefined
            ? undefined
            : d.graphPolicy === 'initial-orientation'
              ? 'initial-orientation'
              : (() => {
                  throw new InputError('Подтвердите режим начальной ориентации Graphify.')
                })(),
        confirm: optionalBoolean(d.confirm, 'подтверждение'),
        ...readLimits(d),
      }
    case 'answerQuestion':
      if (
        Object.keys(d).some(
          (k) =>
            !['action', 'id', 'project', 'questionId', 'attempt', 'optionId', 'text', 'confirm'].includes(k),
        )
      )
        throw new InputError('Ответ не меняет настройки задачи.')
      return {
        action: d.action,
        id: requiredString(d.id, 'задачу'),
        project: requiredString(d.project, 'проект'),
        questionId: requiredString(d.questionId, 'вопрос'),
        attempt: integer(d.attempt, 1, 1_000_000),
        optionId: optionalString(d.optionId, 'вариант'),
        text: optionalString(d.text, 'ответ'),
        confirm: optionalBoolean(d.confirm, 'подтверждение'),
      }
    case 'retryAuth':
      if (Object.keys(d).some((k) => !['action', 'id', 'stepIndex', 'attempt', 'confirm'].includes(k)))
        throw new InputError('Повтор авторизации не меняет параметры задачи.')
      return {
        action: d.action,
        id: requiredString(d.id, 'задачу'),
        stepIndex: integer(d.stepIndex, 0, 1000000),
        attempt: integer(d.attempt, 1, 1000000),
        confirm: optionalBoolean(d.confirm, 'подтверждение'),
      }
    case 'dropGraphContext':
    case 'deleteJob':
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
