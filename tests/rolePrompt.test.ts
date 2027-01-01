import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { basename, join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { Job, StudioRole, Stage } from '../shared.ts'
import {
  resolveRolePrompt,
  roleTemplates,
  rolePromptVersion,
  roleInstructionHash,
} from '../server/rolePrompt.ts'
import { planPrompt, parsePlan } from '../server/planner.ts'
import { buildPrompt, tokens } from '../server/economy.ts'

const dir = fileURLToPath(new URL('../.ai-studio/agents/', import.meta.url))
const aliases: Record<string, string> = { reviewer: 'review', tester: 'qa', documentator: 'docs' }
const writable = new Set(['backend', 'dev', 'devops', 'frontend', 'fullstack', 'docs'])
const originals = fs
  .readdirSync(dir)
  .filter((n) => n.endsWith('.toml'))
  .map((filename) => {
    const rawId = basename(filename, '.toml'),
      id = aliases[rawId] || rawId,
      text = fs.readFileSync(join(dir, filename), 'utf8')
    return {
      id,
      name: text.match(/^name\s*=\s*"([^"]+)"/m)![1],
      instruction: text.match(/developer_instructions\s*=\s*"""([\s\S]*?)"""/)![1].trim(),
      write: writable.has(id),
    } satisfies StudioRole
  })
const find = (id: string) => originals.find((r) => r.id === id)!
const empty = { text: '', files: 0, hits: 0, tools: [] as string[] }
const roles = Object.keys(roleTemplates).sort()
function stage(r: StudioRole): Stage {
  return { ...r, status: 'В очереди', attempt: 0 }
}
function job(first: StudioRole, pool?: StudioRole[]): Job {
  return {
    id: 'synthetic-m67',
    project: 'synthetic',
    title: 'Исправить кнопку',
    description: 'Изменить подпись кнопки, сохранить действие.',
    provider: 'opencode',
    mode: 'ECO',
    created: '',
    updated: '',
    status: 'В очереди',
    index: 0,
    steps: [stage(first)],
    ...(pool ? { plan: { pool } } : {}),
  }
}

test('M67 all twelve exact built-ins resolve to distinct substantive and bounded instructions without writing previous role files', () => {
  const before = JSON.stringify(originals)
  assert.deepEqual(originals.map((x) => x.id).sort(), roles)
  assert.equal(roles.length, 12)
  const fingerprints = new Set<string>()
  for (const raw of originals) {
    const effective = resolveRolePrompt(raw)
    assert.equal(effective.id, raw.id)
    assert.equal(effective.name, raw.name)
    assert.equal(effective.write, raw.write)
    assert.equal(effective.prompt?.version, rolePromptVersion)
    assert.equal(effective.prompt?.source, 'builtin')
    assert.equal(effective.prompt?.roleId, raw.id)
    assert.equal(effective.prompt?.roleName, raw.name)
    assert.ok(effective.prompt?.brief && effective.prompt.brief.length <= 200)
    assert.equal(effective.instruction, roleTemplates[raw.id].instruction)
    assert.ok(effective.instruction.length >= 800)
    assert.ok(tokens(effective.instruction) < 650, raw.id + ' too expensive for local Qwen context')
    assert.equal(effective.prompt?.hash, createHash('sha256').update(effective.instruction).digest('hex'))
    assert.match(effective.instruction, /Цель:/)
    assert.match(effective.instruction, /Не делегируй самостоятельно/)
    fingerprints.add(effective.prompt!.hash)
  }
  assert.equal(fingerprints.size, 12)
  assert.equal(JSON.stringify(originals), before)
  assert.match(resolveRolePrompt(find('lead')).instruction, /одного исполнителя с самопроверкой/)
  assert.match(resolveRolePrompt(find('lead')).instruction, /Назначай реальных сотрудников/)
  assert.doesNotMatch(resolveRolePrompt(find('lead')).instruction, /До пяти пунктов/)
  assert.match(resolveRolePrompt(find('qa')).instruction, /сбой \/ не проверен/)
  assert.match(
    resolveRolePrompt(find('security')).instruction,
    /не добывай и не воспроизводи значения секретов/,
  )
})

test('M67 exact default agent inherits refreshed base, personal and edited role text preserved byte-for-byte; snapshot remains unchanged', () => {
  const base = find('lead')
  const agent: StudioRole = {
    ...base,
    id: 'agent:synthetic',
    roleId: base.id,
    name: 'Current name',
    person: 'Fixture',
    provider: 'opencode',
    preferredModel: 'openai/gpt-6.3-astra',
    skillRefs: [{ id: 'one', version: '1', hash: 'a'.repeat(64) }],
  }
  const frozen = resolveRolePrompt(agent, base)
  assert.equal(frozen.prompt?.source, 'builtin')
  assert.equal(frozen.prompt?.roleName, base.name)
  assert.equal(frozen.id, agent.id)
  assert.equal(frozen.write, agent.write)
  assert.equal(frozen.preferredModel, agent.preferredModel)
  assert.deepEqual(frozen.skillRefs, agent.skillRefs)
  assert.equal(
    resolveRolePrompt({ ...agent, instruction: agent.instruction.replace(/\r?\n/g, '\r\n') }, base).prompt
      ?.source,
    'builtin',
  )
  const captured = JSON.stringify(stage(frozen))
  const personal = { ...agent, instruction: base.instruction + '\nPERSONAL EXACT  ◦  CUSTOM' }
  const edited = resolveRolePrompt(personal, base)
  assert.equal(edited.instruction, personal.instruction)
  assert.equal(edited.prompt?.source, 'personal')
  assert.equal(edited.prompt?.hash, roleInstructionHash(personal.instruction))
  const customBase = { ...base, instruction: 'My precise own role instruction  \nwith original formatting' }
  assert.equal(resolveRolePrompt(customBase).instruction, customBase.instruction)
  assert.equal(resolveRolePrompt(customBase).prompt?.source, 'custom')
  const customEmployee = resolveRolePrompt({ ...agent, instruction: customBase.instruction }, customBase)
  assert.equal(customEmployee.prompt?.source, 'custom')
  // An old copied default is NOT automatically substituted when the current base is personal.
  assert.equal(resolveRolePrompt(agent, customBase).instruction, agent.instruction)
  assert.equal(resolveRolePrompt(agent, customBase).prompt?.source, 'personal')
  assert.equal(JSON.stringify(stage(frozen)), captured)
  assert.equal(base.instruction, find('lead').instruction)
  assert.equal(
    resolveRolePrompt({ ...base, instruction: roleTemplates.lead.instruction }).prompt?.source,
    'builtin',
  )
})

test('M67 real planning assembly delivers exact leader text, compact team/model catalogue and original hard JSON/one-file contract', () => {
  const lead = find('lead'),
    dev = find('dev'),
    qa = find('qa')
  const leader = resolveRolePrompt(
    { ...lead, id: 'agent:l', roleId: 'lead', provider: 'opencode', preferredModel: 'openai/gpt-6.3-astra' },
    lead,
  )
  const local = resolveRolePrompt(
    {
      ...dev,
      id: 'agent:q',
      roleId: 'dev',
      provider: 'opencode',
      preferredModel: 'ollama/qwen3.5:9b-opencode16k',
    },
    dev,
  )
  const reviewer = resolveRolePrompt(
    {
      ...qa,
      id: 'agent:t',
      roleId: 'qa',
      provider: 'opencode',
      preferredModel: 'kimi-code-plan-global/kimi-for-coding',
      instruction: 'PERSONAL EXACT DO NOT BROADCAST',
    },
    qa,
  )
  const pool = [local, reviewer]
  const full = buildPrompt(job(leader, pool), 0, empty).prompt
  assert.ok(full.includes(leader.instruction))
  assert.equal(full.split(leader.instruction).length - 1, 1)
  assert.match(full, /Верни только JSON/)
  assert.match(full, /readOnly:true/)
  assert.match(full, /Файл: src\/example.ts/)
  assert.match(full, /одного исполнителя с самопроверкой/)
  assert.doesNotMatch(full, /PERSONAL EXACT DO NOT BROADCAST/)
  const catalogue = JSON.parse(
    full
      .split('\n')
      .find((line) => line.startsWith('Каталог: '))!
      .slice(9),
  )
  assert.deepEqual(
    catalogue.map((x: Record<string, string>) => [x.id, x.model]),
    [
      ['agent:q', local.preferredModel],
      ['agent:t', reviewer.preferredModel],
    ],
  )
  assert.equal(catalogue[0].execution, 'one-file-local')
  assert.equal(catalogue[1].execution, 'read-only')
  assert.ok(catalogue.every((x: Record<string, string>) => x.brief && !Object.hasOwn(x, 'instruction')))
  const planned = parsePlan(
    JSON.stringify({
      summary: 'Minimal',
      steps: [
        {
          phase: 'UI',
          contract: 'Button label',
          role: local.id,
          task: 'Файл: src/example.ts\nИзмени подпись',
          after: [],
        },
      ],
    }),
    pool,
  )
  assert.equal(planned.steps[0].instruction, local.instruction)
  assert.deepEqual(planned.steps[0].prompt, local.prompt)
  assert.equal(planned.steps[0].preferredModel, local.preferredModel)
  const execution = buildPrompt(job(reviewer), 0, empty).prompt
  assert.ok(execution.includes(reviewer.instruction))
  const historical = job({ ...lead, instruction: 'Историческая короткая инструкция' }, [dev])
  const old = buildPrompt(historical, 0, empty).prompt
  assert.doesNotMatch(old, /Профиль выбранного руководителя/)
  assert.doesNotMatch(old, /Историческая короткая инструкция/)
  assert.ok(old.includes(planPrompt([dev], 'ECO', undefined, 'opencode')))
  assert.ok(!historical.steps[0].prompt)
})
