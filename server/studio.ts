import { acceptanceTester, developerRole, assertFreshAcceptance } from './acceptanceWorkflow.ts'
import { verifyStudio } from './verifyStudio.ts'
import { workers, teamIds, sourceName } from '../workers.ts'
import { isOpenCodeProvider } from '../shared.ts'
import { reportFor } from './planner.ts'
import { randomUUID, createHash } from 'node:crypto'
import { relative } from 'node:path'
import type { execute } from './appServer.ts'
import { local, pathsOverlap, redact } from './projects.ts'
import { checkpoint } from './checkpoint.ts'
import { clearContext } from './context.ts'
import type { createStore } from './store.ts'
import type {
  Job,
  Stage,
  StudioAgent,
  StudioRole,
  Event,
  GraphifyContext,
  GraphifyStatus,
  GraphifyRefresh,
  GitDiscardPreview,
  GitDiscardResult,
} from '../shared.ts'
import { loadRoleFiles } from './roleCatalog.ts'
import { resolveRolePrompt } from './rolePrompt.ts'
import { parseStudioCommand } from './studioCommands.ts'
import { catalogCommand } from './studioCatalogCommands.ts'
import { newJobCommand, existingJobCommand, parallelCommand, answerQuestionCommand } from './studioJobs.ts'
import { waitingForAnswer } from './questions.ts'
import { createExecution } from './studioExecution.ts'
import { createGraphRefreshQueue } from './graphRefresh.ts'
import { InputError } from './apiInput.ts'
import { initProjectMemory, memorySummary } from './projectMemory.ts'
import type { createGraphify } from './graphify.ts'
import {
  initProjectGraph,
  graphEnabled,
  graphSettings,
  setGraphEnabled,
  setGraphAutoRefresh,
  readGraphContext,
  saveGraphContext,
  graphQuery,
  graphSummary,
  graphPrompt,
} from './projectGraph.ts'
import {
  initManagedSkills,
  listSkills,
  getSkill,
  importSkill,
  deleteSkill,
  skillReference,
  frozenSkill,
  publicSkillSnapshots,
} from './managedSkills.ts'
import {
  gitStatus,
  prepareTaskBranch,
  baselineCommit,
  commitTask,
  mergeTask,
  pushBranch,
  inspectTaskDiscard,
  discardTask,
} from './gitWorkflow.ts'

const defaults: StudioRole[] = [
  {
    id: 'lead',
    name: 'Руководитель',
    write: false,
    instruction:
      'Изучи проект и сформулируй краткий план для исполнителя и критерии проверки. Не меняй файлы. До пяти пунктов.',
  },
  {
    id: 'dev',
    name: 'Разработчик',
    write: true,
    instruction:
      'Реализуй задание в текущей папке. Проверь изменения. Укажи изменённые файлы, результат и оставшиеся проблемы.',
  },
  {
    id: 'qa',
    name: 'Тестировщик',
    write: false,
    instruction:
      'Независимо проверь фактический результат, при возможности запусти тесты без изменения исходников. Сообщи ожидаемое и фактическое поведение. При дефекте или невозможности проверки начни ответ словом БЛОКИРОВКА.',
  },
  {
    id: 'review',
    name: 'Ревьюер',
    write: false,
    instruction: 'Проверь код на ошибки и регрессии. Приведи подтверждения. Не вноси изменений.',
  },
  {
    id: 'fullstack',
    name: 'Фуллстек-разработчик',
    write: true,
    instruction:
      'Реализуй задачу целиком: при необходимости измени фронтенд и бекенд, проверь связанный сценарий и перечисли изменённые файлы.',
  },
  {
    id: 'docs',
    name: 'Документатор',
    write: true,
    instruction:
      'Поддерживай AI-документацию проекта: обновляй AGENTS.md и документы в docs/ по фактическому состоянию, решениям и выполненным задачам. Не выдумывай сведения.',
  },
]
const now = () => new Date().toISOString()
export function createStudio(
  store: ReturnType<typeof createStore>,
  notify: () => void,
  run: typeof execute = (options) => import('./appServer.ts').then((m) => m.execute(options)),
  verify = verifyStudio,
  openCodeOnly = false,
  gitLifecycle = false,
  graphify?: ReturnType<typeof createGraphify>,
  authBusy: () => boolean = () => false,
) {
  const { db } = store
  initProjectMemory(db)
  initManagedSkills(db)
  initProjectGraph(db)
  db.exec(
    'CREATE TABLE IF NOT EXISTS studio_roles(id TEXT PRIMARY KEY,data TEXT);CREATE TABLE IF NOT EXISTS studio_agents(id TEXT PRIMARY KEY,data TEXT);CREATE TABLE IF NOT EXISTS studio_jobs(id TEXT PRIMARY KEY,project TEXT REFERENCES projects(id) ON DELETE CASCADE,data TEXT);CREATE TABLE IF NOT EXISTS studio_teams(project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,data TEXT);CREATE TABLE IF NOT EXISTS studio_git_discarded(job TEXT PRIMARY KEY,project TEXT NOT NULL,data TEXT NOT NULL)',
  )
  const roles = new Map<string, StudioRole>(),
    agents = new Map<string, StudioAgent>(),
    jobs = new Map<string, Job>()
  const active = new Map<string, AbortController>()
  const activeRoots = new Map<string, string>()
  const gitOperations = new Map<string, string>()
  const graphOperations = new Map<string, string>()
  let closed = false
  const putRole = (r: StudioRole) => {
    db.prepare('INSERT OR REPLACE INTO studio_roles VALUES(?,?)').run(r.id, JSON.stringify(r))
    roles.set(r.id, r)
  }
  for (const row of db.prepare('SELECT data FROM studio_roles').all()) {
    const r = JSON.parse(String(row.data))
    roles.set(r.id, r)
  }
  for (const row of db.prepare('SELECT data FROM studio_agents').all()) {
    const agent = JSON.parse(String(row.data)) as StudioAgent
    agents.set(agent.id, agent)
  }
  // Existing installations may have an older catalog in SQLite. Add only missing built-ins
  // so newly introduced roles become available without overwriting user-edited roles.
  for (const role of defaults) if (!roles.has(role.id)) putRole(role)
  for (const role of loadRoleFiles()) {
    const current = roles.get(role.id)
    const builtin = defaults.find((item) => item.id === role.id)
    if (!current || (builtin && current.instruction === builtin.instruction))
      putRole(current?.skillRefs?.length ? { ...role, skillRefs: current.skillRefs } : role)
  }
  function save(j: Job) {
    if (closed) return
    j.updated = now()
    db.prepare('INSERT OR REPLACE INTO studio_jobs VALUES(?,?,?)').run(j.id, j.project, JSON.stringify(j))
    jobs.set(j.id, j)
    notify()
  }
  function event(j: Job, type: string, title: string, extra: Partial<Event> = {}, step = j.steps[j.index]) {
    store.emit(j.project, {
      time: now(),
      key: randomUUID(),
      type,
      title,
      source: isOpenCodeProvider(step.provider || j.provider)
        ? 'Студия · ' + sourceName[(step.provider || j.provider)!]
        : (step.provider || j.provider) === 'qwen'
          ? 'Студия · Ollama'
          : (step.provider || j.provider) === 'kimi-code'
            ? 'Студия · Kimi Code'
            : (step.provider || j.provider) === 'kimi'
              ? 'Студия · Kimi'
              : 'Студия · App Server',
      session: step.session || '',
      role: step.person ? step.name.split(' · ').slice(-2, -1)[0] : step.name,
      name: step.person || step.name,
      model: step.model,
      task: j.id,
      attempt: step.attempt,
      ...(j.steps.includes(step) ? { stageIndex: j.steps.indexOf(step) } : {}),
      workerId: step.person ? step.id : undefined,
      ...extra,
    })
  }
  function removeSupervision(j: Job) {
    if (!j.steps[0]?.supervision) return
    const oldSteps = j.steps
    j.steps = oldSteps.filter((step, index) => !step.supervision || (!!j.plan && index === 0))
    if (!j.steps.length) j.steps = oldSteps.slice(0, 1)
    j.priorSupervisionTokens = oldSteps
      .filter((step) => !j.steps.includes(step))
      .reduce((sum, step) => sum + (step.tokens || 0), j.priorSupervisionTokens || 0)
    delete j.steps[0].supervision
    if (j.plan) {
      j.steps.slice(1).forEach((step, index) => {
        step.after = index ? [index] : []
      })
      if (j.plan.revision) j.plan.revision = randomUUID()
    }
    const pending = j.steps.findIndex((step) => step.status !== 'Завершён')
    j.index = pending < 0 ? j.steps.length - 1 : pending
    if (pending < 0 && (!j.plan || j.plan.approved)) {
      if (j.plan) j.plan.report = reportFor(j)
      j.status = 'На проверке'
      j.error = undefined
    }
  }
  for (const row of db.prepare('SELECT data FROM studio_jobs').all()) {
    const j: Job = JSON.parse(String(row.data))
    jobs.set(j.id, j)
    if (['В работе', 'Остановка'].includes(j.status)) {
      j.status = 'Прервано'
      for (const step of j.steps)
        if (step.status === 'В работе' || (step.status === waitingForAnswer && !j.question)) {
          step.status = j.status
          step.ended = now()
          step.summary = 'Сервер перезапущен'
          step.checkpoint = checkpoint(step)
          event(j, 'stop', 'Сервер перезапущен', {}, step)
        }
      delete j.slots
      save(j)
    }
    if (j.status === waitingForAnswer && j.slots !== undefined) {
      delete j.slots
      save(j)
    }
    if (j.steps[0]?.supervision && !['На проверке', 'Готово'].includes(j.status)) {
      removeSupervision(j)
      save(j)
    }
  }
  function project(id: string) {
    const p = store.projects.get(id)
    if (!p || p.paused || p.archived || p.error)
      throw Error('Выберите доступный проект с включённым наблюдением')
    const root = local(p.path)
    if (relative(root, p.path) !== '') throw Error('Путь проекта изменён')
    return root === p.path ? p : { ...p, path: root }
  }
  const waitingProject = (id: string) => {
    const root = store.projects.get(id)?.path
    return [...jobs.values()].some(
      (j) =>
        j.status === waitingForAnswer &&
        (j.project === id ||
          !!(
            gitLifecycle &&
            root &&
            store.projects.get(j.project)?.path &&
            pathsOverlap(root, store.projects.get(j.project)!.path)
          )),
    )
  }
  const busy = (id: string, includeQueued = true) => {
    const root = store.projects.get(id)?.path
    return (
      waitingProject(id) ||
      graphOperations.has(id) ||
      !!(root && [...graphOperations.values()].some((other) => pathsOverlap(root, other))) ||
      !!(includeQueued && root && refreshQueue.reserved(root)) ||
      [...active.keys()].some((key) => jobs.get(key)?.project === id) ||
      !!(
        gitLifecycle &&
        root &&
        [...activeRoots.values(), ...gitOperations.values(), ...graphOperations.values()].some((other) =>
          pathsOverlap(root, other),
        )
      )
    )
  }
  const pendingDiscard = (root: string, except?: string) =>
    [...jobs.values()].some(
      (j) =>
        j.id !== except &&
        !!j.git?.discardPending &&
        !!store.projects.get(j.project)?.path &&
        pathsOverlap(root, store.projects.get(j.project)!.path),
    )
  const graphBusy = (id: string, includeQueued = true) => {
    const root = store.projects.get(id)?.path
    return (
      busy(id, includeQueued) ||
      !!(
        root &&
        ([...activeRoots.values(), ...gitOperations.values()].some((other) => pathsOverlap(root, other)) ||
          [...jobs.values()].some(
            (j) =>
              j.status === waitingForAnswer &&
              !!store.projects.get(j.project)?.path &&
              pathsOverlap(root, store.projects.get(j.project)!.path),
          ))
      )
    )
  }
  const refreshQueue = createGraphRefreshQueue({
    db,
    graphify,
    root: (id) => project(id).path,
    busy: (id) => graphBusy(id, false),
    locks: graphOperations,
    isClosed: () => closed,
    notify,
    changed(id, value) {
      const job = value.cause === 'task' && value.task ? jobs.get(value.task) : undefined
      if (job?.project === id) {
        job.graphRefresh = value
        save(job)
      } else notify()
    },
    event(id, value, title) {
      store.emit(id, {
        time: now(),
        key: randomUUID(),
        type: 'graph',
        title,
        source: 'Студия · Graphify',
        session: '',
        ...(value.task ? { task: value.task } : {}),
        ...(value.error ? { text: value.error } : {}),
      })
    },
  })
  refreshQueue.recover()
  function enqueueGraph(id: string, root: string, cause: 'task' | 'commit' | 'merge', task: string) {
    // Building an index is ancillary: its failure must never roll back a completed model or Git operation.
    try {
      refreshQueue.enqueue(id, root, cause, task)
    } catch {
      notify()
    }
  }
  const spent = (j: Job) => j.steps.reduce((n, s) => n + (s.tokens || 0), j.priorSupervisionTokens || 0)
  function appendFinalReview(j: Job) {
    if (!j.finalReview) return
    const starter = j.steps[0]
    const instruction =
      'Выполни одну итоговую приёмку. Сверь исходное задание и критерии с результатом в затронутых файлах и с приложенными проверками. Сначала используй готовые доказательства, перечитывай только нужные разделы. Не изменяй проект. Кратко перечисли критерии и факты. Начни итог с ПРИНЯТО только если результат подтверждён, иначе начни с БЛОКИРОВКА и укажи недостающее.'
    j.steps.push({
      id: starter.id,
      name: starter.name,
      roleId: starter.roleId,
      person: starter.person,
      provider: starter.provider,
      preferredModel: starter.preferredModel,
      write: false,
      ...(starter.skillRefs?.length ? { skillRefs: starter.skillRefs } : {}),
      finalReview: true,
      instruction,
      ...(starter.prompt
        ? {
            prompt: {
              schema: 1 as const,
              version: 'm67-final-review-v1',
              roleId: starter.prompt.roleId,
              roleName: starter.prompt.roleName,
              brief: 'Итоговая приёмка, только чтение',
              source: 'builtin' as const,
              hash: createHash('sha256').update(instruction).digest('hex'),
            },
          }
        : {}),
      after: j.steps.slice(1).map((_, index) => index + 1),
      status: 'В очереди',
      attempt: 0,
    })
  }
  const { work } = createExecution({
    db,
    active,
    activeRoots,
    isClosed: () => closed,
    project,
    run,
    verify,
    save,
    event,
    spent,
    appendFinalReview,
    prepareGraph,
    verifyAcceptanceActor(j, step) {
      const actor = catalog().find((r) => r.id === step.id),
        team = members(j.project)
      if (
        !actor ||
        !team?.includes(actor.id) ||
        actor.provider !== step.provider ||
        actor.preferredModel !== step.preferredModel ||
        actor.roleId !== step.roleId ||
        (step.acceptanceRole === 'tester'
          ? actor.id !== j.acceptance?.testerId || !acceptanceTester(actor)
          : step.acceptanceRole === 'developer'
            ? !developerRole(actor)
            : actor.write || (actor.roleId || actor.id) !== 'lead')
      )
        throw Error('Назначение или права сотрудника приёмки изменились. Автоматическая замена запрещена.')
    },
    settled(j, root, completed) {
      if (completed && root) enqueueGraph(j.project, root, 'task', j.id)
      refreshQueue.kick()
    },
  })
  function used() {
    return [...active.keys()].reduce((n, id) => n + (jobs.get(id)?.slots || 1), 0)
  }
  function checkGroup(group: Job[]) {
    if (authBusy()) throw new InputError('Дождитесь завершения авторизации OpenCode.')
    if (
      openCodeOnly &&
      group.some((j) =>
        [...j.steps, ...(j.plan?.pool || [])].some((s) => !isOpenCodeProvider(s.provider || j.provider)),
      )
    )
      throw Error(
        'Эта карточка использует прежний движок. Создайте новую задачу с сотрудниками OpenCode; история сохранена.',
      )
    const others = [...active.keys()].map((id) => ({ job: jobs.get(id)!, root: activeRoots.get(id)! }))
    // Waiting jobs reserve their project, not a model/concurrency slot. A valid answer can resume its own card.
    for (const job of jobs.values())
      if (job.status === waitingForAnswer && !group.some((j) => j.id === job.id) && !active.has(job.id)) {
        const root = store.projects.get(job.project)?.path
        if (root) others.push({ job, root })
      }
    if (used() + group.length > 4) throw Error('Одновременно можно выполнять до четырёх задач студии')
    for (const j of group) {
      const p = project(j.project),
        root = p.path
      if (gitLifecycle && pendingDiscard(root))
        throw Error('Сначала завершите начатое удаление неудачной Git-задачи без слияния.')
      if (gitLifecycle && p.gitWorkflow && !j.gitManaged)
        throw Error('Старая карточка не переведена на Git автоматически. Создайте новую задачу.')
      if (gitLifecycle && [...gitOperations.values()].some((other) => pathsOverlap(root, other)))
        throw Error('Дождитесь завершения Git-команды проекта.')
      if (
        (j.status !== waitingForAnswer && refreshQueue.reserved(root)) ||
        [...graphOperations.values()].some((other) => pathsOverlap(root, other))
      )
        throw Error('Дождитесь завершения операции Graphify проекта.')
      for (const { job: other, root: path } of others) {
        if (
          other.status !== waitingForAnswer &&
          !gitLifecycle &&
          !(j.steps.some((s) => s.write) || other.steps.some((s) => s.write))
        )
          continue
        let current: string
        try {
          current = project(other.project).path
        } catch {
          throw Error('Путь активного проекта недоступен. Сначала остановите задачу «' + other.title + '»')
        }
        if (relative(path, current) !== '' || pathsOverlap(root, path))
          throw Error(
            (gitLifecycle
              ? 'В проекте одновременно допускается одна задача. Выполните по очереди «'
              : 'Папки пересекаются и возможна запись. Выполните по очереди «') +
              other.title +
              '» и «' +
              j.title +
              '»',
          )
      }
      others.push({ job: j, root })
    }
  }
  function start(j: Job, onReady?: () => void) {
    if (authBusy()) throw new InputError('Дождитесь завершения авторизации OpenCode.')
    if (
      openCodeOnly &&
      [...j.steps, ...(j.plan?.pool || [])].some((s) => !isOpenCodeProvider(s.provider || j.provider))
    )
      throw Error(
        'Эта карточка использует прежний движок. Создайте новую задачу с сотрудниками OpenCode; история сохранена.',
      )
    const p = project(j.project),
      root = p.path
    if (gitLifecycle && j.gitManaged) {
      if (!p.gitWorkflow) throw Error('Git workflow проекта не включён.')
      try {
        j.git = prepareTaskBranch(root, j.id, j.git)
        save(j)
      } catch (e) {
        if (!jobs.has(j.id)) {
          j.status = 'Ошибка'
          j.error = redact((e as Error).message)
          save(j)
        }
        throw e
      }
    }
    onReady?.()
    j.status = 'В работе'
    j.error = undefined
    const controller = new AbortController()
    const readers = Math.max(1, j.steps.slice(1).filter((s) => !s.write).length)
    j.slots = j.plan?.approved ? Math.min(4 - used(), j.parallelism ?? 4, readers) : 1
    if (onReady) save(j)
    active.set(j.id, controller)
    activeRoots.set(j.id, root)
    event(j, 'task', j.title + ' · В работе', { session: '' })
    void work(j, controller)
  }
  function members(id: string): string[] | undefined {
    const row = db.prepare('SELECT data FROM studio_teams WHERE project=?').get(id)
    return row ? teamIds(JSON.parse(String(row.data))) : undefined
  }
  const effectiveRoles = () => [...roles.values()].map((r) => resolveRolePrompt(r))
  const effectiveAgents = () =>
    [...agents.values()].map((a) => resolveRolePrompt(a, a.roleId ? roles.get(a.roleId) : undefined))
  function catalog() {
    return workers(effectiveRoles(), effectiveAgents())
  }
  function validateTeam(ids: unknown): string[] {
    const all = catalog()
    if (
      !Array.isArray(ids) ||
      ids.length > 8 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !all.some((r) => r.id === id))
    )
      throw new InputError('Выберите до восьми разных агентов')
    return ids
  }
  function saveTeam(id: string, ids: string[]) {
    if (!store.projects.has(id)) throw Error('Проект не найден')
    db.prepare('INSERT OR REPLACE INTO studio_teams VALUES(?,?)').run(id, JSON.stringify(validateTeam(ids)))
    notify()
  }
  const jobContext = {
    db,
    roles,
    jobs,
    active,
    project,
    members,
    catalog,
    checkGroup,
    start,
    save,
    event,
    appendFinalReview,
    removeSupervision,
    spent,
    openCodeOnly,
    gitLifecycle,
    waitingProject,
    deleteJob(id: string) {
      db.prepare('DELETE FROM studio_jobs WHERE id=?').run(id)
      jobs.delete(id)
      notify()
    },
  }
  const catalogContext = { db, roles, agents, putRole, saveTeam, validateTeam, notify }
  function command(value: unknown, verifiedGraph?: GraphifyContext) {
    if (closed) throw Error('Сервер останавливается')
    const d = parseStudioCommand(value)
    switch (d.action) {
      case 'role':
        if (openCodeOnly) delete d.preferredModel
        return catalogCommand(d, catalogContext)
      case 'agent':
        if (openCodeOnly && !isOpenCodeProvider(d.provider))
          throw Error('Создавайте сотрудников только через OpenCode.')
        return catalogCommand(d, catalogContext)
      case 'deleteAgent':
      case 'team':
        return catalogCommand(d, catalogContext)
      case 'parallel':
        return parallelCommand(d, jobContext)
      case 'answerQuestion':
        return answerQuestionCommand(d, jobContext)
      case 'create':
      case 'plan':
      case 'estimate':
        return newJobCommand(d, { ...jobContext, verifiedGraph })
      default: {
        const result = existingJobCommand(d, jobContext)
        refreshQueue.kick()
        return result
      }
    }
  }
  function skillCommand(d: Record<string, unknown>) {
    if (d.action === 'list') return { skills: listSkills(db) }
    if (d.action === 'import') {
      if (d.confirm !== true) throw new InputError('Подтвердите импорт проверенного вами текста.')
      const skill = importSkill(db, d.markdown)
      notify()
      return { skill }
    }
    const ref = skillReference({ id: d.id, version: d.version, hash: d.hash })
    if (d.action === 'get') return { skill: getSkill(db, ref) || null }
    if (d.action === 'snapshot') {
      const job = typeof d.job === 'string' ? jobs.get(d.job) : undefined
      if (!job || job.project !== d.project || typeof d.workerId !== 'string')
        throw new InputError('Задача или исполнитель не найдены в проекте.')
      return { skill: frozenSkill(job, d.workerId, ref) || null }
    }
    if (d.action === 'delete') {
      if (d.confirm !== true) throw new InputError('Подтвердите удаление версии навыка.')
      deleteSkill(db, ref, [...roles.values(), ...agents.values()])
      notify()
      return { ok: true }
    }
    throw new InputError('Неизвестная команда навыков.')
  }
  async function graphLock<T>(id: string, fn: (root: string) => Promise<T>): Promise<T> {
    const p = project(id)
    if (graphBusy(id))
      throw new InputError('Проект занят задачей или операцией. Graphify доступен после завершения.')
    graphOperations.set(id, p.path)
    try {
      return await fn(p.path)
    } finally {
      graphOperations.delete(id)
      refreshQueue.kick()
      notify()
    }
  }
  async function checkedGraphStatus(id: string, root: string): Promise<GraphifyStatus> {
    const settings = graphSettings(db, id)
    if (!settings.enabled)
      return { ...settings, available: false, state: 'disabled', reason: 'Graphify выключен для проекта.' }
    if (!graphify)
      return { ...settings, available: false, state: 'unavailable', reason: 'Graphify adapter недоступен.' }
    const status = await graphify.status(id, root),
      context = readGraphContext(db, id)
    return { ...settings, ...status, ...(context ? { context } : {}) }
  }
  async function graphCommand(d: Record<string, unknown>) {
    if (typeof d.project !== 'string' || !store.projects.has(d.project))
      throw new InputError('Проект не найден.')
    const id = d.project
    if (d.action === 'snapshot') {
      const job = typeof d.job === 'string' ? jobs.get(d.job) : undefined
      if (!job || job.project !== id) throw new InputError('Задача не найдена в этом проекте.')
      const context = job.graphContext
      return { context: context?.text ? { ...graphSummary(context), text: context.text } : null }
    }
    if (d.action === 'status') {
      if (graphBusy(id))
        return {
          ...graphSettings(db, id),
          available: false,
          state: 'busy',
          reason: 'Проект занят, индекс сейчас не проверяется.',
        }
      if (!graphEnabled(db, id))
        return {
          ...graphSettings(db, id),
          available: false,
          state: 'disabled',
          reason: 'Graphify выключен для проекта.',
        }
      return graphLock(id, (root) => checkedGraphStatus(id, root))
    }
    if (d.confirm !== true) throw new InputError('Подтвердите действие Graphify.')
    if (d.action === 'enable') {
      if (typeof d.enabled !== 'boolean') throw new InputError('Укажите включение Graphify.')
      return graphLock(id, async (root) => {
        setGraphEnabled(db, id, d.enabled as boolean)
        return checkedGraphStatus(id, root)
      })
    }
    if (d.action === 'autoRefresh') {
      if (typeof d.enabled !== 'boolean') throw new InputError('Укажите режим автообновления Graphify.')
      setGraphAutoRefresh(db, id, d.enabled)
      if (!d.enabled) refreshQueue.cancel(id)
      notify()
      return graphSettings(db, id)
    }
    if (!graphEnabled(db, id)) throw new InputError('Сначала явно включите Graphify для проекта.')
    if (!graphify) throw new InputError('Graphify adapter недоступен.')
    if (d.action === 'build')
      return graphLock(id, async (root) => {
        const index = await refreshQueue.manual(id, root)
        return { ...graphSettings(db, id), ...index }
      })
    if (d.action === 'query') {
      const q = graphQuery(d.query),
        budget = d.budget === undefined ? 1000 : d.budget
      if (typeof budget !== 'number' || !Number.isInteger(budget) || budget < 500 || budget > 1500)
        throw new InputError('Лимит Graphify 500–1500 символов.')
      return graphLock(id, async (root) => ({
        context: saveGraphContext(db, id, await graphify.query(id, root, q, budget)),
      }))
    }
    throw new InputError('Неизвестная команда Graphify.')
  }
  async function verifyGraph(j: Job, root: string) {
    return !!(
      j.graphContext &&
      !j.graphContext.disabledAt &&
      graphEnabled(db, j.project) &&
      graphify &&
      (await graphify.verify(
        j.project,
        root,
        j.graphContext.indexDigest,
        j.git
          ? { baseBranch: j.git.baseBranch, baseCommit: j.git.baseCommit, taskBranch: j.git.taskBranch }
          : undefined,
      ))
    )
  }
  async function validateGraphRequest(d: Record<string, unknown>): Promise<GraphifyContext | undefined> {
    if (['create', 'plan', 'estimate'].includes(String(d.action)) && d.graphContextId !== undefined) {
      if (
        typeof d.project !== 'string' ||
        typeof d.graphContextId !== 'string' ||
        d.graphPolicy !== 'initial-orientation'
      )
        throw new InputError('Подтвердите актуальный контекст Graphify для начальной ориентации.')
      const id = d.project
      return graphLock(id, async (root) => {
        const current = readGraphContext(db, id)
        if (
          !current ||
          current.id !== d.graphContextId ||
          !graphify ||
          !(await graphify.verify(id, root, current.indexDigest))
        )
          throw new InputError(
            'Graphify: снимок отсутствует или устарел. Пересоберите и выберите запрос либо снимите вложение.',
          )
        return current
      })
    }
    if (d.confirm === true && ['run', 'replan', 'approve', 'parallel'].includes(String(d.action))) {
      const ids = d.action === 'parallel' && Array.isArray(d.ids) ? d.ids : [d.id]
      for (const id of ids) {
        const j = typeof id === 'string' ? jobs.get(id) : undefined
        if (j?.graphContext && !j.graphContext.usedAt && !j.graphContext.disabledAt) {
          await graphLock(j.project, async (root) => {
            if (!(await verifyGraph(j, root)))
              throw new InputError(
                'Graphify: снимок устарел до первого запуска. Создайте новый актуальный запрос/карточку или явно исключите Graphify.',
              )
          })
        }
      }
    }
  }
  async function prepareGraph(j: Job, root: string) {
    const context = j.graphContext
    if (!context || context.disabledAt) return ''
    if (await verifyGraph(j, root)) {
      context.lastState = 'ready'
      return graphPrompt(context)
    }
    context.lastState = 'stale'
    if (!context.usedAt)
      throw new InputError(
        'Graphify: снимок устарел до первого запроса. Явно исключите Graphify или создайте задачу с новым актуальным снимком.',
      )
    event(j, 'graph', 'Graphify · контекст устарел, пропущен', {
      text: 'Начальная карта больше не соответствует текущим исходникам. Продолжаем без неё согласно выбранному режиму.',
    })
    return ''
  }
  async function discardGitCommand(
    d: Record<string, unknown>,
  ): Promise<GitDiscardPreview | GitDiscardResult> {
    if (closed) throw Error('Сервер останавливается.')
    const previewOnly = d.action === 'discardPreview'
    if (!previewOnly && d.action !== 'discard') throw Error('Неизвестная Git-команда.')
    const allowed = previewOnly
      ? ['action', 'project', 'job']
      : ['action', 'project', 'job', 'confirm', 'revision']
    if (Object.keys(d).some((key) => !allowed.includes(key)))
      throw new InputError('Подтвердите только выбранную задачу и актуальный предварительный просмотр.')
    if (
      !previewOnly &&
      (d.confirm !== true || typeof d.revision !== 'string' || !/^[a-f0-9]{64}$/.test(d.revision))
    )
      throw new InputError('Подтвердите удаление без слияния после предварительного просмотра.')
    if (typeof d.project !== 'string' || !store.projects.has(d.project)) throw Error('Проект не найден.')
    const p = project(d.project)
    let job = typeof d.job === 'string' ? jobs.get(d.job) : undefined
    if (
      !gitLifecycle ||
      !p.gitWorkflow ||
      !job ||
      job.project !== p.id ||
      !job.gitManaged ||
      !job.git ||
      job.git.merged
    )
      throw Error('Нет подтверждённой несоединённой Git-ветки этой задачи.')
    if (
      !['Ошибка', 'Заблокировано', 'Прервано', 'Лимит токенов'].includes(job.status) ||
      job.question ||
      active.has(job.id) ||
      busy(p.id) ||
      authBusy() ||
      pendingDiscard(p.path, job.id)
    )
      throw Error(
        'Доступно только для неудачной остановленной задачи без активного выполнения, ожидания ответа, авторизации или Git/Graphify.',
      )
    if (
      db
        .prepare(
          "SELECT 1 FROM events WHERE project=? AND json_extract(data,'$.task')=? AND json_extract(data,'$.timing.outcome')='close-unconfirmed' LIMIT 1",
        )
        .get(p.id, job.id)
    )
      throw Error(
        'Завершение исполнителя ранее не подтверждено. Проверьте его процесс вручную перед удалением.',
      )
    gitOperations.set(p.id, p.path)
    try {
      const current = inspectTaskDiscard(p.path, job.id, job.git)
      const revision = createHash('sha256')
        .update(
          JSON.stringify([p.id, job.id, job.status, job.updated, current, job.git.discardPending || null]),
        )
        .digest('hex')
      if (previewOnly)
        return {
          job: job.id,
          project: p.id,
          taskBranch: current.taskBranch,
          taskHead: current.taskHead,
          baseBranch: current.baseBranch,
          baseHead: current.baseHead,
          paths: current.files.map(({ path, status }) => ({ path, status })),
          committedPaths: current.committedPaths,
          needsCommit: current.needsCommit,
          recoveryReady: current.recoveryReady,
          revision,
        }
      if (d.revision !== revision)
        throw new InputError('Предварительный просмотр устарел. Проверьте изменения и подтвердите заново.')
      // Persist each recovery phase before the next Git mutation. The clone
      // is installed in memory only after SQLite acknowledges the save.
      let retained = job
      const result = discardTask(p.path, retained.id, retained.git!, current, (git) => {
        const next = { ...retained, git }
        save(next)
        retained = next
      })
      // Git is now verified on the original clean base, recovery ref retained.
      // Archive the recovery pointer + delete only this card in one DB transaction.
      // Events (including model usage) are untouched except the audit event.
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('INSERT INTO studio_git_discarded(job,project,data) VALUES(?,?,?)').run(
          retained.id,
          p.id,
          JSON.stringify({
            job: retained.id,
            project: p.id,
            time: now(),
            status: retained.status,
            recoveryBranch: result.recoveryBranch,
            recoveryCommit: result.recoveryCommit,
            baseBranch: result.baseBranch,
            baseHead: current.baseHead,
            tokens: spent(retained),
          }),
        )
        event(
          retained,
          'git',
          'Git · задача удалена без слияния; восстановление: ' +
            result.recoveryBranch +
            ' @ ' +
            result.recoveryCommit.slice(0, 12),
          { session: '' },
        )
        if (
          db.prepare('DELETE FROM studio_jobs WHERE id=? AND project=?').run(retained.id, p.id).changes !== 1
        )
          throw Error('Карточка изменилась.')
        db.exec('COMMIT')
      } catch {
        try {
          db.exec('ROLLBACK')
        } catch {}
        throw Error(
          'Git: recovery ветка сохранена и база подтверждена, но карточка не удалена. Повторите актуальный предварительный просмотр.',
        )
      }
      jobs.delete(retained.id)
      return result
    } finally {
      gitOperations.delete(p.id)
      refreshQueue.kick()
      notify()
    }
  }
  async function gitCommand(d: Record<string, unknown>) {
    if (typeof d.project !== 'string' || !store.projects.has(d.project)) throw Error('Проект не найден.')
    const initial = store.projects.get(d.project)!
    if (d.action === 'status') return gitStatus(initial.path, !!initial.gitWorkflow, busy(initial.id))
    if (d.confirm !== true) throw Error('Подтвердите Git-команду.')
    if (!['enable', 'baseline', 'commit', 'merge', 'push'].includes(String(d.action)))
      throw Error('Неизвестная Git-команда.')
    const p = project(initial.id)
    if (pendingDiscard(p.path)) throw Error('Сначала завершите начатое удаление Git-задачи без слияния.')
    if (busy(p.id)) throw Error('Сначала завершите выполняющуюся задачу или Git-команду в этой папке.')
    gitOperations.set(p.id, p.path)
    let refreshed: { cause: 'commit' | 'merge'; task: string } | undefined
    try {
      if (d.action === 'enable') store.enableGit(p.id)
      else {
        if (!p.gitWorkflow) throw Error('Сначала включите Git workflow.')
        if (d.action === 'baseline') baselineCommit(p.path, d.files, d.message)
        else if (d.action === 'push')
          await pushBranch(p.path, {
            remote: d.remote,
            branch: d.branch,
            head: d.head,
            remoteUrl: d.remoteUrl,
          })
        else {
          const job = typeof d.job === 'string' ? jobs.get(d.job) : undefined
          if (!job || job.project !== p.id || !job.gitManaged || !job.git)
            throw Error('Нет подтверждённой Git-ветки этой задачи.')
          if (d.action === 'commit') {
            const hash = commitTask(p.path, job.git, d.message)
            event(job, 'git', 'Git · commit ' + hash.slice(0, 12))
            save(job)
            refreshed = { cause: 'commit', task: job.id }
          } else if (d.action === 'merge') {
            if (job.acceptance) {
              if (job.status !== 'Готово')
                throw Error('Сначала подтвердите успешную независимую приёмку задачи.')
              assertFreshAcceptance(job, p.path)
            }
            const hash = mergeTask(p.path, job.git, d.baseBranch, d.taskBranch)
            event(job, 'git', 'Git · merge ' + hash.slice(0, 12))
            save(job)
            refreshed = { cause: 'merge', task: job.id }
          }
        }
      }
    } finally {
      gitOperations.delete(p.id)
      if (refreshed) enqueueGraph(p.id, p.path, refreshed.cause, refreshed.task)
      refreshQueue.kick()
      notify()
    }
    return gitStatus(p.path, !!store.projects.get(p.id)?.gitWorkflow, false)
  }
  return {
    command,
    skillCommand,
    graphCommand,
    validateGraphRequest,
    gitCommand,
    discardGitCommand,
    validateTeam,
    saveTeam,
    busy,
    assertRemovable(id: string) {
      if (gitLifecycle && [...jobs.values()].some((j) => j.project === id && j.git && !j.git.merged))
        throw Error(
          'Сначала завершите Git-ветки задач: Merge или подтверждённое удаление неудачной задачи без слияния.',
        )
    },
    remove(id: string) {
      clearContext(db, id)
      for (const [k, j] of jobs) if (j.project === id) jobs.delete(k)
    },
    jobMemory(projectId: string, jobId: string) {
      const job = jobs.get(jobId)
      if (!job || job.project !== projectId) return undefined
      const memory = job.projectMemory
      return memory?.sections ? { ...memorySummary(memory), sections: { ...memory.sections } } : null
    },
    snapshot() {
      return {
        jobs: [...jobs.values()]
          .sort((a, b) => b.updated.localeCompare(a.updated))
          .map((j) =>
            j.projectMemory || j.skillSnapshots || j.graphContext
              ? {
                  ...j,
                  ...(j.projectMemory ? { projectMemory: memorySummary(j.projectMemory) } : {}),
                  ...(j.skillSnapshots ? { skillSnapshots: publicSkillSnapshots(j.skillSnapshots) } : {}),
                  ...(j.graphContext ? { graphContext: graphSummary(j.graphContext) } : {}),
                }
              : j,
          ),
        skills: listSkills(db),
        roles: effectiveRoles(),
        agents: effectiveAgents(),
        teams: Object.fromEntries(
          db
            .prepare('SELECT * FROM studio_teams')
            .all()
            .map((row) => [row.project, teamIds(JSON.parse(String(row.data)))]),
        ),
      }
    },
    close() {
      closed = true
      for (const c of active.values()) c.abort()
    },
    running: () => active.size + gitOperations.size + graphOperations.size + refreshQueue.queued(),
  }
}
