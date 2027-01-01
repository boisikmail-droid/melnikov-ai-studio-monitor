import { openCodeProviders, localProvider, type StudioAgent, type StudioRole, type Job } from './shared.ts'
const legacyProviders = ['qwen', 'kimi', 'kimi-code', 'codex'] as const
export const providers = [...legacyProviders, ...openCodeProviders] as const
export type Provider = (typeof providers)[number]
export const sourceName: Record<Provider, string> = {
  qwen: 'Qwen',
  kimi: 'Kimi · API',
  'kimi-code': 'Kimi Code · CLI',
  codex: 'GPT',
  'opencode-gpt': 'OpenCode · GPT/Codex',
  'opencode-kimi': 'OpenCode · Kimi Code',
  'opencode-qwen': 'OpenCode · Ollama Qwen',
  opencode: 'OpenCode',
}
const names: Record<(typeof legacyProviders)[number], Record<string, string>> = {
  qwen: { lead: 'Амира', dev: 'Тимур', qa: 'Лейла', review: 'Рустам' },
  kimi: { lead: 'Кира', dev: 'Данияр', qa: 'Алина', review: 'Марсель' },
  'kimi-code': { lead: 'Арман', dev: 'Самат', qa: 'Вера', review: 'Григорий' },
  codex: { lead: 'Мирослав', dev: 'Ярослав', qa: 'Злата', review: 'Владимир' },
}
const fallback: Record<(typeof legacyProviders)[number], string> = {
  qwen: 'Азиз',
  kimi: 'Ким',
  'kimi-code': 'Айлин',
  codex: 'Дарья',
}
export function workers(roles: StudioRole[], custom: StudioAgent[] = []) {
  return [
    ...legacyProviders.flatMap((provider) =>
      roles.map((role) => {
        const person = names[provider][role.id] || fallback[provider] + ' · ' + role.id.slice(0, 4)
        return {
          ...role,
          preferredModel: provider === 'codex' ? role.preferredModel : undefined,
          id: provider + ':' + role.id,
          person,
          provider,
          roleId: role.id,
          name: person + ' · ' + role.name + ' · ' + sourceName[provider],
        }
      }),
    ),
    ...custom.map((agent) => ({
      ...agent,
      roleId: agent.roleId || agent.id,
      person: agent.person,
      name: agent.person + ' · ' + agent.name + ' · ' + sourceName[agent.provider],
    })),
  ]
}
export function taskProvider(roles: StudioRole[]): Provider {
  return (
    (
      [
        'opencode',
        'codex',
        'opencode-gpt',
        'kimi-code',
        'opencode-kimi',
        'kimi',
        'opencode-qwen',
        'qwen',
      ] as const
    ).find((p) => roles.some((r) => r.provider === p)) ?? 'qwen'
  )
}
export const initialTeam = ['qwen:lead', 'qwen:dev']
// A blocked local writer can resume its own assignment without repeating completed dependencies.
export function reworkStart(job: Job) {
  const step = job.steps[job.index]
  if (
    job.plan?.approved &&
    job.status === 'Заблокировано' &&
    step?.write &&
    localProvider(step.provider || job.provider, step.preferredModel)
  )
    return job.index
  return Math.max(
    job.plan ? 1 : 0,
    job.steps.findIndex((s) => s.write),
  )
}
export function channel(job: Job) {
  const sources = new Set<Provider>(
    (job.steps.map((s) => s.provider || job.provider || 'codex') as Provider[]) || ['codex'],
  )
  const list = [...sources]
  return list.length > 1
    ? list.map((s) => sourceName[s]).join(' + ')
    : sources.has('qwen')
      ? 'Qwen · локально'
      : sources.has('kimi-code')
        ? 'Kimi Code · CLI'
        : sources.has('kimi')
          ? 'Kimi · API'
          : sources.has('codex')
            ? 'GPT · Codex'
            : sourceName[list[0] || 'codex']
}
export const cloud = (job: Job) =>
  job.steps.some((s) => !localProvider(s.provider || job.provider || 'codex', s.preferredModel || s.model))
export function teamIds(ids: string[]) {
  return ids.map((id) => (id.includes(':') ? id : 'qwen:' + id))
}
