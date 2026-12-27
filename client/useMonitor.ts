import { useEffect, useRef, useState } from 'react'
import type { State, Row } from '../shared'
import type { Props } from './contract'
import { alerts } from './model'
import { attach } from './links'
import { syncHistory } from './historySync'

async function request<T = unknown>(path: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(path === '/api/studio' ? 240000 : 30000)
  try {
    const response = await fetch(path, {
      method: data === undefined ? 'GET' : 'POST',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        'X-Monitor': '1',
        'Content-Type': 'application/json',
        'X-Studio': sessionStorage.getItem('studio-control') || '',
      },
      body: JSON.stringify(data),
    })
    const json: unknown = await response.json().catch(() => undefined)
    if (!response.ok) {
      const message =
        json && typeof json === 'object' && 'error' in json && typeof json.error === 'string'
          ? json.error
          : 'Ошибка локального сервера (' + response.status + ')'
      throw new Error(message)
    }
    if (json === undefined) throw Error('Локальный сервер вернул некорректный ответ')
    return json as T
  } catch (e) {
    if (timeout.aborted && !signal?.aborted)
      throw Error('Локальный сервер не ответил вовремя. Проверьте состояние задачи перед повторным запуском.')
    throw e
  }
}

export function useMonitor() {
  const [state, setState] = useState<State>()
  const [online, setOnline] = useState(false)
  const [error, setError] = useState('')
  const [last, setLast] = useState('')
  const refresh = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    const stream = new EventSource('/api/live')
    const control = new AbortController()
    let active: Promise<void> | undefined
    let again = false
    let previous: State | undefined
    let high = 0
    const seen = new Set<string>()
    const load = async () => {
      do {
        again = false
        try {
          const next = await request<State>('/api/sync', { after: high }, control.signal)
          next.events = await syncHistory(previous, next, high, (before, after) =>
            request<Row[]>('/api/history', { before, after }, control.signal),
          )
          high = next.history?.high ?? next.events.reduce((n, e) => Math.max(n, e.id), 0)
          for (const e of alerts(next).slice(0, 100)) {
            if (
              previous &&
              next.settings.desktop &&
              !seen.has(e.key) &&
              'Notification' in window &&
              Notification.permission === 'granted'
            ) {
              try {
                new Notification('Melnikov AI Studio Monitor', { body: e.title, tag: e.key })
              } catch {}
            }
            seen.add(e.key)
          }
          previous = next
          setState(attach(next))
          setLast(new Date().toLocaleTimeString('ru-RU'))
          setOnline(stream.readyState === EventSource.OPEN)
        } catch {
          if (!control.signal.aborted) setOnline(false)
        }
      } while (again && !control.signal.aborted)
      active = undefined
    }
    const update = () => {
      if (active) again = true
      return (active ??= load())
    }
    refresh.current = update
    stream.onopen = update
    stream.onmessage = update
    stream.addEventListener('update', update)
    stream.onerror = () => setOnline(false)
    void update()
    const retry = setInterval(() => {
      if (stream.readyState !== EventSource.OPEN) void update()
    }, 15000)
    return () => {
      control.abort()
      stream.close()
      clearInterval(retry)
    }
  }, [])
  const post: Props['post'] = async (path, data) => {
    try {
      setError('')
      const result = await request(path, data)
      await refresh.current()
      return result
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось сохранить')
      throw e
    }
  }
  return { state, post, online, last, error, setError, refresh }
}
