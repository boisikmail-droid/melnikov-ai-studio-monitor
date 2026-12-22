import { isStudioProject, verifyStudio } from './verifyStudio.ts'
import { workers, teamIds } from '../workers.ts'
import { nextBatch, parsePlan, reportFor } from './planner.ts'
import { randomUUID } from 'node:crypto'
import { relative, isAbsolute, sep, join } from 'node:path'
import fs from 'node:fs'
import { execute, type Signal } from './appServer.ts'
import { local, redact, ignored } from './projects.ts'
import { buildPrompt, estimates, integer, modes, preference, type Mode } from './economy.ts'
import { projectContext, clearContext } from './context.ts'
import { executeLocal } from './ollama.ts'
import { executeKimi } from './kimi.ts'
import { executeKimiCode } from './kimicode.ts'
import type { createStore } from './store.ts'
import type { Job, Stage, StudioAgent, StudioRole, Event } from '../shared.ts'
import { providers } from '../workers.ts'
import { loadRoleFiles, profileDirectory } from './roleCatalog.ts'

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
    instruction: 'Реализуй задачу целиком: при необходимости измени фронтенд и бекенд, проверь связанный сценарий и перечисли изменённые файлы.',
  },
  {
    id: 'docs',
    name: 'Документатор',
    write: true,
    instruction: 'Поддерживай AI-документацию проекта: обновляй AGENTS.md и документы в docs/ по фактическому состоянию, решениям и выполненным задачам. Не выдумывай сведения.',
  },
]
const now = () => new Date().toISOString()
const input = (x: unknown, max: number) => {
  if (typeof x !== 'string' || !x.trim() || x.length > max) throw Error('Проверьте длину и заполнение полей')
  return redact(x.trim())
}
function tomlString(value: string) {
  return JSON.stringify(value)
}
function saveAgentFile(agent: StudioAgent) {
  const dir = profileDirectory()
  fs.mkdirSync(dir, { recursive: true })
  const text = [
    `name = ${tomlString(agent.person)}`,
    `role = ${tomlString(agent.roleId || '')}`,
    `provider = ${tomlString(agent.provider)}`,
    `model = ${tomlString(agent.preferredModel || '')}`,
    `write = ${agent.write}`,
    `instructions = ${tomlString(agent.instruction)}`,
    '',
  ].join('\n')
  fs.writeFileSync(join(dir, agent.id.slice('agent:'.length) + '.toml'), text, { mode: 0o600 })
}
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
    if (!p || p.paused || p.archived || p.error || local(p.path) !== p.path)
      throw Error('Выберите доступный проект с включённым наблюдением')
    return p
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
  function readLimits(d: any) {
    const patch: Partial<Job> = {}
    if (d.mode !== undefined) {
      if (!modes.includes(d.mode)) throw Error('Выберите режим ECO, STANDARD или MAX')
      patch.mode = d.mode as Mode
    }
    if (d.budget !== undefined) patch.budget = integer(d.budget, 0, 1_000_000_000)
    if (d.parallelism !== undefined) patch.parallelism = integer(d.parallelism, 1, 4)
    return patch
  }
  function raiseBudget(j: Job, d: any) {
    const patch = readLimits(d)
    if (j.status === 'Лимит токенов') {
      const next = patch.budget ?? j.budget ?? 0
      if (next !== 0 && next <= spent(j))
        throw Error('Новый бюджет должен быть больше уже потраченных токенов')
      j.budget = next
    } else if (patch.budget !== undefined) j.budget = patch.budget
    if (patch.mode) j.mode = patch.mode
    if (patch.parallelism) j.parallelism = patch.parallelism
  }

  async function perform(j: Job, index: number, controller: AbortController) {
    const signal = controller.signal
    const step = j.steps[index],
      planning = !!j.plan && !j.plan.approved
    const localWorker = (step.provider || j.provider) === 'qwen'
    const kimiWorker = (step.provider || j.provider) === 'kimi'
    const kimiCodeWorker = (step.provider || j.provider) === 'kimi-code'
    const emit = (type: string, title: string, extra: Partial<Event> = {}) =>
      event(j, type, title, extra, step)
    try {
      const p = project(j.project)
      if (signal.aborted || closed) throw Error('Остановлено')
      Object.assign(step, {
        typeChecked: undefined,
        started: now(),
        ended: undefined,
        result: undefined,
        model: undefined,
        session: undefined,
        summary: localWorker
          ? 'Подключение к локальной Qwen'
          : kimiCodeWorker
            ? 'Подключение к Kimi Code'
            : kimiWorker
              ? 'Подключение к Kimi'
              : 'Подключение к Codex',
        attempt: step.attempt + 1,
        status: 'В работе',
      })
      save(j)
      if (j.budget && spent(j) >= j.budget) {
        controller.abort('budget')
        throw Error('Лимит токенов')
      }
      const hint = projectContext(
        db,
        { id: p.id, path: p.path },
        [j.title, j.description, step.assignment, j.note].filter(Boolean).join('\n'),
        j.mode || 'STANDARD',
      )
      const built = buildPrompt(j, index, hint)
      j.optimization = [...(j.optimization || []), built.metrics].slice(-80)
      const prompt = built.prompt
      let total = 0
      const prev: Record<string, number> = {}
      function report(s: Signal) {
        if (closed || (signal.aborted && s.type !== 'usage')) return
        if (s.type === 'start') {
          step.session = s.session
          step.model = s.model
          emit('start', 'Начало этапа · ' + step.name)
          emit('assignment', step.name + ' · ' + j.title, {
            text: step.assignment || step.instruction + '\n' + j.description,
          })
        } else if (s.type === 'usage') {
          if (s.total == null || s.total <= total) return
          const usage: Record<string, number> = {}
          for (const k of ['total', 'input', 'output', 'reasoning', 'cached'] as const) {
            const v = s[k]
            if (v != null && v >= (prev[k] || 0)) {
              usage[k] = v - (prev[k] || 0)
              prev[k] = v
            }
          }
          step.tokens = (step.tokens || 0) + s.total - total
          total = s.total
          if (localWorker)
            emit('usage', 'Локальные токены Qwen', {
              localUsage: { input: usage.input || 0, output: usage.output || 0, total: usage.total },
            })
          else emit('usage', 'Расход токенов', { usage })
          if (j.budget && spent(j) >= j.budget && !signal.aborted) controller.abort('budget')
        } else if (s.type === 'file' && s.file) {
          const file = isAbsolute(s.file) ? relative(p.path, s.file) : s.file
          if (!file.startsWith('..') && !isAbsolute(file) && !ignored.test(file))
            emit('file', s.title, { file })
        } else
          emit(
            s.type,
            s.type === 'message' ? 'Ход работы' : s.title,
            s.type === 'message' ? { text: s.title } : {},
          )
        if (s.type !== 'usage') step.summary = s.title
        save(j)
      }
      const options = {
        cwd: p.path,
        write: step.write,
        prompt,
        report,
        signal,
        model: step.preferredModel,
      }
      let answer = localWorker
        ? await executeLocal({
            ...options,
            planning,
            implementation: step.write && (step.roleId || step.id) === 'dev',
            pool: j.plan?.pool.map((r) => r.id),
          })
        : kimiCodeWorker
          ? await executeKimiCode(options)
          : kimiWorker
            ? await executeKimi({
                ...options,
                planning,
                implementation: step.write && (step.roleId || step.id) === 'dev',
                pool: j.plan?.pool.map((r) => r.id),
              })
            : await run(options)
      if (signal.aborted || closed) throw Error('Остановлено')
      if (step.write && isStudioProject(p.path) && !/^\s*[*#\s]*БЛОКИРОВКА/i.test(answer)) {
        step.summary = 'Проверка типов TypeScript'
        emit('test', step.summary)
        save(j)
        const failure = await verify(signal)
        if (closed || signal.aborted) throw Error('Остановлено')
        step.typeChecked = !failure
        if (failure)
          answer = 'БЛОКИРОВКА. Проверка типов не пройдена. ' + failure + '\nОтчёт исполнителя: ' + answer
        else emit('test', 'Проверка типов пройдена')
      }
      const verdict = /^\s*[*#\s]*ПРИНЯТО(?=$|[\s.,!:*—-])/iu
      if (step.finalReview && !verdict.test(answer) && !/^\s*[*#\s]*БЛОКИРОВКА/i.test(answer))
        answer = 'БЛОКИРОВКА. Приёмщик не подтвердил критерии.\n' + answer
      const blocked = /^\s*[*#\s]*БЛОКИРОВКА/i.test(answer)
      if (planning && !blocked) {
        const plan = parsePlan(answer, j.plan!.pool)
        const writer = j.plan!.pool.find((role) => role.write)
        if (writer && !plan.steps.some((item) => item.write)) {
          plan.steps.push({
            ...writer,
            assignment:
              'Реализуй задачу в исходниках по утверждённому описанию. Проверь изменённые файлы и сообщи точный результат.',
            after: plan.steps.length ? [plan.steps.length] : [],
            status: 'В очереди',
            attempt: 0,
          })
        }
        step.result = plan.summary
        j.steps = [step, ...plan.steps]
        appendFinalReview(j)
        j.plan!.revision = randomUUID()
      } else step.result = redact(answer)
      step.ended = now()
      emit('reply', 'Отчёт · ' + step.name, { text: step.result })
      if (blocked) {
        step.status = 'Заблокировано'
        step.summary = step.result.slice(0, 350)
        emit('blocked', 'Нужна доработка')
        return
      }

      step.status = 'Завершён'
      emit('finish', 'Завершён этап · ' + step.name)
    } catch (e) {
      if (closed) return
      const limited = signal.reason === 'budget'
      step.ended = now()
      step.status = limited ? 'Лимит токенов' : signal.aborted ? 'Прервано' : 'Ошибка'
      step.summary = limited
        ? 'Достигнут бюджет токенов'
        : signal.aborted
          ? 'Остановлено'
          : redact((e as Error).message).slice(0, 350)
      if (limited) emit('limits', 'Достигнут бюджет токенов', { text: step.summary })
      else if (!signal.aborted) emit('error', 'Ошибка запуска', { text: step.summary })
      emit(
        'stop',
        limited ? 'Остановлено по бюджету' : signal.aborted ? 'Остановлено пользователем' : 'Этап прерван',
      )
    } finally {
      save(j)
    }
  }
  async function work(j: Job, controller: AbortController) {
    try {
      while (!closed) {
        const batch = nextBatch(j, j.slots || 1)
        if (!batch.length) break
        j.index = batch[0]
        await Promise.all(batch.map((i) => perform(j, i, controller)))
        if (closed) return
        const failed = batch.find((i) => j.steps[i].status !== 'Завершён')
        if (failed !== undefined || controller.signal.aborted) {
          j.index = failed ?? batch[0]
          const step = j.steps[j.index]
          const limited = j.steps.some((s) => s.status === 'Лимит токенов')
          j.status = limited ? 'Лимит токенов' : controller.signal.aborted ? 'Прервано' : step.status
          j.error = limited
            ? 'Достигнут бюджет токенов. Увеличьте бюджет, чтобы продолжить.'
            : controller.signal.aborted
              ? undefined
              : step.summary
          return
        }
        if (j.plan) {
          if (!j.plan.approved) {
            j.status = 'На утверждении'
            event(j, 'decision', 'Утвердите план · ' + j.title, { session: '' })
            return
          }
        } else if (j.index === j.steps.length - 1) break
        else j.index++
      }
      if (closed) return
      if (j.plan) j.plan.report = reportFor(j)
      const accepted = j.steps.at(-1)?.finalReview && j.steps.at(-1)?.status === 'Завершён'
      j.status = accepted ? 'Готово' : 'На проверке'
      if (accepted) event(j, 'done', 'Принято первым агентом · ' + j.title)
      else event(j, 'task', 'Ожидает приёмки · ' + j.title)
    } finally {
      active.delete(j.id)
      delete j.slots
      save(j)
    }
  }
  function used() {
    return [...active.keys()].reduce((n, id) => n + (jobs.get(id)?.slots || 1), 0)
  }
  function checkGroup(group: Job[]) {
    const others = [...active.keys()].map((id) => jobs.get(id)!)
    if (used() + group.length > 4) throw Error('Одновременно можно выполнять до четырёх задач студии')
    for (const j of group) {
      const root = project(j.project).path.toLowerCase() + sep
      for (const other of others) {
        const path = store.projects.get(other.project)!.path.toLowerCase() + sep
        if (
          (root.startsWith(path) || path.startsWith(root)) &&
          (j.steps.some((s) => s.write) || other.steps.some((s) => s.write))
        )
          throw Error(
            'Папки пересекаются и возможна запись. Выполните по очереди «' +
              other.title +
              '» и «' +
              j.title +
              '»',
          )
      }
      others.push(j)
    }
  }
  function start(j: Job) {
    j.status = 'В работе'
    j.error = undefined
    const controller = new AbortController()
    const readers = Math.max(1, j.steps.slice(1).filter((s) => !s.write).length)
    j.slots =
      j.plan?.approved ? Math.min(4 - used(), j.parallelism ?? 4, readers) : 1
    active.set(j.id, controller)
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
      throw Error('Выберите до восьми разных агентов')
    return ids
  }
  function saveTeam(id: string, ids: string[]) {
    if (!store.projects.has(id)) throw Error('Проект не найден')
    db.prepare('INSERT OR REPLACE INTO studio_teams VALUES(?,?)').run(id, JSON.stringify(validateTeam(ids)))
    notify()
  }
  function command(d: any) {
    if (closed) throw Error('Сервер останавливается')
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
    if (d.action === 'role') {
      if (d.id && !roles.has(d.id)) throw Error('Нет роли')
      const preferredModel = preference(d.preferredModel)
      const r: StudioRole = {
        id: d.id || randomUUID(),
        name: input(d.name, 48),
        instruction: input(d.instruction, 12000),
        write: d.write === true,
        ...(preferredModel ? { preferredModel } : {}),
      }
      putRole(r)
      notify()
      return { id: r.id }
    }
    if (d.action === 'agent') {
      const source = roles.get(typeof d.roleId === 'string' ? d.roleId : '')
      if (!source) throw Error('Выберите роль из каталога')
      if (!providers.includes(d.provider)) throw Error('Выберите доступный движок')
      const person = input(d.person, 64)
      if (d.id !== undefined && !agents.has(d.id)) throw Error('Агент не найден')
      const id = d.id ?? 'agent:' + randomUUID()
      const model = preference(d.model)
      const agent: StudioAgent = {
        id,
        person,
        name: source.name,
        roleId: source.id,
        instruction: input(typeof d.instruction === 'string' && d.instruction.trim() ? d.instruction : source.instruction, 12000),
        write: source.write,
        provider: d.provider,
        ...(model ? { preferredModel: model } : {}),
      }
      db.prepare('INSERT OR REPLACE INTO studio_agents VALUES(?,?)').run(id, JSON.stringify(agent))
      agents.set(id, agent)
      saveAgentFile(agent)
      notify()
      return { id }
    }
    if (d.action === 'deleteAgent') {
      if (typeof d.id !== 'string' || !agents.has(d.id)) throw Error('Агент не найден')
      db.prepare('DELETE FROM studio_agents WHERE id=?').run(d.id)
      agents.delete(d.id)
      fs.rmSync(join(profileDirectory(), d.id.slice('agent:'.length) + '.toml'), { force: true })
      for (const row of db.prepare('SELECT project,data FROM studio_teams').all()) {
        const ids = JSON.parse(String(row.data)).filter((id: string) => id !== d.id)
        db.prepare('UPDATE studio_teams SET data=? WHERE project=?').run(JSON.stringify(ids), row.project)
      }
      notify()
      return { ok: true }
    }
    if (d.action === 'team') {
      saveTeam(d.project, validateTeam(d.roles))
      return { ok: true }
    }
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
          [...allowed.values()].sort(
            (a, b) => Number(a.provider === 'codex') - Number(b.provider === 'codex'),
          ),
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
      if (d.provider !== undefined && !providers.includes(d.provider))
        throw Error('Неизвестный исполнитель')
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
      Object.assign(j, readLimits(d))
      if (d.finalReview !== undefined && typeof d.finalReview !== 'boolean')
        throw Error('Проверьте настройку финальной приёмки')
      j.finalReview = d.finalReview === true || undefined
      if (named || j.provider === 'qwen' || j.provider === 'kimi') j.parallelism = 1
      if (d.action === 'plan') {
        if (d.confirm !== true) throw Error('Подтвердите анализ проекта')
        const leader = d.planner !== undefined
          ? allowed.get(d.planner)
          : named ? pool.find((r) => r.roleId === 'lead') : roles.get('lead')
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
        raiseBudget(j, d)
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
          step.status = 'В очереди'
          delete step.result
          delete step.ended
          delete step.started
          delete step.session
          delete step.summary
        }
        event(j, 'rework', 'Возврат · ' + j.title, { session: '' })
      }
      raiseBudget(j, d)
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
