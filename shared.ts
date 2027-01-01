export const openCodeProviders = ['opencode-gpt', 'opencode-kimi', 'opencode-qwen', 'opencode'] as const
export type OpenCodeProvider = (typeof openCodeProviders)[number]
export type StudioProvider = 'qwen' | 'kimi' | 'kimi-code' | 'codex' | OpenCodeProvider
export function isOpenCodeProvider(value: unknown): value is OpenCodeProvider {
  return openCodeProviders.some((p) => p === value)
}
export function localProvider(value: StudioProvider | undefined, model?: string) {
  return (
    value === 'qwen' || value === 'opencode-qwen' || (value === 'opencode' && !!model?.startsWith('ollama/'))
  )
}
export const openCodeLimits = {
  readOnlySteps: 12,
  writeSteps: 24,
  readOnlyMinutes: 5,
  writeMinutes: 10,
  tools: 80,
} as const

// Kimi Code CLI does not expose usage in stream-json; these are per-stage safety limits, not token budgets.
export const kimiCliLimits = {
  readOnlyCalls: 50,
  writeCalls: 80,
  repeatedReads: 4,
  readOnlyMinutes: 5,
  writeMinutes: 10,
} as const

export interface EconomyUsage {
  input: number
  output: number
  total: number
  freshInput?: number
  cached?: number
  write?: number
  reasoning?: number
  partial?: boolean
}
export interface EconomyTiming {
  phase: 'queue' | 'prepare' | 'first-event' | 'first-visible' | 'turn' | 'complete' | 'check'
  ms: number
  cache?: 'hit' | 'miss'
  preflightMs?: number
  tools?: number
  outcome?: string
  usageKnown?: boolean
  incomplete?: boolean
  coalesced?: boolean
}
export interface StageEconomy {
  queueMs?: number
  preflightMs?: number
  preflightCache?: 'hit' | 'miss'
  preflightCoalesced?: boolean
  prepareMs?: number
  firstEventMs?: number
  firstVisibleMs?: number
  cliMs?: number
  finalTurnMs?: number
  turns?: { stepId: string; elapsedMs: number; outcome: string; tools: number }[]
  usage?: EconomyUsage
  usageEvents?: number
  missingUsageEvents?: number
  staticChecks?: { hits: number; misses: number; skipped: number; failed: number; ms: number }
  sessionReuse?: 'new' | 'resumed'
}
export interface Event {
  workerId?: string
  timing?: EconomyTiming
  localUsage?: {
    input: number
    output: number
    total: number
    cached?: number
    freshInput?: number
    reasoning?: number
    write?: number
  }
  action?: string
  actionStatus?: string
  stepId?: string
  stageIndex?: number
  attempt?: number
  key: string
  time: string
  session: string
  type: string
  title: string
  text?: string
  parent?: string
  name?: string
  role?: string
  model?: string
  effort?: string
  target?: string
  task?: string
  file?: string
  source?: string
  usage?: {
    input?: number
    output?: number
    cached?: number
    freshInput?: number
    reasoning?: number
    total?: number
    context?: number
    window?: number
    write?: number
  }
  limits?: any
  documented?: { mode?: string; task?: string; assignment?: string; skills?: string; status?: string }
}
// time ISO, session=thread id. type: session,start,stop,finish,error,tool,plan,spawn,prompt,assignment,instruction,reply,message,file,usage,limits,test,decision
export type Row = Event & { project: string; id: number }
export interface Task {
  automatic?: boolean
  session?: string
  activity?: string
  id: string
  title: string
  status: string
  owner: string
  text: string
  project: string
}
export interface GitProjectStatus {
  enabled: boolean
  kind: 'none' | 'repo' | 'unsafe'
  branch?: string
  head?: string
  unborn: boolean
  dirty: boolean
  staged: boolean
  remoteAttached: boolean
  remotes: { name: string; url: string; pushable: boolean }[]
  files: { path: string; status: string }[]
  omitted?: number
  blocked?: string
  active: boolean
}
export interface GitDiscardFile {
  path: string
  status: string
  sha256: string
  blob: string
}
export interface GitDiscardPending {
  phase: 'prepared' | 'ready'
  baseHead: string
  taskBefore: string
  files: GitDiscardFile[]
  recoveryHead?: string
  started: string
}
export interface GitDiscardPreview {
  job: string
  project: string
  taskBranch: string
  taskHead: string
  baseBranch: string
  baseHead: string
  paths: { path: string; status: string }[]
  committedPaths: { path: string; status: string }[]
  needsCommit: boolean
  recoveryReady?: boolean
  revision: string
}
export interface GitDiscardResult {
  ok: true
  recoveryBranch: string
  recoveryCommit: string
  baseBranch: string
}
export interface GitJobInfo {
  baseBranch: string
  baseCommit: string
  taskBranch: string
  taskHead?: string
  commits?: { hash: string; time: string }[]
  merged?: { hash: string; time: string }
  discardPending?: GitDiscardPending
  files?: { path: string; sha256: string }[]
}
export interface ProjectMemorySections {
  architecture: string
  stack: string
  conventions: string
  decisions: string
  pitfalls: string
}
export interface ProjectMemorySummary {
  revision: string
  updated: string
  chars: number
}
export interface ProjectMemory extends ProjectMemorySummary {
  sections: ProjectMemorySections
}
export interface GraphifyIndexStatus {
  available: boolean
  state: 'unavailable' | 'missing' | 'ready' | 'stale'
  version?: string
  indexDigest?: string
  builtAt?: string
  branch?: string
  head?: string
  files?: number
  nodes?: number
  edges?: number
  reason?: string
}
export interface GraphifyQueryResult {
  text: string
  indexDigest: string
  version: string
  query: string
  chars: number
}
export interface GraphifyContextSummary {
  id: string
  indexDigest: string
  version: string
  query: string
  chars: number
  created: string
  policy?: 'initial-orientation'
  usedAt?: string
  disabledAt?: string
  lastState?: 'ready' | 'stale' | 'disabled'
}
export interface GraphifyContext extends GraphifyContextSummary {
  text: string
}
export interface GraphifyRefresh {
  state: 'idle' | 'queued' | 'building' | 'ready' | 'error'
  cause?: 'task' | 'commit' | 'merge' | 'manual'
  task?: string
  queuedAt?: string
  startedAt?: string
  finishedAt?: string
  outcome?: 'built' | 'unchanged' | 'error' | 'cancelled'
  error?: string
  index?: GraphifyIndexStatus
}
export interface GraphifyStatus extends Omit<GraphifyIndexStatus, 'state'> {
  enabled: boolean
  autoRefresh: boolean
  refresh?: GraphifyRefresh
  state: GraphifyIndexStatus['state'] | 'disabled' | 'busy'
  context?: GraphifyContext
}
export interface Project {
  graphify?: { enabled: boolean; autoRefresh?: boolean; refresh?: GraphifyRefresh }
  memory?: ProjectMemorySummary
  gitWorkflow?: boolean
  id: string
  name: string
  path: string
  color: string
  icon: string
  favorite: boolean
  paused: boolean
  archived: boolean
  budget: number
  muted: string[]
  stack: string[]
  docs: Record<string, string>
  skills: string[]
  roles: Record<string, string>
  tasks: Task[]
  error: string
  structure: string[]
  git: boolean
}
export interface Settings {
  port: number
  interval: number
  days: number
  budget: number
  full: boolean
  codex: boolean
  files: boolean
  desktop: boolean
  muted: string[]
  thresholds: number[]
  kimiKey: string
}
export interface KimiQuotaWindow {
  label: string
  ratio?: number
  used?: number
  remaining?: number
  limit?: number
  reset?: string
}
export interface KimiQuota {
  time: string
  windows: KimiQuotaWindow[]
  error?: string
}
export interface State {
  studio?: {
    jobs: Job[]
    skills?: StudioSkillSummary[]
    roles: StudioRole[]
    agents: StudioAgent[]
    teams: Record<string, string[]>
    models?: Record<string, string[]>
    control: boolean
  }
  projects: Project[]
  events: Row[]
  settings: Settings
  system: {
    cpu: number
    ram: number
    total: number
    free: number
    rss: number
    self: number
    processes: string[]
    ports: string[]
    gpus?: {
      name: string
      id: string
      load: number
    }[]
  }
  diagnostics: Record<string, string>
  port: number
  version: string
  count: number
  history?: { generation: string; cutoff: number; high: number }
  kimiQuota?: KimiQuota
  codexQuota?: Pick<Row, 'time' | 'limits'>
  codexTokensToday?: number
}
export interface SkillRef {
  id: string
  version: string
  hash: string
}
export interface StudioSkillSummary extends SkillRef {
  name: string
  description: string
  chars: number
  builtin: boolean
  source?: string
  license?: string
}
export interface StudioSkill extends StudioSkillSummary {
  instructions: string
  markdown: string
}
export interface RolePromptSnapshot {
  schema: 1
  version: string
  roleId: string
  roleName: string
  brief: string
  source: 'builtin' | 'custom' | 'personal'
  hash: string
}
export interface StudioRole {
  prompt?: RolePromptSnapshot
  skillRefs?: SkillRef[]
  roleId?: string
  person?: string
  provider?: StudioProvider
  preferredModel?: string
  id: string
  name: string
  instruction: string
  write: boolean
}
export interface StudioAgent extends StudioRole {
  person: string
  provider: StudioProvider
}
export interface StageCheckpoint {
  status: string
  summary: string
  files: string[]
  checks: string[]
  issues?: string[]
  criteria?: string[]
  nextStep?: string
}
export interface StudioQuestion {
  id: string
  stepIndex: number
  attempt: number
  askedAt: string
  text: string
  reason?: string
  options: { id: string; label: string }[]
  planRevision?: string
}
export interface StudioQuestionRecord {
  question: StudioQuestion
  answer?: { text: string; optionId?: string; answeredAt: string }
  cancelledAt?: string
}
export type OpenCodeAuthProvider = 'openai' | 'kimi-code-plan-global'
export interface OpenCodeAuthFailure {
  provider: OpenCodeAuthProvider
  reason: 'expired' | 'timeout' | 'missing' | 'ambiguous' | 'provider-auth'
  message: string
}
// An explicit retry is safe only when this specific failed attempt contains
// no visible generation/tool/write/usage evidence. Other failures use rework.
export function retryableAuthStage(job: Job) {
  const step = job.steps[job.index]
  const model = step?.preferredModel || step?.model
  const failure = step?.authFailure
  const economy = step?.economy
  return !!(
    step &&
    ['Ошибка', 'Заблокировано'].includes(job.status) &&
    step.status === job.status &&
    failure &&
    isOpenCodeProvider(step.provider || job.provider) &&
    model &&
    model.split('/')[0] === failure.provider &&
    (!step.preferredModel || !step.model || step.preferredModel === step.model) &&
    economy?.usageEvents === 0 &&
    economy.missingUsageEvents === 0 &&
    economy.firstVisibleMs === undefined &&
    !economy.turns?.length &&
    !economy.usage?.total &&
    !step.files?.length &&
    !step.checkpoint?.files?.length
  )
}
export interface OpenCodeAuthStatus {
  provider: OpenCodeAuthProvider
  configured: boolean
  connection: 'oauth' | 'key' | 'none' | 'ambiguous' | 'unknown'
  state: 'unchecked' | 'checking' | 'ready' | 'connecting' | 'needs-login' | 'error'
  reason?: string
  savedKey?: boolean
  canConnect: boolean
  operation?: { startedAt: string }
}
export interface StageActivity {
  time: string
  type: 'prepare' | 'start' | 'tool' | 'message' | 'file' | 'test' | 'error'
  title: string
  action?: string
  actionStatus?: string
  file?: string
  attempt: number
}
export interface AcceptanceSelection {
  profile: 'html-js-v1'
  testerId: string
}
export interface AcceptanceCheck {
  id: string
  status: 'passed' | 'failed' | 'unverified'
  message: string
}
export interface AcceptanceTestResult {
  status: 'passed' | 'failed' | 'unavailable' | 'blocked'
  checks: AcceptanceCheck[]
  durationMs: number
  summary: string
  fingerprint?: string
}
export interface AcceptanceRun extends AcceptanceTestResult {
  phase: 'baseline' | 'verification'
  attempt: number
}
export interface JobAcceptance extends AcceptanceSelection {
  tester: StudioRole
  testPath: 'tests/studio-acceptance.json'
  maxAttempts: number
  attempts: number
  status: 'pending' | 'authoring' | 'baseline' | 'implementing' | 'testing' | 'passed' | 'blocked'
  sha256?: string
  count?: number
  testDigest?: string
  productDigest?: string
  runs: AcceptanceRun[]
  stopReason?: string
}
export interface Stage extends StudioRole {
  acceptanceRole?: 'tester' | 'developer'
  activity?: StageActivity
  authFailure?: OpenCodeAuthFailure
  questions?: StudioQuestionRecord[]
  phase?: string
  contract?: string
  finalReview?: true
  assignment?: string
  // Frozen exact one-file target for a newly validated OpenCode-local plan.
  targetFile?: string
  after?: number[]
  started?: string
  ended?: string
  session?: string
  model?: string
  result?: string
  summary?: string
  tokens?: number
  supervision?: 'start' | 'review'
  typeChecked?: boolean
  files?: string[]
  checks?: string[]
  checkpoint?: StageCheckpoint
  economy?: StageEconomy
  reworkContext?: string
  attempt: number
  status: string
}
export interface Job {
  acceptance?: JobAcceptance
  // Frozen at submission; the browser receives summary fields only.
  skillSnapshots?: Record<string, (StudioSkillSummary & { instructions?: string; markdown?: string })[]>
  graphContext?: GraphifyContextSummary & { text?: string }
  graphRefresh?: GraphifyRefresh
  question?: StudioQuestion
  // The persisted record includes sections; public snapshots expose only its summary.
  projectMemory?: ProjectMemorySummary & { sections?: ProjectMemorySections }
  gitManaged?: boolean
  git?: GitJobInfo
  finalReview?: boolean
  priorSupervisionTokens?: number
  provider?: StudioProvider
  mode?: 'ECO' | 'STANDARD' | 'MAX'
  budget?: number
  parallelism?: number
  optimization?: {
    time: string
    before: number
    after: number
    files: number
    hits: number
    tools: string[]
  }[]
  plan?: { pool: StudioRole[]; revision?: string; approved?: boolean; report?: string }
  slots?: number
  id: string
  project: string
  title: string
  description: string
  created: string
  updated: string
  steps: Stage[]
  index: number
  status: string
  note?: string
  error?: string
}
