import type { StudioAgent, StudioRole, Job } from './shared.ts'
export const providers = ['qwen', 'kimi', 'kimi-code', 'codex'] as const
export type Provider = (typeof providers)[number]
export const sourceName: Record<Provider, string> = {
  qwen: 'Qwen',
  kimi: 'Kimi · API',
  'kimi-code': 'Kimi Code · CLI',
  codex: 'GPT',
}
const names: Record<Provider, Record<string, string>> = {
  qwen: { lead: 'Амира', dev: 'Тимур', qa: 'Лейла', review: 'Рустам' },
  kimi: { lead: 'Кира', dev: 'Данияр', qa: 'Алина', review: 'Марсель' },
  'kimi-code': { lead: 'Арман', dev: 'Самат', qa: 'Вера', review: 'Григорий' },
  codex: { lead: 'Мирослав', dev: 'Ярослав', qa: 'Злата', review: 'Владимир' },
}
const fallback: Record<Provider, string> = {
  qwen: 'Азиз',
  kimi: 'Ким',
  'kimi-code': 'Айлин',
  codex: 'Дарья',
}
export function workers(roles: StudioRole[], custom: StudioAgent[] = []) {
  return [
    ...providers.flatMap((provider) =>
      roles.map((role) => {
        const person = names[provider][role.id] || fallback[provider] + ' · ' + role.id.slice(0, 4)
        return {
          ...role,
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
export const initialTeam = ['qwen:lead', 'qwen:dev']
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
          : 'GPT · Codex'
}
export const cloud = (job: Job) =>
  job.steps.some(
    (s) =>
      (s.provider || job.provider || 'codex') === 'codex' ||
      (s.provider || job.provider) === 'kimi' ||
      (s.provider || job.provider) === 'kimi-code',
  )
export function teamIds(ids: string[]) {
  return ids.map((id) => (id.includes(':') ? id : 'qwen:' + id))
}
