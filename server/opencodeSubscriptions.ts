import type { OpenCodeAuthProvider } from '../shared.ts'
import { authFailure, classifyAuthError } from './opencodeAuthErrors.ts'

export type NativeConnection = {
  type?: unknown
  method?: unknown
  id?: unknown
  status?: { status?: unknown; message?: unknown }
}
export type NativeIntegration = { id?: unknown; connections?: unknown; methods?: unknown }
export function connectionSummary(raw: unknown, provider: OpenCodeAuthProvider) {
  const list = Array.isArray(raw) ? raw : [raw]
  const matching = list.filter(
    (x): x is NativeIntegration => !!x && typeof x === 'object' && x.id === provider,
  )
  const connections =
    matching.length === 1 && Array.isArray(matching[0].connections)
      ? (matching[0].connections as NativeConnection[])
      : []
  const expected = provider === 'openai' ? 'oauth' : 'key'
  if (
    matching.length > 1 ||
    connections.some((c) => !c || c.type !== 'credential' || c.method !== expected)
  ) {
    return {
      configured: false,
      connection: 'ambiguous' as const,
      allowed: false,
      failure: authFailure(provider, 'ambiguous'),
    }
  }
  const active = connections[0]
  if (!active)
    return {
      configured: false,
      connection: 'none' as const,
      allowed: false,
      failure: authFailure(provider, 'missing'),
    }
  // Verified v2.7.0 resolves active() from the first ordered connection. Native
  // re-login can retain older same-method accounts. Never accept an env/PAYG or
  // mixed-method saved account; native credential deletion is not part of Studio.
  const failure =
    active.status?.status === 'needs_auth'
      ? classifyAuthError(provider + '/metadata', {
          type: 'provider.auth',
          message: active.status?.message,
        }) || authFailure(provider, 'provider-auth')
      : undefined
  return {
    configured: true,
    connection: expected as 'oauth' | 'key',
    allowed: !failure,
    activeId: typeof active.id === 'string' ? active.id : '',
    failure,
  }
}
