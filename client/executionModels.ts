import { isOpenCodeProvider, type Job, type Row, type StudioRole, type StudioProvider } from '../shared.ts'

export const modelAuth = (model: string | undefined) => {
  const provider = model?.split('/')[0]
  if (provider === 'ollama') return 'Локально · Ollama'
  if (provider === 'openai') return 'OpenAI · ChatGPT OAuth'
  if (provider === 'kimi-code-plan-global' || provider === 'kimi-code-plan-cn') return 'Kimi · подписка Code'
  return provider ? `${provider} · подключение OpenCode` : 'Модель не выбрана'
}
export const executable = (agent: StudioRole, fallback?: StudioProvider) =>
  agent.id.startsWith('agent:') && isOpenCodeProvider(agent.provider || fallback) && !!agent.preferredModel
export const executableJob = (job: Job) =>
  job.steps.length > 0 &&
  [...job.steps, ...(job.plan?.pool || [])].every(
    (s) => executable(s, job.provider) && s.preferredModel !== 'ollama/qwen3.5:9b',
  )
export const activeJob = (job: Pick<Job, 'status'>) => ['В работе', 'Остановка'].includes(job.status)
export const legacyJobReason =
  'Историческая задача: новый запуск недоступен. Создайте новую задачу с актуальным сотрудником OpenCode. История и файлы сохраняются.'

// Usage classification follows the actual observed model, not an employee role or legacy engine name.
export function isKimiEvent(e: Pick<Row, 'model' | 'source'>) {
  return (
    e.source === 'Студия · Kimi' ||
    e.source === 'Студия · Kimi Code' ||
    (!!e.source?.startsWith('Студия · OpenCode') &&
      (!!e.model?.startsWith('kimi-code-plan-') || e.source.includes('Kimi')))
  )
}
export function isGptEvent(e: Pick<Row, 'model' | 'source'>) {
  return (
    e.source === 'Студия · App Server' ||
    (!!e.source?.startsWith('Студия · OpenCode') &&
      (!!e.model?.startsWith('openai/') || e.source.includes('GPT')))
  )
}
