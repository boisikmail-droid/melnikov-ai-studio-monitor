import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, delimiter, isAbsolute, join, relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { parse } from '@ast-grep/napi'
import { openCodeLimits, type OpenCodeProvider, type GitJobInfo } from '../shared.ts'
import { canonicalPlannedFile } from './plannedTarget.ts'
import { isAcceptanceTestPath } from './acceptanceScope.ts'
import { verifyTaskBranch } from './gitWorkflow.ts'
import type { Options, Signal } from './executionTypes.ts'
import { preflightMetadata } from './preflightCache.ts'
import { LocalSlot } from './localSlot.ts'
import { staticCheckCache } from './staticCheckCache.ts'
import { authProvider, classifyAuthError, OpenCodeAuthError } from './opencodeAuthErrors.ts'
import { connectionSummary } from './opencodeSubscriptions.ts'
import { ignored, redact } from './projects.ts'
import { inlineScripts } from './inlineScripts.ts'
import { scriptLanguage } from './fileInspection.ts'
import {
  openCodeConfiguration,
  openCodeModels,
  openCodeVersion,
  selectedOpenCodeModel,
  modelId,
} from './opencodePolicy.ts'

const command = promisify(execFile)
const protectedName =
  /(^|[\\/])(?:\.env[^\\/]*|\.git(?:[\\/]|$)|\.opencode(?:[\\/]|$)|opencode\.json[^\\/]*|\.ssh(?:[\\/]|$)|\.config(?:[\\/]|$)|\.npmrc|\.netrc|auth\.json)|credential|password|passwd|secret|private[-_]?key|api[-_]?key|id_rsa|token\.json|\.(?:pem|key|pfx|p12|crt|sqlite[^\\/]*|db)$/i

export function resolveOpenCode() {
  const custom = process.env.STUDIO_OPENCODE
  if (custom && isAbsolute(custom) && fs.existsSync(custom)) {
    if (custom.endsWith('.mjs')) return { cmd: process.execPath, args: [custom] }
    if (!/\.(?:cmd|bat|ps1)$/i.test(custom)) return { cmd: custom, args: [] }
    throw Error('Укажите STUDIO_OPENCODE как путь к исполняемому файлу, не shell-скрипту.')
  }
  const names = process.platform === 'win32' ? ['opencode.exe'] : ['opencode']
  const prefixes = [
    ...(process.platform === 'win32' ? [join(process.env.APPDATA || '', 'npm')] : []),
    ...(process.env.npm_config_prefix ? [process.env.npm_config_prefix] : []),
    ...(process.env.PATH || '').split(delimiter).filter((d) => isAbsolute(d) && !d.startsWith('\\\\')),
  ]
  for (const dir of prefixes) {
    for (const name of names) {
      for (const path of [join(dir, 'node_modules', '@opencode', 'cli', 'bin', name), join(dir, name)])
        if (fs.existsSync(path) && fs.statSync(path).isFile()) return { cmd: path, args: [] }
    }
  }
  throw Error(
    'OpenCode CLI не найден. Нужен установленный исполняемый файл OpenCode v' + openCodeVersion + '.',
  )
}

export function projectPath(root: string, value: unknown, existing = false) {
  if (typeof value !== 'string' || !value.trim() || value.length > 1000 || /[\x00-\x1f*?]/.test(value))
    throw Error('OpenCode: недопустимый путь.')
  const target = resolve(root, value)
  const file = relative(root, target).replaceAll('\\', '/')
  if (
    !file ||
    file === '..' ||
    file.startsWith('../') ||
    isAbsolute(file) ||
    ignored.test(file) ||
    protectedName.test(file) ||
    redact(file) !== file
  )
    throw Error('OpenCode: путь вне разрешённых файлов проекта.')
  let current = root
  const parts = file.split('/')
  for (const [i, name] of parts.entries()) {
    if (/[. ]$/.test(name) || /[:<>|]/.test(name)) throw Error('OpenCode: недопустимый путь.')
    current = join(current, name)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat) {
      if (existing) throw Error('OpenCode: файл результата не найден.')
      continue
    }
    if (
      stat.isSymbolicLink() ||
      fs.realpathSync(current) !== current ||
      (i === parts.length - 1 ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())
    )
      throw Error('OpenCode: ссылка или нестандартный файл.')
  }
  return file
}

type FileProof = {
  sha256: string
  size: number
  mtimeMs: number
  ctimeMs: number
  ino: number
  dev: number
}
function scopedFileProof(root: string, file: string): FileProof {
  if (projectPath(root, file, true) !== file) throw Error('OpenCode: неподтверждённый файл.')
  const p = join(root, file),
    before = fs.lstatSync(p)
  if (before.size > 2 * 1024 * 1024) throw Error('OpenCode: файл больше 2 МиБ.')
  const bytes = fs.readFileSync(p),
    after = fs.lstatSync(p)
  if (
    bytes.length !== before.size ||
    !after.isFile() ||
    after.isSymbolicLink() ||
    after.nlink !== 1 ||
    after.size !== before.size ||
    after.mtimeMs !== before.mtimeMs ||
    after.ctimeMs !== before.ctimeMs ||
    after.ino !== before.ino ||
    after.dev !== before.dev ||
    projectPath(root, file, true) !== file
  )
    throw Error('OpenCode: файл изменился во время проверки.')
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: before.size,
    mtimeMs: before.mtimeMs,
    ctimeMs: before.ctimeMs,
    ino: before.ino,
    dev: before.dev,
  }
}
type WitnessEntry = { kind: 'directory' } | { kind: 'file'; proof?: FileProof }
type ScopeWitness = Map<string, WitnessEntry>
function unchangedDeniedPath(root: string, file: string, witness: ScopeWitness) {
  try {
    if (projectPath(root, file, false) !== file || canonicalPlannedFile(file) !== file) return false
    const parts = file.split('/')
    for (let n = 1; n < parts.length; n++) {
      const parent = parts.slice(0, n).join('/')
      const old = witness.get(parent),
        current = fs.lstatSync(join(root, parent), { throwIfNoEntry: false })
      if (old?.kind === 'directory') {
        if (
          !current?.isDirectory() ||
          current.isSymbolicLink() ||
          fs.realpathSync(join(root, parent)) !== join(root, parent)
        )
          return false
      } else if (old || current) return false
    }
    const before = witness.get(file),
      after = fs.lstatSync(join(root, file), { throwIfNoEntry: false })
    if (!before) return !after
    return (
      before.kind === 'file' &&
      !!before.proof &&
      !!after &&
      JSON.stringify(scopedFileProof(root, file)) === JSON.stringify(before.proof)
    )
  } catch {
    return false
  }
}

// Installed v2.7.0 noninteractive JSON flattens permission.rejected to the
// exact message. It carries opaque transport metadata, not a result diff.
// An unknown/malformed result is never treated as proof of a harmless deny.
function nativeEditDenied(st: any) {
  if (st?.status !== 'error' || st.error !== 'Permission denied: edit' || 'output' in st || 'content' in st)
    return false
  if (st.metadata === undefined) return true
  const record = (v: any) => v && typeof v === 'object' && !Array.isArray(v)
  const m = st.metadata
  if (!record(m) || Object.keys(m).some((k) => !['providerCall', 'providerResult', 'rawInput'].includes(k)))
    return false
  if (m.rawInput !== undefined && typeof m.rawInput !== 'string') return false
  for (const v of [m.providerCall, m.providerResult]) {
    if (
      v !== undefined &&
      (!record(v) || Object.keys(v).some((k) => k !== 'executed') || v.executed !== false)
    )
      return false
  }
  return true
}

function exactDeniedSibling(root: string, raw: unknown, target: string) {
  if (typeof raw !== 'string' || /(^|[\\/])\.\.?(?:[\\/]|$)|^[\\/]{2}|^[a-z]:[^\\/]/i.test(raw)) throw Error()
  const file = projectPath(root, raw, false)
  if (canonicalPlannedFile(file) !== file || file === target) throw Error()
  return file
}

// First release intentionally limits the experimental execution to a separate
// plain test project. OpenCode V2 exposes native worktree tools; do not allow
// it into the user's existing Git worktrees before their policy is proven.
function isolatedProject(cwd: string, gitTask?: GitJobInfo, capture = false) {
  if (gitTask) verifyTaskBranch(cwd, gitTask)
  if (fs.realpathSync(cwd) !== cwd)
    throw Error('OpenCode: необходим прямой путь к отдельному тестовому проекту.')
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (['opencode.json', 'opencode.jsonc', '.opencode'].some((name) => fs.existsSync(join(dir, name))))
      throw Error(
        'OpenCode экспериментальный: нужен проект без сторонней конфигурации OpenCode в родительских папках.',
      )
    if (fs.existsSync(join(dir, '.git')) && !(gitTask && dir === cwd))
      throw Error('OpenCode экспериментальный: выберите отдельный тестовый проект вне Git worktree.')
    if (dirname(dir) === dir) break
  }
  let entries = 0,
    proofBytes = 0,
    proofFiles = 0
  const witness: ScopeWitness | undefined = capture ? new Map() : undefined
  function visit(path: string) {
    for (const entry of fs.readdirSync(path, { withFileTypes: true })) {
      if (++entries > 5000)
        throw Error('OpenCode экспериментальный: слишком большой проект для безопасной проверки структуры.')
      const p = join(path, entry.name),
        rel = relative(cwd, p).replaceAll('\\', '/')
      if (gitTask && rel === '.git') continue // Metadata was validated by the Git controller, never given to model tools.
      const stat = fs.lstatSync(p)
      if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)))
        throw Error('OpenCode экспериментальный: проект содержит ссылки или нестандартные файлы.')
      if (protectedName.test(rel))
        throw Error(
          'OpenCode экспериментальный: выберите чистый тестовый проект без защищённых файлов и вложенной конфигурации.',
        )
      if (ignored.test(rel)) continue
      if (entry.isDirectory()) {
        witness?.set(rel, { kind: 'directory' })
        visit(p)
      } else if (witness) {
        const observed: WitnessEntry = { kind: 'file' }
        // Only bounded source evidence for possible denied siblings. Large
        // or unverified files cannot use recovery; ordinary work still runs.
        if (proofFiles < 128 && stat.size <= 2 * 1024 * 1024 && proofBytes + stat.size <= 8 * 1024 * 1024) {
          proofFiles++
          proofBytes += stat.size
          try {
            observed.proof = scopedFileProof(cwd, rel)
          } catch {
            /* fail closed at any denied attempt */
          }
        }
        witness.set(rel, observed)
      }
    }
  }
  visit(cwd)
  return witness
}

export function openCodeEnvironment(config: object) {
  const env = { ...process.env }
  // Use only OpenCode's explicitly connected accounts, never a PAYG key
  // accidentally inherited from the Studio process.
  for (const key of [
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'OPENAI_API_BASE',
    'OPENAI_BASEURL',
    'MOONSHOT_BASE_URL',
    'KIMI_BASE_URL',
    'MOONSHOT_API_KEY',
    'KIMI_API_KEY',
    'OPENCODE_API_KEY',
    'OPENCODE_CONFIG',
    'OPENCODE_CONFIG_DIR',
    'OPENCODE_PASSWORD',
    'OPENCODE_SERVER_PASSWORD',
    'OPENCODE_SERVER_USERNAME',
    'OPENCODE_SERVER_URL',
  ])
    delete env[key]
  const noProxy = [env.NO_PROXY, env.no_proxy, '127.0.0.1', 'localhost'].filter(Boolean).join(',')
  env.NO_PROXY = noProxy
  env.no_proxy = noProxy
  return {
    ...env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    OPENCODE_DISABLE_FREE_MODELS: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
  }
}
async function inspectCLI(
  run: ReturnType<typeof resolveOpenCode>,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  try {
    const { stdout } = await command(run.cmd, [...run.args, ...args], {
      cwd,
      env,
      signal,
      timeout: 15_000,
      maxBuffer: 4_000_000,
      windowsHide: true,
    })
    return stdout.trim()
  } catch {
    if (signal.aborted) throw Error('Прервано')
    throw Error('OpenCode: предварительная проверка CLI не прошла.')
  }
}
function parseJSON(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    throw Error('OpenCode: неподдерживаемый формат предварительной проверки.')
  }
}
export async function verifyOllamaAlias(model: string, signal: AbortSignal) {
  if (model !== openCodeModels['opencode-qwen'])
    throw Error('OpenCode: не выбран отдельный профиль Qwen 16K.')
  try {
    const response = await fetch('http://127.0.0.1:11434/api/show', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model.slice('ollama/'.length) }),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    })
    if (!response.ok) throw Error()
    const data = (await response.json()) as { parameters?: string; details?: { parent_model?: string } }
    if (
      data.details?.parent_model !== 'qwen3.5:9b' ||
      typeof data.parameters !== 'string' ||
      !/^num_ctx\s+16384$/m.test(data.parameters)
    )
      throw Error()
  } catch {
    if (signal.aborted) throw Error('Прервано')
    throw Error(
      'OpenCode: отдельный Qwen 16K не подтверждён локальным Ollama (parent qwen3.5:9b, num_ctx 16384). Не будет автоматической замены модели.',
    )
  }
}
export async function preflightOpenCode(
  run: ReturnType<typeof resolveOpenCode>,
  args: {
    cwd: string
    model: string
    agent: string
    permissions: object[]
    policies: object[]
    env: NodeJS.ProcessEnv
    signal: AbortSignal
  },
) {
  const get = (...cmd: string[]) => inspectCLI(run, cmd, args.cwd, args.env, args.signal)
  if ((await get('--version')) !== 'opencode v' + openCodeVersion)
    throw Error('OpenCode: ожидается проверенная версия ' + openCodeVersion + '.')
  const sources = parseJSON(await get('--standalone', 'debug', 'config'))
  // Validate exact effective process document without printing any other config.
  if (
    !Array.isArray(sources) ||
    !sources.some(
      (s) => s?.type === 'document' && JSON.stringify(s.info?.policies) === JSON.stringify(args.policies),
    )
  )
    throw Error('OpenCode: не подтверждена процессная политика.')
  const agents = parseJSON(await get('--standalone', 'debug', 'agents'))
  const agent = Array.isArray(agents) && agents.find((a) => a?.id === args.agent)
  const policy = agent?.permissions
  // The installed CLI prefixes its built-in defaults and may append browser
  // denies; require our full ordered sequence and reject any later allow.
  const signature = JSON.stringify(args.permissions)
  let matched = -1
  if (Array.isArray(policy))
    for (let i = 0; i <= policy.length - args.permissions.length; i++) {
      if (JSON.stringify(policy.slice(i, i + args.permissions.length)) === signature) matched = i
    }
  if (matched < 0 || policy.slice(matched + args.permissions.length).some((r: any) => r?.effect !== 'deny'))
    throw Error('OpenCode: не подтверждены ограничения выбранной роли.')
  const provider = args.model.split('/')[0]
  let authFingerprint = 'local-alias-confirmed'
  if (provider === 'ollama') await verifyOllamaAlias(args.model, args.signal)
  if (provider !== 'ollama') {
    const auth = parseJSON(await get('--standalone', 'auth', 'list', '--format', 'json'))
    const summary = connectionSummary(auth, authProvider(args.model)!)
    if (!summary.allowed) throw new OpenCodeAuthError(summary.failure!)
    // Hash only active credential identity/method from native ordered metadata.
    authFingerprint = fingerprint([provider, 'credential', summary.connection, summary.activeId])
  }
  // The actual version, effective ordered policy, chosen role, authorization and local num_ctx
  // were proved above on every invocation. Only the exact validated model catalog is cached.
  const statKey = (p: string) => {
    const real = fs.realpathSync(p),
      st = fs.statSync(real)
    return [real, st.size, st.mtimeMs, st.ctimeMs, st.ino, st.dev]
  }
  const envFingerprint = Object.keys(args.env)
    .filter((k) => /^(?:OPENCODE_|MOCK_OPENCODE_|NO_PROXY$|no_proxy$)/.test(k))
    .sort()
    .map((k) => [k, args.env[k]])
  const key = fingerprint([
    statKey(run.cmd),
    run.args.map((a) => (isAbsolute(a) && fs.existsSync(a) ? statKey(a) : a)),
    (() => {
      const root = fs.realpathSync(args.cwd),
        st = fs.statSync(root)
      return [root, st.dev, st.ino, st.birthtimeMs]
    })(),
    args.model,
    args.agent,
    args.permissions,
    args.policies,
    envFingerprint,
    sources,
    agent.permissions,
    authFingerprint,
    openCodeVersion,
  ])
  const result = await preflightMetadata.get(
    key,
    async () => {
      const models = await inspectCLI(
        run,
        ['--standalone', 'models'],
        args.cwd,
        args.env,
        AbortSignal.timeout(15000),
      )
      const available = models
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      if (available.some((line) => line.includes('/') && !line.startsWith(provider + '/')))
        throw Error('OpenCode: не подтверждён запрет резервных провайдеров.')
      if (!available.includes(args.model))
        throw Error(
          'OpenCode: модель ' +
            args.model +
            ' недоступна. Подключите соответствующую подписку/локальный провайдер; замены модели не будет.',
        )
    },
    args.signal,
  )
  return { ...result, key }
}

type Usage = {
  freshInput: number
  total: number
  input: number
  output: number
  cached: number
  reasoning: number
  cacheWrite: number
}
function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}
export function normalizeOpenCodeUsage(value: any): Usage | undefined {
  const input = count(value?.input),
    output = count(value?.output)
  const read = count(value?.cache?.read),
    write = count(value?.cache?.write),
    reasoning = count(value?.reasoning)
  if (
    input === undefined ||
    output === undefined ||
    read === undefined ||
    write === undefined ||
    reasoning === undefined
  )
    return
  // V2 step tokens contain disjoint buckets (confirmed using HTTP fixture with
  // prompt cached_tokens & completion reasoning_tokens). Report logical totals.
  const logicalInput = input + read + write,
    logicalOutput = output + reasoning
  const total = logicalInput + logicalOutput
  if (!Number.isSafeInteger(total)) return
  return {
    total,
    input: logicalInput,
    output: logicalOutput,
    freshInput: input,
    cached: read,
    reasoning,
    cacheWrite: write,
  }
}
const fingerprint = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(value) ?? '')
    .digest('hex')

import { parseQuestion } from './questions.ts'

const elapsed = (start: number, end = performance.now()) => Math.max(0, Math.round(end - start))
class Stream {
  session = ''
  answer = ''
  answerRedacted = false
  final = false
  steps = 0
  calls = 0
  lengthStops = 0
  lastFinishReason = ''
  outputLimit = false
  block = ''
  authTimeout = false
  active = false
  files = new Set<string>()
  private seen = new Set<string>()
  private failedWrites = new Set<string>()
  private repeated = new Map<string, number>()
  private usage: Usage = {
    total: 0,
    input: 0,
    output: 0,
    freshInput: 0,
    cached: 0,
    reasoning: 0,
    cacheWrite: 0,
  }
  private opt: Options & { requiresUsage?: boolean; gitTask?: GitJobInfo; protectAcceptance?: boolean }
  private targetFile: string | undefined
  private witness: ScopeWitness | undefined
  private denied = new Set<string>()
  private deniedCount = 0
  private model: string
  private lastTurn: number
  private visible = false
  private turnTools = 0
  private spawnedAt: number
  constructor(
    opt: Options & { requiresUsage?: boolean; gitTask?: GitJobInfo; protectAcceptance?: boolean },
    targetFile: string | undefined,
    model: string,
    spawnedAt: number,
    witness?: ScopeWitness,
  ) {
    this.witness = witness
    this.spawnedAt = spawnedAt
    this.lastTurn = spawnedAt
    this.opt = opt
    this.targetFile = targetFile
    this.model = model
  }
  private markVisible(at: number) {
    if (this.visible) return
    this.visible = true
    this.opt.report({
      type: 'timing',
      title: 'OpenCode · первый видимый ответ или инструмент',
      session: this.session,
      timing: { phase: 'first-visible', ms: elapsed(this.spawnedAt, at) },
    })
  }
  line(line: string) {
    const received = performance.now()
    let v: any
    try {
      v = JSON.parse(line)
    } catch {
      this.block = 'OpenCode: получен неструктурированный ответ CLI.'
      return
    }
    const part = v?.part
    if (!['step_start', 'step_finish', 'text', 'tool_use', 'reasoning', 'error'].includes(v?.type)) return
    if (typeof v.sessionID !== 'string' || !/^[\w-]{1,128}$/.test(v.sessionID)) {
      this.block = 'OpenCode: отсутствует идентификатор сессии.'
      return
    }
    if (this.session && this.session !== v.sessionID) {
      this.block = 'OpenCode: неожиданный идентификатор сессии.'
      return
    }
    if (!this.session) {
      this.session = v.sessionID
      this.opt.report({
        type: 'start',
        title: 'OpenCode · начало этапа',
        session: this.session,
        model: this.model,
      })
      this.opt.report({
        type: 'timing',
        title: 'OpenCode · первое структурированное событие',
        session: this.session,
        timing: { phase: 'first-event', ms: elapsed(this.spawnedAt, received) },
      })
    }
    if (v.type === 'error') {
      const error = v.error || v.part?.error
      const failure = classifyAuthError(this.model, error)
      if (failure) {
        this.opt.report({ type: 'error', title: failure.message, authFailure: failure })
        this.authTimeout = failure.reason === 'timeout'
        this.block = 'OpenCode: ' + failure.message
        return
      }
      // Only a known structured type (or the exact installed continuation message) is disclosed.
      // Do not write raw provider bodies or arbitrary error text to the job journal.
      this.outputLimit =
        error?.type === 'output-limit' ||
        error?.data?.type === 'output-limit' ||
        error?.message === 'Response still truncated after two output token limit continuations' ||
        error?.data?.message === 'Response still truncated after two output token limit continuations'
      this.block = this.outputLimit
        ? this.lengthReason()
        : 'OpenCode: CLI сообщил ошибку провайдера или выполнения.'
      return
    }
    if (v.type === 'reasoning') return
    if (typeof part?.id !== 'string' || part.id.length > 256) {
      this.block = 'OpenCode: неполный JSON события.'
      return
    }
    const key = v.type + ':' + part.id
    if (this.seen.has(key)) return
    this.seen.add(key)
    if (v.type === 'step_start' ? this.active : !this.active) {
      this.block = 'OpenCode: нарушена последовательность событий шага.'
      return
    }
    if (v.type === 'step_start') {
      this.steps++
      this.turnTools = 0
      this.lastFinishReason = ''
      this.active = true
      this.opt.report({
        type: 'tool',
        title: 'OpenCode · начало обращения ' + this.steps,
        action: 'model',
        actionStatus: 'started',
        stepId: String(this.steps),
        session: this.session,
      })
      this.final = false
      this.answer = ''
      this.answerRedacted = false
      if (this.steps > (this.opt.write ? openCodeLimits.writeSteps : openCodeLimits.readOnlySteps))
        this.block = 'OpenCode: превышен предел шагов этапа.'
    } else if (v.type === 'tool_use') {
      this.calls++
      this.turnTools++
      this.answer = ''
      this.answerRedacted = false
      this.final = false
      if (this.calls >= openCodeLimits.tools) {
        this.block = 'OpenCode: достигнут предел инструментов этапа.'
        return
      }
      const tool = part.tool,
        st = part.state
      if (
        !['read', 'glob', 'write', 'edit'].includes(tool) ||
        (this.opt.gitTask && tool === 'glob') ||
        (!this.opt.write && ['write', 'edit'].includes(tool))
      ) {
        this.block = 'OpenCode: вызван инструмент вне разрешённой политики.'
        return
      }
      if (!['completed', 'error'].includes(st?.status)) {
        this.block = 'OpenCode: выполнение инструмента не завершено.'
        return
      }
      this.markVisible(received)
      const changed = ['write', 'edit'].includes(tool)
      let path: string | undefined
      if (changed) {
        // A denied attempt to a different ordinary file is not a successful
        // write. Allow a bounded correction only with exact native denial
        // and independently verified unchanged bytes/existence.
        if (this.targetFile && this.witness && nativeEditDenied(st)) {
          try {
            const sibling = exactDeniedSibling(this.opt.cwd, st.input?.path, this.targetFile)
            if (!unchangedDeniedPath(this.opt.cwd, sibling, this.witness)) {
              this.block = 'OpenCode: после отказа не подтверждена неизменность другого файла.'
              return
            }
            this.denied.add(sibling)
            this.deniedCount++
            this.opt.report({
              type: 'tool',
              title:
                'OpenCode · ' +
                tool +
                ' · отклонено политикой одного файла (' +
                this.deniedCount +
                '); запись не подтверждена',
              session: this.session,
              action: tool,
              actionStatus: 'denied',
              file: sibling,
              stepId: String(this.steps),
            })
            if (this.deniedCount > 2)
              this.block = 'OpenCode: повторные попытки записи за пределы одного утверждённого файла.'
            return
          } catch {
            // Invalid/outside/protected paths are never recoverable. A
            // same-target error follows the unchanged failedWrites path.
          }
        }
        try {
          path = projectPath(this.opt.cwd, st.input?.path, st.status === 'completed')
          if (this.targetFile && path !== this.targetFile) throw Error()
          if (this.opt.protectAcceptance && isAcceptanceTestPath(path)) {
            this.block = 'OpenCode: запись приёмочных тестов разработчиком запрещена.'
            return
          }
        } catch {
          this.block = 'OpenCode: недопустимый путь результата записи.'
          return
        }
        if (st.status === 'error') this.failedWrites.add(path)
        else {
          const files = st.metadata?.metadata?.files
          if (!Array.isArray(files) || files.length === 0) {
            this.block = 'OpenCode: запись без подтверждённого отчёта инструмента.'
            return
          }
          for (const item of files) {
            try {
              const actual = projectPath(this.opt.cwd, item.file, true)
              if (actual !== path || !['added', 'modified'].includes(item.status)) throw Error()
              this.files.add(actual)
              this.opt.report({
                type: 'file',
                title: 'OpenCode · подтверждённая запись',
                file: actual,
                session: this.session,
              })
            } catch {
              this.block = 'OpenCode: неожиданный файл в результате записи.'
              return
            }
          }
          this.failedWrites.delete(path)
        }
      } else {
        const inputPath = st.input?.path
        if (typeof inputPath === 'string') {
          const resolved = resolve(this.opt.cwd, inputPath)
          const rel = relative(this.opt.cwd, resolved).replaceAll('\\', '/')
          if (rel === '..' || rel.startsWith('../') || isAbsolute(rel) || protectedName.test(rel)) {
            this.block = 'OpenCode: попытка доступа вне разрешённой области.'
            return
          }
          if (rel && !ignored.test(rel) && redact(rel) === rel) path = rel
        }
        const hash = fingerprint([tool, st.input, st.output, st.status])
        const repeated = (this.repeated.get(hash) || 0) + 1
        this.repeated.set(hash, repeated)
        if (repeated >= 4) {
          this.block = 'OpenCode: повтор одного запроса без прогресса.'
          return
        }
      }
      this.opt.report({
        type: 'tool',
        title:
          'OpenCode · ' +
          tool +
          ' · ' +
          (st.status === 'completed' ? 'завершено' : 'ошибка') +
          ' (' +
          this.calls +
          ')',
        session: this.session,
        action: tool,
        actionStatus: st.status,
        stepId: String(this.steps),
        ...(path ? { file: path } : {}),
      })
    } else if (v.type === 'text') {
      if (typeof part.text === 'string') {
        const message = redact(part.text).slice(0, 6000)
        const combined = (this.answer + '\n' + message).trim()
        this.answerRedacted ||= message !== part.text || combined.length > 12000
        this.answer = combined.slice(0, 12000)
        if (message.trim()) {
          this.markVisible(received)
          this.opt.report({
            type: 'message',
            title: message.slice(0, 220),
            text: message,
            session: this.session,
            action: 'message',
            actionStatus: 'completed',
            stepId: String(this.steps),
          })
        }
      }
    } else if (v.type === 'step_finish') {
      this.active = false
      this.lastFinishReason = typeof part.reason === 'string' ? part.reason : ''
      if (part.reason === 'length') {
        this.lengthStops++
        this.opt.report({
          type: 'tool',
          title: 'OpenCode · достигнут предел генерации (length), попытка ' + this.lengthStops,
          session: this.session,
        })
      }
      const usage = normalizeOpenCodeUsage(part.tokens)
      const usageKnown = !!usage && Number.isSafeInteger(this.usage.total + usage.total)
      const outcome = ['stop', 'tool-calls', 'length'].includes(part.reason) ? part.reason : 'unknown'
      this.opt.report({
        type: 'timing',
        title: 'OpenCode · наблюдаемый интервал обращения ' + this.steps,
        session: this.session,
        stepId: String(this.steps),
        timing: {
          phase: 'turn',
          ms: elapsed(this.lastTurn, received),
          outcome,
          tools: this.turnTools,
          usageKnown,
        },
      })
      this.lastTurn = received
      if (!usageKnown) {
        this.opt.report({
          type: 'tool',
          title: 'OpenCode · расход шага не подтверждён',
          session: this.session,
        })
        if (this.opt.requiresUsage) {
          this.block = 'OpenCode: расход не подтверждён при заданном бюджете.'
          return
        }
      }
      if (usage && usageKnown) {
        for (const k of Object.keys(usage) as (keyof Usage)[]) this.usage[k] += usage[k]
        this.opt.report({
          type: 'usage',
          title: 'OpenCode · сообщённые токены шага',
          session: this.session,
          ...this.usage,
        })
      }
      this.opt.report({
        type: 'tool',
        title:
          'OpenCode · ответ ' +
          this.steps +
          ' · ' +
          (['stop', 'tool-calls', 'length'].includes(part.reason) ? part.reason : 'неизвестно'),
        action: 'model',
        actionStatus: ['stop', 'tool-calls', 'length'].includes(part.reason) ? part.reason : 'unknown',
        stepId: String(this.steps),
        session: this.session,
      })
      this.final = part.reason === 'stop' && !!this.answer.trim() && this.failedWrites.size === 0
    }
  }
  lengthReason() {
    return (
      'OpenCode: вывод обрезан лимитом генерации (output-limit)' +
      (this.lengthStops ? '; завершений length: ' + this.lengthStops : '') +
      '. Финальный ответ и последующие записи не подтверждены.'
    )
  }
  finish() {
    if (this.block) return 'БЛОКИРОВКА. ' + this.block
    if (!this.final && this.lastFinishReason === 'length') {
      this.outputLimit = true
      return 'БЛОКИРОВКА. ' + this.lengthReason()
    }
    if (!this.final || this.active || !this.answer || this.failedWrites.size)
      return 'БЛОКИРОВКА. OpenCode не подтвердил успешное завершение последнего шага или записи.'
    const question = parseQuestion(this.answer)
    if (question.kind === 'invalid' || (question.kind === 'question' && this.answerRedacted))
      return 'БЛОКИРОВКА. OpenCode: некорректный или закрытый запрос уточнения.'
    if (this.deniedCount) {
      if (
        !this.witness ||
        [...this.denied].some((file) => !unchangedDeniedPath(this.opt.cwd, file, this.witness!))
      )
        return 'БЛОКИРОВКА. OpenCode: после отказа не подтверждена неизменность другого файла.'
    }
    if (this.opt.write && !this.files.size && question.kind !== 'question')
      return 'БЛОКИРОВКА. OpenCode не подтвердил успешное завершение последнего шага или записи.'
    if (this.deniedCount && question.kind !== 'question')
      return (
        this.answer +
        '\n\nФакты Studio: отклонено попыток записи других файлов: ' +
        this.deniedCount +
        '. Подтверждённые записи текущего этапа: ' +
        ([...this.files].join(', ') || 'нет') +
        '. Остальные файлы не подтверждены как выполненные.'
      )
    return this.answer
  }
}

function validateSyntax(cwd: string, file: string) {
  const path = join(cwd, projectPath(cwd, file, true)),
    stat = fs.statSync(path)
  if (stat.size > 2 * 1024 * 1024)
    return {
      checked: false,
      hit: false,
      failure: 'Синтаксис файла ' + file + ' не проверен: превышен размер 2 МиБ.',
    }
  const lang = scriptLanguage(file),
    html = /\.html$/i.test(file)
  if (!lang && !html) return { checked: false, hit: false, failure: undefined }
  const bytes = fs.readFileSync(path),
    after = fs.statSync(path)
  if (
    bytes.length > 2 * 1024 * 1024 ||
    stat.size !== bytes.length ||
    after.size !== stat.size ||
    stat.mtimeMs !== after.mtimeMs ||
    stat.ctimeMs !== after.ctimeMs ||
    stat.ino !== after.ino ||
    projectPath(cwd, file, true) !== file
  )
    throw Error('File changed during check')
  return staticCheckCache.run(
    {
      project: cwd,
      file,
      kind: html ? 'inlineScripts:ast-grep:0.51.4:node-vm:v1' : 'ast-grep:0.51.4:' + lang,
      bytes,
    },
    () => {
      const source = bytes.toString('utf8')
      if (html) {
        const result = inlineScripts(source)
        return {
          checked: !result.failure && result.checks.some((c) => c.includes('проверен (')),
          failure: result.failure,
        }
      }
      const failure = parse(lang!, source)
        .root()
        .find({ rule: { kind: 'ERROR' } })
        ? 'Синтаксическая ошибка в ' + file + '.'
        : undefined
      return { checked: !failure, failure }
    },
  )
}
type OpenCodeOptions = Options & {
  provider: OpenCodeProvider
  targetFile?: string
  protectAcceptance?: boolean
  requiresUsage?: boolean
  gitTask?: GitJobInfo
}
const localSlot = new LocalSlot()
export async function executeOpenCode(opt: OpenCodeOptions) {
  const model = selectedOpenCodeModel(opt.provider, opt.model)
  let release: (() => void) | undefined,
    deferred = false
  try {
    if (model.startsWith('ollama/')) {
      const queuedAt = performance.now()
      opt.report({
        type: 'tool',
        title: 'OpenCode · ожидание локального слота',
        action: 'queue',
        actionStatus: 'waiting',
      })
      try {
        release = await localSlot.acquire(opt.signal)
      } catch (e) {
        opt.report({
          type: 'timing',
          title: 'OpenCode · ожидание локального слота отменено',
          timing: { phase: 'queue', ms: elapsed(queuedAt), outcome: 'cancelled' },
        })
        throw e
      }
      opt.report({
        type: 'timing',
        title: 'OpenCode · ожидание локального слота',
        timing: { phase: 'queue', ms: elapsed(queuedAt), outcome: 'acquired' },
      })
      opt.report({
        type: 'tool',
        title: 'OpenCode · локальный слот получен, подключение',
        action: 'queue',
        actionStatus: 'acquired',
      })
    }
    return await executeOpenCodeUnlocked(opt, model, (exited) => {
      if (release) {
        deferred = true
        void exited.then(release)
      }
    })
  } finally {
    if (!deferred) release?.()
  }
}
async function executeOpenCodeUnlocked(
  opt: OpenCodeOptions,
  model: string,
  onUnconfirmedClose: (exited: Promise<void>) => void,
) {
  const prepareStarted = performance.now()
  if (opt.signal.aborted) throw Error('Прервано')
  let targetFile: string | undefined,
    witness: ScopeWitness | undefined,
    agent: string,
    run: ReturnType<typeof resolveOpenCode>,
    env: ReturnType<typeof openCodeEnvironment>,
    preflight: Awaited<ReturnType<typeof preflightOpenCode>> | undefined,
    preflightStarted: number | undefined,
    preflightMs: number | undefined
  try {
    witness = isolatedProject(opt.cwd, opt.gitTask, !!opt.targetFile && opt.write)
    targetFile = opt.targetFile ? projectPath(opt.cwd, opt.targetFile) : undefined
    if (opt.protectAcceptance && targetFile && isAcceptanceTestPath(targetFile))
      throw Error('OpenCode: цель разработчика указывает на защищённый тест.')
    const config = openCodeConfiguration(model, opt.write, targetFile, !!opt.gitTask, opt.protectAcceptance)
    agent = config.agent
    run = resolveOpenCode()
    env = openCodeEnvironment(config.config)
    preflightStarted = performance.now()
    preflight = await preflightOpenCode(run, {
      cwd: opt.cwd,
      model,
      agent,
      permissions: config.permissions,
      policies: config.policies,
      env,
      signal: opt.signal,
    })
    preflightMs = elapsed(preflightStarted)
    if (opt.signal.aborted) throw Error('Прервано')
  } catch (e) {
    preflightMetadata.invalidate()
    if (e instanceof OpenCodeAuthError)
      opt.report({ type: 'error', title: e.failure.message, authFailure: e.failure })
    opt.report({
      type: 'timing',
      title: 'OpenCode · подготовка не завершена',
      timing: {
        phase: 'prepare',
        ms: elapsed(prepareStarted),
        outcome: 'failed',
        ...(preflightStarted !== undefined ? { preflightMs: elapsed(preflightStarted) } : {}),
      },
    })
    throw e
  }
  opt.report({
    type: 'timing',
    title: 'OpenCode · подготовка этапа',
    timing: {
      phase: 'prepare',
      ms: elapsed(prepareStarted),
      preflightMs,
      cache: preflight!.cache,
      ...(preflight!.coalesced ? { coalesced: true } : {}),
    },
  })
  const spawnedAt = performance.now()
  const child = spawn(
    run.cmd,
    [
      ...run.args,
      'run',
      '--standalone',
      '--archived',
      '--title',
      'AI Studio stage',
      '--format',
      'json',
      '--agent',
      agent,
      '--model',
      model,
      '--auto',
    ],
    {
      cwd: opt.cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
  let buffer = '',
    settled = false,
    closed = false,
    closedAt: number | undefined,
    successful = false
  const stream = new Stream(opt, targetFile, model, spawnedAt, witness)
  let doneResolve!: (value: string) => void, doneReject!: (error: Error) => void
  const done = new Promise<string>((resolve, reject) => {
    doneResolve = resolve
    doneReject = reject
  })
  void done.catch(() => {})
  const exited = new Promise<void>((resolve) =>
    child.once('close', () => {
      closed = true
      closedAt = performance.now()
      resolve()
    }),
  )
  function settle(result: string | Error, graceful = false) {
    if (settled) return
    settled = true
    if (result instanceof Error) doneReject(result)
    else doneResolve(result)
    // v2.7.0 noninteractive emits a native auth error only after the terminal
    // session outcome. Permit the existing bounded close grace to run normally
    // before tearing down the standalone server lease; don't replay the task.
    if (!closed && !graceful) child.kill()
  }
  function stop(reason: string, graceful = false) {
    settle('БЛОКИРОВКА. ' + reason + ' Проверьте уже записанные файлы перед повтором.', graceful)
  }
  const abort = () => settle(Error('Прервано'))
  const timer = setTimeout(
    () => stop('OpenCode: достигнут предел времени этапа.'),
    (opt.write ? openCodeLimits.writeMinutes : openCodeLimits.readOnlyMinutes) * 60000,
  )
  opt.signal.addEventListener('abort', abort, { once: true })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    if (settled) return
    buffer += chunk
    if (buffer.length > 4_000_000) {
      stop('OpenCode: превышен размер JSON-события.')
      return
    }
    let newline: number
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      try {
        stream.line(line)
      } catch {
        stop('OpenCode: ошибка обработки JSON-события.')
        return
      }
      if (stream.block) {
        stop(stream.block, stream.authTimeout)
        return
      }
      if (opt.signal.aborted) return
    }
  })
  // Drain stderr, never persist raw logs containing prompt/credentials.
  child.stderr.resume()
  child.on('error', () => settle(Error('OpenCode: не удалось запустить CLI.')))
  child.stdin.on('error', () => {
    /* close event provides terminal status */
  })
  child.on('close', (code) => {
    if (settled) return
    if (buffer.trim())
      try {
        stream.line(buffer.trim())
      } catch {
        stop('OpenCode: ошибка последнего JSON-события.')
        return
      }
    if (stream.block) {
      stop(stream.block)
      return
    }
    if (code !== 0) {
      if (stream.lastFinishReason === 'length') {
        stream.outputLimit = true
        stop('OpenCode: CLI завершился с ошибкой после обрезания генерации (length).')
      } else stop('OpenCode: команда завершилась с ошибкой.')
      return
    }
    let answer = stream.finish()
    if (!/^БЛОКИРОВКА/i.test(answer)) {
      for (const file of stream.files) {
        const started = performance.now()
        try {
          const check = validateSyntax(opt.cwd, file)
          opt.report({
            type: 'timing',
            title: 'OpenCode · статическая проверка ' + file,
            session: stream.session,
            timing: {
              phase: 'check',
              ms: elapsed(started),
              outcome: check.failure ? 'failed' : check.checked ? 'checked' : 'skipped',
              ...(check.checked ? { cache: check.hit ? 'hit' : 'miss' } : {}),
            },
          })
          if (check.failure) {
            answer = 'БЛОКИРОВКА. ' + check.failure
            break
          }
          opt.report({
            type: 'test',
            title: check.checked
              ? 'OpenCode · синтаксическая проверка ' + file + (check.hit ? ' (кеш точных байтов)' : '')
              : 'OpenCode · синтаксическая проверка не применена: ' + file,
            check: check.checked
              ? 'Синтаксис проверен: ' + file + (check.hit ? ' (кеш)' : '')
              : 'Синтаксис не проверен: ' + file,
            session: stream.session,
            action: 'static-check',
            actionStatus: check.checked ? (check.hit ? 'hit' : 'miss') : 'skipped',
          })
        } catch {
          opt.report({
            type: 'timing',
            title: 'OpenCode · статическая проверка не завершена',
            session: stream.session,
            timing: { phase: 'check', ms: elapsed(started), outcome: 'failed' },
          })
          answer = 'БЛОКИРОВКА. OpenCode: не удалось проверить изменённый файл.'
          break
        }
      }
    }
    settle(answer)
  })
  // stdin avoids leaking the task in Windows process command lines.
  child.stdin.end(opt.prompt + '\n')
  if (opt.signal.aborted) abort()
  try {
    let answer = await done
    // Read only the loaded runner metadata. The OpenCode model's logical
    // window is not the physical Ollama context length; never invent it.
    if (stream.outputLimit && model.startsWith('ollama/') && !opt.signal.aborted) {
      try {
        const res = await fetch('http://127.0.0.1:11434/api/ps', {
          signal: AbortSignal.timeout(1500),
          redirect: 'error',
        })
        if (res.ok) {
          const data = (await res.json()) as {
            models?: Array<{ name?: string; model?: string; context_length?: number }>
          }
          const tag = model.slice('ollama/'.length)
          const runner = data.models?.find((item) => item.name === tag || item.model === tag)
          const context = count(runner?.context_length)
          if (context && context > 0)
            answer +=
              ' Фактическое окно загруженного Ollama (' +
              tag +
              ', при проверке): ' +
              context +
              ' токенов. Это не лимит одного ответа и не клиентское окно OpenCode.'
        }
      } catch {
        /* no runner evidence; do not guess */
      }
    }
    successful = !/^\s*[*#\s]*БЛОКИРОВКА/i.test(answer) && !opt.signal.aborted
    return answer
  } finally {
    if (!successful) preflightMetadata.invalidate(preflight!.key)
    settled = true
    clearTimeout(timer)
    opt.signal.removeEventListener('abort', abort)
    if (!closed) {
      let grace: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        exited,
        new Promise<void>((r) => {
          grace = setTimeout(r, 1500)
        }),
      ])
      clearTimeout(grace)
      if (!closed) {
        child.kill('SIGKILL')
        let finalGrace: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          exited,
          new Promise<void>((r) => {
            finalGrace = setTimeout(r, 1500)
          }),
        ])
        clearTimeout(finalGrace)
        if (!closed) onUnconfirmedClose(exited)
      }
    }
    opt.report({
      type: 'timing',
      title: 'OpenCode · наблюдаемое время CLI',
      session: stream.session,
      timing: {
        phase: 'complete',
        ms: elapsed(spawnedAt, closedAt ?? performance.now()),
        outcome: closed ? 'closed' : 'close-unconfirmed',
        ...(!successful ? { incomplete: true } : {}),
      },
    })
  }
}

export async function checkOpenCode(signal: AbortSignal) {
  const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-opencode-check-')))
  try {
    const run = resolveOpenCode()
    const results: string[] = []
    for (const [provider, model] of Object.entries(openCodeModels)) {
      const { config, agent, permissions, policies } = openCodeConfiguration(
        model,
        provider !== 'opencode-gpt',
      )
      try {
        await preflightOpenCode(run, {
          cwd,
          model,
          agent,
          permissions,
          policies,
          env: openCodeEnvironment(config),
          signal,
        })
        results.push(model + ' · доступна')
      } catch (e) {
        if (signal.aborted) throw e
        results.push(model + ' · не подтверждена')
      }
    }
    return { name: results.join('; ') }
  } finally {
    try {
      fs.rmdirSync(cwd)
    } catch {
      /* preserve unexpected files for inspection */
    }
  }
}

export async function listOpenCodeCatalog(
  signal: AbortSignal,
): Promise<{ models: string[]; unavailable: string[] }> {
  const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-opencode-catalog-')))
  try {
    const run = resolveOpenCode()
    const env = openCodeEnvironment({
      policies: ['mcp.use', 'skill.use', 'plugin.use', 'websearch.use'].map((action) => ({
        action,
        resource: '*',
        effect: 'deny',
      })),
    })
    const get = (...cmd: string[]) => inspectCLI(run, cmd, cwd, env, signal)
    if ((await get('--version')) !== 'opencode v' + openCodeVersion) return { models: [], unavailable: [] }
    const auth = parseJSON(await get('--standalone', 'auth', 'list', '--format', 'json'))
    const accepts = (provider: 'openai' | 'kimi-code-plan-global') =>
      connectionSummary(auth, provider).allowed
    const result = [] as string[],
      unavailable = [] as string[]
    const models = (await get('--standalone', 'models'))
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean)
    for (const raw of models) {
      let id: string
      try {
        id = modelId(raw)
      } catch {
        continue
      }
      if (id.startsWith('openai/') && !accepts('openai')) continue
      if (id.startsWith('kimi-code-plan-global/') && !accepts('kimi-code-plan-global')) continue
      if (id.startsWith('ollama/')) {
        try {
          await verifyOllamaAlias(id, signal)
        } catch {
          unavailable.push(id)
        }
      }
      result.push(id)
    }
    return { models: [...new Set(result)].sort(), unavailable: [...new Set(unavailable)].sort() }
  } catch {
    return { models: [], unavailable: [] }
  } finally {
    try {
      fs.rmdirSync(cwd)
    } catch {}
  }
}
