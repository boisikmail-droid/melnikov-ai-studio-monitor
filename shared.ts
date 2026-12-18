export interface Event {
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
}
export interface State {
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
  }
  diagnostics: Record<string, string>
  port: number
  version: string
  count: number
}
