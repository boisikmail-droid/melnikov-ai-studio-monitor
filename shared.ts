export interface Event {
  workerId?: string
  localUsage?: { input: number; output: number; total: number }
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
export interface Project {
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
export interface StudioRole {
  roleId?: string
  person?: string
  provider?: 'qwen' | 'kimi' | 'kimi-code' | 'codex'
  preferredModel?: string
  id: string
  name: string
  instruction: string
  write: boolean
}
export interface StudioAgent extends StudioRole {
  person: string
  provider: 'qwen' | 'kimi' | 'kimi-code' | 'codex'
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
export interface Stage extends StudioRole {
  finalReview?: true
  assignment?: string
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
  attempt: number
  status: string
}
export interface Job {
  finalReview?: boolean
  priorSupervisionTokens?: number
  provider?: 'qwen' | 'kimi' | 'kimi-code' | 'codex'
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
