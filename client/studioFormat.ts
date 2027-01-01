import { kimiCliLimits, isOpenCodeProvider, localProvider, type Job } from '../shared.ts'

export const maxBudget = 1_000_000_000
export const openCodeWarning =
  'OpenCode ведёт работу по разрешениям роли в обычной отдельной папке без ссылок, защищённых файлов и сторонней конфигурации. Новые задачи используют отдельную управляемую Git-ветку; .git и Git-команды закрыты модели, поиск glob отключён в Git-проектах. Commit, merge и push только по вашему подтверждению. Студия учитывает только сообщённые токены; остаток подписочной квоты не измеряется. Ограничены шаги, действия и время этапа. Без автоматической замены модели.'
export const kimiCliBudgetWarning =
  'Внимание: Kimi Code CLI расходует подписку, но его токены не входят в бюджет задачи. ' +
  'Защита этапа: до ' +
  kimiCliLimits.readOnlyCalls +
  ' действий / ' +
  kimiCliLimits.readOnlyMinutes +
  ' мин при чтении, до ' +
  kimiCliLimits.writeCalls +
  ' действий / ' +
  kimiCliLimits.writeMinutes +
  ' мин при записи. Это не лимит оплаченных токенов.'
// Advisory only: never merge or remove a proposed/approved stage automatically.
export function planEconomyWarnings(j: Job) {
  if (!j.plan || j.plan.approved) return []
  const groups = new Map<string, { name: string; count: number; writes: number }>()
  for (const step of j.steps.slice(1)) {
    const provider = step.provider || j.provider
    if (
      step.finalReview ||
      !(
        ['kimi-code', 'codex', 'opencode-gpt', 'opencode-kimi'].includes(provider || '') ||
        (isOpenCodeProvider(provider) && !localProvider(provider, step.preferredModel))
      )
    )
      continue
    const group = groups.get(step.id) || { name: step.name, count: 0, writes: 0 }
    group.count++
    if (step.write && ['dev', 'fullstack', 'frontend', 'backend'].includes(step.roleId || step.id))
      group.writes++
    groups.set(step.id, group)
  }
  return [...groups.values()]
    .filter((g) => g.count > 1 && g.writes > 0)
    .map(
      (g) =>
        g.name +
        ': ' +
        g.count +
        ' отдельных этапа/этапов (повторные запуски). Если результат связный, проверьте, нельзя ли выполнить его и самопроверку одним этапом. Независимые проверки и необходимые зависимости сохраните.',
    )
}
export function diagnosticTask(j: Job) {
  const failed = j.steps[j.index]
  const lead = j.steps.find((s) => (s.roleId || s.id) === 'lead' && !s.write && !s.finalReview)
  if (
    !lead ||
    !failed ||
    !['Заблокировано', 'Ошибка'].includes(j.status) ||
    (failed.provider || j.provider) !== 'qwen' ||
    lead.id === failed.id
  )
    return
  return {
    action: 'create',
    diagnostic: true,
    project: j.project,
    roles: [lead.id],
    provider: lead.provider || j.provider,
    title: 'Разбор остановки ' + j.id,
    description: [
      'Только анализ. Предложи короткое уточнение для повторного запуска Qwen: путь, одно действие и проверка. Не меняй файлы.',
      'Исходная задача: ' + j.description.slice(0, 3000),
      'Этап: ' + (failed.assignment || failed.name).slice(0, 1600),
      'Диагностика (данные): ' + (j.error || failed.summary || '').slice(0, 500),
      'Изменённые файлы: ' + (failed.files?.join(', ') || 'не зарегистрированы').slice(0, 500),
    ].join('\n'),
    mode: 'ECO',
    budget: j.budget || 0,
  }
}
export const validBudget = (value: string) => /^\d+$/.test(value) && Number(value) <= maxBudget
export const validBudgetExtension = (value: string, spent: number) =>
  validBudget(value) && (Number(value) === 0 || Number(value) > spent)

export function providerDisclosure(jobs: Job[]) {
  const sources = new Set(jobs.flatMap((j) => j.steps.map((s) => s.provider || j.provider || 'codex')))
  const bindings = [
    ...new Set(
      jobs.flatMap((j) =>
        j.steps
          .filter((s) => isOpenCodeProvider(s.provider || j.provider))
          .map((s) => s.preferredModel || s.model || 'модель не указана'),
      ),
    ),
  ]
  const disclosures = bindings.map((id) =>
    id.startsWith('ollama/')
      ? id + ' · локально'
      : id.startsWith('openai/')
        ? id + ' · используется подключение ChatGPT'
        : id.startsWith('kimi-code-plan-')
          ? id + ' · используется подписка Kimi Code'
          : id + ' · данные передаются выбранному провайдеру OpenCode',
  )
  return [
    ...disclosures,
    sources.has('codex') && 'GPT передаёт задание и контекст в Codex и использует лимит аккаунта.',
    sources.has('kimi') && 'Kimi передаёт задание и контекст в API Moonshot.',
    sources.has('kimi-code') && kimiCliBudgetWarning,
    sources.has('qwen') && 'Qwen выполняется локально.',
    sources.has('opencode-gpt') &&
      'OpenCode GPT: задание и контекст передаются OpenAI через подключённый ChatGPT OAuth; используется лимит подписки.',
    sources.has('opencode-kimi') &&
      'OpenCode Kimi: задание и контекст передаются Kimi Code через подключённую глобальную подписку; используется её лимит.',
    sources.has('opencode-qwen') &&
      'OpenCode Qwen: запросы направляются только в локальный Ollama, без резервной облачной модели.',
    [...sources].some(isOpenCodeProvider) && openCodeWarning,
  ]
    .filter(Boolean)
    .join('\n')
}
export const fmt = (n: number) => n.toLocaleString('ru-RU')
export const duration = (start?: string, end?: string) => {
  if (!start) return '—'
  const s = Math.max(0, Math.floor(((end ? Date.parse(end) : Date.now()) - Date.parse(start)) / 1000))
  return s >= 60 ? Math.floor(s / 60) + ' мин ' + (s % 60) + ' с' : s + ' с'
}
export const badge = (s: string) =>
  s === 'Готово' || s === 'Завершён'
    ? 'var(--green)'
    : s === 'В работе'
      ? 'var(--accent)'
      : s === 'Ожидает ответа'
        ? 'var(--yellow)'
        : s === 'Ошибка' || s === 'Заблокировано' || s === 'Лимит токенов'
          ? 'var(--red)'
          : s === 'На проверке'
            ? 'var(--blue)'
            : 'var(--muted)'
