import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  isOpenCodeProvider,
  retryableAuthStage,
  type Job,
  type Stage,
  type StudioRole,
  type Project,
  type Event,
  type GraphifyContext,
} from '../shared.ts'
import { providers, reworkStart, taskProvider } from '../workers.ts'
import { projectContext } from './context.ts'
import { checkpointText } from './checkpoint.ts'
import { estimates } from './economy.ts'
import { assertMemoryRevision, readProjectMemory } from './projectMemory.ts'
import { freezeSkillSnapshots } from './managedSkills.ts'
import { graphPrompt, readGraphContext } from './projectGraph.ts'
import {
  waitingForAnswer,
  pendingQuestion,
  validateAnswer,
  cancelPendingQuestion,
  QuestionConflict,
  QuestionNotFound,
} from './questions.ts'
import { checkpoint } from './checkpoint.ts'
import { nextBatch, plannedOpenCodeTarget } from './planner.ts'
import { verifyTaskBranch } from './gitWorkflow.ts'
import { projectPath } from './opencode.ts'
import {
  makeAcceptance,
  acceptanceTester,
  developerRole,
  authorStage,
  acceptanceDevelopers,
  assertFrozenTests,
  assertFreshAcceptance,
} from './acceptanceWorkflow.ts'
import { isAcceptanceTestPath } from './acceptanceScope.ts'
import { acceptanceAvailable } from './testRunner.ts'
import {
  input,
  readLimits,
  raiseBudget,
  type NewJobCommand,
  type ExistingJobCommand,
  type ParallelCommand,
  type AnswerQuestionCommand,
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
  start: (j: Job, onReady?: () => void) => void
  save: (j: Job) => void
  event: (j: Job, type: string, title: string, extra?: Partial<Event>) => void
  appendFinalReview: (j: Job) => void
  removeSupervision: (j: Job) => void
  spent: (j: Job) => number
  openCodeOnly: boolean
  gitLifecycle: boolean
  waitingProject: (id: string) => boolean
  verifiedGraph?: GraphifyContext
  deleteJob: (id: string) => void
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
    group.forEach((j) => start(j))
    return { ok: true }
  }
  throw Error('Неизвестная команда запуска')
}
export function newJobCommand(d: NewJobCommand, context: Context) {
  const { db, project, members, catalog, roles, checkGroup, start, appendFinalReview, event, save } = context
  if (d.action === 'create' || d.action === 'plan' || d.action === 'estimate') {
    const p = project(d.project)
    let graph: GraphifyContext | undefined
    if (d.graphContextId !== undefined) {
      const current = readGraphContext(db, p.id)
      if (
        !d.graphContextId ||
        d.graphPolicy !== 'initial-orientation' ||
        context.verifiedGraph?.id !== d.graphContextId ||
        !current ||
        current.id !== d.graphContextId ||
        JSON.stringify(current) !== JSON.stringify(context.verifiedGraph)
      )
        throw Error('Снимок Graphify не подтверждён или изменился. Обновите запрос либо снимите вложение.')
      graph = { ...current, policy: 'initial-orientation' }
    } else if (d.graphPolicy !== undefined) throw Error('Выберите подтверждённый результат Graphify.')
    const memory = readProjectMemory(db, p.id)
    if (d.action !== 'estimate') {
      assertMemoryRevision(memory, d.memoryRevision)
      if (context.waitingProject(p.id))
        throw Error('Сначала ответьте на вопрос существующей задачи или остановите её.')
    }
    if (context.gitLifecycle && d.action !== 'estimate' && !p.gitWorkflow)
      throw Error('Сначала явно включите Git workflow в настройках проекта. Старые карточки сохранены.')
    const assigned = members(p.id)
    if (context.openCodeOnly && !assigned) throw Error('Назначьте проекту сотрудников OpenCode.')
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
    let pool: StudioRole[] = d.roles.map((id: string) => ({ ...allowed.get(id)! }))
    let acceptance: Job['acceptance']
    if (d.acceptance) {
      if (!context.gitLifecycle || !p.gitWorkflow || !named || d.diagnostic || d.finalReview)
        throw Error(
          'Управляемая приёмка требует Git-проект, независимого тестировщика и разработчиков, без отдельной финальной проверки.',
        )
      const tester = allowed.get(d.acceptance.testerId)
      if (!tester || !acceptanceTester(tester))
        throw Error('Выберите назначенного проекту тестировщика OpenCode без права записи продукта.')
      pool = pool.filter((r) => r.id !== tester.id)
      const leads = pool.filter((r) => (r.roleId || r.id) === 'lead')
      if (
        !pool.some(developerRole) ||
        leads.length > (d.action === 'plan' ? 1 : 0) ||
        pool.some(
          (r) =>
            !developerRole(r) &&
            !(d.action === 'plan' && leads.includes(r) && !r.write && isOpenCodeProvider(r.provider)),
        ) ||
        (leads.length && d.planner && leads[0].id !== d.planner)
      )
        throw Error(
          'Управляемая приёмка: выберите только разработчиков с записью и при явном плане одного руководителя.',
        )
      if (d.action !== 'estimate' && !acceptanceAvailable())
        throw Error('Профиль HTML/JS: защищённый браузерный исполнитель недоступен. Модели не запущены.')
      acceptance = makeAcceptance(d.acceptance, tester)
    }
    if (context.openCodeOnly && pool.some((r) => !isOpenCodeProvider(r.provider)))
      throw Error(
        'Для новой задачи выберите только сотрудников OpenCode. Прежние профили доступны в истории.',
      )
    if (
      d.diagnostic &&
      (d.action !== 'create' ||
        pool.length !== 1 ||
        pool[0].write ||
        (pool[0].roleId || pool[0].id) !== 'lead')
    )
      throw Error('Для разбора нужен руководитель без права записи. Проверьте состав команды.')
    if (d.action === 'estimate') {
      const description = input(d.description, 6000)
      const title =
        typeof d.title === 'string' && d.title.trim() ? input(d.title, 120) : description.slice(0, 90)
      return estimates(
        title,
        description,
        (assigned ? assigned.flatMap((id) => allowed.get(id) ?? []) : [...allowed.values()]).filter(
          (r) => !context.openCodeOnly || isOpenCodeProvider(r.provider),
        ),
        (mode) =>
          context.openCodeOnly
            ? { text: '', files: 0, hits: 0, tools: [] }
            : projectContext(db, p, title + '\n' + description, mode),
        memory || undefined,
        freezeSkillSnapshots(db, [...allowed.values()]),
        graphPrompt(graph),
      )
    }
    const skills = freezeSkillSnapshots(db, acceptance ? [acceptance.tester, ...pool] : pool)
    let steps: Stage[] = pool.map((role) => ({ ...role, status: 'В очереди', attempt: 0 }))
    if (acceptance && d.action === 'create')
      steps = [authorStage(acceptance), ...acceptanceDevelopers(steps, false)]
    const j: Job = {
      ...(skills ? { skillSnapshots: skills } : {}),
      ...(acceptance ? { acceptance } : {}),
      ...(graph ? { graphContext: graph } : {}),
      id: 'MS-' + randomUUID().slice(0, 8),
      ...(context.gitLifecycle && p.gitWorkflow ? { gitManaged: true } : {}),
      ...(memory ? { projectMemory: memory } : {}),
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
    j.provider = named ? taskProvider(pool) : d.provider || 'codex'
    if (named && d.provider !== j.provider && !(context.openCodeOnly && d.provider === 'opencode'))
      throw Error('Проверьте выбор GPT и Qwen перед запуском')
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
      if (
        !leader ||
        (leader.roleId || leader.id) !== 'lead' ||
        (context.openCodeOnly && !isOpenCodeProvider(leader.provider))
      )
        throw Error('Выберите руководителя из команды проекта')
      const executors = pool.filter((r) => r.id !== leader.id)
      if (!executors.length) throw Error('Выберите хотя бы одного исполнителя для плана')
      const planSkills = freezeSkillSnapshots(db, [
        leader,
        ...executors,
        ...(acceptance ? [acceptance.tester] : []),
      ])
      if (planSkills) j.skillSnapshots = planSkills
      else delete j.skillSnapshots
      j.plan = { pool: executors }
      j.steps = [
        {
          ...leader,
          write: false,
          instruction: leader.prompt ? leader.instruction : 'Анализ проекта и подготовка плана',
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
export function answerQuestionCommand(d: AnswerQuestionCommand, context: Context) {
  const { jobs, active, checkGroup, start, event, spent } = context
  const j = jobs.get(d.id)
  if (!j || j.project !== d.project) throw new QuestionNotFound()
  if (active.has(j.id)) throw new QuestionConflict()
  if (d.confirm !== true) throw Error('Подтвердите ответ и продолжение.')
  const record = pendingQuestion(j, d.questionId, d.attempt)
  const answer = validateAnswer(record, d.optionId, d.text)
  const step = j.steps[j.index],
    current = context.catalog().find((r) => r.id === step.id)
  const team = context.members(j.project)
  if (
    !current ||
    current.provider !== step.provider ||
    current.preferredModel !== step.preferredModel ||
    (step.write &&
      !current.write &&
      !(
        j.acceptance &&
        step.acceptanceRole === 'tester' &&
        current.id === j.acceptance.testerId &&
        acceptanceTester(current)
      )) ||
    (team !== undefined && !team.includes(step.id))
  )
    throw Error(
      'Назначенный исполнитель или его права изменились. Восстановите назначение или остановите вопрос; автоматической замены модели нет.',
    )
  if (j.budget && spent(j) >= j.budget)
    throw Error('Достигнут бюджет токенов. Остановите вопрос и явно измените бюджет через запуск.')
  checkGroup([j])
  // start verifies the pinned branch and files before consuming the nonce.
  start(j, () => {
    record.answer = answer
    delete j.question
  })
  event(j, 'answer', 'Ответ пользователя · ' + j.title, {
    text: answer.text,
    attempt: record.question.attempt,
    session: '',
  })
  return { ok: true }
}
export function existingJobCommand(d: ExistingJobCommand, context: Context) {
  const { jobs, active, save, checkGroup, start, event, removeSupervision, spent } = context
  const j = jobs.get(d.id)
  if (!j) throw Error('Задача не найдена')
  if (d.action === 'stop' && j.status === waitingForAnswer && d.confirm !== true)
    throw Error('Подтвердите отмену ожидания ответа.')
  if (d.action === 'stop' && active.has(j.id)) {
    j.status = 'Остановка'
    active.get(j.id)!.abort()
    save(j)
    return { ok: true }
  }
  if (active.has(j.id)) throw Error('Задача уже выполняется. Сначала остановите её.')
  if (j.git?.discardPending)
    throw Error('Сначала завершите начатое удаление задачи без слияния или проверьте recovery ветку вручную.')
  if (j.status === waitingForAnswer) {
    if (d.action !== 'stop') throw Error('Сначала ответьте на вопрос или остановите задачу.')
    if (d.confirm !== true) throw Error('Подтвердите отмену ожидания ответа.')
    cancelPendingQuestion(j)
    j.status = 'Прервано'
    j.error = undefined
    const step = j.steps[j.index]
    step.checkpoint = checkpoint(step)
    event(j, 'questionCancelled', 'Вопрос отменён · ' + j.title, { session: '' })
    event(j, 'stop', 'Остановлено пользователем', { session: '' })
    save(j)
    return { ok: true }
  }
  if (d.action === 'dropGraphContext') {
    if (d.confirm !== true || !j.graphContext || j.graphContext.disabledAt)
      throw Error('Подтвердите отказ от Graphify для этой задачи.')
    j.graphContext.disabledAt = now()
    j.graphContext.lastState = 'disabled'
    event(j, 'graph', 'Graphify · контекст исключён пользователем', { session: '' })
    save(j)
    return { ok: true }
  }
  if (d.action === 'deleteJob') {
    if (d.confirm !== true) throw Error('Подтвердите удаление карточки. Файлы и журнал событий сохранятся.')
    if (j.git && !j.git.merged)
      throw Error(
        'Сначала завершите Git-ветку: Merge или подтверждённое удаление неудачной задачи без слияния. Ветка восстановления сохраняется.',
      )
    context.deleteJob(j.id)
    return { ok: true }
  }
  if (
    context.openCodeOnly &&
    ['run', 'replan', 'approve', 'retryAuth'].includes(d.action) &&
    [...j.steps, ...(j.plan?.pool || [])].some((s) => !isOpenCodeProvider(s.provider || j.provider))
  )
    throw Error(
      'Эта карточка использует прежний движок. Создайте новую задачу с сотрудниками OpenCode; история сохранена.',
    )
  if (d.action === 'retryAuth') {
    const step = j.steps[j.index]
    if (d.confirm !== true) throw Error('Подтвердите повтор того же этапа.')
    if (d.stepIndex !== j.index || d.attempt !== step?.attempt || !retryableAuthStage(j))
      throw Error('Неактуальная ошибка авторизации или этап уже выполнял работу. Обновите карточку.')
    if (nextBatch(j, 1)[0] !== j.index)
      throw Error('Нельзя повторить другой этап. Проверьте согласованный план.')
    if (j.budget && spent(j) >= j.budget)
      throw Error('Достигнут бюджет токенов. Повтор без изменения бюджета невозможен.')
    const p = context.project(j.project)
    if (j.gitManaged) {
      if (!j.git) throw Error('Не найдена исходная Git-ветка задачи.')
      verifyTaskBranch(p.path, j.git)
    }
    checkGroup([j])
    // No replan/rework reset, no changed budget/model/roles, no automatic retry.
    // start() retains the frozen checkpoint and validates the same branch again.
    start(j)
    return { ok: true }
  }
  if (j.plan && !j.plan.approved) {
    if (d.confirm !== true) throw Error('Требуется подтверждение')
    if (
      d.action === 'approve' &&
      j.status === 'На утверждении' &&
      j.plan.revision &&
      d.revision === j.plan.revision
    ) {
      // Older drafts may predate the exact-path validation. Check them
      // before marking the plan approved or starting any worker.
      const root = context.project(j.project).path
      for (const step of j.steps.slice(1)) {
        const target = plannedOpenCodeTarget(step, j.provider)
        if (step.acceptanceRole === 'developer' && target && isAcceptanceTestPath(target))
          throw Error('Запрещено поручать разработчику запись теста.')
        if (target !== undefined) projectPath(root, target)
      }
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
  if (j.acceptance && d.action === 'accept' && j.acceptance.status !== 'passed')
    throw Error('Независимая приёмка не пройдена.')
  if (j.acceptance && d.action === 'run' && j.status !== 'В плане') {
    if (j.acceptance.stopReason || j.acceptance.status === 'passed')
      throw Error('Цикл приёмки завершён. Создайте новую задачу для новых требований или изменений тестов.')
    if (d.confirm !== true) throw Error('Подтвердите продолжение текущей задачи.')
    if (!['Прервано', 'Ошибка', 'Заблокировано', 'Лимит токенов'].includes(j.status))
      throw Error('Продолжение сейчас недоступно.')
    if (j.acceptance.sha256) assertFrozenTests(j, context.project(j.project).path)
    if (j.status === 'Заблокировано' && !d.note?.trim()) throw Error('Укажите, что доработать.')
    checkGroup([j])
    raiseBudget(j, d, spent(j))
    if (d.note) j.note = input(d.note, 2000)
    const s = j.steps[j.index]
    if (s && s.status !== 'Завершён') {
      if (s.checkpoint) s.reworkContext = checkpointText(s, 600)
      s.status = 'В очереди'
    }
    event(j, 'rework', 'Продолжение с неизменными приёмочными тестами', { session: '' })
    start(j)
    return { ok: true }
  }
  if (d.action === 'accept' && j.status === 'На проверке') {
    if (j.acceptance) assertFreshAcceptance(j, context.project(j.project).path)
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
      j.index = reworkStart(j)
      for (const step of j.steps.slice(j.index)) {
        if (isOpenCodeProvider(step.provider || j.provider) && step.checkpoint)
          step.reworkContext = checkpointText(step, 600)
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
