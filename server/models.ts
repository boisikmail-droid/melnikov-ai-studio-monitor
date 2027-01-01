import { openCodeModels } from './opencodePolicy.ts'
import { listOpenCodeCatalog } from './opencode.ts'
type Catalog = { models: string[]; unavailable: string[] }
let catalog: { at: number; value: Catalog } | undefined
let pending: Promise<Catalog> | undefined
let generation = 0
export function invalidateOpenCodeCatalog() {
  generation++
  catalog = undefined
  pending = undefined
}
export async function openCodeCatalog(refresh = false) {
  if (!refresh && catalog && Date.now() - catalog.at < 60_000) return catalog.value
  if (!pending) {
    const current = generation
    const request = listOpenCodeCatalog(AbortSignal.timeout(45_000))
      .then((value) => {
        if (current === generation) catalog = { at: Date.now(), value }
        return value
      })
      .finally(() => {
        if (pending === request) pending = undefined
      })
    pending = request
  }
  return pending
}

export async function availableModels(): Promise<Record<string, string[]>> {
  const available = await openCodeCatalog()
  const result: Record<string, string[]> = {
    ...Object.fromEntries(Object.entries(openCodeModels).map(([provider, model]) => [provider, [model]])),
    opencode: available.models,
    opencodeUnavailable: available.unavailable,
  }
  return result
}
