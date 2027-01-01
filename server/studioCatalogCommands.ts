import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { StudioAgent, StudioRole } from '../shared.ts'
import { providers } from '../workers.ts'
import { preference } from './economy.ts'
import { isOpenCodeProvider } from '../shared.ts'
import { selectedOpenCodeModel } from './opencodePolicy.ts'
import { profileDirectory } from './roleCatalog.ts'
import { resolveRolePrompt } from './rolePrompt.ts'
import { input, type CatalogCommand } from './studioCommands.ts'
import { resolveSkills } from './managedSkills.ts'

type Context = {
  db: DatabaseSync
  roles: Map<string, StudioRole>
  agents: Map<string, StudioAgent>
  putRole: (role: StudioRole) => void
  saveTeam: (project: string, ids: string[]) => void
  validateTeam: (ids: unknown) => string[]
  notify: () => void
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
    ...(agent.skillRefs?.length
      ? [
          'skills = [' +
            agent.skillRefs.map((r) => tomlString(r.id + '@' + r.version + '#' + r.hash)).join(', ') +
            ']',
        ]
      : []),
    '',
  ].join('\n')
  fs.writeFileSync(join(dir, agent.id.slice('agent:'.length) + '.toml'), text, { mode: 0o600 })
}

export function catalogCommand(d: CatalogCommand, context: Context) {
  const { db, roles, agents, putRole, saveTeam, validateTeam, notify } = context
  if (d.action === 'role') {
    if (d.id && !roles.has(d.id)) throw Error('Нет роли')
    const preferredModel = preference(d.preferredModel)
    const refs = d.skillRefs ?? (d.id ? roles.get(d.id)?.skillRefs : undefined)
    resolveSkills(db, refs)
    const r: StudioRole = {
      ...(refs?.length ? { skillRefs: refs } : {}),
      id: d.id || randomUUID(),
      name: input(d.name, 48),
      instruction: input(d.instruction, 12000),
      write: d.write === true,
      ...(preferredModel ? { preferredModel } : {}), // Legacy input compatibility; new role UI leaves this unset.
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
    const model = isOpenCodeProvider(d.provider)
      ? selectedOpenCodeModel(d.provider, d.model)
      : preference(d.model)
    const refs = d.skillRefs ?? (d.id ? agents.get(d.id)?.skillRefs : source.skillRefs)
    resolveSkills(db, refs)
    const previous = d.id ? agents.get(d.id) : undefined
    const defaultInstruction =
      previous?.roleId === source.id ? previous.instruction : resolveRolePrompt(source).instruction
    const agent: StudioAgent = {
      ...(refs?.length ? { skillRefs: refs } : {}),
      id,
      person,
      name: source.name,
      roleId: source.id,
      instruction: input(
        typeof d.instruction === 'string' && d.instruction.trim() ? d.instruction : defaultInstruction,
        12000,
      ),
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
  throw Error('Неизвестная команда каталога')
}
