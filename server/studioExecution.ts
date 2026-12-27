import { randomUUID } from 'node:crypto'
import { relative, isAbsolute } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Job, Project, Event, Stage } from '../shared.ts'
import { execute, type Signal } from './appServer.ts'
import { verifyStudio, isStudioProject } from './verifyStudio.ts'
import { nextBatch, parsePlan, reportFor } from './planner.ts'
import { redact, ignored } from './projects.ts'
import { buildPrompt } from './economy.ts'
import { checkpoint } from './checkpoint.ts'
import { expectedEdit, requestedEdit } from './edit.ts'
import { projectContext } from './context.ts'
import { executeLocal, localFiles } from './ollama.ts'
import { executeKimi } from './kimi.ts'
import { executeKimiCode } from './kimicode.ts'

type Context = {
  db: DatabaseSync
  active: Map<string, AbortController>
  activeRoots: Map<string, string>
  isClosed: () => boolean
  project: (id: string) => Project
  run: typeof execute
  verify: typeof verifyStudio
  save: (j: Job) => void
  event: (j: Job, type: string, title: string, extra?: Partial<Event>, step?: Stage) => void
  spent: (j: Job) => number
  appendFinalReview: (j: Job) => void
}
const now = () => new Date().toISOString()

export function createExecution(context: Context) {
  const { db, active, activeRoots, isClosed, project, run, verify, save, event, spent, appendFinalReview } =
    context
  type Hints = Map<string, ReturnType<typeof projectContext>>
  async function perform(j: Job, index: number, controller: AbortController, hints: Hints) {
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
      const pinned = activeRoots.get(j.id)
      if (!pinned || relative(pinned, p.path) !== '') throw Error('Путь активного проекта изменён')
      if (signal.aborted || isClosed()) throw Error('Остановлено')
      Object.assign(step, {
        files: undefined,
        checks: undefined,
        checkpoint: undefined,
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
      const edit = requestedEdit(j, step)
      const delegatedCheck = !!edit && !localWorker && !kimiWorker
      const reader = edit && localFiles(p.path, delegatedCheck)
      async function checkTypes() {
        step.summary = 'Проверка типов TypeScript'
        emit('test', step.summary)
        save(j)
        const failure = await verify(signal)
        if (isClosed() || signal.aborted) throw Error('Остановлено')
        step.typeChecked = !failure
        step.checks = [...(step.checks || []), 'TypeScript — ' + (failure ? 'ошибка' : 'пройдено')]
        if (!failure) emit('test', 'Проверка типов пройдена')
        return failure
      }
      let expected: string | undefined
      if (edit && reader) {
        const before = reader.read(edit.file)
        expected = expectedEdit(before, edit)
        if (before === expected) {
          step.checks = ['Целевая строка найдена один раз, исходная отсутствует']
          const failure = isStudioProject(p.path) && (await checkTypes())
          if (failure) throw Error('Проверка типов не пройдена. ' + failure)
          if (reader.read(edit.file) !== expected) throw Error('Файл изменился во время проверки')
          step.result = step.summary =
            'Строка уже установлена в ' + edit.file + '. Запись и вызов модели не требуются.'
          step.ended = now()
          step.status = 'Завершён'
          emit('reply', 'Локальная проверка', { text: step.result })
          emit('finish', 'Повторная запись не требуется')
          return
        }
        if (delegatedCheck) reader.act('read', edit.file, '', edit.find)
      }
      const query = [j.title, j.description, step.assignment, j.note].filter(Boolean).join('\n')
      const key = JSON.stringify([p.path, j.mode, query])
      const hint = hints.get(key) ?? projectContext(db, p, query, j.mode || 'STANDARD')
      if (step.write) hints.clear()
      else hints.set(key, hint)
      const built = buildPrompt(j, index, hint, delegatedCheck)
      j.optimization = [...(j.optimization || []), built.metrics].slice(-80)
      const prompt = built.prompt
      let total = 0
      const prev: Record<string, number> = {}
      function report(s: Signal) {
        if (isClosed() || (signal.aborted && s.type !== 'usage')) return
        const check = s.check || (s.type === 'test' ? s.title : '')
        if (check) step.checks = [...(step.checks || []), redact(check).slice(0, 180)].slice(-20)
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
          const file = (isAbsolute(s.file) ? relative(p.path, s.file) : s.file).replaceAll('\\', '/')
          if (
            !file.split('/').includes('..') &&
            !isAbsolute(file) &&
            !ignored.test(file) &&
            redact(file) === file
          ) {
            step.files = [...new Set([...(step.files || []), file])]
            emit('file', s.title, { file })
          }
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
        write: step.write && !delegatedCheck,
        prompt,
        report,
        signal,
        model: step.preferredModel,
        simple: !!edit,
        edit,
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
      if (signal.aborted || isClosed()) throw Error('Остановлено')
      if (delegatedCheck && edit && reader && !/^\s*[*#\s]*БЛОКИРОВКА/i.test(answer)) {
        if (/^ПОДТВЕРЖДАЮ ЗАМЕНУ\.?$/iu.test(answer.trim()) && !step.files?.length) {
          reader.act('replace', edit.file, edit.text, edit.find)
          report({ type: 'file', title: 'Изменение файла', file: edit.file })
          answer = 'Заменена одна строка в ' + edit.file
        } else {
          answer = 'БЛОКИРОВКА. Исполнитель не подтвердил точную замену.'
        }
      }
      if (edit && reader && !/^\s*[*#\s]*БЛОКИРОВКА/i.test(answer)) {
        if (reader.read(edit.file) !== expected || step.files?.some((file) => file !== edit.file)) {
          answer = 'БЛОКИРОВКА. Изменения не соответствуют точной замене одной строки.'
        } else {
          step.files = [edit.file]
          step.checks = [...(step.checks || []), 'Содержимое файла сверено полностью, заменена одна строка']
          emit('test', 'Подтверждена точная замена строки')
        }
      }
      if (step.write && isStudioProject(p.path) && !/^\s*[*#\s]*БЛОКИРОВКА/i.test(answer)) {
        const failure = await checkTypes()
        if (failure)
          answer = 'БЛОКИРОВКА. Проверка типов не пройдена. ' + failure + '\nОтчёт исполнителя: ' + answer
        else if (edit && reader && reader.read(edit.file) !== expected)
          answer = 'БЛОКИРОВКА. Файл изменился во время проверки.'
      }
      const accepted =
        /^\s*[*#\s]*ПРИНЯТО\**(?:[.!]|\s*$|\r?\n)/iu.test(answer) &&
        !/БЛОКИРОВКА|частично|не принято/iu.test(answer)
      if (step.finalReview && !accepted && !/^\s*[*#\s]*БЛОКИРОВКА/i.test(answer))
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
      if (isClosed()) return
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
      if (step.result || step.summary) step.checkpoint = checkpoint(step)
      save(j)
    }
  }
  async function work(j: Job, controller: AbortController) {
    const hints: Hints = new Map()
    try {
      while (!isClosed()) {
        const batch = nextBatch(j, j.slots || 1)
        if (!batch.length) break
        j.index = batch[0]
        await Promise.all(batch.map((i) => perform(j, i, controller, hints)))
        if (isClosed()) return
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
      if (isClosed()) return
      if (j.plan) j.plan.report = reportFor(j)
      const accepted = j.steps.at(-1)?.finalReview && j.steps.at(-1)?.status === 'Завершён'
      j.status = accepted ? 'Готово' : 'На проверке'
      if (accepted) event(j, 'done', 'Принято первым агентом · ' + j.title)
      else event(j, 'task', 'Ожидает приёмки · ' + j.title)
    } finally {
      active.delete(j.id)
      activeRoots.delete(j.id)
      delete j.slots
      save(j)
    }
  }
  return { work }
}
