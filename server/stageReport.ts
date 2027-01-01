import { relative, isAbsolute } from 'node:path'
import { localProvider, type Job, type Stage, type Event, type Project } from '../shared.ts'
import type { Signal } from './executionTypes.ts'
import { redact, ignored } from './projects.ts'
import { recordTaskFile } from './gitWorkflow.ts'
import { observeStageActivity } from './stageActivity.ts'

export function stageReport(
  j: Job,
  step: Stage,
  p: Project,
  controller: AbortController,
  emit: (type: string, title: string, extra?: Partial<Event>) => void,
  { isClosed, save, spent }: { isClosed: () => boolean; save: (j: Job) => void; spent: (j: Job) => number },
) {
  const { signal } = controller
  const localWorker = localProvider(step.provider || j.provider, step.preferredModel || step.model)
  let total = 0
  const prev: Record<string, number> = {}
  return function report(s: Signal) {
    if (isClosed() || (signal.aborted && s.type !== 'usage' && s.type !== 'timing')) return
    if (s.authFailure) step.authFailure = s.authFailure
    const check = s.check || (s.type === 'test' ? s.title : '')
    if (check) step.checks = [...(step.checks || []), redact(check).slice(0, 180)].slice(-20)
    if (s.type === 'timing' && s.timing && step.economy) {
      const e = step.economy,
        t = s.timing
      switch (t.phase) {
        case 'queue':
          e.queueMs = t.ms
          break
        case 'prepare':
          e.prepareMs = t.ms
          e.preflightMs = t.preflightMs
          e.preflightCache = t.cache
          e.preflightCoalesced = t.coalesced
          break
        case 'first-event':
          e.firstEventMs = t.ms
          break
        case 'first-visible':
          e.firstVisibleMs = t.ms
          break
        case 'turn':
          e.turns = [
            ...(e.turns || []),
            { stepId: s.stepId || '', elapsedMs: t.ms, outcome: t.outcome || 'unknown', tools: t.tools || 0 },
          ].slice(-24)
          if (t.outcome === 'stop') e.finalTurnMs = t.ms
          if (t.usageKnown === true) e.usageEvents = (e.usageEvents || 0) + 1
          else if (t.usageKnown === false) {
            e.missingUsageEvents = (e.missingUsageEvents || 0) + 1
            if (e.usage) e.usage.partial = true
          }
          break
        case 'complete':
          e.cliMs = t.ms
          if (t.incomplete && e.usage) e.usage.partial = true
          break
        case 'check': {
          const c = (e.staticChecks ??= { hits: 0, misses: 0, skipped: 0, failed: 0, ms: 0 })
          c.ms += t.ms
          if (t.outcome === 'failed') c.failed++
          else if (t.outcome === 'skipped') c.skipped++
          else if (t.cache === 'hit') c.hits++
          else if (t.cache === 'miss') c.misses++
          break
        }
      }
      emit('timing', s.title, { timing: t, ...(s.stepId ? { stepId: s.stepId } : {}) })
    } else if (s.type === 'start') {
      step.session = s.session
      step.model = s.model
      emit('start', 'Начало этапа · ' + step.name)
      emit('assignment', step.name + ' · ' + j.title, {
        text: step.assignment || step.instruction + '\n' + j.description,
      })
    } else if (s.type === 'usage') {
      if (s.total == null || s.total < total || (s.total === total && (!step.economy || step.economy.usage)))
        return
      const usage: Record<string, number> = {}
      for (const k of [
        'total',
        'input',
        'output',
        'reasoning',
        'cached',
        'cacheWrite',
        'freshInput',
      ] as const) {
        const v = s[k]
        if (v != null && v >= (prev[k] || 0)) {
          usage[k] = v - (prev[k] || 0)
          prev[k] = v
        }
      }
      step.tokens = (step.tokens || 0) + s.total - total
      total = s.total
      if (step.economy && s.input !== undefined && s.output !== undefined)
        step.economy.usage = {
          input: s.input,
          output: s.output,
          total: s.total,
          ...(s.freshInput !== undefined ? { freshInput: s.freshInput } : {}),
          ...(s.cached !== undefined ? { cached: s.cached } : {}),
          ...(s.cacheWrite !== undefined ? { write: s.cacheWrite } : {}),
          ...(s.reasoning !== undefined ? { reasoning: s.reasoning } : {}),
          ...(step.economy.missingUsageEvents || step.economy.usage?.partial ? { partial: true } : {}),
        }
      if (localWorker)
        emit(
          'usage',
          (step.provider || j.provider)?.startsWith('opencode')
            ? 'OpenCode · локальные токены Qwen'
            : 'Локальные токены Qwen',
          {
            localUsage: {
              input: usage.input || 0,
              output: usage.output || 0,
              total: usage.total,
              ...(usage.cached !== undefined ? { cached: usage.cached } : {}),
              ...(usage.freshInput !== undefined ? { freshInput: usage.freshInput } : {}),
              ...(usage.reasoning !== undefined ? { reasoning: usage.reasoning } : {}),
              ...(usage.cacheWrite !== undefined ? { write: usage.cacheWrite } : {}),
            },
          },
        )
      else {
        const { cacheWrite, ...publicUsage } = usage
        emit('usage', 'Расход токенов', {
          usage: { ...publicUsage, ...(cacheWrite !== undefined ? { write: cacheWrite } : {}) },
        })
      }
      if (j.budget && spent(j) >= j.budget && !signal.aborted) controller.abort('budget')
    } else if (s.type === 'file' && s.file) {
      const file = (isAbsolute(s.file) ? relative(p.path, s.file) : s.file).replaceAll('\\', '/')
      if (
        !file.split('/').includes('..') &&
        !isAbsolute(file) &&
        !ignored.test(file) &&
        redact(file) === file
      ) {
        step.files = [...new Set([...(step.files || []), file])]
        if (j.gitManaged && j.git) recordTaskFile(p.path, j.git, file)
        emit('file', s.title, { file })
      }
    } else
      emit(s.type, s.type === 'message' ? 'Ход работы' : s.title, {
        ...(s.type === 'message' ? { text: redact(s.text || s.title).slice(0, 6000) } : {}),
        ...(s.action ? { action: s.action } : {}),
        ...(s.actionStatus ? { actionStatus: s.actionStatus } : {}),
        ...(s.stepId ? { stepId: s.stepId } : {}),
        ...(s.file && !ignored.test(s.file) && redact(s.file) === s.file ? { file: s.file } : {}),
      })
    observeStageActivity(step, p.path, s)
    if (s.type !== 'usage' && s.type !== 'timing') step.summary = s.title
    save(j)
  }
}
