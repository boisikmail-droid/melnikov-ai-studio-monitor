import fs from 'node:fs'
import http from 'node:http'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { OpenCodeAuthProvider } from '../shared.ts'
import { openCodeVersion } from './opencodePolicy.ts'
import { openCodeEnvironment } from './opencode.ts'
import { connectionSummary } from './opencodeSubscriptions.ts'

type Run = { cmd: string; args: string[] }
type Native = ReturnType<typeof connectionSummary>
const command = promisify(execFile)
const providerPath = (p: OpenCodeAuthProvider) => '/api/integration/' + p
const fixedMethod = 'chatgpt-token-sharing'
const authTimeout = 5 * 60_000
export class NativeAuthPublicError extends Error {}
const error = (message: string) => new NativeAuthPublicError(message)

// No custom executable/path from a browser or STUDIO_OPENCODE override for
// real credentials. This is the exact installed npm CLI path on this machine.
function trustedRun(): Run {
  if (process.platform !== 'win32' || !process.env.APPDATA)
    throw error('Нативная авторизация доступна только для проверенного OpenCode на Windows.')
  const cmd = join(process.env.APPDATA, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe')
  if (
    !isAbsolute(cmd) ||
    !fs.existsSync(cmd) ||
    !fs.lstatSync(cmd).isFile() ||
    fs.realpathSync(cmd).toLowerCase() !== cmd.toLowerCase()
  )
    throw error('Проверенный OpenCode CLI не найден. Используйте штатный вход OpenCode.')
  return { cmd, args: [] }
}
export function kimiSubscriptionKey(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 512 && /^sk-kimi-[A-Za-z0-9_-]+$/.test(value)
    ? value
    : undefined
}
export function oauthBrowserURL(value: unknown): string {
  if (typeof value !== 'string' || value.length > 8192)
    throw error('OpenCode не подтвердил официальный URL входа ChatGPT.')
  let u: URL
  try {
    u = new URL(value)
  } catch {
    throw error('OpenCode не подтвердил официальный URL входа ChatGPT.')
  }
  if (
    u.origin !== 'https://auth.openai.com' ||
    u.pathname !== '/api/accounts/authorize' ||
    u.username ||
    u.password ||
    u.hash ||
    !u.searchParams.has('client_id') ||
    u.searchParams.get('response_type') !== 'code' ||
    [...u.searchParams.keys()].some((k) =>
      /^(?:access_token|refresh_token|id_token|code|client_secret|api_key)$/i.test(k),
    )
  )
    throw error('OpenCode не подтвердил официальный URL входа ChatGPT.')
  const redirect = u.searchParams.get('redirect_uri')
  if (!redirect || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/auth\/callback$/.test(redirect))
    throw error('OpenCode не подтвердил локальный callback ChatGPT.')
  const callback = new URL(redirect)
  if (+callback.port > 65535 || +callback.port < 1)
    throw error('OpenCode не подтвердил локальный callback ChatGPT.')
  return u.href
}
async function openBrowser(url: string) {
  // URL is already validated against the official OAuth authorization origin.
  // Never invoke cmd/PowerShell with interpolated arguments.
  const safe = oauthBrowserURL(url)
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root || !isAbsolute(root))
    throw error('Не удалось запустить браузер для входа ChatGPT.')
  const exe = join(root, 'System32', 'rundll32.exe')
  if (!fs.existsSync(exe)) throw error('Не удалось запустить браузер для входа ChatGPT.')
  await new Promise<void>((resolve, reject) => {
    const child = spawn(exe, ['url.dll,FileProtocolHandler', safe], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
    })
    child.once('error', () => reject(error('Не удалось запустить браузер для входа ChatGPT.')))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
function safeConfig(provider: OpenCodeAuthProvider) {
  return {
    warming: false,
    snapshots: false,
    formatter: false,
    policies: [
      ...[
        'provider.use',
        'tool.use',
        'mcp.use',
        'skill.use',
        'plugin.use',
        'websearch.use',
        'integration.connect',
      ].map((action) => ({ action, resource: '*', effect: 'deny' })),

      { action: 'integration.connect', resource: provider, effect: 'allow' },
    ],
  }
}
function validBase(value: unknown) {
  if (typeof value !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(value))
    throw error('OpenCode не подтвердил защищённый локальный сервер авторизации.')
  const u = new URL(value)
  if (+u.port < 1 || +u.port > 65535)
    throw error('OpenCode не подтвердил защищённый локальный сервер авторизации.')
  return value
}
function boundedId(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(value))
    throw error('OpenCode вернул неподдерживаемый идентификатор входа.')
  return value
}
function nativeData(value: unknown) {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'data'))
    throw error('Нативный ответ OpenCode не подтверждён.')
  return (value as { data: unknown }).data
}
function assertMethod(raw: unknown, provider: OpenCodeAuthProvider) {
  if (!raw || typeof raw !== 'object') throw error('OpenCode не подтвердил способ входа.')
  const info = raw as { id?: unknown; methods?: unknown }
  if (
    info.id !== provider ||
    !Array.isArray(info.methods) ||
    !info.methods.some((m) =>
      provider === 'openai' ? m?.type === 'oauth' && m?.id === fixedMethod : m?.type === 'key',
    )
  )
    throw error('OpenCode не подтвердил штатный способ входа нужной подписки.')
}
type RequestMethod = 'GET' | 'POST' | 'DELETE'
function loopbackRequest(
  url: string,
  method: RequestMethod,
  authorization: string | undefined,
  body: unknown,
  signal: AbortSignal,
): Promise<{ status: number; body: Buffer }> {
  // Use node:http, not a process-wide fetch/proxy dispatcher: a saved key can
  // only reach our verified child on 127.0.0.1, never a proxy.
  const u = new URL(url)
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || u.username || u.password)
    throw error('OpenCode не подтвердил локальный адрес.')
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = http.request(
      u,
      {
        method,
        agent: false,
        signal,
        headers: {
          Accept: 'application/json',
          ...(authorization ? { Authorization: authorization } : {}),
          ...(payload === undefined
            ? {}
            : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
        },
      },
      (res) => {
        const status = res.statusCode || 0
        if (status < 200 || status >= 300 || status === 204) {
          res.destroy()
          resolve({ status, body: Buffer.alloc(0) })
          return
        }
        let size = 0
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 256000) {
            res.destroy()
            reject(error('Нативный ответ OpenCode слишком большой.'))
          } else chunks.push(chunk)
        })
        res.once('end', () => resolve({ status, body: Buffer.concat(chunks) }))
        res.once('error', () => reject(error('Нативный ответ OpenCode не подтверждён.')))
        res.once('aborted', () => reject(error('Нативный ответ OpenCode не подтверждён.')))
      },
    )
    req.once('error', () =>
      reject(error('Локальный сервер авторизации OpenCode не ответил или операция прервана.')),
    )
    req.end(payload)
  })
}
type Server = {
  request: (method: RequestMethod, route: string, body?: unknown, signal?: AbortSignal) => Promise<unknown>
  close: () => Promise<void>
}
type DriverOptions = {
  run?: () => Run
  browser?: (url: string) => Promise<void>
  pollMs?: number
  timeoutMs?: number
}
export function createNativeAuthDriver(options: DriverOptions = {}) {
  const runFor = options.run || trustedRun
  const browser = options.browser || openBrowser
  let unconfirmed = 0
  async function open(provider: OpenCodeAuthProvider, signal: AbortSignal): Promise<Server> {
    const run = runFor(),
      cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-opencode-auth-')))
    const password = randomBytes(32).toString('base64url')
    // Preserve only host/profile/system + user network routing, not arbitrary
    // inherited API keys, custom endpoints, plugin flags or runtime injections.
    const inherited = openCodeEnvironment(safeConfig(provider))
    const keep =
      /^(?:SYSTEMROOT|WINDIR|COMSPEC|PATH|PATHEXT|TEMP|TMP|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|XDG_DATA_HOME|XDG_CONFIG_HOME|XDG_STATE_HOME|XDG_CACHE_HOME|USERNAME|USERDOMAIN|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|ALLUSERSPROFILE|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|OPENCODE_CONFIG_CONTENT|OPENCODE_DISABLE_FREE_MODELS|OPENCODE_DISABLE_MODELS_FETCH|OPENCODE_DISABLE_AUTOUPDATE)$/i
    const env: NodeJS.ProcessEnv = {
      ...Object.fromEntries(Object.entries(inherited).filter(([name]) => keep.test(name))),
      OPENCODE_PASSWORD: password,
      OPENCODE_CONFIG_DIR: cwd,
      OPENCODE_DISABLE_PROJECT_CONFIG: '1',
      OPENCODE_DISABLE_FILEWATCHER: '1',
      OPENCODE_DISABLE_CLAUDE_CODE: '1',
    }
    let child: ReturnType<typeof spawn> | undefined,
      closed = false,
      exited: Promise<void> | undefined
    const remove = () => {
      try {
        fs.rmdirSync(cwd)
      } catch {
        /* unexpected files preserved */
      }
    }
    const waitClose = async (ms: number) => {
      if (!exited || closed) return
      let t: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        exited,
        new Promise<void>((r) => {
          t = setTimeout(r, ms)
        }),
      ])
      clearTimeout(t)
    }
    const close = async () => {
      if (!child) {
        remove()
        return
      }
      child.stdin?.on('error', () => {})
      child.stdin?.end()
      await waitClose(1500)
      if (!closed) {
        child.kill('SIGKILL')
        await waitClose(1500)
      }
      if (!closed) {
        // Do not release auth serialization while our native server has not
        // confirmed termination. It is an owned process, never a broad kill.
        unconfirmed++
        void exited?.then(() => {
          unconfirmed--
          remove()
        })
        throw error('Закрытие локального процесса OpenCode не подтверждено. Дождитесь его завершения.')
      }
      remove()
    }
    try {
      signal.throwIfAborted()
      const version = await command(run.cmd, [...run.args, '--version'], {
        cwd,
        env,
        timeout: 10000,
        signal,
        maxBuffer: 4096,
        windowsHide: true,
      })
      if (version.stdout.trim() !== 'opencode v' + openCodeVersion)
        throw error('Нужен проверенный OpenCode v' + openCodeVersion + '.')
      child = spawn(
        run.cmd,
        [...run.args, '--log-level', 'none', 'serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0'],
        { cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
      )
      const process = child
      exited = new Promise<void>((r) => {
        process.once('close', () => {
          closed = true
          r()
        })
        process.once('error', () => {
          // Failed spawn has no owned PID. A later process error (including failed kill)
          // must not be mistaken for confirmed termination.
          if (!process.pid) {
            closed = true
            r()
          }
        })
      })
      const base = await new Promise<string>((resolve, reject) => {
        let buffer = '',
          done = false
        const finish = (e?: Error, v?: string) => {
          if (done) return
          done = true
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          e ? reject(e) : resolve(v!)
        }
        const abort = () => finish(error('Операция авторизации отменена.'))
        const timer = setTimeout(
          () => finish(error('Локальный сервер авторизации OpenCode не ответил вовремя.')),
          12000,
        )
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) {
          abort()
          return
        }
        process.stdout!.setEncoding('utf8')
        process.stdout!.on('data', (chunk: string) => {
          if (done) return
          buffer += chunk
          if (buffer.length > 4096) {
            finish(error('OpenCode не подтвердил формат запуска авторизации.'))
            return
          }
          const end = buffer.indexOf('\n')
          if (end < 0) return
          try {
            const v = JSON.parse(buffer.slice(0, end))
            finish(undefined, validBase(v?.url))
          } catch {
            finish(error('OpenCode не подтвердил защищённый локальный сервер авторизации.'))
          }
        })
        process.once('error', () =>
          finish(error('Не удалось запустить локальный сервер авторизации OpenCode.')),
        )
        process.once('close', () => finish(error('Локальный сервер авторизации завершился до ответа.')))
      })
      const authorization = 'Basic ' + Buffer.from('opencode:' + password).toString('base64')
      const request = async (
        method: RequestMethod,
        route: string,
        body?: unknown,
        requestSignal?: AbortSignal,
      ) => {
        if (closed) throw error('Локальный сервер авторизации завершён.')
        const location = route.startsWith('/api/integration/')
          ? '?location%5Bdirectory%5D=' + encodeURIComponent(cwd)
          : ''
        const res = await loopbackRequest(
          base + route + location,
          method,
          authorization,
          body,
          AbortSignal.any([...(requestSignal ? [requestSignal] : []), AbortSignal.timeout(12000)]),
        )
        if (res.status < 200 || res.status >= 300)
          throw error('Нативная операция OpenCode не подтверждена (HTTP ' + res.status + ').')
        if (res.status === 204) return undefined
        try {
          return JSON.parse(res.body.toString('utf8'))
        } catch {
          throw error('Нативный ответ OpenCode не подтверждён.')
        }
      }
      // Actual installed v2.7.0 private server requires HTTP Basic. A response
      // without authentication must be rejected before any key is transmitted.
      const unauth = await loopbackRequest(
        base + '/api/info',
        'GET',
        undefined,
        undefined,
        AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      )
      if (unauth.status !== 401) throw error('OpenCode не подтвердил защиту локального сервера.')
      const info = (await request('GET', '/api/info', undefined, signal)) as {
        version?: unknown
        pid?: unknown
      }
      if (info?.version !== openCodeVersion || info.pid !== child.pid)
        throw error('OpenCode не подтвердил идентичность локального сервера авторизации.')
      return { request, close }
    } catch (e) {
      await close()
      throw e
    }
  }
  async function integration(server: Server, provider: OpenCodeAuthProvider, signal: AbortSignal) {
    // Pinned v2.7.0 CLI waits for asynchronous built-in plugin activation in
    // the current location. Registry may return 404 immediately on cold serve.
    const deadline = Date.now() + 7000
    do {
      signal.throwIfAborted()
      try {
        const raw = nativeData(await server.request('GET', providerPath(provider), undefined, signal))
        assertMethod(raw, provider)
        return raw
      } catch (e) {
        if (
          !(e instanceof NativeAuthPublicError) ||
          (!e.message.includes('(HTTP 404)') && !e.message.includes('способ входа'))
        )
          throw e
      }
      await delay(150, undefined, { signal })
    } while (Date.now() < deadline)
    throw error('OpenCode не подтвердил каталог/способ входа нужной подписки. Проверьте штатное приложение.')
  }
  async function inspect(provider: OpenCodeAuthProvider, signal: AbortSignal): Promise<Native> {
    const server = await open(provider, signal)
    try {
      const raw = await integration(server, provider, signal)
      return connectionSummary(raw, provider)
    } finally {
      await server.close()
    }
  }
  async function connect(
    provider: OpenCodeAuthProvider,
    key: string | undefined,
    signal: AbortSignal,
  ): Promise<Native> {
    const server = await open(provider, signal)
    let attempt: string | undefined,
      complete = false
    try {
      const raw = await integration(server, provider, signal)
      const prior = connectionSummary(raw, provider)
      if (prior.connection === 'ambiguous')
        throw error(
          'Неподходящие или смешанные аккаунты. Проверьте подключения в самом OpenCode; Studio их не удаляет.',
        )
      if (provider === 'kimi-code-plan-global') {
        const saved = kimiSubscriptionKey(key)
        if (!saved)
          throw error('Сохранённого ключа подписки Kimi Code нет. Используйте штатный вход OpenCode.')
        await server.request('POST', providerPath(provider) + '/connect/key', { key: saved }, signal)
        complete = true
      } else {
        const beg = nativeData(
          await server.request(
            'POST',
            providerPath(provider) + '/connect/oauth',
            { methodID: fixedMethod },
            signal,
          ),
        ) as { attemptID?: unknown; url?: unknown; mode?: unknown }
        attempt = boundedId(beg?.attemptID)
        if (beg?.mode !== 'auto')
          throw error(
            'OpenCode не подтвердил вход ChatGPT с автоматическим возвратом. Используйте штатный вход OpenCode.',
          )
        await browser(oauthBrowserURL(beg.url))
        const deadline = Date.now() + (options.timeoutMs ?? authTimeout)
        while (Date.now() < deadline) {
          signal.throwIfAborted()
          const status = nativeData(
            await server.request(
              'GET',
              providerPath(provider) + '/connect/oauth/' + attempt,
              undefined,
              signal,
            ),
          ) as { status?: unknown }
          if (status?.status === 'complete') {
            complete = true
            break
          }
          if (status?.status === 'failed' || status?.status === 'expired')
            throw error('OpenCode не подтвердил вход ChatGPT. Повторите вход при необходимости.')
          if (status?.status !== 'pending') throw error('OpenCode вернул неподдерживаемый статус входа.')
          await delay(options.pollMs ?? 1200, undefined, { signal })
        }
        if (!complete) throw error('Вход ChatGPT не подтверждён за отведённое время.')
      }
      const after = connectionSummary(
        nativeData(await server.request('GET', providerPath(provider), undefined, signal)),
        provider,
      )
      if (
        !after.allowed ||
        !after.activeId ||
        (provider === 'kimi-code-plan-global' && after.activeId === prior.activeId)
      )
        throw error('Нативная запись входа не подтверждена. Проверьте подключение OpenCode.')
      return after
    } finally {
      if (attempt && !complete)
        await server.request('DELETE', providerPath(provider) + '/connect/oauth/' + attempt).catch(() => {})
      await server.close()
    }
  }
  return { inspect, connect, unconfirmed: () => unconfirmed > 0 }
}
export type NativeAuthDriver = ReturnType<typeof createNativeAuthDriver>
