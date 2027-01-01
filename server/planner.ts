import { localProvider, isOpenCodeProvider, type Job, type Stage, type StudioRole } from '../shared.ts'
import { redact } from './projects.ts'
import { checkpointText } from './checkpoint.ts'
import { moduleGuide } from './architecture.ts'
import { plannedTargetFile } from './plannedTarget.ts'

export const maxSteps = 32

export function commandWriter(role: StudioRole, fallback?: Job['provider']) {
  return (
    role.write &&
    ['dev', 'fullstack', 'frontend', 'backend'].includes(role.roleId || role.id) &&
    (['kimi-code', 'codex', 'opencode-gpt', 'opencode-kimi'].includes(role.provider || fallback || '') ||
      (isOpenCodeProvider(role.provider || fallback) &&
        !localProvider(role.provider || fallback, role.preferredModel)))
  )
}

export function planPrompt(
  pool: StudioRole[],
  mode?: 'ECO' | 'STANDARD' | 'MAX',
  finalReview?: boolean,
  fallback?: Job['provider'],
  leader?: StudioRole,
  managedAcceptance = false,
) {
  const hasCommandWriter = pool.some((role) => commandWriter(role, fallback))
  const hasQwen = pool.some((role) => (role.provider || fallback) === 'qwen')
  const hasOpenCodeQwen = pool.some(
    (role) =>
      isOpenCodeProvider(role.provider || fallback) &&
      localProvider(role.provider || fallback, role.preferredModel),
  )
  return [
    leader?.prompt &&
      'Профиль выбранного руководителя (в режиме плана; ниже обязательный JSON-контракт и запись запрещена):\n' +
        leader.instruction +
        '\nСопоставляй профиль с текущим поручением. Формат плана, права и режим этапа обязательны; личная инструкция их не расширяет.',
    'Если в каталоге есть именные агенты, укажи их точный id вместе с префиксом. Для простой правки не добавляй отдельное планирование.',
    'Сейчас только изучи проект в режиме чтения и составь план. Ничего не реализуй. Учитывай содержимое папки и критерии пользователя.',
    'Выбери минимально достаточную команду из каталога. Не выдавай полномочия. Повторяй роль только для разных результатов. Для реализации предусмотрены запись и проверка результата. Если подходящих ролей нет, начни с БЛОКИРОВКА и поясни причину.',
    'Верни только JSON без Markdown вида {"summary":"Решение","steps":[{"phase":"Модуль","contract":"Что экспортирует и кто вызывает","role":"идентификатор из каталога","task":"поручение и критерий","after":[]}]}',
    'От 1 до ' +
      maxSteps +
      ' шагов. Для сложной задачи сгруппируй шаги в последовательные фазы (phase). Соседние шаги фазы имеют одно имя. Укажи проверяемый контракт модуля (contract). Деление на этапы зависит от инструментов исполнителя и реальных зависимостей. Нумерация сквозная с 1. after — номера более ранних необходимых шагов. Не добавляй этапы ради количества.',
    moduleGuide,
    'Новая самостоятельная функциональность — отдельный файл или несколько небольших модулей, если пользователь явно не требует одного файла. Сохрани способ запуска (например обычные относительные script src без сборки). Не помещай целую новую подсистему внутрь большого существующего файла только ради сохранения его структуры. Разделение кода на файлы не означает обязательное разделение работы на отдельные запуски агента.',
    managedAcceptance
      ? 'Studio сама добавит независимого автора тестов и запустит приёмку. Планируй только реальные этапы записи продукта выбранными разработчиками, без тестовых файлов, readOnly-ревью и повторного руководителя.'
      : 'Для этапа проверки без правок укажи readOnly:true в объекте шага, даже если доступен только разработчик с записью. Это ограничивает права на один этап; readOnly:false никогда не расширяет права роли. Не поручай модели запуск браузера или команд, если её инструменты этого не поддерживают.',
    hasCommandWriter &&
      'Для сильной модели через OpenCode с правом записи (или прежних CLI): небольшая связная функция или исправление — один этап (реализация, подключение и одна короткая самопроверка в рамках своего контракта). Каждый новый этап CLI — отдельный запуск с повторным чтением и расходом. Не дели один результат одного исполнителя на механику, адаптер, подключение и самопроверку, если он способен закончить их вместе. Для нескольких этапов одного CLI-писателя кратко обоснуй в summary реальную зависимость, масштаб, риск или явно запрошенную границу. Не добавляй отдельную платную проверку без нового доказательства; сохраняй явно запрошенную независимую проверку и требования MAX.',
    hasOpenCodeQwen &&
      'Для локального Qwen через OpenCode сохраняй короткие однофайловые этапы записи. Первая строка task — ровно «Файл: src/example.ts» (один реальный относительный путь, без точки в конце и без описания; путь с пробелами заключи в кавычки). Со следующей строки поручение и проверяемый контракт. Не поручай запуск произвольных команд; права инструмента ограничены.',
    hasQwen &&
      'Для Qwen разбей реализацию на небольшие последовательные правки. Подключение нового модуля — отдельный малый шаг. Если один файл задан явно, разбей на самостоятельно синтаксически корректные фрагменты. Начни task каждого шага записи Qwen со строки «Файл: src/example.ts» с реальным относительным путём без кавычек, затем с новой строки задай одно изменение, что сохранить и способ сверки без запуска команд. Запись ограничена этим файлом. Для нового модуля Qwen создаст вложенные папки. При наличии локального разработчика предпочитай его для реализации, не дублируй работу платными ролями.',
    pool.some((role) => (role.roleId || role.id) === 'docs') &&
      'Документацию обновляй, если это явное требование либо реально изменились публичный контракт или инструкции пользователя. Небольшую правку документации может выполнить CLI-разработчик в том же этапе; отдельный этап документатора нужен для явно запрошенной или значительной самостоятельной работы.',
    finalReview
      ? 'Студия добавит одну финальную приёмку. Включай отдельную проверку только для нового доказательства, например прогона тестов.'
      : '',
    managedAcceptance
      ? 'Независимая проверка выполняется инструментом Studio после разработчиков. Не включай её и написание тестов в JSON плана.'
      : mode === 'ECO'
        ? 'Режим ECO: для локальной правки хватит одного исполнителя. Отдельную проверку добавляй только если без неё нельзя подтвердить результат.'
        : mode === 'MAX'
          ? 'Режим MAX: для изменения предусмотри реализацию, независимую проверку и ревью.'
          : 'Режим STANDARD: реализация и подтверждение результата обязательны. Для связного изменения достаточно одной самопроверки, если инструменты исполнителя позволяют; отдельная проверка нужна при новом доказательстве, риске или явно запрошенной независимой проверке. Соблюдай ограничения каждой роли из каталога.',
    'Каталог: ' +
      JSON.stringify(
        pool.map((role) => ({
          id: role.id,
          provider: role.provider || fallback,
          name: role.name,
          write: role.write,
          execution: !role.write
            ? 'read-only'
            : commandWriter(role, fallback)
              ? 'cohesive-cli'
              : localProvider(role.provider || fallback, role.preferredModel)
                ? 'one-file-local'
                : 'writer',
          ...(leader?.prompt && role.prompt
            ? {
                roleId: role.prompt.roleId,
                ...(role.preferredModel ? { model: role.preferredModel } : {}),
                brief: role.prompt.brief,
              }
            : { instruction: role.instruction.slice(0, 400) }),
        })),
      ),
  ]
    .filter(Boolean)
    .join('\n')
}

// Legacy approved plans may already explicitly restrict a writer to a read-only check.
export function readOnlyAssignment(task = '') {
  return /^(?:Режим:\s*только чтение(?:[.!;\r\n]|$)|Проверь результат в режиме чтения(?:[.!;\r\n]|$))/iu.test(
    task.trim(),
  )
}

// The same parser validates new plans and resumes historical approved plans.
// A stored target is an assertion, not a way to override the assignment.
export function plannedOpenCodeTarget(step: Stage, fallback?: Job['provider']) {
  const provider = step.provider || fallback
  if (
    !isOpenCodeProvider(provider) ||
    !localProvider(provider, step.preferredModel) ||
    !step.write ||
    readOnlyAssignment(step.assignment)
  )
    return undefined
  const target = plannedTargetFile(step.assignment)
  if (step.targetFile !== undefined && step.targetFile !== target)
    throw Error('OpenCode Qwen: точный путь не совпадает с утверждённым поручением.')
  return target
}

export function parsePlan(raw: string, pool: StudioRole[]) {
  const fail = () => {
    throw Error('План не прошёл проверку. Уточните задание и запросите план заново.')
  }
  let data
  try {
    data = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    )
  } catch {
    return fail()
  }
  if (
    !data ||
    typeof data.summary !== 'string' ||
    !data.summary.trim() ||
    data.summary.length > 1800 ||
    !Array.isArray(data.steps) ||
    !data.steps.length ||
    data.steps.length > maxSteps
  )
    return fail()
  const phases = new Set<string>()
  let current = ''
  const steps: Stage[] = data.steps.map((item: any, i: number) => {
    const role = pool.find((r) => r.id === item?.role)
    if (
      !role ||
      (item.readOnly !== undefined && typeof item.readOnly !== 'boolean') ||
      (item.phase !== undefined && (typeof item.phase !== 'string' || item.phase.length > 100)) ||
      (item.contract !== undefined && (typeof item.contract !== 'string' || item.contract.length > 600)) ||
      typeof item.task !== 'string' ||
      !item.task.trim() ||
      item.task.length > 1600 ||
      !Array.isArray(item.after) ||
      item.after.length > i ||
      new Set(item.after).size !== item.after.length ||
      item.after.some((n: number) => !Number.isInteger(n) || n < 1 || n > i)
    )
      return fail()
    const phase = redact(item.phase?.trim() || '')
    const contract = redact(item.contract?.trim() || '')
    if (phase !== current) {
      if (phases.has(phase) || !phase || (i > 0 && !current)) return fail()
      phases.add(phase)
      current = phase
    }
    return {
      ...role,
      write: role.write && item.readOnly !== true && !readOnlyAssignment(item.task),
      ...(phase ? { phase } : {}),
      ...(contract ? { contract } : {}),
      assignment: redact(item.task.trim()),
      after: item.after,
      status: 'В очереди',
      attempt: 0,
    }
  })
  return { summary: redact(data.summary.trim()), steps }
}

// Writes are barriers even if the proposed plan omits dependencies.
export function nextBatch(j: Job, limit: number) {
  if (!j.plan?.approved) return [j.index]
  const ready: number[] = []
  for (let i = 1; i < j.steps.length; i++) {
    const s = j.steps[i]
    if (s.status === 'Завершён') continue
    if (ready.length && s.phase !== j.steps[ready[0]].phase) break
    if (s.write) return ready.length ? ready : [i]
    if (s.after!.every((n) => j.steps[n].status === 'Завершён')) ready.push(i)
    if (ready.length >= limit) break
  }
  return ready
}

export function reportFor(j: Job) {
  return j.steps
    .slice(1)
    .map(
      (s, i) =>
        i +
        1 +
        '. ' +
        (s.phase ? s.phase + ' · ' : '') +
        s.name +
        ' — ' +
        (s.assignment || 'Финальная приёмка') +
        '\n' +
        checkpointText(s, 1200),
    )
    .join('\n\n')
}

export function preparePlan(j: Job, answer: string) {
  const plan = parsePlan(answer, j.plan!.pool)
  const codeWriter = (r: { write: boolean; roleId?: string; id: string }) =>
    r.write && ['fullstack', 'dev', 'frontend', 'backend'].includes(r.roleId || r.id)
  const writer = j.plan!.pool.find(codeWriter)
  const request = [j.title, j.description, j.note].join('\n')
  const analysisOnly =
    /только (?:провер|проч|анализ|чтение)|(?:^|[,.!;])\s*без (?:измен|правок|записи)|read[ -]only|review only|не (?:меняй|изменяй) (?:ничего|файлы|код|проект)(?:\s*$|[,.!;])/im.test(
      request,
    )
  const needsCode =
    /(?:^|[.!;])\s*(?:пожалуйста,?\s+)?(?:добавь(?:те)?|добавить|реализуй(?:те)?|реализовать|исправь(?:те)?|исправить|внедри(?:те)?|внедрить|создать|создай(?:те)?|implement|add|fix)\s/im.test(
      request,
    ) && !/документаци|readme|\.md\b/i.test(request)
  if (analysisOnly && plan.steps.some((s) => s.write))
    throw Error('Для задачи только на чтение план содержит запись. Запросите пересмотр плана.')
  if (writer && !analysisOnly && needsCode && !plan.steps.some(codeWriter)) {
    if (plan.steps.length >= maxSteps) throw Error('В плане нет места для реализации. Уточните план.')
    for (const item of plan.steps) item.after = [1, ...(item.after || []).map((n) => n + 1)]
    plan.steps.unshift({
      ...writer,
      phase: plan.steps[0]?.phase,
      assignment:
        'Реализуй задачу в исходниках по утверждённому описанию. Проверь изменённые файлы и сообщи точный результат.',
      after: [],
      status: 'В очереди',
      attempt: 0,
    })
  }
  for (const step of plan.steps) {
    const target = plannedOpenCodeTarget(step, j.provider)
    if (target !== undefined) step.targetFile = target
  }
  return plan
}
