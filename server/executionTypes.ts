import type { EconomyTiming, OpenCodeAuthFailure } from '../shared.ts'
export type Signal = {
  type: 'start' | 'message' | 'tool' | 'test' | 'error' | 'file' | 'usage' | 'timing'
  title: string
  session?: string
  model?: string
  file?: string
  check?: string
  total?: number
  input?: number
  output?: number
  cached?: number
  freshInput?: number
  timing?: EconomyTiming
  reasoning?: number
  cacheWrite?: number
  action?: string
  actionStatus?: string
  stepId?: string
  text?: string
  authFailure?: OpenCodeAuthFailure
}
export type Options = {
  cwd: string
  prompt: string
  write: boolean
  signal: AbortSignal
  report: (event: Signal) => void
  model?: string
  simple?: boolean
}
