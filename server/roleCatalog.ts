import fs from 'node:fs'
import { homedir } from 'node:os'
import { join, basename } from 'node:path'
import type { StudioRole } from '../shared.ts'

const labels: Record<string, string> = {
  architect: 'Архитектор',
  backend: 'Бэкендер',
  designer: 'Дизайнер',
  devops: 'DevOps',
  frontend: 'Фронтендер',
  reviewer: 'Ревьюер',
  security: 'Безопасник',
  tester: 'Тестировщик',
}
const writable = new Set(['backend', 'dev', 'devops', 'frontend', 'fullstack', 'documentator'])
const aliases: Record<string, string> = { reviewer: 'review', tester: 'qa', documentator: 'docs' }

export function primaryRoleDirectory() {
  return process.env.AI_STUDIO_ROLE_DIR || join(process.cwd(), '.ai-studio', 'agents')
}

export function profileDirectory() {
  return join(primaryRoleDirectory(), '..', 'profiles')
}

function parse(file: string): StudioRole | undefined {
  const text = fs.readFileSync(file, 'utf8')
  const rawId = basename(file, '.toml').toLowerCase()
  const id = aliases[rawId] || rawId
  const name = text.match(/^name\s*=\s*"([^"]+)"/m)?.[1] || labels[id]
  const instruction = text.match(/developer_instructions\s*=\s*"""([\s\S]*?)"""/)?.[1].trim()
  if (!name || !instruction) return undefined
  return {
    id,
    name: labels[rawId] || name,
    instruction,
    write: writable.has(rawId),
  }
}

export function loadRoleFiles(): StudioRole[] {
  const dirs = [
    primaryRoleDirectory(),
    join(process.cwd(), '.ai-studio', 'agents'),
    join(process.cwd(), '.codex', 'agents'),
    process.env.CODEX_HOME ? join(process.env.CODEX_HOME, 'agents') : undefined,
    join(homedir(), '.codex', 'agents'),
  ].filter((dir): dir is string => !!dir)
  const seen = new Set<string>()
  const result: StudioRole[] = []
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith('.toml')) continue
      const file = join(dir, entry)
      const role = parse(file)
      if (role && !seen.has(role.id)) {
        seen.add(role.id)
        result.push(role)
      }
    }
  }
  return result
}
