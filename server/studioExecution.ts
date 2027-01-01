import { randomUUID } from 'node:crypto'
import { relative } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Job, Project, Event, Stage } from '../shared.ts'
import type { execute } from './appServer.ts'
import { verifyStudio, isStudioProject } from './verifyStudio.ts'
import { nextBatch, plannedOpenCodeTarget, preparePlan, readOnlyAssignment, reportFor } from './planner.ts'
import { redact } from './projects.ts'
import { buildPrompt } from './economy.ts'
import { checkpoint, checkpointText } from './checkpoint.ts'
import { expectedEdit, requestedEdit } from './edit.ts'
import { projectContext } from './context.ts'
import { executeOpenCode, projectPath } from './opencode.ts'
import { isOpenCodeProvider } from '../shared.ts'
import { qaChecks } from './qaChecks.ts'
import { reviewModules } from './architecture.ts'

import { stageReport } from './stageReport.ts'
import { startStageActivity } from './stageActivity.ts'
import { verifyTaskBranch } from './gitWorkflow.ts'
import {
  authorStage,
  acceptanceDevelopers,
  assertFrozenTests,
  productDigest,
  testDigest,
  resetAcceptanceDevelopers,
  validAcceptanceResult,
  acceptanceRetryBlock,
  acceptanceProgressBlock,
} from './acceptanceWorkflow.ts'
import { managedTestPath, isAcceptanceTestPath } from './acceptanceScope.ts'
import { acceptanceAvailable, validateAcceptance, runAcceptance } from './testRunner.ts'
import { parseQuestion, createQuestion, waitingForAnswer, cancelPendingQuestion } from './questions.ts'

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
  prepareGraph?: (j: Job, root: string) => Promise<string>
  settled?: (j: Job, root: string | undefined, completed: boolean) => void
  verifyAcceptanceActor?: (j: Job, step: Stage) => void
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
    const provider = step.provider || j.provider
    const openCodeWorker = isOpenCodeProvider(provider)
    const emit = (type: string, title: string, extra: Partial<Event> = {}) =>
      event(j, type, title, extra, step)
    try {
      const p = project(j.project)
      const pinned = activeRoots.get(j.id)
      if (!pinned || relative(pinned, p.path) !== '') throw Error('Путь активного проекта изменён')
      if (signal.aborted || isClosed()) throw Error('Остановлено')
      let authorProduct: string | undefined, otherTests: string | undefined
      if (j.acceptance) {
        context.verifyAcceptanceActor?.(j, step)
        if (!acceptanceAvailable())
          throw Error('Профиль HTML/JS: защищённый браузерный исполнитель недоступен.')
        if (step.acceptanceRole === 'tester') {
          if (j.acceptance.sha256) throw Error('Независимые тесты уже зафиксированы; повтор автора запрещён.')
          authorProduct = productDigest(j, p.path)
          otherTests = testDigest(p.path, true)
          j.acceptance.status = 'authoring'
        } else if (step.acceptanceRole === 'developer') {
          assertFrozenTests(j, p.path)
          j.acceptance.status = 'implementing'
        }
      }
      if (!planning && j.plan?.approved && readOnlyAssignment(step.assignment)) step.write = false
      const clarificationFiles = step.status === waitingForAnswer ? step.files : undefined
      const ownCheckpoint = openCodeWorker
        ? step.reworkContext || (step.attempt && step.checkpoint ? checkpointText(step, 600) : undefined)
        : undefined
      Object.assign(step, {
        economy: openCodeWorker ? { sessionReuse: 'new', usageEvents: 0, missingUsageEvents: 0 } : undefined,
        reworkContext: ownCheckpoint,
        files: clarificationFiles,
        checks: undefined,
        authFailure: undefined,
        checkpoint: undefined,
        typeChecked: undefined,
        started: now(),
        ended: undefined,
        result: undefined,
        model: undefined,
        session: undefined,
        summary: openCodeWorker
          ? 'Подключение OpenCode'
          : localWorker
            ? 'Подключение к локальной Qwen'
            : kimiCodeWorker
              ? 'Подключение к Kimi Code'
              : kimiWorker
                ? 'Подключение к Kimi'
                : 'Подключение к Codex',
        attempt: step.attempt + 1,
        status: 'В работе',
      })
      startStageActivity(step, step.summary || 'Подготовка этапа')
      save(j)
      if (j.budget && spent(j) >= j.budget) {
        controller.abort('budget')
        throw Error('Лимит токенов')
      }
      const edit = openCodeWorker ? undefined : requestedEdit(j, step)
      const delegatedCheck = !!edit && !localWorker && !kimiWorker
      const reader = edit && (await import('./ollama.ts')).localFiles(p.path, delegatedCheck)
      async function checkTypes() {
        step.summary = 'Проверка типов TypeScript'
        startStageActivity(step, step.summary, 'test')
        emit('test', step.summary)
        save(j)
        const failure = await verify(signal)
        if (isClosed() || signal.aborted) throw Error('Остановлено')
        step.typeChecked = !failure
        step.checks = [...(step.checks || []), 'TypeScript — ' + (failure ? 'ошибка' : 'пройдено')]
        startStageActivity(step, failure ? 'Проверка типов не пройдена' : 'Проверка типов пройдена', 'test')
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
      const role = step.roleId || step.id
      const checksPage =
        j.steps.some((s) => s.files?.includes('index.html')) ||
        /index\.html|браузер|страниц[аыуе]|веб-интерфейс|\bhtml\b/i.test(
          [j.title, j.description, step.assignment].join(' '),
        )
      if (
        !planning &&
        checksPage &&
        step.acceptanceRole !== 'tester' &&
        (role === 'qa' || step.finalReview)
      ) {
        const qa = qaChecks(p.path)
        if (qa.checks.length) {
          step.checks = [...(step.checks || []), ...qa.checks]
          for (const check of qa.checks) emit('test', check)
        }
        if (qa.failure) {
          step.status = 'Заблокировано'
          step.ended = now()
          step.summary = step.result = 'БЛОКИРОВКА. ' + qa.failure
          emit('blocked', 'Ошибка синтаксиса до вызова модели', { text: step.result })
          return
        }
      }
      const query = [j.title, j.description, step.assignment, j.note].filter(Boolean).join('\n')
      const key = JSON.stringify([p.path, j.mode, query])
      const hint = openCodeWorker
        ? { text: '', files: 0, hits: 0, tools: [] }
        : (hints.get(key) ?? projectContext(db, p, query, j.mode || 'STANDARD'))
      if (step.write) hints.clear()
      else hints.set(key, hint)
      const graphText = openCodeWorker && context.prepareGraph ? await context.prepareGraph(j, p.path) : ''
      if (signal.aborted || isClosed()) throw Error('Остановлено')
      const built = buildPrompt(j, index, hint, delegatedCheck, graphText)
      j.optimization = [...(j.optimization || []), built.metrics].slice(-80)
      const prompt = built.prompt
      const baseReport = stageReport(j, step, p, controller, emit, context)
      let reportedContext = false
      const report = (s: Parameters<typeof baseReport>[0]) => {
        if (s.type === 'start' && !reportedContext && !signal.aborted && !isClosed()) {
          reportedContext = true
          const skills = j.skillSnapshots?.[step.id] || []
          if (graphText && j.graphContext) j.graphContext.usedAt ||= now()
          baseReport(s)
          if (openCodeWorker && skills.length)
            emit('skill', 'Навыки Studio · ' + skills.map((s) => s.id + '@' + s.version).join(', '))
          if (graphText && j.graphContext) emit('graph', 'Graphify · актуальный контекст передан')
          return
        }
        baseReport(s)
      }
      const options = {
        cwd: p.path,
        write: step.write && !delegatedCheck,
        prompt,
        report,
        signal,
        model: localWorker && !step.id.startsWith('agent:') ? undefined : step.preferredModel,
        simple: !!edit,
        edit,
      }
      const implementation =
        step.write && ['dev', 'fullstack', 'frontend', 'backend'].includes(step.roleId || step.id)
      const separateDocs = implementation && j.steps.some((s) => s.write && (s.roleId || s.id) === 'docs')
      // Resolve the exact approved one-file directive before invoking OpenCode.
      const targetFile =
        step.acceptanceRole === 'tester'
          ? managedTestPath
          : j.plan?.approved
            ? plannedOpenCodeTarget(step, j.provider)
            : undefined
      if (step.acceptanceRole === 'developer' && targetFile && isAcceptanceTestPath(targetFile))
        throw Error('Запрещена запись теста разработчиком.')
      if (targetFile !== undefined) projectPath(p.path, targetFile)
      let answer = openCodeWorker
        ? await executeOpenCode({
            ...options,
            provider,
            gitTask: j.gitManaged ? j.git : undefined,
            requiresUsage: !!j.budget,
            targetFile,
            protectAcceptance: step.acceptanceRole === 'developer',
          })
        : localWorker
          ? await (
              await import('./ollama.ts')
            ).executeLocal({
              ...options,
              planning,
              implementation,
              separateDocs,
              targetFile:
                j.plan?.approved && step.write
                  ? step.assignment?.match(/^Файл:[ \t]*([^\r\n]+)/i)?.[1].trim()
                  : undefined,
              pool: j.plan?.pool.map((r) => r.id),
            })
          : kimiCodeWorker
            ? await (await import('./kimicode.ts')).executeKimiCode({ ...options, mode: j.mode })
            : kimiWorker
              ? await (
                  await import('./kimi.ts')
                ).executeKimi({
                  ...options,
                  planning,
                  implementation,
                  separateDocs,
                  pool: j.plan?.pool.map((r) => r.id),
                })
              : await run(options)
      if (signal.aborted || isClosed()) throw Error('Остановлено')
      if (j.gitManaged && j.git) verifyTaskBranch(p.path, j.git)
      if (step.acceptanceRole === 'developer') assertFrozenTests(j, p.path)
      if (
        step.acceptanceRole === 'tester' &&
        (authorProduct !== productDigest(j, p.path) || otherTests !== testDigest(p.path, true))
      )
        throw Error('Тестировщик изменил код продукта или другие тесты; приёмка остановлена.')
      if (openCodeWorker) {
        const parsed = parseQuestion(answer)
        if (parsed.kind === 'question') {
          const q = createQuestion(j, index, parsed.data)
          if (q) {
            step.ended = now()
            step.status = j.status = waitingForAnswer
            step.result = step.summary = 'Ожидает ответа: ' + q.text
            j.error = undefined
            emit('question', 'Ожидает ответа · ' + step.name, { text: q.text })
            return
          }
          answer =
            'БЛОКИРОВКА. Повторный вопрос без нового основания или достигнут предел уточнений этапа (3).'
        } else if (parsed.kind === 'invalid') answer = 'БЛОКИРОВКА. OpenCode: некорректный запрос уточнения.'
      }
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
      if (step.write && step.files?.length) {
        for (const title of reviewModules(p.path, step.files)) report({ type: 'test', title })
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
        const plan = preparePlan(j, answer)
        for (const planned of plan.steps) {
          const target = plannedOpenCodeTarget(planned, j.provider)
          if (j.acceptance && target && isAcceptanceTestPath(target))
            throw Error('В плане разработчика запрещена запись тестов.')
          if (target !== undefined) projectPath(p.path, target)
        }
        step.result = plan.summary
        j.steps = j.acceptance
          ? [step, authorStage(j.acceptance), ...acceptanceDevelopers(plan.steps, true)]
          : [step, ...plan.steps]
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

      if (step.acceptanceRole === 'tester' && j.acceptance) {
        if (!step.files?.includes(managedTestPath) || step.files.some((f) => f !== managedTestPath))
          throw Error('Автор не подтвердил точную запись независимых тестов.')
        const valid = validateAcceptance(p.path)
        j.acceptance.sha256 = valid.sha256
        j.acceptance.count = valid.count
        j.acceptance.testDigest = testDigest(p.path)
        j.acceptance.status = 'baseline'
        emit(
          'test',
          'Независимые тесты зафиксированы · ' + valid.count + ' · SHA ' + valid.sha256.slice(0, 12),
        )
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
      delete step.reworkContext
      if (step.result || step.summary) step.checkpoint = checkpoint(step)
      save(j)
    }
  }
  function haltAcceptance(j: Job, reason: string) {
    const a = j.acceptance!
    a.status = 'blocked'
    a.stopReason = redact(reason).slice(0, 350)
    j.error = a.stopReason
    j.status = 'Заблокировано'
    event(j, 'blocked', 'Независимая приёмка остановлена', { text: a.stopReason, session: '' })
    save(j)
    return 'blocked' as const
  }
  async function acceptanceCheck(j: Job, controller: AbortController, phase: 'baseline' | 'verification') {
    const a = j.acceptance!,
      root = project(j.project).path,
      signal = controller.signal
    try {
      if (signal.aborted || isClosed()) {
        j.status = 'Прервано'
        return 'blocked' as const
      }
      assertFrozenTests(j, root)
      const digestBefore = productDigest(j, root)
      const noProgress = acceptanceProgressBlock(a, digestBefore)
      if (phase === 'verification' && noProgress) return haltAcceptance(j, noProgress)
      if (phase === 'verification' && a.attempts >= Math.min(5, a.maxAttempts))
        return haltAcceptance(j, 'Достигнут предел независимых проверок (5).')
      const attempt = phase === 'baseline' ? 0 : ++a.attempts
      a.status = phase === 'baseline' ? 'baseline' : 'testing'
      event(
        j,
        'test',
        phase === 'baseline'
          ? 'Независимая исходная проверка (RED)'
          : 'Независимая проверка · попытка ' + attempt + '/' + a.maxAttempts,
        {
          session: '',
          source: 'Студия · независимая приёмка',
          name: 'Studio',
          role: 'Приёмка',
          workerId: undefined,
          actionStatus: 'running',
        },
      )
      save(j)
      const result = await runAcceptance(root, a.sha256!, signal)
      if (signal.aborted || isClosed()) {
        j.status = 'Прервано'
        return 'blocked' as const
      }
      assertFrozenTests(j, root)
      const digestAfter = productDigest(j, root)
      if (digestBefore !== digestAfter)
        return haltAcceptance(j, 'Файлы продукта изменились во время независимой проверки.')
      if (!validAcceptanceResult(a, result))
        return haltAcceptance(j, 'Браузерный исполнитель не подтвердил структуру результата приёмки.')
      const previous = a.runs.filter((r) => r.phase === 'verification').at(-1)
      a.runs.push({ ...result, phase, attempt })
      event(
        j,
        'test',
        (phase === 'baseline' ? 'Исходная проверка' : 'Проверка ' + attempt + '/' + a.maxAttempts) +
          ' · ' +
          result.status,
        {
          text: result.summary,
          session: '',
          source: 'Студия · независимая приёмка',
          name: 'Studio',
          role: 'Приёмка',
          workerId: undefined,
          actionStatus:
            result.status === 'passed' ? 'completed' : result.status === 'failed' ? 'failed' : 'unverified',
        },
      )
      if (phase === 'baseline') {
        if (result.status === 'passed')
          return haltAcceptance(
            j,
            'Все тесты прошли до разработки. Они не показывают необходимое изменение: уточните критерии или создайте новую задачу.',
          )
        if (result.status !== 'failed')
          return haltAcceptance(j, 'Исходная приёмка недоступна или заблокирована: ' + result.summary)
        a.productDigest = digestAfter
        a.status = 'implementing'
        save(j)
        return 'continue' as const
      }
      if (result.status === 'passed') {
        a.status = 'passed'
        a.productDigest = digestAfter
        save(j)
        return 'passed' as const
      }
      if (result.status !== 'failed')
        return haltAcceptance(j, 'Независимая проверка не подтверждена: ' + result.summary)
      const blocked = acceptanceRetryBlock(a, digestAfter, result, previous)
      if (blocked) return haltAcceptance(j, blocked)
      if (j.budget && spent(j) >= j.budget) {
        j.status = 'Лимит токенов'
        j.error = 'Достигнут бюджет токенов; автоматическая доработка остановлена.'
        a.status = 'implementing'
        a.productDigest = digestAfter
        resetAcceptanceDevelopers(j)
        save(j)
        return 'blocked' as const
      }
      a.productDigest = digestAfter
      a.status = 'implementing'
      resetAcceptanceDevelopers(j)
      event(j, 'rework', 'Независимая проверка не прошла; целевая доработка прежними разработчиками', {
        text: result.summary,
        session: '',
      })
      save(j)
      return 'retry' as const
    } catch (e) {
      if (signal.aborted || isClosed()) {
        j.status = 'Прервано'
        return 'blocked' as const
      }
      return haltAcceptance(j, 'Независимая приёмка не подтверждена: ' + (e as Error).message)
    }
  }
  async function work(j: Job, controller: AbortController) {
    const hints: Hints = new Map()
    let completed = false
    try {
      while (!isClosed()) {
        if (j.acceptance && (!j.plan || j.plan.approved)) {
          const a = j.acceptance,
            author = j.steps.find((s) => s.acceptanceRole === 'tester')
          if (a.stopReason) {
            j.status = 'Заблокировано'
            return
          }
          if (author?.status === 'Завершён' && !a.runs.some((r) => r.phase === 'baseline')) {
            const baseline = await acceptanceCheck(j, controller, 'baseline')
            if (baseline === 'blocked') return
          }
          if (author?.status === 'Завершён' && j.steps.every((s) => s.status === 'Завершён')) {
            if (a.status === 'passed') break
            const result = await acceptanceCheck(j, controller, 'verification')
            if (result === 'blocked') return
            if (result === 'passed') break
            if (result === 'retry') continue
          }
        }
        let batch = nextBatch(j, j.slots || 1)
        // A single OpenCode stage can suspend this job. Never concurrently reserve two questions.
        if (batch.length > 1 && batch.some((i) => isOpenCodeProvider(j.steps[i].provider || j.provider)))
          batch = batch.slice(0, 1)
        if (!batch.length) break
        j.index = batch[0]
        await Promise.all(batch.map((i) => perform(j, i, controller, hints)))
        if (isClosed()) return
        const failed = batch.find((i) => j.steps[i].status !== 'Завершён')
        if (failed !== undefined || controller.signal.aborted) {
          j.index = failed ?? batch[0]
          const step = j.steps[j.index]
          const limited = j.steps.some((s) => s.status === 'Лимит токенов')
          if (controller.signal.aborted && j.question) {
            cancelPendingQuestion(j)
            event(j, 'questionCancelled', 'Вопрос отменён · ' + j.title, { session: '' })
          }
          j.status = limited ? 'Лимит токенов' : controller.signal.aborted ? 'Прервано' : step.status
          j.error =
            j.status === waitingForAnswer
              ? undefined
              : limited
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
        } else if (j.index === j.steps.length - 1) {
          if (!j.acceptance) break
        } else j.index++
      }
      if (isClosed()) return
      if (j.plan) j.plan.report = reportFor(j)
      const accepted = j.steps.at(-1)?.finalReview && j.steps.at(-1)?.status === 'Завершён'
      j.status = accepted ? 'Готово' : 'На проверке'
      if (accepted) event(j, 'done', 'Принято первым агентом · ' + j.title)
      else event(j, 'task', 'Ожидает приёмки · ' + j.title)
      completed = !controller.signal.aborted && j.steps.every((s) => s.status === 'Завершён')
    } finally {
      const root = activeRoots.get(j.id)
      active.delete(j.id)
      activeRoots.delete(j.id)
      delete j.slots
      save(j)
      if (!isClosed()) context.settled?.(j, root, completed)
    }
  }
  return { work }
}
