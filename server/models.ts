import { qwen } from './ollama.ts'
import { kimiModel } from './kimi.ts'

export async function availableModels(kimiKey = ''): Promise<Record<string, string[]>> {
  const result: Record<string, string[]> = {
    qwen: [qwen],
    kimi: [kimiKey.startsWith('sk-kimi-') ? 'kimi-for-coding' : kimiModel],
    'kimi-code': ['kimi-for-coding'],
    codex: process.env.STUDIO_CODEX_MODEL ? [process.env.STUDIO_CODEX_MODEL] : [],
  }
  try {
    const response = await fetch('http://127.0.0.1:11434/api/tags', {
      signal: AbortSignal.timeout(2500),
      redirect: 'error',
    })
    if (response.ok) {
      const data = (await response.json()) as { models?: { name?: string }[] }
      const names = (data.models || []).map((model) => model.name).filter((name): name is string => !!name)
      if (names.length) result.qwen = names
    }
  } catch {}
  return result
}
