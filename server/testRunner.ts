import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer, type Server } from 'node:net'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import type { Browser, BrowserContext, Page } from 'playwright'
import {
  acceptanceTestPath,
  acceptanceProfile,
  validateAcceptance,
  loadAcceptance,
  snapshotAssets,
  virtualURL,
  type AcceptanceCase,
  type AcceptanceStep,
  type Asset,
} from './testRunnerScope.ts'
export { acceptanceTestPath, acceptanceProfile, validateAcceptance } from './testRunnerScope.ts'

type Check = { id: string; status: 'passed' | 'failed' | 'unverified'; message: string }
export type AcceptanceResult = {
  status: 'passed' | 'failed' | 'unavailable' | 'blocked'
  checks: Check[]
  durationMs: number
  summary: string
  fingerprint?: string
}
const launchTimeout = 8000
const runTimeout = 25000
const actionTimeout = 1200
const require = createRequire(import.meta.url)

function browserExecutable() {
  // A fixed system installation, not PATH or a project-controlled binary.
  const possible =
    process.platform === 'win32'
      ? [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : []
  for (const candidate of possible) {
    try {
      const st = fs.lstatSync(candidate)
      if (st.isFile() && !st.isSymbolicLink() && fs.realpathSync(candidate) === candidate) return candidate
    } catch {
      /* not installed */
    }
  }
  return undefined
}
export function acceptanceAvailable() {
  try {
    return !!browserExecutable() && !!require.resolve('playwright')
  } catch {
    return false
  }
}

const policy = [
  'sandbox allow-scripts allow-same-origin',
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "manifest-src 'none'",
  "media-src 'none'",
  "font-src 'none'",
].join('; ')
const permissions = [
  'camera',
  'microphone',
  'geolocation',
  'display-capture',
  'usb',
  'serial',
  'hid',
  'payment',
  'publickey-credentials-get',
  'clipboard-read',
  'clipboard-write',
  'fullscreen',
  'local-fonts',
  'bluetooth',
  'screen-wake-lock',
]
  .map((p) => p + '=()')
  .join(', ')
const headers = (type: string) => ({
  'content-type': type,
  'content-security-policy': policy,
  'permissions-policy': permissions,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'x-dns-prefetch-control': 'off',
  'cache-control': 'no-store',
})
function browserEnv(root: string) {
  const system = process.env.SystemRoot
  if (!system || !path.isAbsolute(system)) throw Error('sandbox')
  const home = path.join(root, 'home'),
    local = path.join(home, 'Local'),
    roaming = path.join(home, 'Roaming')
  for (const dir of [home, local, roaming]) fs.mkdirSync(dir, { recursive: true })
  // No API keys, proxy credentials, application settings, inherited profile or
  // project working directory. Chromium has its own temporary user-data-dir.
  return {
    SystemRoot: system,
    WINDIR: system,
    SystemDrive: path.parse(system).root.slice(0, 2),
    PATH: path.join(system, 'System32'),
    TEMP: root,
    TMP: root,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: local,
    APPDATA: roaming,
  }
}
async function denyProxy() {
  // A private loopback sink, never a forwarding proxy. Even a Chromium
  // network path that bypasses page interception has nowhere to connect.
  const server = createServer((socket) => socket.destroy())
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  server.on('error', () => {
    /* no forwarding even on error */
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw Error('sandbox')
  }
  return { server, proxy: 'http://127.0.0.1:' + address.port }
}
const normalized = (s: string) => s.replace(/\s+/gu, ' ').trim()

class CaseFailure extends Error {
  kind: string
  step: number
  detail: string
  constructor(kind: string, step: number, detail: string) {
    super(kind)
    this.kind = kind
    this.step = step
    this.detail = detail
  }
}
async function runStep(page: Page, step: AcceptanceStep, deadline: number) {
  const timeout = Math.min(actionTimeout, Math.max(1, deadline - performance.now()))
  const loc = step.selector === undefined ? undefined : page.locator('css=' + step.selector)
  if (step.action === 'press') {
    if (loc) await loc.press(step.key, { timeout })
    else await page.keyboard.press(step.key)
    return
  }
  if (!loc) throw Error('selector')
  switch (step.action) {
    case 'click':
      await loc.click({ timeout })
      return
    case 'fill':
      await loc.fill(step.value, { timeout })
      return
    case 'expectVisible':
      await loc.waitFor({ state: 'visible', timeout })
      return
    case 'expectHidden':
      await loc.waitFor({ state: 'hidden', timeout })
      return
    case 'expectCount': {
      const until = performance.now() + timeout
      do {
        const actual = await loc.count()
        if (actual === step.count) return
        if (performance.now() >= until) throw Error('count')
        await delay(50)
      } while (true)
    }
    case 'expectText':
    case 'expectValue': {
      const until = performance.now() + timeout
      await loc.waitFor({ state: 'visible', timeout })
      do {
        const left = Math.max(1, until - performance.now())
        const actual =
          step.action === 'expectText'
            ? await loc.innerText({ timeout: left })
            : await loc.inputValue({ timeout: left })
        if (
          step.action === 'expectText' ? normalized(actual) === normalized(step.text) : actual === step.value
        )
          return
        if (performance.now() >= until) throw Error('mismatch')
        await delay(50)
      } while (true)
    }
  }
}

async function caseRun(
  browser: Browser,
  test: AcceptanceCase,
  assets: Map<string, Asset>,
  entry: string,
  signal: AbortSignal,
  deadline: number,
) {
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    acceptDownloads: false,
    permissions: [],
    viewport: { width: 900, height: 700 },
    locale: 'ru-RU',
  })
  let issue: 'scope' | 'asset' | 'page' | undefined
  let page: Page | undefined
  const stop = () => {
    void context.close().catch(() => {})
  }
  signal.addEventListener('abort', stop, { once: true })
  const setIssue = (next: typeof issue) => {
    if (!issue || next === 'scope') issue = next
  }
  try {
    await context.route('**/*', async (route) => {
      const request = route.request()
      const url = request.url()
      const asset = assets.get(url)
      if (
        signal.aborted ||
        request.method() !== 'GET' ||
        !asset ||
        (request.resourceType() === 'document' && url !== entry)
      ) {
        // Chromium can request its default favicon even on a page without one.
        if (url !== 'https://studio-acceptance.invalid/favicon.ico')
          setIssue(url.startsWith('https://studio-acceptance.invalid/') ? 'asset' : 'scope')
        await route.abort('blockedbyclient').catch(() => {})
        return
      }
      await route
        .fulfill({ status: 200, headers: headers(asset.type), body: asset.bytes })
        .catch(() => setIssue('scope'))
    })
    await context.routeWebSocket('**/*', (ws) => {
      setIssue('scope')
      return ws.close({ code: 1008, reason: 'Offline acceptance' }).catch(() => {})
    })
    // Renderer sandbox + deny proxy + offline + CSP are the security boundary.
    // These additional guards remove browser APIs that could otherwise create
    // raw peer transports without a normal HTTP request.
    await context.addInitScript(() => {
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceGatherer', 'WebTransport']) {
        Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false })
      }
    })
    context.on('page', (other) => {
      if (page && other !== page) {
        setIssue('scope')
        void other.close().catch(() => {})
      }
    })
    page = await context.newPage()
    page.on('download', (download) => {
      setIssue('scope')
      void download.cancel().catch(() => {})
    })
    page.on('dialog', (dialog) => {
      setIssue('scope')
      void dialog.dismiss().catch(() => {})
    })
    page.on('pageerror', () => setIssue('page'))
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /content security policy|blocked.*sandbox|not allowed to load local resource/i.test(message.text())
      )
        setIssue('scope')
    })
    page.on('framenavigated', (frame) => {
      if (frame === page!.mainFrame() && !['about:blank', entry].includes(frame.url())) setIssue('scope')
    })
    if (signal.aborted) throw Error('aborted')
    try {
      await page.goto(entry, {
        waitUntil: 'load',
        timeout: Math.min(3500, Math.max(1, deadline - performance.now())),
      })
    } catch {
      throw new CaseFailure(issue === 'scope' ? 'scope' : 'load', 0, 'Локальная страница не загрузилась.')
    }
    if (page.url() !== entry) setIssue('scope')
    let expectations = 0
    for (const [index, item] of test.steps.entries()) {
      if (signal.aborted || performance.now() >= deadline) throw Error('aborted')
      if (issue) throw new CaseFailure(issue, index + 1, 'Нарушение условий изолированной страницы.')
      try {
        await runStep(page, item, deadline)
      } catch {
        if (signal.aborted || performance.now() >= deadline) throw Error('aborted')
        throw new CaseFailure(
          issue || item.action,
          index + 1,
          'Действие или утверждение не подтверждено: ' + item.action + '.',
        )
      }
      if (issue) throw new CaseFailure(issue, index + 1, 'Нарушение условий изолированной страницы.')
      if (item.action.startsWith('expect')) expectations++
    }
    // Permit already-scheduled page microtasks to become visible as errors,
    // without waiting for arbitrary application timers or sleeping per action.
    await delay(50)
    if (issue) throw new CaseFailure(issue, test.steps.length, 'Нарушение условий изолированной страницы.')
    if (signal.aborted || performance.now() >= deadline) throw Error('aborted')
    return {
      id: test.id,
      status: 'passed' as const,
      message: 'Подтверждено утверждений: ' + expectations + '.',
    }
  } finally {
    signal.removeEventListener('abort', stop)
    await context.close().catch(() => {})
  }
}

export async function runAcceptance(
  root: string,
  expectedHash: string,
  signal: AbortSignal,
): Promise<AcceptanceResult> {
  const started = performance.now()
  const finish = (
    status: AcceptanceResult['status'],
    checks: Check[],
    summary: string,
    red?: unknown,
  ): AcceptanceResult => ({
    status,
    checks,
    summary,
    durationMs: Math.round(performance.now() - started),
    ...(red === undefined
      ? {}
      : { fingerprint: createHash('sha256').update(JSON.stringify(red)).digest('hex') }),
  })
  let loaded: ReturnType<typeof loadAcceptance>
  if (signal.aborted) return finish('blocked', [], 'Приёмка отменена.')
  try {
    loaded = loadAcceptance(root)
    if (!/^[a-f0-9]{64}$/.test(expectedHash) || loaded.sha256 !== expectedHash)
      return finish('blocked', [], 'Утверждённый тест изменился; запустите новую проверку.')
  } catch {
    return finish('blocked', [], 'Тест отсутствует, имеет недопустимую схему или небезопасный путь.')
  }
  const tests = loaded.manifest.cases
  const unverified = (message: string): Check[] =>
    tests.map((test) => ({ id: test.id, status: 'unverified', message }))
  if (!loaded.entryExists)
    return finish(
      'failed',
      [{ id: 'entry-missing', status: 'failed', message: 'Входной HTML отсутствует.' }],
      'Входной HTML отсутствует: ни одна проверка интерфейса не выполнена.',
      ['entry-missing'],
    )
  if (!acceptanceAvailable())
    return finish(
      'unavailable',
      unverified('Браузер недоступен.'),
      'Изолированный браузерный профиль недоступен.',
    )
  let snapshot: ReturnType<typeof snapshotAssets>
  try {
    snapshot = snapshotAssets(root)
  } catch {
    return finish(
      'blocked',
      unverified('Снимок не подтверждён.'),
      'Виртуальный снимок исходников не подтверждён: путь, объём или закрытые данные.',
    )
  }
  const entry = virtualURL(loaded.manifest.entry)
  if (!snapshot.assets.has(entry))
    return finish(
      'blocked',
      unverified('Входной HTML не подтверждён.'),
      'Снимок не содержит подтверждённый входной файл.',
    )

  const controller = new AbortController()
  let browser: Browser | undefined
  let proxy: Server | undefined
  let temp: string | undefined
  let sandboxReady = false
  let timeout = false
  const checks: Check[] = []
  const red: [string, string, number][] = []
  const stop = () => {
    controller.abort()
    if (browser) void browser.close({ reason: 'Acceptance ended' }).catch(() => {})
  }
  const timer = setTimeout(() => {
    timeout = true
    stop()
  }, runTimeout)
  const deadline = performance.now() + runTimeout
  signal.addEventListener('abort', stop, { once: true })
  try {
    if (signal.aborted) stop()
    if (controller.signal.aborted) throw Error('aborted')
    const { chromium } = await import('playwright')
    const sink = await denyProxy()
    proxy = sink.server
    temp = fs.mkdtempSync(path.join(tmpdir(), 'studio-acceptance-'))
    const binary = browserExecutable()
    if (!binary) throw Error('sandbox')
    browser = await chromium.launch({
      executablePath: binary,
      headless: true,
      chromiumSandbox: true,
      timeout: launchTimeout,
      proxy: { server: sink.proxy, bypass: '<-loopback>' },
      env: browserEnv(temp),
      args: [
        '--enable-automation',
        '--disable-quic',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-component-update',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--proxy-bypass-list=<-loopback>',
      ],
    })
    if (controller.signal.aborted) throw Error('aborted')
    const cdp = await browser.newBrowserCDPSession()
    const command = await cdp.send('Browser.getBrowserCommandLine')
    await cdp.detach()
    const args = command.arguments
    if (
      args.some((arg) =>
        /^(?:--no-sandbox|--disable-setuid-sandbox|--disable-web-security|--allow-file-access-from-files|--single-process)(?:=|$)/.test(
          arg,
        ),
      ) ||
      (!args.includes('--proxy-server=' + sink.proxy.replace(/^http:\/\//, '')) &&
        !args.includes('--proxy-server=' + sink.proxy)) ||
      !args.includes('--proxy-bypass-list=<-loopback>') ||
      !args.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp')
    )
      throw Error('sandbox')
    sandboxReady = true
    for (const test of tests) {
      if (controller.signal.aborted) throw Error('aborted')
      try {
        checks.push(await caseRun(browser, test, snapshot.assets, entry, controller.signal, deadline))
      } catch (e) {
        if (controller.signal.aborted) throw Error('aborted')
        if (!(e instanceof CaseFailure)) throw Error('browser')
        if (e.kind === 'scope') {
          checks.push({
            id: test.id,
            status: 'unverified',
            message: 'Отклонено обращение за пределы изолированного профиля.',
          })
          const remaining = tests.slice(checks.length).map((t) => ({
            id: t.id,
            status: 'unverified' as const,
            message: 'Проверка остановлена политикой.',
          }))
          return finish(
            'blocked',
            [...checks, ...remaining],
            'Обращение вне изолированного браузерного профиля заблокировано.',
          )
        }
        checks.push({ id: test.id, status: 'failed', message: 'Шаг ' + e.step + ': ' + e.detail })
        red.push([test.id, e.kind, e.step])
      }
    }
    if (controller.signal.aborted) throw Error('aborted')
    // A real result belongs only to the exact input snapshot. Concurrent
    // edits invalidate it rather than silently accepting old bytes.
    try {
      if (loadAcceptance(root).sha256 !== expectedHash || snapshotAssets(root).digest !== snapshot.digest)
        throw Error('changed')
    } catch {
      return finish(
        'blocked',
        unverified('Исходные файлы изменились.'),
        'Исходники или тест изменились во время проверки.',
      )
    }
    const passed = checks.filter((check) => check.status === 'passed').length
    return finish(
      red.length ? 'failed' : 'passed',
      checks,
      'Подтверждено проверок: ' +
        passed +
        '/' +
        tests.length +
        ' · виртуальный снимок ' +
        snapshot.digest.slice(0, 12) +
        '.',
      red.length ? red : undefined,
    )
  } catch {
    if (signal.aborted || timeout || controller.signal.aborted) {
      const remaining = tests
        .slice(checks.length)
        .map((test) => ({ id: test.id, status: 'unverified' as const, message: 'Проверка остановлена.' }))
      return finish(
        'blocked',
        [...checks, ...remaining],
        timeout ? 'Истёк предел времени приёмки.' : 'Приёмка отменена.',
      )
    }
    return finish(
      'unavailable',
      unverified('Изолированный запуск не подтверждён.'),
      sandboxReady
        ? 'Браузерный запуск прерван без подтверждённого результата.'
        : 'Не удалось запустить браузер с подтверждённой изоляцией.',
    )
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    await browser?.close().catch(() => {})
    if (proxy) await new Promise<void>((resolve) => proxy!.close(() => resolve()))
    if (temp) {
      // Only our uniquely created temporary profile root. Never remove the
      // source project or a path supplied by the manifest.
      try {
        const resolved = fs.realpathSync(temp)
        const rel = path.relative(fs.realpathSync(tmpdir()), resolved)
        if (resolved === temp && /^studio-acceptance-[A-Za-z0-9]+$/.test(rel) && !path.isAbsolute(rel))
          fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 })
      } catch {
        /* no user file cleanup */
      }
    }
  }
}
