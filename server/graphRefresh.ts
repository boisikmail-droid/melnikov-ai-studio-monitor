import type { DatabaseSync } from 'node:sqlite'
import { relative } from 'node:path'
import { pathsOverlap } from './projects.ts'
import type { GraphifyIndexStatus, GraphifyRefresh } from '../shared.ts'
import type { createGraphify } from './graphify.ts'
import { InputError } from './apiInput.ts'
import { graphSettings, setGraphRefresh, interruptedGraphRefreshes } from './projectGraph.ts'

type Cause = NonNullable<GraphifyRefresh['cause']>
type Pending = { root: string; refresh: GraphifyRefresh }
type Context = {
  db: DatabaseSync
  graphify?: ReturnType<typeof createGraphify>
  root: (id: string) => string
  busy: (id: string) => boolean
  locks: Map<string, string>
  isClosed: () => boolean
  changed: (id: string, value: GraphifyRefresh) => void
  notify: () => void
  event: (id: string, value: GraphifyRefresh, title: string) => void
}
const now = () => new Date().toISOString()
const failure =
  'Не удалось обновить Graphify. Проверьте прежнюю карту и при необходимости запустите полную сборку вручную.'
const staleIndex = (index?: GraphifyIndexStatus) =>
  index ? { ...index, state: 'stale' as const } : undefined

// One local builder for both automatic and explicit full rebuilds. Queued work
// reserves its project root, not a model slot; no polling or startup rescans.
export function createGraphRefreshQueue(c: Context) {
  const pending = new Map<string, Pending>()
  let running = false
  let scheduled = false

  function safeNotify() {
    try {
      c.notify()
    } catch {
      console.warn('Graphify: notification failed')
    }
  }
  function publish(id: string, value: GraphifyRefresh, title?: string) {
    if (c.isClosed()) return
    setGraphRefresh(c.db, id, value)
    c.changed(id, value)
    if (title) c.event(id, value, title)
  }
  function finishError(id: string, refresh: GraphifyRefresh, message = failure) {
    try {
      publish(
        id,
        {
          ...refresh,
          state: 'error',
          outcome: 'error',
          error: message,
          index: staleIndex(refresh.index),
          finishedAt: now(),
        },
        'Graphify · обновление не завершено',
      )
    } catch {
      console.warn('Graphify: failed to persist refresh outcome')
      safeNotify()
    }
  }
  function cancel(id: string) {
    const item = pending.get(id)
    if (!item) return
    pending.delete(id)
    try {
      publish(
        id,
        {
          ...item.refresh,
          state: 'idle',
          outcome: 'cancelled',
          finishedAt: now(),
        },
        'Graphify · автообновление отменено',
      )
    } catch {
      finishError(id, item.refresh)
    }
    kick()
  }
  function recover() {
    // At-most-once restart policy: never infer a new scan from old task status.
    // The old atomic index may still exist; an explicit check/rebuild is required.
    for (const { project, refresh } of interruptedGraphRefreshes(c.db))
      finishError(
        project,
        refresh,
        'Обновление прервано перезапуском Studio. Проверьте карту или пересоберите её вручную.',
      )
  }
  function enqueue(id: string, root: string, cause: Exclude<Cause, 'manual'>, task?: string) {
    if (!c.graphify || c.isClosed()) return
    const settings = graphSettings(c.db, id)
    if (!settings.enabled || !settings.autoRefresh) return
    if (pending.has(id)) return // same project already owns a pending refresh
    const value: GraphifyRefresh = {
      state: 'queued',
      cause,
      ...(task ? { task } : {}),
      queuedAt: now(),
      ...(settings.refresh?.index ? { index: settings.refresh.index } : {}),
    }
    pending.set(id, { root, refresh: value })
    try {
      publish(id, value, 'Graphify · автообновление в очереди')
    } catch {
      pending.delete(id)
      finishError(id, value)
    }
    kick()
  }
  function kick() {
    if (scheduled || running || !pending.size || c.isClosed()) return
    scheduled = true
    setImmediate(() => {
      scheduled = false
      if (!c.isClosed())
        void drain().catch(() => {
          // Never leave an unobserved background rejection or retry a failed entry indefinitely.
          for (const [id, item] of pending) {
            pending.delete(id)
            finishError(id, item.refresh)
          }
          safeNotify()
        })
    })
  }
  async function perform(id: string, root: string, value: GraphifyRefresh, force: boolean) {
    running = true
    const refresh: GraphifyRefresh = { ...value, state: 'building', startedAt: now() }
    try {
      publish(id, refresh, force ? 'Graphify · полная сборка' : 'Graphify · проверка изменений')
      const result = force
        ? { outcome: 'built' as const, index: await c.graphify!.build(id, root) }
        : await c.graphify!.refreshIfChanged(id, root)
      if (result.index.state !== 'ready') throw new Error('Unverified index')
      const ready: GraphifyRefresh = {
        ...refresh,
        state: 'ready',
        outcome: result.outcome,
        index: result.index,
        finishedAt: now(),
      }
      publish(
        id,
        ready,
        result.outcome === 'built' ? 'Graphify · карта обновлена' : 'Graphify · без изменений',
      )
      return result.index
    } catch {
      finishError(id, refresh)
      if (force) throw new InputError(failure)
    } finally {
      running = false
    }
  }
  async function drain() {
    if (running || c.isClosed()) return
    for (const [id, item] of pending) {
      if (c.isClosed()) return
      const settings = graphSettings(c.db, id)
      if (!settings.enabled || !settings.autoRefresh) {
        cancel(id)
        continue
      }
      let root: string
      try {
        root = c.root(id)
        if (relative(item.root, root) !== '') throw new Error('Project root changed')
      } catch {
        pending.delete(id)
        finishError(
          id,
          item.refresh,
          'Папка проекта изменилась или недоступна. Автообновление отменено без сканирования.',
        )
        continue
      }
      if (c.busy(id)) continue
      // Replace the queue reservation with the active root lock synchronously,
      // before any await. The user's completed task is already persisted.
      pending.delete(id)
      c.locks.set(id, root)
      try {
        await perform(id, root, item.refresh, false)
      } finally {
        c.locks.delete(id)
        if (!c.isClosed()) safeNotify()
      }
      if (!c.isClosed()) kick()
      return
    }
  }
  async function manual(id: string, root: string) {
    if (!c.graphify || running)
      throw new InputError('Graphify занят другой сборкой. Повторите после её завершения.')
    const settings = graphSettings(c.db, id)
    try {
      // Manual caller already acquired the same project graph lock.
      return (await perform(
        id,
        root,
        {
          state: 'building',
          cause: 'manual',
          ...(settings.refresh?.index ? { index: settings.refresh.index } : {}),
        },
        true,
      ))!
    } finally {
      kick()
    }
  }
  return {
    recover,
    enqueue,
    kick,
    cancel,
    manual,
    reserved: (root: string) => [...pending.values()].some((item) => pathsOverlap(root, item.root)),
    queued: () => pending.size,
    building: () => running,
  }
}
