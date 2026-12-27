import { verifyStudio } from './verifyStudio.ts'
import { workers, teamIds } from '../workers.ts'
import { reportFor } from './planner.ts'
import { randomUUID } from 'node:crypto'
import { relative } from 'node:path'
import { execute } from './appServer.ts'
import { local, pathsOverlap } from './projects.ts'
import { checkpoint } from './checkpoint.ts'
import { clearContext } from './context.ts'
import type { createStore } from './store.ts'
import type { Job, Stage, StudioAgent, StudioRole, Event } from '../shared.ts'
import { loadRoleFiles } from './roleCatalog.ts'
import { parseStudioCommand } from './studioCommands.ts'
import { catalogCommand } from './studioCatalogCommands.ts'
import { newJobCommand, existingJobCommand, parallelCommand } from './studioJobs.ts'
import { createExecution } from './studioExecution.ts'
import { InputError } from './apiInput.ts'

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
  run = execute,
  verify = verifyStudio,
) {
  const { db } = store
  db.exec(
    'CREATE TABLE IF NOT EXISTS studio_roles(id TEXT PRIMARY KEY,data TEXT);CREATE TABLE IF NOT EXISTS studio_agents(id TEXT PRIMARY KEY,data TEXT);CREATE TABLE IF NOT EXISTS studio_jobs(id TEXT PRIMARY KEY,project TEXT REFERENCES projects(id) ON DELETE CASCADE,data TEXT);CREATE TABLE IF NOT EXISTS studio_teams(project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,data TEXT)',
  )
  const roles = new Map<string, StudioRole>(),
    agents = new Map<string, StudioAgent>(),
    jobs = new Map<string, Job>()
  const active = new Map<string, AbortController>()
  const activeRoots = new Map<string, string>()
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
    if (!current || (builtin && current.instruction === builtin.instruction)) putRole(role)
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
      source:
        (step.provider || j.provider) === 'qwen'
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
        if (step.status === 'В работе') {
          step.status = j.status
          step.ended = now()
          step.summary = 'Сервер перезапущен'
          step.checkpoint = checkpoint(step)
          event(j, 'stop', 'Сервер перезапущен', {}, step)
        }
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
  const busy = (id: string) => [...active.keys()].some((key) => jobs.get(key)?.project === id)
  const spent = (j: Job) => j.steps.reduce((n, s) => n + (s.tokens || 0), j.priorSupervisionTokens || 0)
  function appendFinalReview(j: Job) {
    if (!j.finalReview) return
    const starter = j.steps[0]
    j.steps.push({
      id: starter.id,
      name: starter.name,
      roleId: starter.roleId,
      person: starter.person,
      provider: starter.provider,
      preferredModel: starter.preferredModel,
      write: false,
      finalReview: true,
      instruction:
        'Выполни одну итоговую приёмку. Сверь исходное задание и критерии с результатом в затронутых файлах и с приложенными проверками. Сначала используй готовые доказательства, перечитывай только нужные разделы. Не изменяй проект. Кратко перечисли критерии и факты. Начни итог с ПРИНЯТО только если результат подтверждён, иначе начни с БЛОКИРОВКА и укажи недостающее.',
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
  })
  function used() {
    return [...active.keys()].reduce((n, id) => n + (jobs.get(id)?.slots || 1), 0)
  }
  function checkGroup(group: Job[]) {
    const others = [...active.keys()].map((id) => ({ job: jobs.get(id)!, root: activeRoots.get(id)! }))
    if (used() + group.length > 4) throw Error('Одновременно можно выполнять до четырёх задач студии')
    for (const j of group) {
      const root = project(j.project).path
      for (const { job: other, root: path } of others) {
        if (!(j.steps.some((s) => s.write) || other.steps.some((s) => s.write))) continue
        let current: string
        try {
          current = project(other.project).path
        } catch {
          throw Error('Путь активного проекта недоступен. Сначала остановите задачу «' + other.title + '»')
        }
        if (relative(path, current) !== '' || pathsOverlap(root, path))
          throw Error(
            'Папки пересекаются и возможна запись. Выполните по очереди «' +
              other.title +
              '» и «' +
              j.title +
              '»',
          )
      }
      others.push({ job: j, root })
    }
  }
  function start(j: Job) {
    const root = project(j.project).path
    j.status = 'В работе'
    j.error = undefined
    const controller = new AbortController()
    const readers = Math.max(1, j.steps.slice(1).filter((s) => !s.write).length)
    j.slots = j.plan?.approved ? Math.min(4 - used(), j.parallelism ?? 4, readers) : 1
    active.set(j.id, controller)
    activeRoots.set(j.id, root)
    event(j, 'task', j.title + ' · В работе', { session: '' })
    void work(j, controller)
  }
  function members(id: string): string[] | undefined {
    const row = db.prepare('SELECT data FROM studio_teams WHERE project=?').get(id)
    return row ? teamIds(JSON.parse(String(row.data))) : undefined
  }
  function catalog() {
    return workers([...roles.values()], [...agents.values()])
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
  }
  const catalogContext = { db, roles, agents, putRole, saveTeam, validateTeam, notify }
  function command(value: unknown) {
    if (closed) throw Error('Сервер останавливается')
    const d = parseStudioCommand(value)
    switch (d.action) {
      case 'role':
      case 'agent':
      case 'deleteAgent':
      case 'team':
        return catalogCommand(d, catalogContext)
      case 'parallel':
        return parallelCommand(d, jobContext)
      case 'create':
      case 'plan':
      case 'estimate':
        return newJobCommand(d, jobContext)
      default:
        return existingJobCommand(d, jobContext)
    }
  }
  return {
    command,
    validateTeam,
    saveTeam,
    busy,
    remove(id: string) {
      clearContext(db, id)
      for (const [k, j] of jobs) if (j.project === id) jobs.delete(k)
    },
    snapshot() {
      return {
        jobs: [...jobs.values()].sort((a, b) => b.updated.localeCompare(a.updated)),
        roles: [...roles.values()],
        agents: [...agents.values()],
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
    running: () => active.size,
  }
}
