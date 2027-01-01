import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
export const qwen = process.env.STUDIO_QWEN_MODEL || 'qwen3.5:9b'
async function post(route: string, data: object, signal: AbortSignal, model = qwen) {
  let response
  try {
    response = await fetch('http://127.0.0.1:11434/api/' + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal,
      body: JSON.stringify({ ...data, model }),
    })
  } catch {
    signal.throwIfAborted()
    throw Error('Нет ответа от локальной Ollama. Проверьте запуск Ollama. Codex не использовался.')
  }
  if (!response.ok)
    throw Object.assign(
      Error(
        'Ollama: ' + response.status + '. Проверьте локальную модель ' + model + '. Перехода на Codex нет.',
      ),
      { status: response.status },
    )
  return response.json()
}
export async function localProfile(signal: AbortSignal, selected?: string) {
  let model = selected || qwen
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)])
  const info = await post('show', {}, timeout, model).catch((error) => {
    if (selected || process.env.STUDIO_QWEN_MODEL || error.status !== 404) throw error
    model = 'studio-qwen:7b'
    return post('show', {}, timeout, model)
  })
  if (
    info.remote_model ||
    info.remote_host ||
    !info.details?.family?.startsWith('qwen') ||
    !info.capabilities?.includes('completion')
  )
    throw Error('Нужна установленная локальная Qwen. Облачные модели запрещены.')
  const structured = info.capabilities.includes('thinking') || info.details.family === 'qwen35'
  function chat(data: object, num_predict: number, active: AbortSignal) {
    return post(
      'chat',
      {
        ...data,
        ...(structured ? { think: false } : {}),
        options: { temperature: 0, num_predict, ...(structured ? { num_ctx: 16384 } : {}) },
      },
      active,
      model,
    )
  }
  return { model, structured, chat }
}
export async function checkLocal(signal: AbortSignal, model?: string) {
  return { name: (await localProfile(signal, model)).model }
}
async function serverOnline() {
  try {
    const reply = await fetch('http://127.0.0.1:11434/api/version', {
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    })
    if (!reply.ok || !(await reply.json()).version) throw Error('На порту 11434 не отвечает Ollama.')
    return true
  } catch (e) {
    if ((e as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED') return false
    throw Error('Не удалось проверить Ollama на 127.0.0.1:11434. Проверьте порт и повторите.')
  }
}
async function launchServer() {
  const exe = join(
    process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
    'Programs',
    'Ollama',
    'ollama.exe',
  )
  if (process.platform !== 'win32' || !fs.existsSync(exe))
    throw Error('Не найден Ollama для Windows. Запустите Ollama вручную и повторите.')
  const child = spawn(exe, ['serve'], {
    cwd: dirname(exe),
    windowsHide: true,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, OLLAMA_HOST: '127.0.0.1:11434' },
  })
  let failed = false
  child.once('error', () => {
    failed = true
  })
  child.unref()
  for (let i = 0; i < 40; i++) {
    await delay(500)
    if (await serverOnline()) return
    if (failed || child.exitCode !== null) break
  }
  throw Error('Ollama не запустилась. Проверьте приложение Ollama и повторите.')
}
export async function prepareLocal(launch = launchServer, selected?: string) {
  if (!(await serverOnline())) await launch()
  const signal = AbortSignal.timeout(180000)
  const { model, chat } = await localProfile(signal, selected)
  const answer = await chat(
    {
      messages: [{ role: 'user', content: 'Reply OK' }],
      stream: false,
      keep_alive: '15m',
    },
    16,
    signal,
  )
  if (!answer.done || !answer.message?.content?.trim())
    throw Error('Ollama в сети, но Qwen не вернула текст. Повторите запуск.')
  return { name: model }
}
const loading = new Map<string, Promise<{ name: string }>>()
export function startLocal(model?: string) {
  const key = model || ''
  const pending = loading.get(key)
  if (pending) return pending
  const request = prepareLocal(launchServer, model).finally(() => loading.delete(key))
  loading.set(key, request)
  return request
}
