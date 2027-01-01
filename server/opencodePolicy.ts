import type { OpenCodeProvider } from '../shared.ts'
import { openCodeLimits } from '../shared.ts'
import { acceptanceDenyPatterns } from './acceptanceScope.ts'

export const openCodeVersion = '2.7.0'
export const openCodeModels: Record<Exclude<OpenCodeProvider, 'opencode'>, string> = {
  'opencode-gpt': 'openai/gpt-6.3-astra',
  'opencode-kimi': 'kimi-code-plan-global/kimi-for-coding',
  'opencode-qwen': 'ollama/qwen3.5:9b-opencode16k',
}
export function modelId(value: unknown): string {
  if (typeof value !== 'string' || value.length > 200 || !/^[a-z0-9._-]+\/[A-Za-z0-9_.:-]+$/.test(value))
    throw Error('Выберите точную модель из каталога OpenCode.')
  const provider = value.split('/')[0]
  if (!['openai', 'kimi-code-plan-global', 'ollama'].includes(provider))
    throw Error('Этот провайдер не подключён к Studio.')
  if (provider === 'ollama' && value !== openCodeModels['opencode-qwen'])
    throw Error('Для Ollama выберите проверенный профиль Qwen 16K.')
  return value
}
export function selectedOpenCodeModel(provider: OpenCodeProvider, value?: unknown) {
  if (provider === 'opencode') return modelId(value)
  const expected = openCodeModels[provider]
  if (provider === 'opencode-qwen' && value === 'ollama/qwen3.5:9b')
    throw Error(
      'Сохранённая задача использует прежний профиль 4K. Выберите обновлённый профиль OpenCode Qwen (16K) в новой задаче. Исходная карточка не меняется автоматически.',
    )
  if (value !== undefined && value !== '' && value !== expected)
    throw Error('Сохранённый профиль OpenCode закреплён за моделью ' + expected + '.')
  return expected
}

// Explicit allowlist of tools, denying all others (including shell, grep which
// can read protected file contents, and delegated sessions). Native policies
// override saved approvals. This is a tool policy, not an operating-system sandbox.
export const protectedPatterns = [
  '.git',
  '.git/*',
  '.git/**',
  '**/.git/**',
  '**/.git',
  '*/.git',
  '*/.git/*',
  '.opencode',
  '.opencode/*',
  '*/.opencode/*',
  '*opencode.json*',
  '*.env*',
  '*.ENV*',
  '*.pem',
  '*.PEM',
  '*.key',
  '*.KEY',
  '*.pfx',
  '*.p12',
  '*.crt',
  '*.sqlite*',
  '*.db',
  '*credential*',
  '*password*',
  '*passwd*',
  '*secret*',
  '*private_key*',
  '*private-key*',
  '*api_key*',
  '*api-key*',
  '*id_rsa*',
  '*token.json*',
  '*.npmrc',
  '*.netrc',
  '*/.ssh/*',
  '*/.config/*',
  'auth.json',
  '*/auth.json',
  'node_modules/*',
  '*/node_modules/*',
  'dist/*',
  '*/dist/*',
  'build/*',
  '*/build/*',
  '../*',
  '*/../*',
  '*/..',
]
type Rule = { action: string; resource: string; effect: 'allow' | 'deny' }
const rule = (action: string, resource: string, effect: Rule['effect']): Rule => ({
  action,
  resource,
  effect,
})
export function openCodeConfiguration(
  model: string,
  write: boolean,
  targetFile?: string,
  gitManaged = false,
  protectAcceptance = false,
) {
  const provider = model.split('/')[0]
  const permissions: Rule[] = [
    rule('*', '*', 'deny'),
    rule('read', '*', 'allow'),
    ...(gitManaged ? [] : [rule('glob', '*', 'allow')]),
    ...(write ? [rule('edit', targetFile || '*', 'allow')] : []),
    rule('external_directory', '*', 'deny'),
    ...protectedPatterns.flatMap((path) => ['read', 'edit'].map((action) => rule(action, path, 'deny'))),
    ...(protectAcceptance ? acceptanceDenyPatterns.map((path) => rule('edit', path, 'deny')) : []),
  ]
  const policies: Rule[] = [
    rule('provider.use', '*', 'deny'),
    rule('provider.use', provider, 'allow'),
    ...['mcp.use', 'skill.use', 'plugin.use', 'websearch.use'].map((action) => rule(action, '*', 'deny')),
    rule('tool.use', '*', 'deny'),
    rule('tool.use', 'read:*', 'allow'),
    ...(gitManaged ? [] : [rule('tool.use', 'glob:*', 'allow')]),
    ...(write ? [rule('tool.use', 'edit:' + (targetFile || '*'), 'allow')] : []),
    rule('tool.use', 'external_directory:*', 'deny'),
    ...protectedPatterns.flatMap((path) =>
      ['read', 'edit'].map((action) => rule('tool.use', action + ':' + path, 'deny')),
    ),
    ...(protectAcceptance
      ? acceptanceDenyPatterns.map((path) => rule('tool.use', 'edit:' + path, 'deny'))
      : []),
  ]
  const agent = write ? 'studio-experimental-writer' : 'studio-experimental-reader'
  return {
    agent,
    permissions,
    policies,
    config: {
      model,
      small_model: model,
      snapshots: false,
      formatter: false,
      compaction: { auto: false },
      warming: false,
      ...(provider === 'ollama'
        ? {
            providers: {
              ollama: {
                name: 'Ollama',
                package: '@opencode/ai/providers/openai-compatible',
                settings: { baseURL: 'http://127.0.0.1:11434/v1', apiKey: 'ollama-local' },
                models: {
                  'qwen3.5:9b-opencode16k': {
                    name: 'Qwen 3.5 9B · OpenCode 16K',
                    limit: { context: 16384, input: 12288, output: 4096 },
                    capabilities: { tools: true, input: ['text', 'image'], output: ['text'] },
                    body: { temperature: 0, reasoning_effort: 'none', max_completion_tokens: 4096 },
                  },
                },
              },
            },
          }
        : {}),
      agents: {
        [agent]: {
          description: write
            ? 'AI Studio experimental project writer'
            : 'AI Studio read-only planner/reviewer',
          mode: 'primary',
          model,
          steps: write ? openCodeLimits.writeSteps : openCodeLimits.readOnlySteps,
          system: write
            ? 'Use only permitted project read/edit/write tools' +
              (gitManaged
                ? ' (glob is disabled in this Git scope; use read for directories).'
                : '; glob may be used where permitted.') +
              (targetFile
                ? ' The ONLY file you may create or edit in this stage is ' +
                  JSON.stringify(targetFile) +
                  '. Read other project files only; never create them, even if the overall task mentions them. Finish this one-file stage when its contract is met. Do not retry a denied sibling write. When creation or correction is needed, actually call write/edit and wait for its result; never finish by promising a future write.'
                : '') +
              (protectAcceptance
                ? ' Never create, edit, delete, bypass or disable acceptance tests or expected results. Read tests only; correct the product.'
                : '') +
              ' Keep all changes within the assigned path and contract. Never access or modify .git metadata. Do not start subprocesses, change git/worktrees, modify protected files, or attempt to access other directories. Separate verified facts from remaining tests.'
            : 'Read the assigned project only. Never access .git metadata, edit, run commands, change git/worktrees, or access other directories. Report evidence and any unverified criteria.' +
              (gitManaged ? ' Glob is disabled in this Git scope; use read for directories.' : ''),
          permissions,
        },
      },
      permissions,
      policies,
    },
  }
}
