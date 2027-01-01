import { chromium } from 'playwright'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import {
  existsSync,
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  realpathSync,
} from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

assert.ok(existsSync('dist/index.html'), 'Сначала выполните npm run build')
const base = realpathSync(mkdtempSync(join(homedir(), 'Studio-M58-Browser-')))
const home = join(base, 'monitor'),
  codex = join(base, 'codex'),
  sessions = join(codex, 'sessions')
const first = join(base, 'Alpha'),
  second = join(base, 'Beta')
const catalogOnly = process.argv.includes('--catalog')
const constructorOnly = process.argv.includes('--constructor')
const authOnly = process.argv.includes('--auth')
const observationOnly = process.argv.includes('--m67')
const discardOnly = process.argv.includes('--m70')
const acceptanceOnly = process.argv.includes('--m71')
const browserPort = Number(process.env.STUDIO_BROWSER_TEST_PORT || 17416)
assert.ok(
  Number.isInteger(browserPort) && browserPort >= 1024 && browserPort <= 65535,
  'Invalid isolated browser test port',
)
const memoryTrace = join(base, 'memory-trace.jsonl')
const trace = () =>
  existsSync(memoryTrace)
    ? readFileSync(memoryTrace, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((x) => JSON.parse(x))
    : []
for (const dir of [home, sessions, join(first, 'docs'), second]) mkdirSync(dir, { recursive: true })
writeFileSync(
  join(first, 'docs', 'TASKS.md'),
  '## В работе\n### E-1 · Сверка интерфейса\n- Владелец — tester\n',
)
writeFileSync(join(first, 'AGENTS.md'), 'Тестовая инструкция проекта')
writeFileSync(join(second, 'package.json'), '{}')
// Grandfathered profile must remain visible but not executable or newly assigned.
const seed = new DatabaseSync(join(home, 'monitor.sqlite'))
seed.exec('CREATE TABLE IF NOT EXISTS studio_agents(id TEXT PRIMARY KEY,data TEXT)')
seed.prepare('INSERT INTO studio_agents VALUES(?,?)').run(
  'agent:legacy-ui',
  JSON.stringify({
    id: 'agent:legacy-ui',
    person: 'Исторический сотрудник',
    name: 'Разработчик',
    roleId: 'dev',
    provider: 'qwen',
    preferredModel: 'qwen3.5:9b',
    write: true,
    instruction: 'Исторический профиль',
  }),
)
// Only a synthetic employee is seeded. M66 creates a real mock-executed job below; no real model or login.
if (authOnly || discardOnly || acceptanceOnly) {
  const worker = {
    id: 'agent:auth-fixture',
    person: 'M66 fixture',
    name: 'Разработчик',
    roleId: 'dev',
    provider: 'opencode',
    preferredModel: 'openai/gpt-6.3-astra',
    write: true,
    instruction: 'Синтетическая карточка',
  }
  seed.prepare('INSERT INTO studio_agents VALUES(?,?)').run(worker.id, JSON.stringify(worker))
}
if (acceptanceOnly) {
  const tester = {
    id: 'agent:m71-tester',
    person: 'M71 Test QA',
    name: 'Тестировщик',
    roleId: 'qa',
    provider: 'opencode',
    preferredModel: 'openai/alternate',
    write: false,
    instruction: 'Синтетический тестировщик',
  }
  seed.prepare('INSERT INTO studio_agents VALUES(?,?)').run(tester.id, JSON.stringify(tester))
}
seed.close()

const line = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n'
writeFileSync(
  join(sessions, 'rollout-root.jsonl'),
  line('session_meta', { id: 'demo-root', cwd: first }) +
    line('event_msg', { type: 'task_started' }) +
    line('event_msg', {
      type: 'user_message',
      message: 'Запрос для браузерной проверки',
    }) +
    line('token_usage_record', {
      thread_id: 'demo-root',
      response_id: 'first',
      usage: { input_tokens: 100, output_tokens: 23, total_tokens: 123 },
    }) +
    (catalogOnly
      ? line('event_msg', {
          type: 'token_count',
          rate_limits: {
            primary: { window_minutes: 300, used_percent: 8 },
            secondary: { window_minutes: 10080, used_percent: 23 },
          },
        })
      : '') +
    line('event_msg', { type: 'turn_aborted' }),
)
writeFileSync(
  join(sessions, 'rollout-child.jsonl'),
  line('session_meta', {
    id: 'demo-child',
    cwd: first,
    parent_thread_id: 'demo-root',
    agent_nickname: 'EdgeQA',
    agent_role: 'tester',
    subagent_history_start_ordinal: 1,
  }) +
    line('event_msg', { type: 'task_started' }) +
    line('response_item', {
      type: 'agent_message',
      content: [{ text: 'Message Type: NEW_TASK\nPayload:\nE-1 Проверить карточку' }],
    }) +
    line('event_msg', { type: 'error', message: 'Синтетическое уведомление' }) +
    line('event_msg', { type: 'turn_aborted' }),
)
const server = spawn(process.execPath, ['server/main.ts'], {
  windowsHide: true,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    MONITOR_HOME: home,
    CODEX_HOME: codex,
    MONITOR_PORT: String(browserPort),
    AI_STUDIO_ROLE_DIR: join(base, 'agents'),
    STUDIO_OPENCODE: realpathSync('tests/fixture-opencode.mjs'),
    MOCK_OPENCODE_NO_PID: '1',
    MOCK_OPENCODE_MEMORY_TRACE: memoryTrace,
    OPENAI_API_KEY: '',
    KIMI_API_KEY: '',
    STUDIO_KIMI_KEY: '',
    MOONSHOT_API_KEY: '',
    OPENROUTER_API_KEY: '',
    STUDIO_KIMI_CODE_URL: '',
  },
})
const runtime = join(home, 'runtime.json')
const failures = [],
  warnings = []
let browser, url, secret
try {
  for (let i = 0; i < 200 && !existsSync(runtime) && server.exitCode === null; i++) await delay(50)
  assert.ok(existsSync(runtime), 'Сервер не создал runtime.json')
  const info = JSON.parse(readFileSync(runtime, 'utf8'))
  assert.equal(server.pid, info.pid)
  url = 'http://127.0.0.1:' + info.port
  secret = info.secret
  browser = await chromium.launch({
    channel: process.env.MONITOR_BROWSER || 'msedge',
  })
  console.log('Browser', browser.version(), url)
  const pages = [
    'Студия',
    'Проекты',
    'Агенты',
    'Задачи',
    'События',
    'Поручения',
    'Файлы',
    'Ресурсы',
    'Уведомления',
    'Настройки',
  ]
  for (const width of acceptanceOnly && process.argv.includes('--mobile-only') ? [360] : [1440, 360]) {
    const mobile = width === 360
    const context = await browser.newContext({
      viewport: { width, height: mobile ? 800 : 900 },
      hasTouch: mobile,
      locale: 'ru-RU',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(9500)
    let duplicate = false,
      expectedGitReject = false,
      expectedMemoryReject = false,
      expectedQuestionReject = false,
      expectedM63Reject = false,
      expectedDiscardReject = false,
      documents = 0
    page.on('pageerror', (e) => failures.push(e.message))
    page.on('console', (m) => {
      if (
        m.type() === 'error' &&
        !(duplicate && m.text().includes('400')) &&
        !(expectedGitReject && /40[09]/.test(m.text())) &&
        !(expectedMemoryReject && /40[0349]/.test(m.text())) &&
        !(expectedQuestionReject && /40[0349]/.test(m.text())) &&
        !(expectedM63Reject && /40[0349]/.test(m.text())) &&
        !(expectedDiscardReject && /40[0349]/.test(m.text()))
      )
        failures.push(m.text())
      if (m.type() === 'warning') warnings.push(m.text())
    })
    page.on('requestfailed', (r) => {
      if (r.failure()?.errorText !== 'net::ERR_ABORTED') failures.push(r.url() + ' ' + r.failure()?.errorText)
    })
    page.on('response', (r) => {
      if (r.request().resourceType() === 'document') documents++
      if (
        r.status() >= 400 &&
        !(duplicate && r.status() === 400 && r.url() === url + '/api/add') &&
        !(
          expectedGitReject &&
          r.url() === url + '/api/git' &&
          r.request().postDataJSON()?.action === 'merge'
        ) &&
        !(
          (expectedMemoryReject || expectedQuestionReject) &&
          [url + '/api/project-memory', url + '/api/studio'].includes(r.url()) &&
          [400, 403, 404, 409].includes(r.status())
        ) &&
        !(
          expectedDiscardReject &&
          r.url() === url + '/api/git' &&
          ['discardPreview', 'discard'].includes(r.request().postDataJSON()?.action) &&
          [400, 403, 409].includes(r.status())
        ) &&
        !(
          expectedM63Reject &&
          [url + '/api/skills', url + '/api/graphify', url + '/api/studio'].includes(r.url()) &&
          [400, 403, 404, 409].includes(r.status())
        )
      )
        failures.push(r.status() + ' ' + r.url())
    })
    const button = (name, root = page) => root.getByRole('button', { name, exact: true })
    const press = async (loc) => (mobile ? loc.tap() : loc.click())
    const check = async (label) => {
      const extra = await page.evaluate(async () => {
        await document.fonts.ready
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return document.documentElement.scrollWidth - window.innerWidth
      })
      if (extra > 1) failures.push(label + ' ' + width + ' переполнение ' + extra + 'px')
      console.log(width, label, extra)
    }
    async function nav(name) {
      if (mobile) await button('Меню').tap()
      const root = page.locator(mobile ? '[role="dialog"] nav' : 'aside nav')
      await press(root.locator('button[title="' + name + '"]'))
      await page.getByRole('heading', { name, level: 1, exact: true }).waitFor()
      await check(name)
    }
    async function authorize() {
      const { ticket } = await (
        await fetch(url + '/api/ticket', {
          method: 'POST',
          headers: { 'X-Monitor': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret }),
        })
      ).json()
      await page.goto('about:blank')
      await page.goto(url + '/#studio=' + ticket)
    }
    async function constructorRegression() {
      const access = page.locator('.constructorAccess')
      const editor = page.locator('.agentBuilder form')
      const create = () => button('Создать агента', editor)
      const state = async () => {
        const response = await fetch(url + '/api/state', { headers: { 'X-Monitor': '1' } })
        assert.equal(response.status, 200)
        return response.json()
      }
      const waitForAgent = async (predicate) => {
        for (let i = 0; i < 90; i++) {
          const agent = (await state()).studio.agents.find(predicate)
          if (agent) return agent
          await delay(100)
        }
        throw Error('Профиль M65 не подтверждён сервером')
      }
      const initialCount = (await state()).studio.agents.length
      const initialTrace = trace().length
      let mutations = 0
      const watch = (req) => {
        if (req.url() === url + '/api/studio' && req.method() === 'POST') mutations++
      }
      page.on('request', watch)
      const observer = async (label) => {
        await nav('Конструктор')
        await access
          .getByText('Режим просмотра · создание и редактирование заблокированы', { exact: true })
          .waitFor()
        assert.ok(await access.getByText('start.bat', { exact: true }).isVisible())
        assert.ok(await editor.isVisible(), 'Форма не должна исчезать в режиме просмотра')
        assert.ok(await editor.getByLabel('Имя агента').isDisabled())
        assert.ok(await editor.locator('select').first().isDisabled())
        assert.ok(await editor.locator('select').nth(1).isDisabled())
        assert.ok(await create().isDisabled())
        assert.ok(await button('Перевести на OpenCode').first().isDisabled())
        // Even programmatic submit cannot initiate a mutation in observer mode.
        await editor.evaluate((form) =>
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
        )
        await delay(100)
        assert.equal(mutations, 0)
        assert.equal((await state()).studio.agents.length, initialCount)
        await check(label)
      }
      await observer('M65 обычная вкладка: форма видима, управление заблокировано')
      await page.evaluate(() => sessionStorage.setItem('studio-control', 'synthetic-expired-M65'))
      await page.reload()
      await page.getByRole('heading', { level: 1 }).waitFor()
      await observer('M65 просроченное разрешение: явная причина и start.bat')
      await authorize()
      await page.getByRole('heading', { level: 1 }).waitFor()
      await nav('Конструктор')
      await access.getByText('Режим управления активен', { exact: true }).waitFor()
      await editor
        .getByRole('option', { name: 'openai/alternate', exact: true })
        .waitFor({ state: 'attached' })
      assert.ok(await editor.getByLabel('Имя агента').isEnabled())
      const person = 'M65 worker ' + width
      await editor.getByLabel('Имя агента').fill(person)
      await editor.locator('select').first().selectOption({ label: 'Разработчик' })
      await editor.locator('select').nth(1).selectOption('openai/alternate')
      await editor.getByLabel('Инструкции агента').fill('Синтетическая проверка создания M65')
      assert.ok(await create().isEnabled())
      await press(create())
      const created = await waitForAgent((a) => a.person === person)
      assert.equal(created.preferredModel, 'openai/alternate')
      const card = page
        .locator('.agentCards article')
        .filter({ has: page.getByRole('heading', { name: person, exact: true }) })
      await card.waitFor()
      await press(button('Изменить', card))
      await button('Сохранить агента', editor).waitFor()
      assert.equal(await editor.getByLabel('Имя агента').inputValue(), person)
      await editor.getByLabel('Инструкции агента').fill('Синтетическая проверка изменения M65')
      await press(button('Сохранить агента', editor))
      const edited = await waitForAgent(
        (a) => a.id === created.id && a.instruction === 'Синтетическая проверка изменения M65',
      )
      assert.equal(edited.preferredModel, created.preferredModel)
      assert.equal(edited.roleId, created.roleId)
      assert.equal((await state()).studio.agents.length, initialCount + 1)
      assert.equal(mutations, 2)
      assert.equal(trace().length, initialTrace, 'Конструктор не должен запускать модель')
      await page.reload()
      await page.getByRole('heading', { level: 1 }).waitFor()
      await nav('Конструктор')
      await access.getByText('Режим управления активен', { exact: true }).waitFor()
      await card.getByText('Синтетическая проверка изменения M65', { exact: true }).waitFor()
      await check('M65 штатный запуск: создание, редактирование и перезагрузка')
      page.off('request', watch)
    }
    async function authRegression() {
      const panel = page.locator('.openCodeConnections')
      const gpt = () => panel.locator('[data-provider="openai"]')
      const kimi = () => panel.locator('[data-provider="kimi-code-plan-global"]')
      const authRequests = []
      let studioRequests = 0,
        gptAttempts = 0,
        gptPolls = 0,
        cancelPending = false
      // UI-only native-login simulation in the disposable browser; the production auth endpoint is NEVER
      // invoked by this test. The real server controller/native transport is tested separately.
      const fixtureAuth = {
        openai: {
          provider: 'openai',
          configured: true,
          connection: 'oauth',
          state: 'unchecked',
          canConnect: true,
        },
        'kimi-code-plan-global': {
          provider: 'kimi-code-plan-global',
          configured: true,
          connection: 'key',
          state: 'unchecked',
          savedKey: width === 1440,
          canConnect: width === 1440,
        },
      }
      await page.route(url + '/api/opencode-auth', async (route) => {
        const req = route.request(),
          x = req.postDataJSON() || {},
          status = fixtureAuth[x.provider]
        if (
          req.method() !== 'POST' ||
          !req.headers()['x-studio'] ||
          !status ||
          !['status', 'connect', 'cancel'].includes(x.action) ||
          (x.action !== 'status' && x.confirm !== true)
        )
          return route.fulfill({ status: 403, json: { error: 'synthetic denied' } })
        if (x.action === 'connect') {
          if (x.provider === 'openai') {
            gptAttempts++
            gptPolls = 0
            status.state = 'connecting'
            status.operation = { startedAt: new Date().toISOString() }
          } else if (status.canConnect) {
            status.state = 'connecting'
            status.operation = { startedAt: new Date().toISOString() }
          } else return route.fulfill({ status: 409, json: { error: 'synthetic fallback' } })
        } else if (x.action === 'cancel') {
          cancelPending = true
          status.reason = 'Завершаем штатную операцию OpenCode; сохранённые аккаунты не удаляются.'
        } else if (status.state === 'connecting') {
          if (cancelPending) {
            cancelPending = false
            status.state = 'error'
            delete status.operation
            status.reason = 'Ожидание отменено.'
          } else if (x.provider === 'kimi-code-plan-global' || (gptAttempts === 1 && ++gptPolls >= 1)) {
            status.state = 'ready'
            delete status.operation
            status.reason = 'Штатный вход завершён.'
          }
        } else if (status.state === 'checking') {
          status.state = 'unchecked'
          delete status.operation
          status.reason =
            'Найдена запись нужного способа входа. Действительность подключения и квота не подтверждены.'
        } else {
          status.state = 'checking'
          status.operation = { startedAt: new Date().toISOString() }
          status.reason = 'Читаем только метаданные штатного подключения OpenCode.'
        }
        return route.fulfill({ status: 200, json: { ...status } })
      })
      const watch = (req) => {
        if (req.url() === url + '/api/opencode-auth' && req.method() === 'POST')
          authRequests.push(req.postDataJSON())
        if (req.url() === url + '/api/studio' && req.method() === 'POST') studioRequests++
      }
      page.on('request', watch)
      const initialTrace = trace().length
      const confirmClick = async (locator, approve = true) => {
        page.once('dialog', (d) => (approve ? d.accept() : d.dismiss()))
        await press(locator)
      }
      const authResponse = (action, provider) =>
        page.waitForResponse(
          (r) =>
            r.url() === url + '/api/opencode-auth' &&
            r.request().postDataJSON()?.action === action &&
            r.request().postDataJSON()?.provider === provider,
        )
      const checkProvider = async (loc, name) => {
        const provider = name === 'ChatGPT' ? 'openai' : 'kimi-code-plan-global'
        const [response] = await Promise.all([
          authResponse('status', provider),
          press(button('Проверить ' + name, loc)),
        ])
        assert.equal(response.status(), 200)
        const data = await response.json()
        assert.equal(data.provider, provider)
        assert.equal(data.state, 'checking')
        const next = await authResponse('status', provider)
        assert.equal(next.status(), 200)
        const final = await next.json()
        assert.equal(final.state, 'unchecked')
        await loc.getByText('Запись входа найдена', { exact: true }).waitFor()
        return final
      }
      // Verify the real isolated server's authorization guard (not the Playwright route). Never send
      // confirm:true to a native login endpoint during QA; a regression must not launch a real login.
      for (const body of [
        { provider: 'openai', action: 'status' },
        { provider: 'kimi-code-plan-global', action: 'connect', confirm: false },
      ]) {
        const denied = await fetch(url + '/api/opencode-auth', {
          method: 'POST',
          headers: { 'X-Monitor': '1', 'Content-Type': 'application/json', Origin: url },
          body: JSON.stringify(body),
        })
        assert.equal(denied.status, 403)
      }
      await nav('Настройки')
      await panel.getByRole('heading', { name: 'Подключения OpenCode' }).waitFor()
      assert.ok(await panel.getByText(/Режим просмотра/).isVisible())
      for (const loc of [
        button('Проверить ChatGPT', gpt()),
        button('Подключить ChatGPT в браузере', gpt()),
        button('Проверить Kimi Code', kimi()),
        button('Переподключить Kimi Code', kimi()),
      ])
        assert.ok(await loc.isDisabled())
      assert.equal(authRequests.length, 0, 'Открытие настроек не должно запускать вход или проверку')
      await check('M66 observer: подключения видимы и заблокированы')
      await authorize()
      await page.getByRole('heading', { level: 1 }).waitFor()
      await nav('Конструктор')
      await press(button('Подключения ChatGPT и Kimi'))
      await page.getByRole('heading', { name: 'Настройки', level: 1, exact: true }).waitFor()
      const initialGpt = await checkProvider(gpt(), 'ChatGPT')
      assert.equal(initialGpt.connection, 'oauth')
      const initialKimi = await checkProvider(kimi(), 'Kimi Code')
      assert.equal(initialKimi.savedKey, width === 1440)
      if (initialKimi.savedKey)
        await kimi()
          .getByText(/обнаружен \(значение скрыто\)/)
          .waitFor()
      else
        await kimi()
          .getByText(/не найден\./)
          .waitFor()
      const gptConnect = button('Подключить ChatGPT в браузере', gpt())
      const beforeDismiss = authRequests.length
      await confirmClick(gptConnect, false)
      assert.equal(authRequests.length, beforeDismiss, 'Отмена подтверждения не вызывает API')
      const [connect] = await Promise.all([authResponse('connect', 'openai'), confirmClick(gptConnect)])
      assert.equal(connect.status(), 200)
      const connection = await connect.json()
      assert.equal(connection.provider, 'openai')
      assert.equal(connection.state, 'connecting')
      await gpt().getByText('Ожидаем завершения подключения…', { exact: true }).waitFor()
      await gpt().getByText('Подключение обнаружено OpenCode', { exact: true }).waitFor({ timeout: 25000 })
      assert.ok(
        authRequests.filter((r) => r.provider === 'openai' && r.action === 'status').length >= 2,
        'Нужен подтверждённый status после входа',
      )
      // Exercise both safe saved-key reuse and explicit native fallback across desktop/mobile.
      if (initialKimi.canConnect) {
        const [response] = await Promise.all([
          authResponse('connect', 'kimi-code-plan-global'),
          confirmClick(button('Переподключить Kimi Code', kimi())),
        ])
        assert.equal(response.status(), 200)
        const result = await response.json()
        assert.equal(result.provider, 'kimi-code-plan-global')
        await kimi().getByText('Подключение обнаружено OpenCode', { exact: true }).waitFor({ timeout: 25000 })
      } else {
        await kimi().getByText('opencode auth login', { exact: true }).waitFor()
        assert.ok(await button('Переподключить Kimi Code', kimi()).isDisabled())
      }
      const [second] = await Promise.all([authResponse('connect', 'openai'), confirmClick(gptConnect)])
      assert.equal(second.status(), 200)
      const cancel = button('Отменить подключение ChatGPT', gpt())
      await cancel.waitFor()
      const [cancelled] = await Promise.all([authResponse('cancel', 'openai'), confirmClick(cancel)])
      assert.equal(cancelled.status(), 200)
      await gpt().getByText('Завершаем операцию…', { exact: true }).waitFor()
      assert.ok(await cancel.isDisabled())
      await cancel.waitFor({ state: 'hidden' })
      await gpt().getByText('Ожидание отменено.', { exact: true }).waitFor()
      assert.ok(
        authRequests.every((r) => Object.keys(r).every((k) => ['action', 'provider', 'confirm'].includes(k))),
      )
      assert.ok(authRequests.every((r) => r.action === 'status' || r.confirm === true))
      assert.equal(studioRequests, 0)
      assert.equal(trace().length, initialTrace)
      await check('M66 штатный вход (mock), подтверждение, состояние, отмена, Kimi без ключа в UI')
      // Setup uses the actual isolated Studio API and mock worker. Native auth response simulation above
      // remains browser-local. The exact provider.auth error is emitted by actual synthetic OpenCode CLI.
      const api = async (route, body) =>
        page.evaluate(
          async ({ route, body }) => {
            const r = await fetch(route, {
              method: 'POST',
              headers: {
                'X-Monitor': '1',
                'Content-Type': 'application/json',
                'X-Studio': sessionStorage.getItem('studio-control') || '',
              },
              body: JSON.stringify(body),
            })
            return { status: r.status, data: await r.json() }
          },
          { route, body },
        )
      const created = await api('/api/create-project', {
        parent: base,
        name: 'M66-Actual-' + width,
        members: ['agent:auth-fixture'],
      })
      assert.equal(created.status, 200)
      const project = created.data
      const canonical = realpathSync(project.path)
      assert.ok(canonical.startsWith(base + '\\'))
      const status = await api('/api/git', { action: 'status', project: project.id })
      assert.equal(status.status, 200)
      if (status.data.unborn) {
        const env = {
          ...process.env,
          GIT_CONFIG_GLOBAL: 'NUL',
          GIT_CONFIG_SYSTEM: 'NUL',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: '',
        }
        for (const [key, value] of [
          ['user.name', 'Fixture'],
          ['user.email', 'fixture@example.invalid'],
        ])
          execFileSync('git', ['-C', canonical, 'config', '--local', key, value], {
            env,
            stdio: 'ignore',
            windowsHide: true,
          })
        const baseline = await api('/api/git', {
          action: 'baseline',
          project: project.id,
          files: [],
          message: 'fixture baseline',
          confirm: true,
        })
        assert.equal(baseline.status, 200)
      }
      const draft = await api('/api/studio', {
        action: 'create',
        project: project.id,
        title: 'M66 actual auth failure ' + width,
        description: (width === 1440 ? '[oc-auth-expired]' : '[oc-auth-timeout]') + ' Синтетическая проверка',
        roles: ['agent:auth-fixture'],
        provider: 'opencode',
        mode: 'STANDARD',
        budget: 0,
        parallelism: 1,
        finalReview: false,
      })
      assert.equal(draft.status, 200)
      const id = draft.data.id
      const run = await api('/api/studio', { action: 'run', id, confirm: true })
      assert.equal(run.status, 200)
      const state = async () => (await fetch(url + '/api/state', { headers: { 'X-Monitor': '1' } })).json()
      let blocked
      for (let i = 0; i < 200; i++) {
        blocked = (await state()).studio.jobs.find((j) => j.id === id)
        if (['Заблокировано', 'Ошибка'].includes(blocked?.status)) break
        await delay(100)
      }
      assert.ok(['Заблокировано', 'Ошибка'].includes(blocked?.status))
      assert.equal(blocked.steps[0].authFailure?.provider, 'openai')
      assert.equal(blocked.steps[0].authFailure?.reason, width === 1440 ? 'expired' : 'timeout')
      if (width === 360) assert.match(blocked.steps[0].authFailure.message, /30\s*(?:с|сек)/i)
      const originalModel = blocked.steps[0].model,
        originalTokens = blocked.steps[0].tokens,
        afterWorkerTrace = trace().length,
        afterWorkerRequests = studioRequests
      assert.equal(afterWorkerTrace, initialTrace + 1)
      await nav('Студия')
      await press(page.locator('.studio .tabs').getByRole('button', { name: 'Задачи', exact: true }))
      await press(page.locator('.jobList button').filter({ hasText: id }))
      const recovery = page.locator('.authJobIssue')
      if (width === 1440) {
        await recovery.getByText('Ошибка авторизации OpenCode', { exact: true }).waitFor()
        assert.ok(await recovery.getByText(blocked.steps[0].authFailure.message, { exact: true }).isVisible())
        assert.equal(await recovery.locator('[data-provider="openai"]').count(), 1)
        assert.equal(await recovery.locator('[data-provider="kimi-code-plan-global"]').count(), 0)
        await checkProvider(recovery.locator('[data-provider="openai"]'), 'ChatGPT')
        const stillBlocked = (await state()).studio.jobs.find((j) => j.id === id)
        assert.equal(stillBlocked.status, blocked.status)
        assert.equal(stillBlocked.steps[0].model, originalModel)
        assert.equal(stillBlocked.steps[0].tokens, originalTokens)
        assert.equal(studioRequests, afterWorkerRequests)
        assert.equal(trace().length, afterWorkerTrace)
        await check('M66 actual fixture expired: нужное подключение без автоповтора')
      } else {
        await recovery.getByText('Таймаут авторизации OpenCode', { exact: true }).waitFor()
        assert.ok(await recovery.getByText(/Это не означает, что срок входа истёк/).isVisible())
        assert.ok(await recovery.getByText(/30 с/).isVisible())
        assert.equal(
          await recovery.locator('.openCodeConnections').count(),
          0,
          'Timeout must not offer forced sign-in',
        )
        const retry = button('Повторить только этап', page.locator('.authRetryAction'))
        assert.ok(await retry.isEnabled())
        const authBefore = authRequests.length
        await confirmClick(retry, false)
        assert.equal(studioRequests, afterWorkerRequests)
        assert.equal(trace().length, afterWorkerTrace)
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.url() === url + '/api/studio' && r.request().postDataJSON()?.action === 'retryAuth',
          ),
          confirmClick(retry),
        ])
        assert.equal(response.status(), 200)
        assert.deepEqual(response.request().postDataJSON(), {
          action: 'retryAuth',
          id,
          stepIndex: 0,
          attempt: blocked.steps[0].attempt,
          confirm: true,
        })
        let retried
        for (let i = 0; i < 200; i++) {
          retried = (await state()).studio.jobs.find((j) => j.id === id)
          if (retried?.steps[0].attempt === 2 && ['Ошибка', 'Заблокировано'].includes(retried.status)) break
          await delay(100)
        }
        assert.equal(retried.steps[0].attempt, 2)
        assert.equal(retried.status, blocked.status)
        assert.equal(retried.steps[0].model, originalModel)
        assert.equal(retried.git.taskBranch, blocked.git.taskBranch)
        assert.equal(retried.steps[0].authFailure.reason, 'timeout')
        assert.equal(trace().length, afterWorkerTrace + 1)
        assert.equal(studioRequests, afterWorkerRequests + 1)
        assert.equal(authRequests.length, authBefore, 'No login/check during direct retry')
        await check('M68 timeout: не истечение входа, явное подтверждение и один повтор того же этапа')
      }
      page.off('request', watch)
    }
    async function acceptanceRegression() {
      const state = async () => {
        let lastError
        for (let attempt = 0; attempt < 4; attempt++) {
          if (server.exitCode !== null) assert.fail('M71 isolated Studio exited: ' + server.exitCode)
          const requestedAt = Date.now()
          try {
            const response = await fetch(url + '/api/state', {
              headers: { 'X-Monitor': '1', Connection: 'close' },
              signal: AbortSignal.timeout(30000),
            })
            assert.equal(response.status, 200)
            const value = await response.json()
            if (Date.now() - requestedAt > 5000)
              console.log('M71 slow state GET ms', Date.now() - requestedAt)
            return value
          } catch (e) {
            if (
              e.name !== 'TimeoutError' &&
              (!(e instanceof TypeError) ||
                !['ECONNRESET', 'ECONNREFUSED', 'UND_ERR_SOCKET'].includes(e.cause?.code))
            )
              throw e
            lastError = e
            console.log('M71 transient state retry', attempt + 1, e.cause?.code || e.name)
            await delay(250 * (attempt + 1))
          }
        }
        throw lastError
      }
      const api = async (route, body) =>
        page.evaluate(
          async ({ route, body }) => {
            const r = await fetch(route, {
              method: 'POST',
              headers: {
                'X-Monitor': '1',
                'Content-Type': 'application/json',
                'X-Studio': sessionStorage.getItem('studio-control') || '',
              },
              body: JSON.stringify(body),
            })
            return { status: r.status, data: await r.json() }
          },
          { route, body },
        )
      const waitState = async (predicate, why) => {
        let last
        const deadline = Date.now() + 180000
        while (Date.now() < deadline) {
          last = await state()
          const match = predicate(last)
          if (match) return match
          await delay(150)
        }
        console.log(
          'M71 diagnostic:',
          last?.studio.jobs.map((j) => ({
            id: j.id,
            status: j.status,
            error: j.error,
            acceptance: j.acceptance?.status,
            attempts: j.acceptance?.attempts,
            runs: j.acceptance?.runs?.map((r) => [r.phase, r.status, r.summary]),
          })),
        )
        assert.fail('M71 state timeout: ' + why)
      }
      const root = join(base, 'M71-Acceptance-' + width)
      mkdirSync(root)
      const html =
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture</title></head><body><button id="start">Start</button><div id="status">Idle</div><script src="app.js"></script></body></html>\n'
      const initialJs =
        'document.querySelector("#start").addEventListener("click",()=>{document.querySelector("#status").textContent="Not yet"})\n'
      writeFileSync(join(root, 'index.html'), html)
      writeFileSync(join(root, 'app.js'), initialJs)
      const git = (...args) => {
        assert.ok(realpathSync(root).startsWith(base + '\\'))
        return execFileSync(
          'git',
          [
            '-C',
            root,
            '-c',
            'core.hooksPath=NUL',
            '-c',
            'core.fsmonitor=false',
            '-c',
            'credential.helper=',
            ...args,
          ],
          {
            env: {
              ...process.env,
              GIT_CONFIG_GLOBAL: 'NUL',
              GIT_CONFIG_SYSTEM: 'NUL',
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_TERMINAL_PROMPT: '0',
              GIT_ALLOW_PROTOCOL: '',
            },
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            encoding: 'utf8',
          },
        ).trim()
      }
      await authorize()
      await page.waitForFunction(() => !!sessionStorage.getItem('studio-control'), null, { timeout: 20000 })
      await page.getByRole('heading', { level: 1 }).waitFor({ timeout: 20000 })
      const added = await api('/api/add', { path: root, members: ['agent:auth-fixture', 'agent:m71-tester'] })
      assert.equal(added.status, 200)
      const project = added.data
      git('config', '--local', 'user.name', 'Studio Fixture')
      git('config', '--local', 'user.email', 'fixture@example.invalid')
      assert.equal(
        (
          await api('/api/git', {
            action: 'baseline',
            project: project.id,
            files: ['index.html', 'app.js'],
            message: 'Fixture baseline',
            confirm: true,
          })
        ).status,
        200,
      )
      const baseHead = git('rev-parse', 'HEAD')
      const before = trace().length
      const tab = (name) => page.locator('.studio .tabs').getByRole('button', { name, exact: true })
      const composer = page.locator('.composer')
      const profile = composer.getByLabel('Профиль проверки', { exact: true })
      const tester = composer.getByLabel('Тестировщик (отдельный сотрудник QA)', { exact: true })
      await nav('Студия')
      await press(tab('Новая задача'))
      await composer.locator('select').first().selectOption(project.id)
      await composer.getByLabel('Название', { exact: true }).fill('M71 browser acceptance ' + width)
      await composer
        .getByLabel('Задание и критерии приёмки', { exact: true })
        .fill('[oc-m71-cycle] The Start button must set status to Game started. Actual red-green fixture.')
      assert.equal(await profile.inputValue(), '')
      assert.ok(await profile.locator('option[value="other"]').isDisabled())
      await profile.selectOption('html-js-v1')
      assert.equal(await tester.inputValue(), '')
      assert.ok(await button('Создать задачу', composer).isDisabled())
      await tester.selectOption('agent:m71-tester')
      assert.ok(await composer.getByLabel('Финальная приёмка первым агентом', { exact: true }).isDisabled())
      assert.equal(
        await composer.getByLabel('Финальная приёмка первым агентом', { exact: true }).isChecked(),
        false,
      )
      const devRow = composer.locator('label.row').filter({ hasText: 'M66 fixture' })
      const qaRow = composer.locator('label.row').filter({ hasText: 'M71 Test QA' })
      assert.ok(await qaRow.getByRole('checkbox').isDisabled())
      if (!(await devRow.getByRole('checkbox').isChecked())) await devRow.getByRole('checkbox').check()
      assert.ok(await button('Подобрать команду', composer).isDisabled())
      await button('Создать задачу', composer).waitFor()
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.composer button')].some(
          (b) => b.textContent.trim() === 'Создать задачу' && !b.disabled,
        ),
      )
      await check('M71 явное включение профиля, QA отдельно и выбранные разработчики')
      const [created] = await Promise.all([
        page.waitForResponse(
          (r) => r.url() === url + '/api/studio' && r.request().postDataJSON()?.action === 'create',
        ),
        press(button('Создать задачу', composer)),
      ])
      assert.equal(created.status(), 200)
      const body = created.request().postDataJSON()
      assert.deepEqual(body.acceptance, { profile: 'html-js-v1', testerId: 'agent:m71-tester' })
      assert.deepEqual(body.roles, ['agent:auth-fixture'])
      assert.equal(body.finalReview, false)
      const id = (await created.json()).id
      assert.equal(trace().length, before, 'draft creation does not invoke model')
      const panel = page.locator('.acceptanceDetails')
      await panel.getByText('Тесты ещё не зафиксированы.', { exact: false }).waitFor()
      assert.equal(await panel.locator('.acceptanceRun').count(), 0)
      assert.ok(await panel.getByText('Ожидает запуска', { exact: true }).isVisible())
      // Explicit confirmation is required for model calls. Cancel leaves draft unchanged.
      page.once('dialog', (d) => d.dismiss())
      await press(button('Запустить'))
      assert.equal(trace().length, before)
      await check('M71 карточка черновика без ложного PASS; отмена запуска без модели')
      page.once('dialog', (d) => d.accept())
      const [started] = await Promise.all([
        page.waitForResponse(
          (r) => r.url() === url + '/api/studio' && r.request().postDataJSON()?.action === 'run',
        ),
        press(button('Запустить')),
      ])
      assert.equal(started.status(), 200)
      const completed = await waitState(
        (s) =>
          s.studio.jobs.find(
            (j) => j.id === id && ['На проверке', 'Заблокировано', 'Ошибка', 'Прервано'].includes(j.status),
          ),
        'cycle terminal',
      )
      console.log(
        width,
        'M71 result',
        JSON.stringify({
          status: completed.status,
          error: completed.error,
          acceptance: completed.acceptance?.status,
          attempts: completed.acceptance?.attempts,
          runs: completed.acceptance?.runs.map((r) => [r.phase, r.attempt, r.status]),
        }),
      )
      assert.equal(completed.status, 'На проверке', completed.error || completed.acceptance?.stopReason)
      const a = completed.acceptance
      assert.equal(a.profile, 'html-js-v1')
      assert.equal(a.status, 'passed')
      assert.equal(a.attempts, 2)
      assert.deepEqual(
        a.runs.map((r) => [r.phase, r.status]),
        [
          ['baseline', 'failed'],
          ['verification', 'failed'],
          ['verification', 'passed'],
        ],
      )
      assert.ok(a.sha256 && a.count > 0 && a.runs.at(-1).checks.every((c) => c.status === 'passed'))
      const manifest = readFileSync(join(root, 'tests', 'studio-acceptance.json'), 'utf8')
      const { createHash } = await import('node:crypto')
      assert.equal(createHash('sha256').update(manifest).digest('hex'), a.sha256.toLowerCase())
      assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), html)
      assert.ok(readFileSync(join(root, 'app.js'), 'utf8').includes('Game started'))
      assert.equal(git('rev-parse', 'HEAD'), baseHead)
      assert.equal(git('branch', '--show-current'), completed.git.taskBranch)
      const invocations = trace().slice(before)
      assert.equal(
        invocations.length,
        3,
        'one tester and two development calls; browser runner itself makes no model calls',
      )
      assert.equal(invocations[0].model, 'openai/alternate')
      assert.ok(invocations.slice(1).every((t) => t.model === 'openai/gpt-6.3-astra'))
      await panel.getByText('Проверка пройдена', { exact: true }).waitFor({ timeout: 20000 })
      await panel.getByText('Цикл 2 из 5', { exact: true }).waitFor()
      assert.equal(await panel.locator('.acceptanceRun').count(), 3)
      await panel.getByText(a.sha256, { exact: true }).waitFor()
      assert.ok(await button('Принять работу').isEnabled())
      assert.equal(
        await button('На доработку').count(),
        0,
        'completed protected test cycle does not silently reset tests',
      )
      assert.ok(await button('Merge в базовую ветку').isDisabled())
      await page
        .getByText('Merge: Сначала завершите защищённые тесты и примите работу.', { exact: false })
        .waitFor()
      await check('M71 реальный локальный прогон: baseline FAIL → цикл 1 FAIL → цикл 2 PASS, тесты frozen')
      await page.reload()
      await page.getByRole('heading', { level: 1 }).waitFor()
      await nav('Студия')
      await press(tab('Задачи'))
      await press(page.locator('.jobList button').filter({ hasText: id }))
      await panel.getByText('Проверка пройдена', { exact: true }).waitFor()
      assert.equal(await panel.locator('.acceptanceRun').count(), 3)
      assert.equal(readFileSync(join(root, 'tests', 'studio-acceptance.json'), 'utf8'), manifest)
      assert.equal(trace().length, before + 3)
      await check('M71 persisted полный журнал и frozen SHA после reload')
      // No controller capability is granted by a new browser session.
      const observer = await browser.newContext({
        viewport: { width, height: mobile ? 800 : 900 },
        hasTouch: mobile,
        locale: 'ru-RU',
      })
      try {
        const ob = await observer.newPage()
        await ob.goto(url)
        await ob.getByRole('heading', { name: 'Студия', level: 1 }).waitFor()
        await ob.locator('.studio .tabs').getByRole('button', { name: 'Новая задача', exact: true }).click()
        assert.ok(await ob.locator('.composer').getByLabel('Профиль проверки', { exact: true }).isDisabled())
        await ob.locator('.studio .tabs').getByRole('button', { name: 'Задачи', exact: true }).click()
        await ob.locator('.jobList button').filter({ hasText: id }).click()
        await ob.locator('.acceptanceDetails').getByText('Проверка пройдена', { exact: true }).waitFor()
        assert.equal(await ob.getByRole('button', { name: 'Принять работу', exact: true }).count(), 0)
      } finally {
        await observer.close()
      }
      assert.equal(trace().length, before + 3)
      await check('M71 наблюдатель видит результаты, не может запускать или принимать')
      // A real source change after the runner passed destroys current proof. The persisted historical
      // runner outcome remains evidence for the earlier snapshot, not permission to accept changed bytes.
      const finalJs = readFileSync(join(root, 'app.js'), 'utf8')
      writeFileSync(join(root, 'app.js'), finalJs + '// external change after verified run\n')
      const token = await page.evaluate(() => sessionStorage.getItem('studio-control'))
      const stale = await fetch(url + '/api/studio', {
        method: 'POST',
        headers: { 'X-Monitor': '1', 'X-Studio': token, 'Content-Type': 'application/json', Origin: url },
        body: JSON.stringify({ action: 'accept', id }),
      })
      assert.ok([400, 409].includes(stale.status), 'stale source must refuse manual acceptance')
      assert.equal((await state()).studio.jobs.find((j) => j.id === id).status, 'На проверке')
      writeFileSync(join(root, 'app.js'), finalJs)
      const [accepted] = await Promise.all([
        page.waitForResponse(
          (r) => r.url() === url + '/api/studio' && r.request().postDataJSON()?.action === 'accept',
          { timeout: 30000 },
        ),
        press(button('Принять работу')),
      ])
      assert.equal(accepted.status(), 200)
      await waitState(
        (s) => s.studio.jobs.find((j) => j.id === id && j.status === 'Готово'),
        'manual acceptance',
      )
      assert.equal(trace().length, before + 3)
      assert.equal(git('branch', '--show-current'), completed.git.taskBranch)
      assert.equal(git('rev-parse', 'HEAD'), baseHead)
      assert.equal(readFileSync(join(root, 'tests', 'studio-acceptance.json'), 'utf8'), manifest)
      await check(
        'M71 устаревшие исходники не принимаются; ручная приёмка точных проверенных байтов без auto merge',
      )
    }
    async function discardRegression() {
      const state = async () => (await fetch(url + '/api/state', { headers: { 'X-Monitor': '1' } })).json()
      const api = async (route, body) =>
        page.evaluate(
          async ({ route, body }) => {
            const r = await fetch(route, {
              method: 'POST',
              headers: {
                'X-Monitor': '1',
                'Content-Type': 'application/json',
                'X-Studio': sessionStorage.getItem('studio-control') || '',
              },
              body: JSON.stringify(body),
            })
            return { status: r.status, data: await r.json() }
          },
          { route, body },
        )
      const waitState = async (predicate) => {
        for (let i = 0; i < 200; i++) {
          const s = await state()
          const item = predicate(s)
          if (item) return item
          await delay(100)
        }
        assert.fail('M70 state timeout')
      }
      const root = join(base, 'M70-Discard-' + width)
      mkdirSync(root)
      const note = 'M70 original file preserved\n',
        content = 'export const answer = 42;\n'
      writeFileSync(join(root, 'note.txt'), note)
      const git = (...args) => {
        assert.ok(realpathSync(root).startsWith(base + '\\'))
        return execFileSync(
          'git',
          [
            '-C',
            root,
            '-c',
            'core.hooksPath=NUL',
            '-c',
            'core.fsmonitor=false',
            '-c',
            'credential.helper=',
            ...args,
          ],
          {
            env: {
              ...process.env,
              GIT_CONFIG_GLOBAL: 'NUL',
              GIT_CONFIG_SYSTEM: 'NUL',
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_TERMINAL_PROMPT: '0',
              GIT_ALLOW_PROTOCOL: '',
            },
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            encoding: 'utf8',
          },
        ).trim()
      }
      await authorize()
      await page
        .getByRole('heading', { level: 1 })
        .waitFor({ timeout: 20000 })
        .catch(async (e) => {
          console.log(
            'M70 auth page',
            (await page.locator('body').innerText()).slice(0, 600),
            failures.slice(-5),
          )
          throw e
        })
      await page.waitForFunction(() => !!sessionStorage.getItem('studio-control'), null, { timeout: 20000 })
      const added = await api('/api/add', { path: root, members: ['agent:auth-fixture'] })
      assert.equal(added.status, 200)
      const project = added.data
      git('config', '--local', 'user.name', 'Studio Fixture')
      git('config', '--local', 'user.email', 'fixture@example.invalid')
      const baseline = await api('/api/git', {
        action: 'baseline',
        project: project.id,
        files: ['note.txt'],
        message: 'Fixture baseline',
        confirm: true,
      })
      assert.equal(baseline.status, 200)
      const baseBranch = git('branch', '--show-current'),
        baseHead = git('rev-parse', 'HEAD')
      const initialTrace = trace().length
      const draft = await api('/api/studio', {
        action: 'create',
        project: project.id,
        title: 'M70 failed fixture ' + width,
        description: '[oc-output-limit] synthetic test only',
        roles: ['agent:auth-fixture'],
        provider: 'opencode',
        mode: 'ECO',
        budget: 0,
        parallelism: 1,
        finalReview: false,
      })
      assert.equal(draft.status, 200)
      const id = draft.data.id
      assert.equal((await api('/api/studio', { action: 'run', id, confirm: true })).status, 200)
      const failed = await waitState((s) =>
        s.studio.jobs.find((j) => j.id === id && j.status === 'Заблокировано'),
      )
      const taskBranch = failed.git.taskBranch,
        taskHead = failed.git.taskHead || failed.git.baseCommit
      assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), content)
      assert.equal(git('branch', '--show-current'), taskBranch)
      assert.equal(git('rev-parse', 'HEAD'), taskHead)
      const afterMock = trace().length
      assert.equal(afterMock, initialTrace + 1)
      const tab = (name) => page.locator('.studio .tabs').getByRole('button', { name, exact: true })
      const openCard = async () => {
        await nav('Студия')
        await press(tab('Задачи'))
        await press(page.locator('.jobList button').filter({ hasText: id }))
        await button('Удалить задачу без слияния').waitFor()
      }
      const composer = page.locator('.composer')
      await nav('Студия')
      await press(tab('Новая задача'))
      await composer.locator('select').first().selectOption(project.id)
      await composer.getByLabel('Название', { exact: true }).fill('M70 next draft ' + width)
      await composer
        .getByLabel('Задание и критерии приёмки', { exact: true })
        .fill('Only create a new draft; do not run a model.')
      assert.ok(await button('Создать задачу', composer).isDisabled())
      await composer
        .getByText(/Завершите Git-ветку задачи/)
        .first()
        .waitFor()
      await press(
        composer.getByRole('button', { name: 'Открыть задачу ' + id + ' для удаления без слияния' }),
      )
      const discard = button('Удалить задачу без слияния'),
        modal = page.getByRole('dialog', { name: 'Удалить задачу без слияния' }),
        confirmDiscard = button('Удалить и вернуться в базовую ветку', modal)
      assert.ok(await discard.isEnabled())
      // Observer is deliberately a separate fresh browser context with no control ticket.
      const observer = await browser.newContext({
        viewport: { width, height: mobile ? 800 : 900 },
        hasTouch: mobile,
        locale: 'ru-RU',
      })
      try {
        const ob = await observer.newPage()
        await ob.goto(url)
        await ob.getByRole('heading', { name: 'Студия', level: 1 }).waitFor()
        await ob.locator('.studio .tabs').getByRole('button', { name: 'Задачи', exact: true }).click()
        await ob.locator('.jobList button').filter({ hasText: id }).click()
        assert.ok(
          await ob.getByRole('button', { name: 'Удалить задачу без слияния', exact: true }).isDisabled(),
        )
      } finally {
        await observer.close()
      }
      for (const body of [
        { action: 'discardPreview', project: project.id, job: id },
        { action: 'discard', project: project.id, job: id, confirm: true, revision: 'invalid' },
      ]) {
        const r = await fetch(url + '/api/git', {
          method: 'POST',
          headers: { 'X-Monitor': '1', 'Content-Type': 'application/json', Origin: url },
          body: JSON.stringify(body),
        })
        assert.equal(r.status, 403)
      }
      await check('M70 блокировка новой задачи и observer без права удаления')
      const assertUnchanged = async (expected = content) => {
        assert.ok((await state()).studio.jobs.some((j) => j.id === id))
        assert.equal(git('branch', '--show-current'), taskBranch)
        assert.equal(git('rev-parse', 'HEAD'), taskHead)
        assert.equal(git('rev-parse', 'refs/heads/' + baseBranch), baseHead)
        assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), expected)
        assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), note)
        assert.equal(trace().length, afterMock)
      }
      const preview = async () => {
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.url() === url + '/api/git' && r.request().postDataJSON()?.action === 'discardPreview',
          ),
          press(discard),
        ])
        assert.equal(response.status(), 200)
        const data = await response.json()
        assert.equal(data.job, id)
        assert.equal(data.taskBranch, taskBranch)
        assert.equal(data.baseBranch, baseBranch)
        assert.ok(data.needsCommit)
        assert.ok(data.paths.some((f) => f.path === 'app.js'))
        assert.ok(data.revision)
        await modal.getByText('app.js', { exact: true }).waitFor()
        await modal.getByText(/журнал событий/).waitFor()
        await modal.getByText(/локальном коммитом|локальным коммитом/).waitFor()
        await modal
          .getByText('До завершения не меняйте файлы и не выполняйте Git-команды вне Studio.', {
            exact: true,
          })
          .waitFor()
        assert.ok(await confirmDiscard.isEnabled())
        await check('M70 явный preview точных путей/веток')
        return data
      }
      await preview()
      await press(button('Отмена', modal))
      await modal.waitFor({ state: 'hidden' })
      await assertUnchanged()
      // Unknown file introduced by a human must block preview, not be deleted or stashed.
      const manual = join(root, 'manual.txt')
      writeFileSync(manual, 'manual edit must remain')
      expectedDiscardReject = true
      try {
        const [bad] = await Promise.all([
          page.waitForResponse(
            (r) => r.url() === url + '/api/git' && r.request().postDataJSON()?.action === 'discardPreview',
          ),
          press(discard),
        ])
        assert.ok([400, 409].includes(bad.status()))
        await modal.getByRole('alert').waitFor()
        assert.equal(await confirmDiscard.count(), 0)
        assert.equal(readFileSync(manual, 'utf8'), 'manual edit must remain')
        await assertUnchanged()
        await press(button('Отмена', modal))
        await modal.waitFor({ state: 'hidden' })
      } finally {
        expectedDiscardReject = false
      }
      rmSync(manual)
      // A stale preview becomes unsafe after a user changes a recorded file's bytes.
      const stale = await preview()
      writeFileSync(join(root, 'app.js'), content + '// changed by user\n')
      expectedDiscardReject = true
      try {
        const [bad] = await Promise.all([
          page.waitForResponse(
            (r) => r.url() === url + '/api/git' && r.request().postDataJSON()?.action === 'discard',
          ),
          press(confirmDiscard),
        ])
        assert.ok([400, 409].includes(bad.status()))
        assert.deepEqual(bad.request().postDataJSON(), {
          action: 'discard',
          project: project.id,
          job: id,
          confirm: true,
          revision: stale.revision,
        })
        await modal.getByRole('alert').waitFor()
        assert.equal(await confirmDiscard.count(), 0)
        await assertUnchanged(content + '// changed by user\n')
        await press(button('Отмена', modal))
        await modal.waitFor({ state: 'hidden' })
      } finally {
        expectedDiscardReject = false
      }
      writeFileSync(join(root, 'app.js'), content)
      await check('M70 отмена, неизвестный файл и устаревший preview не меняют Git/задачу')
      const before = (await state()).events.filter((e) => e.task === id).map((e) => e.id)
      const fresh = await preview()
      const appliedAt = Date.now()
      const [sent, done] = await Promise.all([
        page.waitForRequest((r) => r.url() === url + '/api/git' && r.postDataJSON()?.action === 'discard', {
          timeout: 30000,
        }),
        page.waitForResponse(
          (r) => r.url() === url + '/api/git' && r.request().postDataJSON()?.action === 'discard',
          { timeout: 30000 },
        ),
        press(confirmDiscard),
      ])
      console.log(width, 'M70 actual discard response ms', Date.now() - appliedAt, sent.method())
      assert.equal(done.status(), 200)
      const result = await done.json()
      assert.equal(result.ok, true)
      assert.equal(result.baseBranch, baseBranch)
      assert.equal(result.recoveryBranch, taskBranch)
      assert.deepEqual(done.request().postDataJSON(), {
        action: 'discard',
        project: project.id,
        job: id,
        confirm: true,
        revision: fresh.revision,
      })
      await modal.waitFor({ state: 'hidden' })
      await waitState((s) => !s.studio.jobs.some((j) => j.id === id) && s)
      assert.equal(git('branch', '--show-current'), baseBranch)
      assert.equal(git('rev-parse', 'HEAD'), baseHead)
      assert.equal(git('status', '--porcelain'), '')
      assert.equal(git('rev-parse', 'refs/heads/' + taskBranch), result.recoveryCommit)
      assert.notEqual(result.recoveryCommit, taskHead)
      assert.equal(git('show', taskBranch + ':app.js'), content.trimEnd())
      assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), note)
      assert.equal(existsSync(join(root, 'app.js')), false)
      assert.equal(trace().length, afterMock)
      const after = (await state()).events.filter((e) => e.task === id).map((e) => e.id)
      assert.ok(
        before.every((i) => after.includes(i)),
        'Prior task journal remains',
      )
      await page
        .getByRole('status')
        .filter({ hasText: 'Задача ' + id + ' удалена.' })
        .waitFor()
      await composer.waitFor()
      assert.equal(await composer.locator('select').first().inputValue(), project.id)
      assert.equal(
        await composer.getByLabel('Название', { exact: true }).inputValue(),
        'M70 next draft ' + width,
      )
      const create = button('Создать задачу', composer)
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll('button')).some(
          (b) => b.textContent.trim() === 'Создать задачу' && !b.disabled,
        ),
      )
      await press(create)
      const next = await waitState((s) =>
        s.studio.jobs.find((j) => j.project === project.id && j.title === 'M70 next draft ' + width),
      )
      assert.equal(next.status, 'В плане')
      assert.equal(trace().length, afterMock, 'Creating new draft does not invoke model')
      await check(
        'M70 успешное удаление: base без правок, recovery локально, новая задача доступна без модели',
      )
    }
    async function observationRegression() {
      const state = async () => (await fetch(url + '/api/state', { headers: { 'X-Monitor': '1' } })).json()
      const api = async (route, body) =>
        page.evaluate(
          async ({ route, body }) => {
            const r = await fetch(route, {
              method: 'POST',
              headers: {
                'X-Monitor': '1',
                'Content-Type': 'application/json',
                'X-Studio': sessionStorage.getItem('studio-control') || '',
              },
              body: JSON.stringify(body),
            })
            return { status: r.status, data: await r.json() }
          },
          { route, body },
        )
      const until = async (predicate, label) => {
        for (let i = 0; i < 240; i++) {
          const value = await state()
          const found = predicate(value)
          if (found) return found
          await delay(100)
        }
        throw Error('M67 не дождались: ' + label)
      }
      const fixtureGit = (root, ...args) => {
        const actual = realpathSync(root)
        assert.ok(actual.startsWith(base + '\\'))
        const env = Object.fromEntries(
          Object.entries(process.env).filter(([k]) => !/^(?:GIT_|SSH_|GCM_)/i.test(k)),
        )
        return execFileSync(
          'git',
          ['-C', actual, '-c', 'core.hooksPath=NUL', '-c', 'credential.helper=', ...args],
          {
            env: {
              ...env,
              GIT_CONFIG_GLOBAL: 'NUL',
              GIT_CONFIG_SYSTEM: 'NUL',
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_TERMINAL_PROMPT: '0',
              GIT_ALLOW_PROTOCOL: '',
            },
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            encoding: 'utf8',
          },
        ).trim()
      }
      await authorize()
      await page.getByRole('heading', { level: 1 }).waitFor()
      const initial = await state(),
        pony = initial.studio.skills.find((s) => s.id === 'ponytail'),
        skillRefs = [{ id: pony.id, version: pony.version, hash: pony.hash }]
      const personal =
        'M67_PERSONAL_' + width + ' · Пиши только проверяемое решение. Отдельно укажи результат.'
      const person = 'M67 worker ' + width
      const saveAgent = async (instruction, id) => {
        const response = await api('/api/studio', {
          action: 'agent',
          ...(id ? { id } : {}),
          roleId: 'dev',
          person,
          provider: 'opencode',
          model: 'openai/alternate',
          instruction,
          skillRefs,
        })
        assert.equal(response.status, 200)
        return response.data
      }
      await saveAgent(personal)
      const agent = await until((s) => s.studio.agents.find((a) => a.person === person), 'сотрудник')
      const createProject = async (label) => {
        const root = join(base, 'M67-' + label + '-' + width)
        mkdirSync(root, { recursive: true })
        writeFileSync(join(root, 'note.txt'), 'fixture note')
        const r = await api('/api/add', { path: root, members: [agent.id] })
        assert.equal(r.status, 200)
        const project = r.data
        assert.equal(realpathSync(project.path), realpathSync(root))
        fixtureGit(root, 'config', '--local', 'user.name', 'Fixture')
        fixtureGit(root, 'config', '--local', 'user.email', 'fixture@example.invalid')
        const baseline = await api('/api/git', {
          action: 'baseline',
          project: project.id,
          files: ['note.txt'],
          message: 'fixture baseline',
          confirm: true,
        })
        assert.equal(baseline.status, 200)
        return project
      }
      const runTask = async (project, label, marker) => {
        const r = await api('/api/studio', {
          action: 'create',
          project: project.id,
          title: label + ' ' + width,
          description: marker + ' Синтетическая проверка',
          roles: [agent.id],
          provider: 'opencode',
          mode: 'STANDARD',
          budget: 0,
          parallelism: 1,
          finalReview: false,
        })
        assert.equal(r.status, 200)
        const id = r.data.id
        const run = await api('/api/studio', { action: 'run', id, confirm: true })
        assert.equal(run.status, 200)
        return id
      }
      const findJob = (s, id) => s.studio.jobs.find((j) => j.id === id)
      const openJob = async (id) => {
        await nav('Студия')
        const picker = page.getByRole('combobox', { name: 'Выбор проекта' })
        if (await picker.inputValue()) await picker.selectOption('')
        await press(page.locator('.studio .tabs').getByRole('button', { name: 'Задачи', exact: true }))
        const card = page.locator('.jobList button').filter({ hasText: id })
        await card.waitFor()
        await press(card)
      }
      const collapse = async () => {
        await press(button('Свернуть подробности'))
        await page.waitForFunction(() =>
          Array.from(document.querySelectorAll('.jobDetails details.taskDisclosure')).every((d) => !d.open),
        )
      }
      const expand = async () => {
        await press(button('Развернуть подробности'))
        await page.waitForFunction(() =>
          Array.from(document.querySelectorAll('.jobDetails details.taskDisclosure')).every((d) => d.open),
        )
      }
      const roleView = async (job, instruction) => {
        const section = page.locator('.taskRoleSnapshots')
        await section.getByText(person, { exact: true }).waitFor()
        await section.getByText(/Персональные инструкции сотрудника/).waitFor()
        await section.getByText(/не текущие настройки Конструктора/).waitFor()
        await section
          .getByText(/Ponytail/)
          .first()
          .waitFor()
        const full = section.locator('.roleFullInstruction')
        await full.locator('summary').click()
        assert.equal(await full.locator('pre').textContent(), job.steps[0].instruction)
        assert.ok(job.steps[0].instruction.includes(instruction))
        assert.equal(job.steps[0].prompt.source, 'personal')
        assert.ok(job.steps[0].prompt.hash)
        assert.equal(job.steps[0].preferredModel, 'openai/alternate')
      }
      const traceBefore = trace().length
      const liveProject = await createProject('Live'),
        liveId = await runTask(liveProject, 'M67 активная задача', '[oc-m67-live]')
      const live = await until((s) => {
        const j = findJob(s, liveId)
        return j?.status === 'В работе' &&
          j.steps[0].activity?.action === 'read' &&
          j.steps[0].activity?.file === 'note.txt'
          ? j
          : undefined
      }, 'live read activity')
      assert.equal(live.steps[0].activity.attempt, live.steps[0].attempt)
      await nav('Агенты')
      const worker = page
        .locator('.people')
        .filter({ hasText: liveProject.name })
        .locator('.workerActivityCard')
        .filter({ hasText: person })
      await worker.locator('.workerTaskTitle').getByText(live.title, { exact: true }).waitFor()
      await worker.locator('.workerAction').getByText(live.steps[0].activity.title, { exact: true }).waitFor()
      await worker
        .locator('.workerAction')
        .getByText(/note.txt/)
        .waitFor()
      assert.equal(await worker.locator('.workerTaskTitle').count(), 1)
      await check('M67 Агенты: активная задача и отдельное точное действие')
      await press(worker.locator('.workerTaskTitle'))
      await page.getByRole('heading', { name: 'Студия', level: 1, exact: true }).waitFor()
      await page.locator('.stageObservations').waitFor()
      await page.locator('.stageAttempt').getByText(/идёт/).waitFor()
      assert.equal(await page.locator('.runChart').count(), 0)
      await collapse()
      assert.ok(await button('Остановить').isVisible())
      assert.ok(await button('Остановить').isEnabled())
      await expand()
      const work = page.locator('.taskWorkSection')
      await work.locator(':scope > summary').click()
      assert.equal(await work.getAttribute('open'), null)
      await work.locator(':scope > summary').click()
      assert.notEqual(await work.getAttribute('open'), null)
      const stop = await api('/api/studio', { action: 'stop', id: liveId, confirm: true })
      assert.equal(stop.status, 200)
      await until((s) => findJob(s, liveId)?.status === 'Прервано', 'остановка mock live')
      await nav('Агенты')
      await page
        .locator('.people')
        .filter({ hasText: liveProject.name })
        .locator('.workerActivityCard')
        .filter({ hasText: person })
        .getByText('Нет активных задач', { exact: true })
        .waitFor()
      await check('M67 stopped worker no false active; collapsible details keep stop visible')
      const reviewProject = await createProject('Review'),
        reviewId = await runTask(reviewProject, 'M67 проверка журнала', '[oc-m67-log]')
      const review = await until((s) => {
        const j = findJob(s, reviewId)
        return j?.status === 'На проверке' ? j : undefined
      }, 'review job')
      assert.ok(existsSync(join(reviewProject.path, 'app.js')))
      await openJob(reviewId)
      const timeline = page.locator('.jobTimeline'),
        entries = timeline.locator('.timelineEntry'),
        scroll = timeline.locator('.timelineScroll')
      await entries.first().waitFor()
      assert.equal(await entries.count(), 60)
      const data = await state(),
        events = data.events
          .filter(
            (e) =>
              e.project === reviewProject.id &&
              e.task === reviewId &&
              [
                'assignment',
                'prompt',
                'message',
                'reply',
                'tool',
                'file',
                'usage',
                'timing',
                'git',
                'skill',
                'graph',
                'question',
                'answer',
                'questionCancelled',
                'limits',
                'test',
                'start',
                'finish',
                'stop',
                'blocked',
                'error',
                'task',
              ].includes(e.type),
          )
          .sort((a, b) => Date.parse(b.time) - Date.parse(a.time) || b.id - a.id)
      assert.ok(events.length > 60)
      const ids = async () => entries.evaluateAll((es) => es.map((e) => Number(e.dataset.eventId)))
      assert.deepEqual(
        await ids(),
        events.slice(0, 60).map((e) => e.id),
      )
      const scrollInfo = await scroll.evaluate((el) => ({
        client: el.clientHeight,
        height: el.scrollHeight,
        overflow: getComputedStyle(el).overflowY,
        overscroll: getComputedStyle(el).overscrollBehaviorY,
      }))
      assert.ok(scrollInfo.height > scrollInfo.client)
      assert.equal(scrollInfo.overflow, 'auto')
      assert.equal(scrollInfo.overscroll, 'contain')
      const pageBefore = await page.evaluate(() => scrollY)
      await scroll.evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      assert.equal(await page.evaluate(() => scrollY), pageBefore)
      assert.ok(
        await scroll.locator('.timelineOlder').evaluate((b) => b.parentElement.lastElementChild === b),
      )
      await press(scroll.locator('.timelineOlder'))
      await page.waitForFunction(() => document.querySelectorAll('.jobTimeline .timelineEntry').length > 60)
      assert.deepEqual(
        await ids(),
        events.slice(0, 120).map((e) => e.id),
      )
      assert.equal(await page.locator('.runChart').count(), 0)
      await page
        .locator('.stageObservations')
        .getByText(/Попытка 1/)
        .first()
        .waitFor()
      await page.locator('.stageObservations').getByText('Завершён', { exact: true }).waitFor()
      await roleView(review, personal)
      // Actual Explorer is never launched by browser QA. Backend native launch/guard is tested separately.
      let folderCalls = 0
      await page.route(url + '/api/open-project-folder', async (route) => {
        const r = route.request()
        assert.equal(r.method(), 'POST')
        assert.ok(r.headers()['x-studio'])
        assert.deepEqual(r.postDataJSON(), { project: reviewProject.id, confirm: true })
        folderCalls++
        return route.fulfill({ status: 200, json: { ok: true } })
      })
      const folder = button('Открыть папку проекта')
      await folder.waitFor()
      assert.ok(await folder.isEnabled())
      assert.equal(folderCalls, 0)
      await press(folder)
      await page.getByText('Папка проекта открыта в Проводнике.', { exact: true }).waitFor()
      assert.equal(folderCalls, 1)
      await collapse()
      assert.ok(await folder.isVisible())
      assert.ok(await button('Принять работу').isVisible())
      await expand()
      await check('M67 review: fixed scroll, >60 newest-first, older below, roles and explicit folder')
      // Observer only: folder button visible but disabled; no native requests.
      const observerContext = await browser.newContext({
        viewport: { width, height: mobile ? 800 : 900 },
        hasTouch: mobile,
        locale: 'ru-RU',
      })
      try {
        const observer = await observerContext.newPage()
        observer.setDefaultTimeout(9500)
        let calls = 0
        await observer.route(url + '/api/open-project-folder', (r) => {
          calls++
          return r.abort()
        })
        await observer.goto(url)
        if (mobile) await observer.getByRole('button', { name: 'Меню', exact: true }).tap()
        await observer
          .locator(mobile ? '[role="dialog"] nav' : 'aside nav')
          .locator('button[title="Студия"]')
          .click()
        await observer.locator('.studio .tabs').getByRole('button', { name: 'Задачи', exact: true }).click()
        await observer.locator('.jobList button').filter({ hasText: reviewId }).click()
        const readonly = observer.getByRole('button', { name: 'Открыть папку проекта', exact: true })
        await readonly.waitFor()
        assert.ok(await readonly.isDisabled())
        assert.equal(calls, 0)
      } finally {
        await observerContext.close()
      }
      // Editing the current synthetic profile cannot rewrite the already-frozen role instructions.
      const edited = personal + ' НОВАЯ ВЕРСИЯ'
      await saveAgent(edited, agent.id)
      await until(
        (s) => s.studio.agents.find((a) => a.id === agent.id && a.instruction.includes('НОВАЯ ВЕРСИЯ')),
        'текущий профиль',
      )
      const frozen = findJob(await state(), reviewId)
      assert.deepEqual(frozen.steps[0].prompt, review.steps[0].prompt)
      assert.equal(frozen.steps[0].instruction, review.steps[0].instruction)
      const blockedProject = await createProject('Blocked'),
        blockedId = await runTask(blockedProject, 'M67 блокировка', '[oc-auth-expired]')
      const blocked = await until((s) => {
        const j = findJob(s, blockedId)
        return ['Заблокировано', 'Ошибка'].includes(j?.status) ? j : undefined
      }, 'blocked job')
      await openJob(blockedId)
      assert.equal(await folder.count(), 0)
      await page.locator('.stageObservations').getByText(blocked.steps[0].status, { exact: true }).waitFor()
      await roleView(blocked, edited)
      assert.equal(trace().length, traceBefore + 3)
      assert.equal(folderCalls, 1)
      await check(
        'M67 blocked: no folder button, observed failure, new personal snapshot; old snapshot exact',
      )
    }
    async function m58() {
      const roleName = 'M58 роль ' + width,
        worker = 'M58 worker ' + width,
        lead = 'M58 lead ' + width,
        projectName = 'M58-Project-' + width
      const root = join(base, projectName)
      const fixtureGit = (cwd, ...args) => {
        const canonical = realpathSync(cwd)
        assert.ok(canonical.startsWith(base + '\\'), 'Git command constrained to temporary fixture')
        const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null'
        const env = Object.fromEntries(
          Object.entries(process.env).filter(([k]) => !/^(?:GIT_|SSH_|GCM_)/i.test(k)),
        )
        return execFileSync(
          'git',
          [
            '-C',
            canonical,
            '-c',
            'core.hooksPath=' + nullDevice,
            '-c',
            'core.fsmonitor=false',
            '-c',
            'credential.helper=',
            ...args,
          ],
          {
            encoding: 'utf8',
            windowsHide: true,
            env: {
              ...env,
              GIT_CONFIG_GLOBAL: nullDevice,
              GIT_CONFIG_SYSTEM: nullDevice,
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_TERMINAL_PROMPT: '0',
              GIT_ALLOW_PROTOCOL: '',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        ).trim()
      }
      const git = (...args) => fixtureGit(root, ...args)
      const maybeHead = (cwd = root) => {
        try {
          return fixtureGit(cwd, 'rev-parse', '--verify', 'HEAD')
        } catch {
          return undefined
        }
      }
      const waitEnabled = async (loc, enabled = true) => {
        const end = Date.now() + 15000
        while (Date.now() < end) {
          if ((await loc.count()) && (await loc.isEnabled()) === enabled) return
          await delay(100)
        }
        throw Error('Кнопка не получила ожидаемое состояние ' + enabled)
      }
      const projectCard = () =>
        page
          .locator('section.panel')
          .filter({ has: page.locator('.projectName').filter({ hasText: projectName }) })
      const openGitSettings = async () => {
        await nav('Проекты')
        await press(projectCard().getByTitle('Изменить проект'))
        const panel = page.getByRole('dialog').locator('.gitPanel')
        await panel.getByText('Git · репозиторий', { exact: true }).waitFor()
        return panel
      }
      const goJob = async (id) => {
        await nav('Студия')
        await press(button('Задачи', page.locator('.studio .tabs')))
        await press(page.locator('.jobList button').filter({ hasText: id }))
      }
      const state = async () => (await fetch(url + '/api/state', { headers: { 'X-Monitor': '1' } })).json()
      const localApi = async (route, body, authorized = true) =>
        page.evaluate(
          async ({ route, body, authorized }) => {
            const r = await fetch(route, {
              method: 'POST',
              headers: {
                'X-Monitor': '1',
                'Content-Type': 'application/json',
                'X-Studio': authorized ? sessionStorage.getItem('studio-control') || '' : '',
              },
              body: JSON.stringify(body),
            })
            return { status: r.status, data: await r.json() }
          },
          { route, body, authorized },
        )
      const memoryApi = (body, authorized = true) => localApi('/api/project-memory', body, authorized)
      const memPanel = () => page.getByRole('dialog').locator('.memoryPanel')
      const memoryField = (label, area = memPanel()) => area.getByLabel(new RegExp(label))
      const markerOther = 'M61_OTHER_' + width,
        markerDraft = 'M61_DRAFT_' + width
      const exactSections = (v) => ({
        architecture: 'M61_ARCH_' + v,
        stack: 'M61_STACK_' + v,
        conventions: 'M61_CODE_' + v,
        decisions: 'M61_DECISION_' + v,
        pitfalls: 'M61_PITFALL_' + v,
      })
      const labels = [
        'Архитектура и структура',
        'Стек и проверки',
        'Соглашения по коду',
        'Принятые решения',
        'Известные ошибки и ограничения',
      ]
      const fillMemory = async (sections) => {
        for (const [i, value] of Object.values(sections).entries()) await memoryField(labels[i]).fill(value)
      }
      const checkMemory = async (sections) => {
        for (const [i, value] of Object.values(sections).entries())
          assert.equal(await memoryField(labels[i]).inputValue(), value)
      }
      const initialTraceLength = trace().length

      const untilState = async (predicate, label) => {
        const deadline = Date.now() + 30000
        do {
          const value = await state()
          if (predicate(value)) return value
          await delay(100)
        } while (Date.now() < deadline)
        throw Error('Не дождались состояния: ' + label)
      }
      const request = (action) =>
        page.waitForRequest(
          (req) => req.url() === url + '/api/studio' && req.postDataJSON().action === action,
        )
      const clickConfirm = async (control, accept = true) => {
        page.once('dialog', (d) => (accept ? d.accept() : d.dismiss()))
        await press(control)
      }
      await nav('Студия')
      await press(button('Шаблоны ролей'))
      await press(button('Добавить роль'))
      assert.equal(await page.getByLabel('Модель роли').count(), 0, 'Роль не должна зависеть от модели')
      await page.getByLabel('Название роли').fill(roleName)
      await page
        .getByLabel('Инструкции', { exact: true })
        .fill('Синтетический исполнитель интерфейсной проверки')
      await page.getByLabel('Разрешить изменения в папке проекта').check()
      const [roleReq] = await Promise.all([request('role'), press(button('Сохранить роль'))])
      assert.equal(roleReq.postDataJSON().preferredModel, undefined)
      await page.getByText('Роль сохранена', { exact: true }).waitFor()
      await nav('Конструктор')
      await page.getByRole('heading', { name: 'Исторический сотрудник', exact: true }).waitFor()
      await page.getByText('Исторический профиль · только история', { exact: true }).first().waitFor()
      await page.getByRole('option', { name: 'openai/alternate', exact: true }).waitFor({ state: 'attached' })
      assert.equal(
        await page.getByRole('option', { name: 'openrouter/paid-fallback', exact: true }).count(),
        0,
      )
      const selects = page.locator('.agentBuilder form select')
      await selects.first().selectOption({ label: roleName })
      await page.getByLabel('Имя агента').fill(worker)
      assert.ok(await button('Создать агента').isDisabled(), 'Без модели сохранить нельзя')
      await selects.nth(1).selectOption('openai/alternate')
      const [agentReq] = await Promise.all([request('agent'), press(button('Создать агента'))])
      assert.equal(agentReq.postDataJSON().provider, 'opencode')
      assert.equal(agentReq.postDataJSON().model, 'openai/alternate')
      await page.getByRole('heading', { name: worker, exact: true }).waitFor()
      await selects.first().selectOption({ label: 'Руководитель' })
      await page.getByLabel('Имя агента').fill(lead)
      await selects.nth(1).selectOption('kimi-code-plan-global/kimi-for-coding')
      await press(button('Создать агента'))
      await page.getByRole('heading', { name: lead, exact: true }).waitFor()
      await check('M58 роли и независимые модели')
      // Existing nonempty folder: initialization must NOT silently stage/commit the user's file.
      const existingName = 'M60-Existing-' + width,
        existingRoot = join(base, existingName)
      mkdirSync(existingRoot)
      writeFileSync(join(existingRoot, 'kept.txt'), 'Existing fixture, keep exact bytes')
      await nav('Проекты')
      await press(button('Добавить проект').first())
      const existingDialog = page.getByRole('dialog')
      await press(button('Подключить папку', existingDialog))
      await existingDialog.getByLabel('Путь к папке').fill(existingRoot)
      await press(button('Подключить', existingDialog))
      await existingDialog.waitFor({ state: 'hidden' })
      assert.ok(existsSync(join(existingRoot, '.git')))
      assert.equal(maybeHead(existingRoot), undefined, 'Существующие файлы не коммитятся автоматически')
      assert.equal(readFileSync(join(existingRoot, 'kept.txt'), 'utf8'), 'Existing fixture, keep exact bytes')
      fixtureGit(existingRoot, 'config', '--local', 'user.name', 'Studio Fixture')
      fixtureGit(existingRoot, 'config', '--local', 'user.email', 'studio-fixture@example.invalid')
      const existingCard = page
        .locator('section.panel')
        .filter({ has: page.locator('.projectName').filter({ hasText: existingName }) })
      await press(existingCard.getByTitle('Изменить проект'))
      const existingPanel = existingDialog.locator('.gitPanel')
      await existingPanel.getByText('Начальный коммит необходим', { exact: true }).waitFor()
      const existingBaseline = button('Создать начальный коммит', existingPanel)
      assert.ok(await existingBaseline.isDisabled(), 'Ни один исходный файл не выбран автоматически')
      await existingPanel.getByRole('checkbox', { name: /kept.txt/ }).check()
      await waitEnabled(existingBaseline)
      await clickConfirm(existingBaseline, false)
      assert.equal(maybeHead(existingRoot), undefined)
      await clickConfirm(existingBaseline)
      await existingPanel.getByText('Начальный коммит создан.', { exact: true }).waitFor()
      assert.equal(fixtureGit(existingRoot, 'ls-tree', '--name-only', 'HEAD'), 'kept.txt')
      assert.equal(fixtureGit(existingRoot, 'status', '--porcelain'), '')
      const otherPanel = memPanel()
      await otherPanel.getByText('Нет несохранённых изменений', { exact: true }).waitFor()
      await memoryField(labels[0], otherPanel).fill(markerOther)
      await press(button('Сохранить память', otherPanel))
      await otherPanel.getByText('Память проекта сохранена.', { exact: true }).waitFor()
      const otherState = await state()
      const otherProject = otherState.projects.find((x) => x.name === existingName)
      assert.ok(otherProject?.memory?.revision)
      assert.equal(otherProject.memory.sections, undefined)
      assert.equal(
        fixtureGit(existingRoot, 'status', '--porcelain'),
        '',
        'Память проекта не меняет его файлы',
      )
      await button('Закрыть', existingDialog).click()
      await check('M60 существующая папка: явный выбранный baseline, без автоматического коммита')
      await nav('Проекты')
      await press(button('Добавить проект').first())
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Родительская папка').fill(base)
      await press(button('Выбрать папку на компьютере', dialog))
      await dialog.getByText('Папки на компьютере', { exact: true }).waitFor()
      await press(button('Выбрать эту папку', dialog))
      assert.equal(await dialog.getByLabel('Родительская папка').inputValue(), base)
      await dialog.getByLabel('Имя директории').fill(projectName)
      await dialog.getByRole('checkbox', { name: new RegExp(worker) }).check()
      await dialog.getByRole('checkbox', { name: new RegExp(lead) }).check()
      assert.equal(await dialog.getByRole('checkbox', { name: /Исторический сотрудник/ }).count(), 0)
      await check('M58 выбор локальной папки')
      await press(button('Создать проект', dialog).last())
      await dialog.waitFor({ state: 'hidden' })
      assert.ok(existsSync(root))
      assert.ok(existsSync(join(root, '.git')), 'M60 создаёт Git сразу')
      git('config', '--local', 'user.name', 'Studio Fixture')
      git('config', '--local', 'user.email', 'studio-fixture@example.invalid')
      const baseBranch = git('symbolic-ref', '--short', 'HEAD')
      assert.ok(baseBranch)
      // New empty repository may already have the automatic empty initial commit if identity is configured.
      // No production path is touched: write one synthetic sentinel to this fixture only.
      writeFileSync(join(root, 'note.txt'), 'Синтетический файл для проверки')
      if (!maybeHead()) {
        const panel = await openGitSettings()
        await panel.getByRole('checkbox', { name: /note.txt/ }).check()
        const baselineButton = button('Создать начальный коммит', panel)
        await waitEnabled(baselineButton)
        await clickConfirm(baselineButton, false)
        assert.equal(maybeHead(), undefined)
        await clickConfirm(baselineButton)
        await panel.getByText('Начальный коммит создан.', { exact: true }).waitFor()
        await button('Закрыть', page.getByRole('dialog')).click()
      } else {
        // Git fixture preparation only; auto-created baseline must be empty.
        assert.equal(git('ls-tree', '--name-only', 'HEAD'), '')
        git('add', '--', 'note.txt')
        git('commit', '-m', 'Synthetic fixture note')
      }
      const baselineHead = git('rev-parse', 'HEAD')
      assert.equal(git('status', '--porcelain'), '')
      await check('M60 Git и начальный коммит')
      const memorySettings = await openGitSettings()
      const editor = memPanel()
      await editor.getByText('Нет несохранённых изменений', { exact: true }).waitFor()
      await checkMemory({ architecture: '', stack: '', conventions: '', decisions: '', pitfalls: '' })
      assert.equal(await button('Сохранить память', editor).isDisabled(), true)
      // Independent project memory never leaks into a different project.
      assert.equal(await memoryField(labels[0]).inputValue(), '')
      const v1 = exactSections('V1_' + width)
      await fillMemory(v1)
      await editor.getByText('Есть несохранённые изменения', { exact: true }).waitFor()
      await clickConfirm(button('Закрыть', page.getByRole('dialog')), false)
      await checkMemory(v1)
      assert.ok(
        await button('Сохранить', page.getByRole('dialog')).isDisabled(),
        'Нельзя закрыть настройки и потерять черновик памяти',
      )
      for (const lab of labels.slice(0, 4)) await memoryField(lab).fill('X'.repeat(1600))
      assert.ok(await button('Сохранить память', editor).isDisabled())
      await editor.getByText('Общая память не может быть длиннее 4800 символов.', { exact: true }).waitFor()
      await fillMemory(v1)
      const [save1] = await Promise.all([
        page.waitForRequest(
          (req) => req.url() === url + '/api/project-memory' && req.postDataJSON().action === 'save',
        ),
        press(button('Сохранить память', editor)),
      ])
      assert.equal(save1.postDataJSON().revision, null)
      assert.deepEqual(save1.postDataJSON().sections, v1)
      await editor.getByText('Память проекта сохранена.', { exact: true }).waitFor()
      const pid1 = (await state()).projects.find((x) => x.name === projectName)
      const firstRevision = pid1.memory.revision
      assert.equal(pid1.memory.sections, undefined)
      assert.equal(trace().length, initialTraceLength, 'Сохранение памяти не вызывает модель')
      await button('Закрыть', page.getByRole('dialog')).click()
      await openGitSettings()
      await editor.getByText('Нет несохранённых изменений', { exact: true }).waitFor()
      await checkMemory(v1)
      // Another authorized tab's equivalent API save must not overwrite this draft.
      await memoryField(labels[0]).fill(markerDraft)
      const v2 = exactSections('V2_' + width)
      const concurrent = await memoryApi({
        action: 'save',
        project: pid1.id,
        revision: firstRevision,
        sections: v2,
        confirm: true,
      })
      assert.equal(concurrent.status, 200)
      const revision2 = concurrent.data.memory.revision
      assert.notEqual(revision2, firstRevision)
      expectedMemoryReject = true
      try {
        await press(button('Сохранить память', editor))
        await editor.getByText('Конфликт версий памяти. Черновик не перезаписан.', { exact: true }).waitFor()
        assert.equal(await memoryField(labels[0]).inputValue(), markerDraft)
        assert.ok(await button('Сохранить память', editor).isDisabled())
        await clickConfirm(button('Загрузить сохранённую версию', editor), false)
        assert.equal(await memoryField(labels[0]).inputValue(), markerDraft)
        await clickConfirm(button('Загрузить сохранённую версию', editor))
        await checkMemory(v2)
        assert.ok(await button('Сохранить память', editor).isDisabled())
        await delay(150)
        assert.equal((await memoryApi({ action: 'get', project: pid1.id }, false)).status, 403)
        assert.equal(
          (
            await memoryApi(
              { action: 'save', project: pid1.id, revision: revision2, sections: v1, confirm: true },
              false,
            )
          ).status,
          403,
        )
        const staleRole = (await state()).studio.agents.find((a) => a.person === worker).id
        const countBefore = (await state()).studio.jobs.length
        const stale = await localApi('/api/studio', {
          action: 'create',
          project: pid1.id,
          title: 'M61 stale fixture',
          description: 'Never execute',
          roles: [staleRole],
          provider: 'opencode',
          mode: 'ECO',
          budget: 0,
          parallelism: 1,
          finalReview: false,
          memoryRevision: firstRevision,
        })
        assert.equal(stale.status, 409)
        assert.equal((await state()).studio.jobs.length, countBefore)
        assert.equal(trace().length, initialTraceLength)
      } finally {
        expectedMemoryReject = false
      }
      const savedOther = await memoryApi({ action: 'get', project: otherProject.id })
      assert.equal(savedOther.status, 200)
      assert.equal(savedOther.data.memory.sections.architecture, markerOther)
      assert.equal((await memoryApi({ action: 'get', project: pid1.id })).data.memory.revision, revision2)
      assert.equal(git('status', '--porcelain'), '', 'Память не создаёт изменений в Git')
      await button('Закрыть', page.getByRole('dialog')).click()
      await check('M61 сохранение, загрузка, лимит, конфликт версий и изоляция проектов')
      writeFileSync(join(root, 'dirty-probe.txt'), 'M60 unrelated fixture dirty')
      await nav('Студия')
      await press(button('Новая задача'))
      await page.locator('.composer select').first().selectOption({ label: projectName })
      await page.getByRole('heading', { name: 'На задачу · 1 из 2' }).waitFor()
      const chooseWorker = page.getByRole('checkbox', { name: new RegExp(worker) }),
        chooseLead = page.getByRole('checkbox', { name: new RegExp(lead) })
      await chooseLead.uncheck()
      await chooseWorker.check()
      const review = page.getByRole('checkbox', { name: 'Финальная приёмка первым агентом', exact: true })
      const title = page.getByPlaceholder('Например, добавить поиск по товарам'),
        desc = page.getByPlaceholder('Что должно измениться и как проверить результат?')
      await title.fill('Проверка записи ' + width)
      await desc.fill('[oc-write] Создать app.js')
      await review.check()
      assert.ok(await button('Создать задачу').isDisabled())
      await review.uncheck()
      const composerGit = page.locator('.composer .gitPanel')
      await composerGit.getByText(/незакоммиченные/).waitFor()
      assert.ok(await button('Создать задачу').isDisabled())
      assert.equal(git('rev-parse', 'HEAD'), baselineHead)
      rmSync(join(root, 'dirty-probe.txt'))
      await press(button('Обновить Git', composerGit))
      await waitEnabled(button('Создать задачу'))
      await check('M60 грязная папка блокирует новую задачу')
      const [createReq] = await Promise.all([request('create'), press(button('Создать задачу'))])
      assert.equal(createReq.postDataJSON().provider, 'opencode')
      assert.equal(createReq.postDataJSON().roles.length, 1)
      assert.equal(createReq.postDataJSON().memoryRevision, revision2)
      await button('Запустить').waitFor()
      await clickConfirm(button('Запустить'))
      await button('Принять работу').waitFor({ timeout: 30000 })
      assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), 'export const answer = 42;\n')
      const log = page.locator('.jobTimeline')
      await log.getByText('Задание исполнителю', { exact: true }).first().waitFor()
      await log.getByText('Инструмент', { exact: true }).first().waitFor()
      await log.getByText('Токены', { exact: true }).first().waitFor()
      await log.getByText('Итоговый ответ', { exact: true }).first().waitFor()
      assert.ok((await log.getByText(/openai\/alternate/).count()) > 0)
      await log.getByText('Открыть текст', { exact: true }).first().click()
      await check('M58 история модели')
      let snapshot = await state(),
        job = snapshot.studio.jobs.find((j) => j.title === 'Проверка записи ' + width)
      assert.ok(job && job.status === 'На проверке')
      assert.equal(job.projectMemory.revision, revision2)
      assert.equal(job.projectMemory.sections, undefined)
      assert.equal(trace().length, initialTraceLength + 1)
      const frozenPrompt = trace().at(-1).prompt
      assert.ok(frozenPrompt.includes('Данные JSON: ' + JSON.stringify(v2)))
      assert.ok(!frozenPrompt.includes(markerOther))
      const taskMemory = page.locator('.taskMemory')
      await taskMemory.getByText(/Версия /).waitFor()
      await press(button('Показать зафиксированную версию', taskMemory))
      for (const value of Object.values(v2)) await taskMemory.getByText(value, { exact: true }).waitFor()
      expectedMemoryReject = true
      try {
        const wrong = await memoryApi({ action: 'snapshot', project: otherProject.id, job: job.id })
        assert.equal(wrong.status, 404)
        await delay(150)
      } finally {
        expectedMemoryReject = false
      }
      const v3 = exactSections('V3_' + width)
      const edited = await memoryApi({
        action: 'save',
        project: pid1.id,
        revision: revision2,
        sections: v3,
        confirm: true,
      })
      assert.equal(edited.status, 200)
      const revision3 = edited.data.memory.revision
      assert.notEqual(revision3, revision2)
      assert.deepEqual(
        (await memoryApi({ action: 'snapshot', project: pid1.id, job: job.id })).data.memory.sections,
        v2,
      )
      assert.equal(trace().length, initialTraceLength + 1)
      assert.ok(job.git?.taskBranch)
      assert.equal(job.git.baseBranch, baseBranch)
      assert.equal(job.git.baseCommit, baselineHead)
      assert.equal(git('branch', '--show-current'), job.git.taskBranch)
      const firstTaskBranch = job.git.taskBranch
      const firstAttempt = job.steps[0].economy
      console.log(
        'M59 attempt 1',
        JSON.stringify({
          tokens: job.steps[0].tokens,
          usage: firstAttempt?.usage,
          prior: job.priorSupervisionTokens,
          checks: firstAttempt?.staticChecks,
        }),
      )
      assert.equal(job.steps[0].tokens, 260)
      assert.equal(firstAttempt.sessionReuse, 'new')
      assert.equal(firstAttempt.usage.total, 260)
      assert.equal(firstAttempt.usage.input, 240)
      assert.equal(firstAttempt.usage.freshInput, 200)
      assert.equal(firstAttempt.usage.cached, 40)
      assert.equal(firstAttempt.usage.write, 0)
      assert.equal(firstAttempt.usage.reasoning, 6)
      assert.equal(firstAttempt.usage.output, 20)
      assert.equal(firstAttempt.staticChecks.misses, 1)
      assert.equal(firstAttempt.staticChecks.hits, 0)
      assert.equal(firstAttempt.usageEvents, 2)
      const econ = page.locator('.economyStage')
      const val = (label, area = econ) =>
        area.getByText(label, { exact: true }).locator('..').locator('strong')
      await econ.getByText('Токены · сообщено поставщиком', { exact: true }).waitFor()
      assert.equal(await val('Новый вход').textContent(), '200')
      assert.equal(await val('Запись кеша').textContent(), '0')
      assert.equal(await val('Ожидание локального слота').textContent(), '—')
      await log.getByText('Хронометраж', { exact: true }).first().waitFor()
      await check('M59 фактические данные попытки')
      await page
        .getByPlaceholder('Что доработать?')
        .fill('[oc-write] Повторить ту же проверенную запись app.js')
      await clickConfirm(button('На доработку'))
      snapshot = await untilState(
        (s) =>
          s.studio.jobs.some(
            (j) => j.id === job.id && j.status === 'На проверке' && j.steps[0].attempt === 2,
          ),
        'повторная попытка',
      )
      job = snapshot.studio.jobs.find((j) => j.id === job.id)
      console.log(
        'M59 attempt 2',
        JSON.stringify({
          tokens: job.steps[0].tokens,
          usage: job.steps[0].economy?.usage,
          prior: job.priorSupervisionTokens,
          checks: job.steps[0].economy?.staticChecks,
          usageEvents: snapshot.events
            .filter((e) => e.task === job.id && e.type === 'usage')
            .map((e) => ({ attempt: e.attempt, usage: e.usage || e.localUsage })),
        }),
      )
      assert.equal(job.projectMemory.revision, revision2)
      assert.equal(job.projectMemory.sections, undefined)
      assert.equal(trace().length, initialTraceLength + 2)
      assert.ok(
        trace()
          .at(-1)
          .prompt.includes('Данные JSON: ' + JSON.stringify(v2)),
      )
      assert.ok(!trace().at(-1).prompt.includes(v3.architecture))
      assert.deepEqual(
        (await memoryApi({ action: 'snapshot', project: pid1.id, job: job.id })).data.memory.sections,
        v2,
      )
      await check('M61 снимок памяти и реальный prompt не меняются при доработке')
      assert.equal(job.git.taskBranch, firstTaskBranch, 'Повтор использует ту же ветку')
      assert.equal(git('branch', '--show-current'), firstTaskBranch)
      assert.equal(job.steps[0].tokens, 520, 'Расход этапа суммирует обе попытки')
      assert.equal(job.steps[0].economy.usage.total, 260, 'Текущая попытка не дублирует старые токены')
      assert.equal(job.steps[0].economy.staticChecks.hits, 1)
      assert.equal(job.steps[0].economy.staticChecks.misses, 0)
      assert.equal(job.steps[0].economy.sessionReuse, 'new')
      assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), 'export const answer = 42;\n')
      await econ.getByText('Smart Economy · попытка 2', { exact: true }).waitFor()
      await econ
        .getByText('Попаданий', { exact: true })
        .locator('..')
        .getByText('1', { exact: true })
        .waitFor()
      assert.equal(await val('Попаданий').textContent(), '1')
      assert.equal(await val('Промахов').textContent(), '0')
      assert.ok(
        snapshot.events.some(
          (e) => e.task === job.id && e.timing?.phase === 'check' && e.timing.cache === 'miss',
        ),
      )
      assert.ok(
        snapshot.events.some(
          (e) => e.task === job.id && e.timing?.phase === 'check' && e.timing.cache === 'hit',
        ),
      )
      await check('M59 синтаксис: повтор из кеша, история обеих попыток')
      const taskGit = page
        .locator('.gitPanel')
        .filter({ has: page.getByRole('heading', { name: 'Ветка задачи' }) })
      const commitButton = button('Коммит', taskGit),
        mergeButton = button('Merge в базовую ветку', taskGit)
      await taskGit.getByText('app.js', { exact: true }).first().waitFor()
      assert.ok(await button('Удалить задачу').isDisabled(), 'Нельзя потерять связь с незавершённой веткой')
      await taskGit.getByLabel('Сообщение коммита').fill('M60 QA task ' + width)
      await waitEnabled(commitButton)
      const beforeCommit = git('rev-parse', 'HEAD'),
        beforeStatus = git('status', '--porcelain')
      await clickConfirm(commitButton, false)
      assert.equal(git('rev-parse', 'HEAD'), beforeCommit)
      assert.equal(git('status', '--porcelain'), beforeStatus)
      await clickConfirm(commitButton)
      snapshot = await untilState(
        (s) => s.studio.jobs.some((j) => j.id === job.id && j.git?.commits?.length === 1),
        'Git commit',
      )
      job = snapshot.studio.jobs.find((j) => j.id === job.id)
      const taskCommit = git('rev-parse', 'HEAD')
      assert.equal(job.git.taskHead, taskCommit)
      assert.equal(git('log', '-1', '--format=%s'), 'M60 QA task ' + width)
      assert.equal(git('status', '--porcelain'), '')
      assert.equal(git('show', '--format=', '--name-only', 'HEAD'), 'app.js')
      assert.equal(
        git('rev-parse', 'refs/heads/' + baseBranch),
        baselineHead,
        'Commit не сливает в основную ветку',
      )
      await check('M60 подтверждённый локальный коммит')
      writeFileSync(join(root, 'merge-dirty.txt'), 'unrelated fixture edit')
      await press(button('Обновить Git', taskGit))
      await taskGit.getByText('merge-dirty.txt', { exact: true }).first().waitFor()
      assert.ok(await mergeButton.isDisabled())
      rmSync(join(root, 'merge-dirty.txt'))
      await press(button('Обновить Git', taskGit))
      await waitEnabled(mergeButton)
      const tree = git('rev-parse', baselineHead + '^{tree}')
      const divergent = git('commit-tree', tree, '-p', baselineHead, '-m', 'Synthetic divergent base')
      git('update-ref', 'refs/heads/' + baseBranch, divergent, baselineHead)
      await press(button('Обновить Git', taskGit))
      await waitEnabled(mergeButton)
      expectedGitReject = true
      try {
        const conflict = page.waitForResponse(
          (r) =>
            r.url() === url + '/api/git' &&
            r.request().method() === 'POST' &&
            r.request().postDataJSON().action === 'merge',
        )
        await clickConfirm(mergeButton)
        const rejected = await conflict
        assert.ok(rejected.status() >= 400, 'Разошедшиеся ветки не сливаются автоматически')
        assert.equal(git('branch', '--show-current'), firstTaskBranch)
        assert.equal(git('rev-parse', 'HEAD'), taskCommit)
        assert.equal(git('rev-parse', 'refs/heads/' + baseBranch), divergent)
        assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), 'export const answer = 42;\n')
        await delay(150)
      } finally {
        expectedGitReject = false
      }
      git('update-ref', 'refs/heads/' + baseBranch, baselineHead, divergent)
      await press(button('Обновить Git', taskGit))
      await waitEnabled(mergeButton)
      await clickConfirm(mergeButton, false)
      assert.equal(git('branch', '--show-current'), firstTaskBranch)
      assert.equal(git('rev-parse', 'refs/heads/' + baseBranch), baselineHead)
      await clickConfirm(mergeButton)
      snapshot = await untilState(
        (s) => s.studio.jobs.some((j) => j.id === job.id && j.git?.merged),
        'Git merge',
      )
      job = snapshot.studio.jobs.find((j) => j.id === job.id)
      assert.equal(job.git.merged.hash, taskCommit)
      assert.equal(git('branch', '--show-current'), baseBranch)
      assert.equal(git('rev-parse', 'HEAD'), taskCommit)
      assert.equal(git('status', '--porcelain'), '')
      assert.equal(git('rev-parse', 'refs/heads/' + firstTaskBranch), taskCommit, 'Ветка задачи сохранена')
      await taskGit
        .getByText(/Слито в /)
        .first()
        .waitFor()
      await check('M60 dirty/diverged guard и ff-only merge')
      const settingsGit = await openGitSettings()
      await settingsGit.getByText('Удалённый репозиторий не привязан', { exact: true }).waitFor()
      assert.equal(await button('Push на удалённый репозиторий', settingsGit).count(), 0)
      const remoteRoot = join(base, 'M60-bare-' + width)
      mkdirSync(remoteRoot)
      fixtureGit(remoteRoot, 'init', '--bare', '--initial-branch=main', '--template=')
      git('remote', 'add', 'origin', remoteRoot)
      await press(button('Обновить Git', settingsGit))
      await settingsGit.getByText('Удалённый репозиторий привязан', { exact: true }).waitFor()
      const pushButton = button('Push на удалённый репозиторий', settingsGit)
      assert.ok(await pushButton.isDisabled(), 'Локальный remote отображается, внешняя отправка не разрешена')
      // Fake HTTPS target, then CANCEL: no request, no remote server involved.
      git('remote', 'set-url', 'origin', 'https://studio-fixture.invalid/repo.git')
      await press(button('Обновить Git', settingsGit))
      await waitEnabled(pushButton)
      let pushRequests = 0
      const observePush = (req) => {
        if (req.url() === url + '/api/git' && req.method() === 'POST' && req.postDataJSON().action === 'push')
          pushRequests++
      }
      page.on('request', observePush)
      await clickConfirm(pushButton, false)
      await delay(100)
      page.off('request', observePush)
      assert.equal(pushRequests, 0, 'Отмена push не отправляет запрос')
      assert.equal(maybeHead(remoteRoot), undefined)
      git('remote', 'set-url', 'origin', remoteRoot)
      await press(button('Обновить Git', settingsGit))
      await waitEnabled(pushButton, false)
      await check('M60 remote не привязан / привязан и отмена push')
      await button('Закрыть', page.getByRole('dialog')).click()
      // The other project is still isolated; deleting its Studio metadata removes its memory record only.
      await nav('Проекты')
      await press(existingCard.getByRole('button', { name: 'Удалить проект из Studio' }))
      await existingDialog.getByRole('checkbox', { name: /Подтверждаю удаление/ }).check()
      await press(button('Удалить проект из Studio', existingDialog))
      await existingDialog.waitFor({ state: 'hidden' })
      await existingCard.waitFor({ state: 'hidden' })
      assert.equal(readFileSync(join(existingRoot, 'kept.txt'), 'utf8'), 'Existing fixture, keep exact bytes')
      assert.ok(maybeHead(existingRoot))
      await goJob(job.id)
      await waitEnabled(button('Удалить задачу'))
      await clickConfirm(button('Удалить задачу'), false)
      assert.ok((await state()).studio.jobs.some((j) => j.id === job.id))
      await clickConfirm(button('Удалить задачу'))
      snapshot = await untilState((s) => !s.studio.jobs.some((j) => j.id === job.id), 'удаление карточки')
      assert.ok(snapshot.events.some((e) => e.task === job.id))
      assert.ok(existsSync(join(root, 'app.js')))
      await press(button('Экономия'))
      const smart = page.locator('.smartEconomy')
      await smart.getByRole('heading', { name: 'Smart Economy · измерения' }).waitFor()
      assert.equal(await val('Синтаксис · попадания', smart).textContent(), '1')
      assert.equal(await val('Синтаксис · промахи', smart).textContent(), '1')
      const gpt = page
        .locator('section.panel')
        .filter({ has: page.getByRole('heading', { name: 'GPT · Codex и OpenCode' }) })
      assert.equal(
        await val('Всего', gpt).textContent(),
        '520',
        'Удаление карточки не стирает сообщённый расход',
      )
      await check('M59 агрегаты после удаления карточки')
      await press(button('Новая задача'))
      // Navigation through Projects recreated the draft; in the full legacy smoke
      // Alpha may be selected by default. Explicitly select this isolated Git project.
      await page.locator('.composer select').first().selectOption({ label: projectName })
      await chooseLead.uncheck()
      await chooseWorker.check()
      await title.fill('Неизвестный расход ' + width)
      await desc.fill('[oc-unknown-usage] Только проверка без изменений')
      await waitEnabled(button('Создать задачу'))
      await press(button('Создать задачу'))
      await button('Запустить').waitFor()
      await clickConfirm(button('Запустить'))
      const unknownState = await untilState(
        (s) =>
          s.studio.jobs.some(
            (j) =>
              j.title === 'Неизвестный расход ' + width &&
              ['На проверке', 'Заблокировано', 'Ошибка'].includes(j.status),
          ),
        'неизвестный расход',
      )
      const unknown = unknownState.studio.jobs.find((j) => j.title === 'Неизвестный расход ' + width)
      assert.equal(unknown.projectMemory.revision, revision3)
      assert.equal(unknown.projectMemory.sections, undefined)
      assert.ok(
        trace()
          .at(-1)
          .prompt.includes('Данные JSON: ' + JSON.stringify(v3)),
      )
      assert.ok(!trace().at(-1).prompt.includes(v2.architecture))
      await check('M61 новая карточка использует новую версию памяти')
      assert.equal(unknown.steps[0].economy.usage, undefined)
      assert.equal(unknown.steps[0].economy.missingUsageEvents, 1)
      await econ.getByText('Токены · сообщено поставщиком', { exact: true }).waitFor()
      assert.equal(await val('Всего').textContent(), '—')
      assert.equal(await val('Запись кеша').textContent(), '—')
      await check('M59 неизвестное не подменено нулём')
      assert.ok(unknown.git?.taskBranch)
      assert.equal(git('status', '--porcelain'), '', 'Неизвестный ответ не изменил рабочие файлы')
      await waitEnabled(mergeButton)
      await clickConfirm(mergeButton)
      await untilState(
        (s) => s.studio.jobs.some((j) => j.id === unknown.id && j.git?.merged),
        'Слияние ветки без изменений',
      )
      await waitEnabled(button('Удалить задачу'))
      await clickConfirm(button('Удалить задачу'))
      await untilState(
        (s) => !s.studio.jobs.some((j) => j.id === unknown.id),
        'Удаление карточки без изменений',
      )
      // M62: actual native mock CLI question -> released execution -> explicit answer only.
      const questionPanel = page.locator('.questionPanel')
      const questionState = (id) =>
        untilState(
          (s) =>
            s.studio.jobs.some(
              (j) =>
                j.id === id &&
                j.status === 'Ожидает ответа' &&
                j.question &&
                j.steps[j.question.stepIndex].status === 'Ожидает ответа',
            ),
          'M62 waiting question',
        )
      const questionJob = (s, id) => s.studio.jobs.find((j) => j.id === id)
      const answerButton = button('Продолжить задачу', questionPanel)
      const stopQuestion = button('Остановить ожидание', questionPanel)
      const answerApi = (body, auth = true) => localApi('/api/studio', body, auth)
      const openQuestion = async (id) => {
        await goJob(id)
        await questionPanel.getByText('Какой режим выбрать?', { exact: true }).waitFor()
      }
      const newQuestion = async (label, marker, planner = false) => {
        await press(button('Новая задача'))
        await page.locator('.composer select').first().selectOption({ label: projectName })
        await chooseLead.uncheck()
        await chooseWorker.check()
        await title.fill(label + ' ' + width)
        await desc.fill(marker)
        if (planner) {
          await waitEnabled(button('Поручить план руководителю'))
          await clickConfirm(button('Поручить план руководителю'))
        } else {
          await waitEnabled(button('Создать задачу'))
          await press(button('Создать задачу'))
          await button('Запустить').waitFor()
          await clickConfirm(button('Запустить'))
        }
        const waiting = await untilState(
          (s) =>
            s.studio.jobs.some(
              (j) => j.title === label + ' ' + width && j.status === 'Ожидает ответа' && j.question,
            ),
          'M62 ' + label,
        )
        const j = waiting.studio.jobs.find((x) => x.title === label + ' ' + width)
        await questionPanel.getByText(j.question.text, { exact: true }).waitFor()
        assert.equal(j.slots, undefined)
        assert.equal(
          waiting.studio.jobs.filter((x) => ['В работе', 'Остановка'].includes(x.status)).length,
          0,
        )
        assert.ok(await answerButton.isDisabled())
        assert.equal(await questionPanel.locator('input[type=radio]:checked').count(), 0)
        assert.ok(await button('Удалить задачу').isDisabled())
        return j
      }
      const finishQuestion = async (j) => {
        await goJob(j.id)
        await taskGit
          .getByText(/Ветка задачи/)
          .first()
          .waitFor()
        if (git('status', '--porcelain')) {
          await taskGit.getByLabel('Сообщение коммита').fill('M62 QA resolution ' + width)
          await waitEnabled(commitButton)
          await clickConfirm(commitButton)
          await untilState(
            (s) => s.studio.jobs.some((x) => x.id === j.id && x.git?.commits?.length),
            'M62 commit',
          )
        }
        await waitEnabled(mergeButton)
        await clickConfirm(mergeButton)
        await untilState((s) => s.studio.jobs.some((x) => x.id === j.id && x.git?.merged), 'M62 merge')
        await waitEnabled(button('Удалить задачу'))
        await clickConfirm(button('Удалить задачу'))
        await untilState((s) => !s.studio.jobs.some((x) => x.id === j.id), 'M62 delete historical card')
      }
      const beforeQuestion = trace().length
      const pending = await newQuestion('M62 частичная запись', '[oc-question-partial] Уточнить режим')
      const q = pending.question
      assert.equal(pending.steps[0].tokens, 260)
      assert.equal(pending.steps[0].status, 'Ожидает ответа')
      assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), 'export const answer = 1;\n')
      assert.equal(git('branch', '--show-current'), pending.git.taskBranch)
      assert.equal(trace().length, beforeQuestion + 1)
      await questionPanel.getByText(/Уже записаны файлы: app.js/).waitFor()
      await questionPanel.getByText(/openai\/alternate/).waitFor()
      await questionPanel.getByText(new RegExp(worker)).waitFor()
      await waitEnabled(commitButton, false)
      await waitEnabled(mergeButton, false)
      await check('M62 partial file / Git locked / no generation')
      await press(button('Обзор', page.locator('.studio .tabs')))
      await page
        .locator('.workNow')
        .getByText(/Сейчас нет активных задач студии · Ожидают ответа: 1/)
        .waitFor()
      await press(button('Открыть вопрос', page.locator('.workNow')))
      await questionPanel.getByText(q.text, { exact: true }).waitFor()
      await press(button('Новая задача'))
      await page.locator('.composer select').first().selectOption({ label: projectName })
      await title.fill('M62 competing ' + width)
      await desc.fill('Never execute')
      await page
        .getByText(/ожидает вашего ответа. Проект зарезервирован/)
        .first()
        .waitFor()
      assert.ok(await button('Создать задачу').isDisabled())
      await nav('Проекты')
      const waitingCard = projectCard()
      assert.ok(await waitingCard.getByRole('button', { name: 'Удалить проект из Studio' }).isDisabled())
      await press(waitingCard.locator('.projectName'))
      await page.getByRole('heading', { name: 'Ожидают вашего ответа · 1', exact: true }).waitFor()
      await page.locator('.questionPreview').getByText(q.text, { exact: true }).first().waitFor()
      // Independent, unauthorised observer can see the same question but cannot submit or stop.
      const observerContext = await browser.newContext({
        viewport: { width, height: mobile ? 800 : 900 },
        hasTouch: mobile,
        locale: 'ru-RU',
      })
      try {
        const observer = await observerContext.newPage()
        observer.setDefaultTimeout(9500)
        await observer.goto(url)
        if (mobile) await observer.getByRole('button', { name: 'Меню', exact: true }).tap()
        await observer
          .locator(mobile ? '[role="dialog"] nav' : 'aside nav')
          .locator('button[title="Студия"]')
          .click()
        await observer.getByRole('heading', { name: 'Студия', level: 1, exact: true }).waitFor()
        await observer.locator('.studio .tabs').getByRole('button', { name: 'Задачи', exact: true }).click()
        await observer.locator('.jobList button').filter({ hasText: pending.id }).click()
        const readOnlyQuestion = observer.locator('.questionPanel')
        await readOnlyQuestion.getByText(q.text, { exact: true }).waitFor()
        assert.equal(await readOnlyQuestion.getByRole('radio').count(), 0)
        assert.equal(
          await readOnlyQuestion.getByRole('button', { name: 'Продолжить задачу', exact: true }).count(),
          0,
        )
        assert.equal(
          await readOnlyQuestion.getByRole('button', { name: 'Остановить ожидание', exact: true }).count(),
          0,
        )
        await readOnlyQuestion.getByText(/авторизованной вкладке/).waitFor()
        if (!catalogOnly) {
          const picker = observer.getByRole('combobox', { name: 'Выбор проекта' })
          await picker.selectOption({ label: 'Alpha' })
          await observer.getByRole('heading', { name: 'Студия', level: 1, exact: true }).waitFor()
          assert.equal(await observer.locator('.questionPanel').count(), 0)
          assert.equal(await observer.getByText(q.text, { exact: true }).count(), 0)
        }
      } finally {
        await observerContext.close()
      }
      assert.equal(trace().length, beforeQuestion + 1)
      await page.reload()
      // A reload must preserve the server question, not spawn another process.
      await page.getByRole('heading', { level: 1 }).first().waitFor()
      await openQuestion(pending.id)
      const reloaded = questionJob(await questionState(pending.id), pending.id)
      assert.deepEqual(reloaded.question, q)
      assert.equal(reloaded.steps[0].tokens, 260)
      assert.equal(trace().length, beforeQuestion + 1)
      const answerPayload = {
        action: 'answerQuestion',
        id: pending.id,
        project: pending.project,
        questionId: q.id,
        attempt: q.attempt,
        optionId: '2',
        confirm: true,
      }
      expectedQuestionReject = true
      try {
        assert.equal((await answerApi(answerPayload, false)).status, 403)
        assert.equal((await answerApi({ ...answerPayload, project: otherProject.id })).status, 404)
        assert.equal((await answerApi({ ...answerPayload, questionId: 'stale-question' })).status, 409)
        assert.equal((await answerApi({ ...answerPayload, attempt: q.attempt + 1 })).status, 409)
        assert.equal((await answerApi({ ...answerPayload, text: 'Both' })).status, 400)
        assert.equal((await answerApi({ ...answerPayload, optionId: 'invalid' })).status, 400)
        assert.equal(trace().length, beforeQuestion + 1)
        const dark = questionPanel.getByRole('radio', { name: 'Тёмный', exact: true })
        await dark.check()
        await waitEnabled(answerButton)
        await clickConfirm(answerButton, false)
        assert.equal(trace().length, beforeQuestion + 1)
        const staleRoute = async (route) => {
          if (route.request().postDataJSON()?.action === 'answerQuestion')
            return route.fulfill({
              status: 409,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'Вопрос уже изменился (fixture 409)' }),
            })
          return route.continue()
        }
        await page.route(url + '/api/studio', staleRoute)
        try {
          await clickConfirm(answerButton)
          await questionPanel
            .getByRole('alert')
            .getByText(/Вопрос уже изменился/)
            .waitFor()
          assert.ok(await dark.isChecked(), '409 preserves the unsent decision')
          assert.equal(trace().length, beforeQuestion + 1)
        } finally {
          await page.unroute(url + '/api/studio', staleRoute)
        }
      } finally {
        expectedQuestionReject = false
      }
      await waitEnabled(answerButton)
      const [answeredRequest] = await Promise.all([request('answerQuestion'), clickConfirm(answerButton)])
      assert.deepEqual(answeredRequest.postDataJSON(), answerPayload)
      const answeredState = await untilState(
        (s) => s.studio.jobs.some((j) => j.id === pending.id && j.status === 'На проверке'),
        'M62 answered writer',
      )
      const answered = questionJob(answeredState, pending.id)
      assert.equal(answered.question, undefined)
      assert.equal(answered.git.taskBranch, pending.git.taskBranch)
      assert.equal(answered.steps[0].attempt, 2)
      assert.equal(answered.steps[0].tokens, 520)
      assert.equal(answered.steps[0].questions[0].answer.optionId, '2')
      assert.equal(answered.steps[0].questions[0].answer.text, 'Тёмный')
      assert.equal(trace().length, beforeQuestion + 2)
      assert.equal(trace().at(-1).model, trace().at(-2).model)
      assert.equal(trace().at(-1).agent, trace().at(-2).agent)
      assert.notEqual(trace().at(-1).pid, trace().at(-2).pid)
      assert.ok(trace().at(-1).prompt.includes('Тёмный') && trace().at(-1).prompt.includes(q.text))
      assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), 'export const answer = 42;\n')
      await page.locator('.questionHistory summary').first().click()
      await page
        .locator('.questionHistory')
        .getByText(/Ответ пользователя: Тёмный/)
        .waitFor()
      await log.getByText('Вопрос исполнителя', { exact: true }).first().waitFor()
      await log.getByText('Ответ пользователя', { exact: true }).first().waitFor()
      expectedQuestionReject = true
      try {
        assert.equal((await answerApi(answerPayload)).status, 409)
      } finally {
        expectedQuestionReject = false
      }
      assert.equal(trace().length, beforeQuestion + 2, 'Duplicate answer cannot launch a third call')
      await check('M62 reload / stale 409 / explicit option / exact cumulative tokens')
      await finishQuestion(answered)
      // Planner asks; a custom answer goes only to the same planner, never approves the plan.
      const plannerStart = trace().length
      const workerId = (await state()).studio.agents.find((a) => a.person === worker).id
      const planning = await newQuestion('M62 планировщик', '[oc-question-plan] worker-id: ' + workerId, true)
      assert.equal(planning.steps[0].tokens, 130)
      assert.ok(!planning.plan.approved)
      assert.equal(await button('Утвердить и запустить').count(), 0)
      await questionPanel.getByText(/Утверждение плана остаётся отдельным действием/).waitFor()
      await questionPanel.getByRole('radio', { name: 'Свой ответ', exact: true }).check()
      assert.ok(await answerButton.isDisabled())
      const own = 'M62 собственное решение ' + width
      const input = questionPanel.locator('textarea')
      assert.equal(await input.getAttribute('maxLength'), '500')
      await input.fill(own)
      await waitEnabled(answerButton)
      const [customReq] = await Promise.all([request('answerQuestion'), clickConfirm(answerButton)])
      assert.equal(customReq.postDataJSON().text, own)
      assert.equal(customReq.postDataJSON().optionId, undefined)
      const planState = await untilState(
        (s) => s.studio.jobs.some((j) => j.id === planning.id && j.status === 'На утверждении'),
        'M62 planner awaits separate approval',
      )
      const planned = questionJob(planState, planning.id)
      assert.equal(planned.steps[0].tokens, 260)
      assert.equal(planned.steps[0].questions[0].answer.text, own)
      assert.ok(!planned.plan.approved)
      assert.equal(trace().length, plannerStart + 2)
      assert.equal(trace().at(-1).agent, trace().at(-2).agent)
      await button('Утвердить и запустить').waitFor()
      await delay(350)
      assert.equal(trace().length, plannerStart + 2, 'No automatic worker call or plan approval')
      await clickConfirm(button('Утвердить и запустить'))
      const approvedState = await untilState(
        (s) => s.studio.jobs.some((j) => j.id === planning.id && j.status === 'На проверке'),
        'M62 explicit approval',
      )
      assert.ok(questionJob(approvedState, planning.id).plan.approved)
      assert.equal(trace().length, plannerStart + 3)
      assert.ok(trace().at(-1).prompt.includes(own))
      await check('M62 custom planner answer / separate approval')
      await finishQuestion(questionJob(approvedState, planning.id))
      // Stop after a question: no re-run, no forgotten decision and no active generation.
      const cancelStart = trace().length
      const cancel = await newQuestion('M62 отмена ожидания', '[oc-question] Уточнить режим')
      await clickConfirm(stopQuestion, false)
      assert.equal(trace().length, cancelStart + 1)
      assert.equal(questionJob(await state(), cancel.id).status, 'Ожидает ответа')
      const [stopReq] = await Promise.all([request('stop'), clickConfirm(stopQuestion)])
      assert.deepEqual(stopReq.postDataJSON(), { action: 'stop', id: cancel.id, confirm: true })
      const canceled = questionJob(
        await untilState(
          (s) => s.studio.jobs.some((j) => j.id === cancel.id && j.status === 'Прервано'),
          'M62 cancel waiting',
        ),
        cancel.id,
      )
      assert.equal(canceled.question, undefined)
      assert.equal(canceled.steps[0].status, 'Прервано')
      assert.ok(canceled.steps[0].questions[0].cancelledAt)
      assert.equal(canceled.steps[0].tokens, 130)
      assert.equal(trace().length, cancelStart + 1)
      await page.locator('.questionHistory summary').first().click()
      await page
        .locator('.questionHistory')
        .getByText(/Ожидание отменено/)
        .waitFor()
      await check('M62 stop waiting without model call')
      await finishQuestion(canceled)
      // M63: real local text skills + actual code-only Graphify on isolated Git fixture.
      const skillApi = (body, auth = true) => localApi('/api/skills', body, auth)
      const graphApi = (body, auth = true) => localApi('/api/graphify', body, auth)
      const skillLibrary = page.locator('.skillsLibrary')
      const skillPicker = page.locator('.agentBuilder form .skillsPanel')
      const skillName = 'm63-workflow-' + width
      const skillV1Marker = 'M63_WORKFLOW_V1_' + width,
        skillV2Marker = 'M63_WORKFLOW_V2_' + width
      const markdownSkill = (v, marker) =>
        [
          '---',
          'name: ' + skillName,
          'description: Synthetic browser workflow.',
          'metadata:',
          '  version: "' + v + '"',
          '---',
          'Use the requested checks. ' + marker,
        ].join('\n')
      const importSkill = async (v, marker) => {
        await press(button('Добавить локальный SKILL.md', skillLibrary))
        await skillLibrary.getByLabel('Текст SKILL.md').fill(markdownSkill(v, marker))
        await clickConfirm(button('Импортировать навык', skillLibrary))
        const result = await untilState(
          (x) => x.studio.skills.some((y) => y.id === skillName && y.version === v),
          'M63 import ' + v,
        )
        const found = result.studio.skills.find((y) => y.id === skillName && y.version === v)
        await skillLibrary
          .getByText('Навык сохранён; его ещё нужно назначить сотруднику.', { exact: true })
          .waitFor()
        assert.equal(found.instructions, undefined)
        assert.equal(found.markdown, undefined)
        return found
      }
      const cardWorker = () =>
        page
          .locator('.agentCards article')
          .filter({ has: page.getByRole('heading', { name: worker, exact: true }) })
      const assigned = async (refs) => {
        await press(button('Изменить', cardWorker()))
        const form = page.locator('.agentBuilder form')
        await form.getByLabel('Имя агента').waitFor()
        await waitEnabled(button('Сохранить агента', form))
        for (const opt of await skillPicker.getByRole('checkbox').all()) {
          const name = await opt.getAttribute('aria-label')
          const check = refs.some(
            (s) => name === (s.id === 'ponytail' ? 'Ponytail' : s.name) + ' · ' + s.version,
          )
          if (check) await opt.check()
          else if (await opt.isChecked()) await opt.uncheck()
        }
        await waitEnabled(button('Сохранить агента', form))
        const [req] = await Promise.all([request('agent'), press(button('Сохранить агента', form))])
        const sent = req.postDataJSON()
        assert.equal(sent.model, 'openai/alternate')
        assert.equal(sent.roleId, initialWorker.roleId)
        assert.deepEqual(
          sent.skillRefs.map((x) => [x.id, x.version, x.hash]).sort(),
          refs.map((x) => [x.id, x.version, x.hash]).sort(),
        )
        await untilState((s) => {
          const a = s.studio.agents.find((x) => x.id === initialWorker.id)
          return (
            a &&
            JSON.stringify((a.skillRefs || []).map((x) => [x.id, x.version, x.hash]).sort()) ===
              JSON.stringify(refs.map((x) => [x.id, x.version, x.hash]).sort())
          )
        }, 'M63 assigned exact versions')
      }
      await nav('Конструктор')
      await skillLibrary.getByRole('heading', { name: 'Библиотека Agent Skills' }).waitFor()
      const skillsBefore = (await state()).studio.skills
      const pony = skillsBefore.find((x) => x.id === 'ponytail')
      assert.ok(pony?.builtin, 'Ponytail reviewed built-in exists')
      const initialWorker = (await state()).studio.agents.find((x) => x.person === worker)
      assert.equal((initialWorker.skillRefs || []).length, 0, 'No automatic skill assignment')
      const beforeM63 = trace().length
      expectedM63Reject = true
      try {
        assert.equal(
          (await skillApi({ action: 'get', id: pony.id, version: pony.version, hash: pony.hash }, false))
            .status,
          403,
        )
        assert.equal(
          (
            await skillApi({
              action: 'import',
              markdown: '---\nname: unsafe-fixture\ndescription: unsafe\nallowed-tools: Bash\n---\nfixture',
              confirm: true,
            })
          ).status,
          400,
        )
      } finally {
        expectedM63Reject = false
      }
      const v1skill = await importSkill('1', skillV1Marker)
      await assigned([pony, v1skill])
      assert.equal(trace().length, beforeM63)
      await check('M63 local skill library / opt-in Ponytail independent of role and model')
      // Real code-only graph input. This is a throwaway test repo, never a user project.
      const graphBytes =
        'export function studioGraphFixture(n) { return n*2 }\nexport function studioGraphConsumer(n) { return studioGraphFixture(n)+1 }\n'
      writeFileSync(join(root, 'graph-probe.js'), graphBytes)
      const ignoreFile = join(root, '.gitignore')
      const priorIgnore = existsSync(ignoreFile) ? readFileSync(ignoreFile, 'utf8') : ''
      writeFileSync(ignoreFile, priorIgnore + '\n.env\nprivateKey.js\n')
      git('add', '--', 'graph-probe.js', '.gitignore')
      git('commit', '-m', 'Synthetic Graphify fixture')
      writeFileSync(join(root, '.env'), 'API_KEY=FAKE_NEVER_EXPOSE_M63_' + width)
      writeFileSync(join(root, 'privateKey.js'), 'function GraphPrivateMarkerM63() {}')
      assert.equal(git('status', '--porcelain'), '')
      const graphHead = git('rev-parse', 'HEAD')
      let graphRequests = 0
      const observeGraph = (req) => {
        if (req.url() === url + '/api/graphify') graphRequests++
      }
      page.on('request', observeGraph)
      await nav('Проекты')
      await press(projectCard().locator('.projectName'))
      const graphPanel = page.locator('.graphifyPanel')
      await graphPanel.getByText('Graphify · карта кода', { exact: true }).waitFor()
      await delay(120)
      assert.equal(graphRequests, 0, 'Opening project must not scan/build/query graph')
      page.off('request', observeGraph)
      assert.equal(await button('Запросить Graphify', graphPanel).count(), 0)
      await clickConfirm(button('Включить Graphify', graphPanel))
      await graphPanel.getByText('Включён', { exact: true }).waitFor()
      await graphPanel.getByText('Автообновление включено', { exact: true }).waitFor()
      assert.equal(
        (await state()).projects.find((x) => x.id === pid1.id).graphify.autoRefresh,
        true,
        'First explicit enable opts into post-task updates',
      )
      // Preserve the M63 manually refreshed snapshot regression; M64 auto behavior is tested below.
      await clickConfirm(button('Выключить автообновление Graphify', graphPanel))
      await graphPanel.getByText('Автообновление выключено', { exact: true }).waitFor()
      assert.equal((await state()).projects.find((x) => x.id === pid1.id).graphify.autoRefresh, false)
      await graphPanel.getByText('Индекс ещё не построен', { exact: true }).waitFor()
      await waitEnabled(button('Построить индекс Graphify', graphPanel))
      await clickConfirm(button('Построить индекс Graphify', graphPanel), false)
      assert.equal(git('rev-parse', 'HEAD'), graphHead)
      await clickConfirm(button('Построить индекс Graphify', graphPanel))
      await graphPanel
        .getByText('Индекс актуален на момент проверки', { exact: true })
        .waitFor({ timeout: 30000 })
      assert.equal(git('rev-parse', 'HEAD'), graphHead)
      assert.equal(git('status', '--porcelain'), '')
      assert.equal(readFileSync(join(root, 'graph-probe.js'), 'utf8'), graphBytes)
      assert.equal(existsSync(join(root, 'graphify-out')), false)
      writeFileSync(join(root, 'graph-probe.js'), graphBytes + '// Synthetic change\n')
      await press(button('Проверить индекс Graphify', graphPanel))
      await graphPanel.getByText('Индекс устарел — перестройте его', { exact: true }).waitFor()
      assert.ok(await button('Запросить Graphify', graphPanel).isDisabled())
      writeFileSync(join(root, 'graph-probe.js'), graphBytes)
      await press(button('Проверить индекс Graphify', graphPanel))
      await graphPanel.getByText('Индекс актуален на момент проверки', { exact: true }).waitFor()
      assert.equal(git('status', '--porcelain'), '')
      expectedM63Reject = true
      try {
        assert.equal((await graphApi({ action: 'status', project: pid1.id }, false)).status, 403)
        assert.equal(
          (
            await graphApi({
              action: 'query',
              project: pid1.id,
              query: 'outside\\secret',
              budget: 1000,
              confirm: true,
            })
          ).status,
          400,
        )
      } finally {
        expectedM63Reject = false
      }
      expectedM63Reject = true
      try {
        const protectedQuery = await graphApi({
          action: 'query',
          project: pid1.id,
          query: 'GraphPrivateMarkerM63',
          budget: 500,
          confirm: true,
        })
        assert.equal(protectedQuery.status, 400)
        assert.match(protectedQuery.data.error, /совпадений нет/)
        assert.doesNotMatch(protectedQuery.data.error, /privateKey\.js:|FAKE_NEVER_EXPOSE_M63/)
      } finally {
        expectedM63Reject = false
      }
      const queryResponse = page.waitForResponse(
        (r) => r.url() === url + '/api/graphify' && r.request().postDataJSON().action === 'query',
      )
      await graphPanel.getByLabel('Запрос по символам кода').fill('studioGraphFixture')
      await press(button('Запросить Graphify', graphPanel))
      const graphResult = (await (await queryResponse).json()).context
      assert.ok(graphResult.id && graphResult.indexDigest && graphResult.chars <= 1000)
      assert.match(graphResult.text, /graph-probe\.js:1 studioGraphFixture/)
      assert.doesNotMatch(graphResult.text, /FAKE_NEVER_EXPOSE_M63|privateKey\.js|return n/)
      await graphPanel.locator('.graphContext pre').waitFor()
      assert.equal(await graphPanel.locator('.graphContext pre').textContent(), graphResult.text)
      await check('M63 actual local Graphify code-only build and cited query')
      // OpenCode's existing preflight intentionally rejects even ignored protected files.
      // Graphify has independently proved exclusion. Remove only our two synthetic probes
      // before running the native mock CLI; do not weaken that protection or change real files.
      assert.equal(readFileSync(join(root, '.env'), 'utf8'), 'API_KEY=FAKE_NEVER_EXPOSE_M63_' + width)
      assert.equal(readFileSync(join(root, 'privateKey.js'), 'utf8'), 'function GraphPrivateMarkerM63() {}')
      rmSync(join(root, '.env'))
      rmSync(join(root, 'privateKey.js'))
      assert.equal(git('status', '--porcelain'), '')
      await press(button('Проверить индекс Graphify', graphPanel))
      await graphPanel.getByText('Индекс актуален на момент проверки', { exact: true }).waitFor()
      assert.equal(await graphPanel.locator('.graphContext pre').textContent(), graphResult.text)
      await nav('Студия')
      await press(button('Новая задача'))
      await page.locator('.composer select').first().selectOption({ label: projectName })
      await chooseLead.uncheck()
      await chooseWorker.check()
      await title.fill('M63 graph skills ' + width)
      await desc.fill('[oc-question-partial] Уточнить режим')
      await graphPanel.getByText('Индекс не проверялся в этой форме.', { exact: false }).waitFor()
      assert.equal(await graphPanel.locator('.graphAttached').count(), 0)
      await press(button('Проверить индекс Graphify', graphPanel))
      await graphPanel.locator('.graphContext pre').waitFor()
      assert.equal(await graphPanel.locator('.graphContext pre').textContent(), graphResult.text)
      await clickConfirm(button('Приложить к задаче', graphPanel), false)
      assert.equal(await graphPanel.locator('.graphAttached').count(), 0)
      await clickConfirm(button('Приложить к задаче', graphPanel))
      await graphPanel.getByText('Контекст выбран для новой задачи', { exact: true }).waitFor()
      await waitEnabled(button('Создать задачу'))
      const [m63Create] = await Promise.all([request('create'), press(button('Создать задачу'))])
      assert.equal(m63Create.postDataJSON().graphContextId, graphResult.id)
      assert.equal(m63Create.postDataJSON().graphPolicy, 'initial-orientation')
      const draftState = await untilState(
        (s) => s.studio.jobs.some((j) => j.title === 'M63 graph skills ' + width),
        'M63 draft',
      )
      const frozen = draftState.studio.jobs.find((j) => j.title === 'M63 graph skills ' + width)
      assert.equal(frozen.graphContext.id, graphResult.id)
      assert.equal(frozen.graphContext.text, undefined)
      assert.deepEqual(
        frozen.skillSnapshots[initialWorker.id].map((x) => [x.id, x.version, x.hash]).sort(),
        [pony, v1skill].map((x) => [x.id, x.version, x.hash]).sort(),
      )
      assert.ok(
        frozen.skillSnapshots[initialWorker.id].every(
          (x) => !Object.hasOwn(x, 'instructions') && !Object.hasOwn(x, 'markdown'),
        ),
      )
      await button('Запустить').waitFor()
      await clickConfirm(button('Запустить'))
      const m63FirstState = await untilState(
        (s) =>
          s.studio.jobs.some(
            (j) =>
              j.id === frozen.id &&
              [
                'Ожидает ответа',
                'Заблокировано',
                'Ошибка',
                'Лимит токенов',
                'На проверке',
                'Прервано',
              ].includes(j.status),
          ),
        'M63 initial stage',
      )
      const pausedM63 = questionJob(m63FirstState, frozen.id)
      assert.equal(
        pausedM63.status,
        'Ожидает ответа',
        JSON.stringify({
          error: pausedM63.error,
          stage: pausedM63.steps[0].result,
          tokens: pausedM63.steps[0].tokens,
          graph: pausedM63.graphContext?.lastState,
        }),
      )
      assert.equal(pausedM63.steps[0].tokens, 260)
      assert.ok(pausedM63.graphContext.usedAt)
      assert.equal(trace().length, beforeM63 + 1)
      assert.ok(trace().at(-1).prompt.includes(skillV1Marker) && trace().at(-1).prompt.includes('ponytail'))
      assert.ok(trace().at(-1).prompt.includes('graph-probe.js:1 studioGraphFixture'))
      assert.ok(!trace().at(-1).prompt.includes('FAKE_NEVER_EXPOSE_M63'))
      await page.locator('.jobTimeline').getByText('Навыки Studio', { exact: true }).first().waitFor()
      await page.locator('.jobTimeline').getByText('Graphify', { exact: true }).first().waitFor()
      await nav('Проекты')
      await press(projectCard().locator('.projectName'))
      await press(button('Проверить индекс Graphify', graphPanel))
      await graphPanel.getByText('Выполняется локальная операция', { exact: true }).waitFor()
      assert.ok(
        await graphPanel
          .getByRole('button', { name: /(Построить|Перестроить) индекс Graphify/ })
          .isDisabled(),
        'Waiting task cannot rebuild graph',
      )
      // Edit and unassign Ponytail while paused. Existing job must retain the exact v1 + Ponytail snapshot.
      await nav('Конструктор')
      const v2skill = await importSkill('2', skillV2Marker)
      await assigned([v2skill])
      const oldSkillCard = skillLibrary
        .locator('article')
        .filter({ has: page.getByText(skillName + ' · 1', { exact: true }) })
      await waitEnabled(button('Удалить версию', oldSkillCard))
      await clickConfirm(button('Удалить версию', oldSkillCard))
      await untilState(
        (s) => !s.studio.skills.some((x) => x.id === skillName && x.version === '1'),
        'M63 old catalog version deleted',
      )
      await openQuestion(frozen.id)
      const frozenSkillBlock = page
        .locator('.taskSkills .skillInfo')
        .filter({ hasText: skillName + ' · 1' })
        .locator('..')
      await press(button('Показать снимок SKILL.md', frozenSkillBlock))
      await frozenSkillBlock.locator('pre').waitFor()
      assert.ok((await frozenSkillBlock.locator('pre').textContent()).includes(skillV1Marker))
      await press(button('Показать снимок Graphify', page.locator('.taskGraphify')))
      assert.equal(await page.locator('.taskGraphify .graphContext pre').textContent(), graphResult.text)
      await questionPanel.getByRole('radio', { name: 'Тёмный', exact: true }).check()
      await waitEnabled(answerButton)
      await clickConfirm(answerButton)
      const endedM63 = questionJob(
        await untilState(
          (s) => s.studio.jobs.some((j) => j.id === frozen.id && j.status === 'На проверке'),
          'M63 answered with frozen skills',
        ),
        frozen.id,
      )
      assert.equal(endedM63.steps[0].tokens, 520)
      assert.equal(trace().length, beforeM63 + 2)
      assert.ok(trace().at(-1).prompt.includes(skillV1Marker) && trace().at(-1).prompt.includes('ponytail'))
      assert.ok(
        !trace().at(-1).prompt.includes(skillV2Marker),
        'Changed profile must not rewrite frozen task',
      )
      assert.ok(
        !trace().at(-1).prompt.includes('Graphify · проверенная локальная карта'),
        'Stale graph cannot be silently reattached',
      )
      assert.equal(endedM63.graphContext.lastState, 'stale')
      await page
        .locator('.taskGraphify')
        .getByText(/Индекс устарел; контекст не используется/)
        .waitFor()
      assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), 'export const answer = 42;\n')
      await clickConfirm(button('Исключить граф из выполнения', page.locator('.taskGraphify')))
      const dropped = questionJob(
        await untilState(
          (s) => s.studio.jobs.some((j) => j.id === frozen.id && j.graphContext.disabledAt),
          'M63 explicit drop graph',
        ),
        frozen.id,
      )
      assert.equal(dropped.graphContext.id, graphResult.id)
      assert.equal(trace().length, beforeM63 + 2)
      await check(
        'M63 frozen skill revision and old snapshot after edit/delete, stale Graphify skip and explicit opt-out',
      )
      await finishQuestion(dropped)
      // New task after edit: v2 only; enabled Graphify has no implicit attachment.
      await press(button('Новая задача'))
      await page.locator('.composer select').first().selectOption({ label: projectName })
      await chooseLead.uncheck()
      await chooseWorker.check()
      await title.fill('M63 opt-out ' + width)
      await desc.fill('[oc-write] Синтетическая проверка навыка')
      await waitEnabled(button('Создать задачу'))
      const [optoutReq] = await Promise.all([request('create'), press(button('Создать задачу'))])
      assert.equal(optoutReq.postDataJSON().graphContextId, undefined)
      assert.equal(optoutReq.postDataJSON().graphPolicy, undefined)
      await button('Запустить').waitFor()
      await clickConfirm(button('Запустить'))
      const optoutState = await untilState(
        (s) => s.studio.jobs.some((j) => j.title === 'M63 opt-out ' + width && j.status === 'На проверке'),
        'M63 new version no graph',
      )
      const optout = optoutState.studio.jobs.find((j) => j.title === 'M63 opt-out ' + width)
      assert.equal(optout.graphContext, undefined)
      assert.deepEqual(
        optout.skillSnapshots[initialWorker.id].map((x) => x.version),
        ['2'],
      )
      assert.ok(trace().at(-1).prompt.includes(skillV2Marker))
      assert.ok(!trace().at(-1).prompt.includes(skillV1Marker))
      assert.ok(!trace().at(-1).prompt.includes('ponytail'))
      assert.ok(!trace().at(-1).prompt.includes('Graphify · проверенная локальная карта'))
      assert.equal(trace().length, beforeM63 + 3)
      await finishQuestion(optout)
      await check('M63 new card uses exact new skill only; no automatic graph or Ponytail')
      // M64: no implicit status scan on settings open, opt-in post-task refresh, manual full rebuild.
      const graphProject = (s) => s.projects.find((x) => x.id === pid1.id).graphify
      const readGraph = async () => graphProject(await state())
      const waitProjectRefresh = async (pred, label) =>
        graphProject(await untilState((s) => pred(graphProject(s)), label))
      const waitJobRefresh = async (id, pred, label) =>
        questionJob(
          await untilState((s) => {
            const j = s.studio.jobs.find((x) => x.id === id)
            return !!j && pred(j)
          }, label),
          id,
        )
      const graphSettingsPanel = () => page.getByRole('dialog').locator('.graphifyPanel')
      const markM64 = trace().length
      const historyBeforeSettings = await readGraph()
      let settingsGraphRequests = 0
      const watchSettingsGraph = (req) => {
        if (req.url() === url + '/api/graphify') settingsGraphRequests++
      }
      page.on('request', watchSettingsGraph)
      await openGitSettings()
      const graphSettingsUI = graphSettingsPanel()
      await graphSettingsUI.getByText('Graphify · карта кода', { exact: true }).waitFor()
      await delay(120)
      assert.equal(settingsGraphRequests, 0, 'Opening Graphify settings must not scan/build/query')
      page.off('request', watchSettingsGraph)
      assert.equal(
        await graphSettingsUI.getByRole('button', { name: 'Запросить Graphify', exact: true }).count(),
        0,
      )
      await clickConfirm(button('Включить автообновление Graphify', graphSettingsUI))
      const enabledAuto = await waitProjectRefresh(
        (g) => g.autoRefresh === true,
        'M64 auto enabled in settings',
      )
      assert.equal(
        enabledAuto.refresh?.finishedAt,
        historyBeforeSettings.refresh?.finishedAt,
        'Toggle must not scan/rebuild',
      )
      const manual = button('Построить карту всего проекта', graphSettingsUI)
      await waitEnabled(manual)
      await clickConfirm(manual, false)
      assert.equal((await readGraph()).refresh?.finishedAt, enabledAuto.refresh?.finishedAt)
      const manualBuild = async (previous) => {
        await waitEnabled(manual)
        await clickConfirm(manual)
        const built = await waitProjectRefresh(
          (g) =>
            g.refresh?.cause === 'manual' &&
            g.refresh.state === 'ready' &&
            g.refresh.outcome === 'built' &&
            g.refresh.finishedAt !== previous?.finishedAt,
          'M64 forced manual full build',
        )
        await graphSettingsUI.getByText('Локальный индекс обновлён', { exact: true }).waitFor()
        assert.ok(built.refresh.index?.builtAt && built.refresh.index?.indexDigest)
        return built.refresh
      }
      const firstManual = await manualBuild(enabledAuto.refresh)
      const secondManual = await manualBuild(firstManual)
      assert.notEqual(
        firstManual.index.builtAt,
        secondManual.index.builtAt,
        'Manual full rebuild must not skip unchanged files',
      )
      assert.equal(trace().length, markM64, 'Manual local graph build must not call a model')
      assert.equal(git('status', '--porcelain'), '')
      await check('M64 settings auto toggle/no implicit scan, force full even unchanged')
      await button('Закрыть', page.getByRole('dialog')).click()
      const startM64 = async (label, marker) => {
        await nav('Студия')
        await press(button('Новая задача'))
        await page.locator('.composer select').first().selectOption({ label: projectName })
        await chooseLead.uncheck()
        await chooseWorker.check()
        await title.fill(label + ' ' + width)
        await desc.fill(marker)
        await waitEnabled(button('Создать задачу'))
        const [req] = await Promise.all([request('create'), press(button('Создать задачу'))])
        assert.equal(req.postDataJSON().graphContextId, undefined, 'Auto refresh does not attach context')
        const draft = await untilState(
          (s) => s.studio.jobs.some((j) => j.title === label + ' ' + width),
          'M64 draft ' + label,
        )
        const id = draft.studio.jobs.find((j) => j.title === label + ' ' + width).id
        await button('Запустить').waitFor()
        await clickConfirm(button('Запустить'))
        return id
      }
      const autoId = await startM64('M64 новая функция', '[oc-m64-symbol] Создать функцию')
      const autoBuilt = await waitJobRefresh(
        autoId,
        (j) =>
          j.status === 'На проверке' &&
          j.graphRefresh?.state === 'ready' &&
          j.graphRefresh.outcome === 'built',
        'M64 success triggers real local refresh',
      )
      assert.equal(autoBuilt.graphRefresh.cause, 'task')
      assert.equal(autoBuilt.graphRefresh.task, autoId)
      assert.equal(autoBuilt.graphContext, undefined)
      assert.ok(autoBuilt.graphRefresh.index.builtAt !== secondManual.index.builtAt)
      assert.equal(autoBuilt.graphRefresh.index.branch, autoBuilt.git.taskBranch)
      assert.equal(autoBuilt.steps[0].tokens, 260)
      assert.equal(trace().length, markM64 + 1)
      assert.ok(
        !trace().at(-1).prompt.includes('Graphify · проверенная локальная карта'),
        'Auto index must not inject graph',
      )
      assert.equal(
        readFileSync(join(root, 'app.js'), 'utf8'),
        'export function m64GraphAfter(n) { return n+1 }\n',
      )
      await page
        .locator('.taskGraphRefresh')
        .getByText('Локальный индекс обновлён', { exact: true })
        .waitFor()
      await nav('Проекты')
      await press(projectCard().locator('.projectName'))
      await graphPanel.getByText('Локальный индекс обновлён', { exact: true }).waitFor()
      // Use the passive published fresh metadata, not a hidden index check. The query revalidates.
      await graphPanel.getByLabel('Запрос по символам кода').fill('m64GraphAfter')
      await waitEnabled(button('Запросить Graphify', graphPanel))
      await press(button('Запросить Graphify', graphPanel))
      await graphPanel.locator('.graphContext pre').waitFor()
      assert.match(await graphPanel.locator('.graphContext pre').textContent(), /app\.js:1 m64GraphAfter/)
      await check('M64 automatic refresh exposes new symbol and file:line')
      await goJob(autoId)
      await page.getByPlaceholder('Что доработать?').fill('Повторить те же байты.')
      await waitEnabled(button('На доработку'))
      await clickConfirm(button('На доработку'))
      const unchanged = await waitJobRefresh(
        autoId,
        (j) =>
          j.status === 'На проверке' &&
          j.steps[0].attempt === 2 &&
          j.graphRefresh?.state === 'ready' &&
          j.graphRefresh.outcome === 'unchanged',
        'M64 unchanged successful rework',
      )
      assert.equal(
        unchanged.graphRefresh.index.builtAt,
        autoBuilt.graphRefresh.index.builtAt,
        'No actual rebuild on identical source',
      )
      assert.equal(
        unchanged.graphRefresh.index.indexDigest,
        autoBuilt.graphRefresh.index.indexDigest,
        'Same source and task branch retains graph revision',
      )
      assert.equal(unchanged.steps[0].tokens, 520)
      assert.equal(trace().length, markM64 + 2)
      await page
        .locator('.taskGraphRefresh')
        .getByText('Изменений нет — перестроение пропущено', { exact: true })
        .waitFor()
      await taskGit.getByLabel('Сообщение коммита').fill('M64 Graphify fixture')
      await waitEnabled(commitButton)
      await clickConfirm(commitButton)
      await untilState(
        (s) => s.studio.jobs.some((j) => j.id === autoId && j.git?.commits?.length),
        'M64 commit actual',
      )
      const committedGraph = await waitProjectRefresh(
        (g) => g.refresh?.cause === 'commit' && g.refresh.state === 'ready',
        'M64 graph after commit',
      )
      assert.equal(committedGraph.refresh.index.head, git('rev-parse', 'HEAD'))
      await waitEnabled(mergeButton)
      await clickConfirm(mergeButton)
      await untilState((s) => s.studio.jobs.some((j) => j.id === autoId && j.git?.merged), 'M64 merge actual')
      const mergedGraph = await waitProjectRefresh(
        (g) => g.refresh?.cause === 'merge' && g.refresh.state === 'ready',
        'M64 graph after merge',
      )
      assert.equal(mergedGraph.refresh.index.branch, baseBranch)
      assert.equal(mergedGraph.refresh.index.head, git('rev-parse', 'HEAD'))
      assert.equal(trace().length, markM64 + 2)
      const afterMergeQuery = await graphApi({
        action: 'query',
        project: pid1.id,
        query: 'm64GraphAfter',
        budget: 500,
        confirm: true,
      })
      assert.equal(afterMergeQuery.status, 200)
      assert.match(afterMergeQuery.data.context.text, /app\.js:1 m64GraphAfter/)
      const unchangedHistorical = questionJob(await state(), autoId)
      assert.equal(
        unchangedHistorical.graphRefresh.finishedAt,
        unchanged.graphRefresh.finishedAt,
        'Git refresh must not rewrite job completion history',
      )
      await waitEnabled(button('Удалить задачу'))
      await clickConfirm(button('Удалить задачу'))
      await untilState((s) => !s.studio.jobs.some((j) => j.id === autoId), 'M64 old card cleanup')
      await check('M64 unchanged skip + Git commit/merge revision, no paid requests')
      // Waiting and cancellation remain paused/stopped with no post-success refresh until explicit Git actions.
      const beforeWait = await readGraph()
      const waitId = await startM64('M64 ожидание', '[oc-question] Уточнить режим')
      const waitingM64 = questionJob(await questionState(waitId), waitId)
      assert.equal(waitingM64.graphRefresh, undefined)
      assert.equal((await readGraph()).refresh.finishedAt, beforeWait.refresh.finishedAt)
      await openQuestion(waitId)
      await clickConfirm(stopQuestion)
      const stoppedM64 = await waitJobRefresh(waitId, (j) => j.status === 'Прервано', 'M64 cancel waiting')
      assert.equal(stoppedM64.graphRefresh, undefined)
      assert.equal((await readGraph()).refresh.finishedAt, beforeWait.refresh.finishedAt)
      await finishQuestion(stoppedM64)
      // A malformed final question is blocked; it must not schedule a task refresh.
      const previousBlocked = await readGraph()
      const blockedId = await startM64('M64 блокировка', '[oc-question-malformed] Синтетическая проверка')
      const blockedM64 = await waitJobRefresh(
        blockedId,
        (j) => j.status === 'Заблокировано',
        'M64 blocked task',
      )
      assert.equal(blockedM64.graphRefresh, undefined)
      assert.equal((await readGraph()).refresh.finishedAt, previousBlocked.refresh.finishedAt)
      await finishQuestion(blockedM64)
      await check('M64 waiting, stopped and blocked tasks never trigger task refresh')
      // Turning auto off leaves manual rebuild available and allows code changes without auto refresh.
      await openGitSettings()
      await clickConfirm(button('Выключить автообновление Graphify', graphSettingsUI))
      const autoOff = await waitProjectRefresh((g) => g.autoRefresh === false, 'M64 auto disabled')
      await button('Закрыть', page.getByRole('dialog')).click()
      const offId = await startM64('M64 без авто', '[oc-write] Вернуть исходный файл')
      const offJob = await waitJobRefresh(
        offId,
        (j) => j.status === 'На проверке',
        'M64 successful task with auto off',
      )
      await delay(200)
      assert.equal(offJob.graphRefresh, undefined)
      assert.equal((await readGraph()).refresh.finishedAt, autoOff.refresh.finishedAt)
      await nav('Проекты')
      await press(projectCard().locator('.projectName'))
      await press(button('Проверить индекс Graphify', graphPanel))
      await graphPanel.getByText('Индекс устарел — перестройте его', { exact: true }).waitFor()
      await openGitSettings()
      const repaired = await manualBuild(autoOff.refresh)
      assert.notEqual(repaired.index.indexDigest, autoOff.refresh.index.indexDigest)
      await button('Закрыть', page.getByRole('dialog')).click()
      await finishQuestion(offJob)
      assert.equal(
        (await readGraph()).refresh.finishedAt,
        repaired.finishedAt,
        'Disabled auto also excludes subsequent Git refresh',
      )
      await openGitSettings()
      await clickConfirm(button('Включить автообновление Graphify', graphSettingsUI))
      const beforeHang = await waitProjectRefresh((g) => g.autoRefresh === true, 'M64 reenable without build')
      assert.equal(beforeHang.refresh.finishedAt, repaired.finishedAt)
      await button('Закрыть', page.getByRole('dialog')).click()
      await nav('Студия')
      await check('M64 opt-out, manual full recovery, no hidden context')
      await press(button('Новая задача'))
      await page.locator('.composer select').first().selectOption({ label: projectName })
      await chooseLead.uncheck()
      await chooseWorker.check()
      await title.fill('Остановка ' + width)
      await desc.fill('[oc-hang] Синтетическая остановка')
      await waitEnabled(button('Создать задачу'))
      await press(button('Создать задачу'))
      await button('Запустить').waitFor()
      await clickConfirm(button('Запустить'))
      await button('Остановить').waitFor({ timeout: 30000 })
      const hangState = await untilState(
        (s) =>
          s.studio.jobs.some(
            (j) => j.title === 'Остановка ' + width && j.status === 'В работе' && j.git?.taskBranch,
          ),
        'Активная Git-задача',
      )
      const hang = hangState.studio.jobs.find((j) => j.title === 'Остановка ' + width)
      await press(button('Новая задача'))
      await title.fill('Вторая задача не должна стартовать ' + width)
      await desc.fill('Синтетическое поручение')
      await page
        .getByText(/уже выполняется задача/)
        .first()
        .waitFor()
      assert.ok(await button('Создать задачу').isDisabled())
      await nav('Проекты')
      const card = page
        .locator('section.panel')
        .filter({ has: page.locator('.projectName').filter({ hasText: projectName }) })
      await card.getByRole('button', { name: 'Удалить проект из Studio' }).waitFor()
      assert.ok(await card.getByRole('button', { name: 'Удалить проект из Studio' }).isDisabled())
      await press(card.locator('.projectName'))
      assert.ok(
        await graphPanel
          .getByRole('button', { name: /(Построить|Перестроить) индекс Graphify/ })
          .isDisabled(),
        'Active worker guards Graphify rebuild',
      )
      await nav('Студия')
      await press(button('Задачи', page.locator('.studio .tabs')))
      await page
        .locator('.jobList button')
        .filter({ hasText: 'Остановка ' + width })
        .click()
      await press(button('Остановить'))
      await untilState(
        (s) => s.studio.jobs.some((j) => j.id === hang.id && j.status === 'Прервано'),
        'Остановка Git-задачи',
      )
      await page.getByText('Прервано', { exact: true }).first().waitFor()
      assert.equal(questionJob(await state(), hang.id).graphRefresh, undefined)
      assert.equal(
        (await readGraph()).refresh.finishedAt,
        beforeHang.refresh.finishedAt,
        'Stopped active model task must not refresh graph',
      )
      assert.equal(git('status', '--porcelain'), '')
      await waitEnabled(mergeButton)
      await clickConfirm(mergeButton)
      await untilState(
        (s) => s.studio.jobs.some((j) => j.id === hang.id && j.git?.merged),
        'Слияние остановленной ветки без изменений',
      )
      await waitEnabled(button('Удалить задачу'))
      await clickConfirm(button('Удалить задачу'))
      await untilState((s) => !s.studio.jobs.some((j) => j.id === hang.id), 'Удаление остановленной карточки')
      await nav('Проекты')
      const readyCard = page
        .locator('section.panel')
        .filter({ has: page.locator('.projectName').filter({ hasText: projectName }) })
      await press(readyCard.getByRole('button', { name: 'Удалить проект из Studio' }))
      await dialog.getByText(/Папка и исходные файлы останутся на диске/).waitFor()
      const removeButton = button('Удалить проект из Studio', dialog)
      assert.ok(await removeButton.isDisabled())
      await dialog.getByRole('checkbox', { name: /Подтверждаю удаление/ }).check()
      await press(removeButton)
      await dialog.waitFor({ state: 'hidden' })
      await readyCard.waitFor({ state: 'hidden' })
      assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'Синтетический файл для проверки')
      assert.ok(existsSync(join(root, 'app.js')))
      assert.ok(existsSync(join(root, '.git')))
      assert.equal(git('rev-parse', 'refs/heads/' + firstTaskBranch), taskCommit)
      assert.equal(git('branch', '--show-current'), baseBranch)
      await check('M60 остановка, одна задача и удаление только метаданных')
    }
    await page.goto(url)
    await page.getByRole('heading', { name: 'Студия', level: 1 }).waitFor()
    if (acceptanceOnly) {
      await acceptanceRegression()
      await context.close()
      continue
    }
    if (discardOnly) {
      await discardRegression()
      await context.close()
      continue
    }
    if (observationOnly) {
      await observationRegression()
      await context.close()
      continue
    }
    if (authOnly) {
      await authRegression()
      await context.close()
      continue
    }
    if (constructorOnly) {
      await constructorRegression()
      await context.close()
      continue
    }
    if (catalogOnly) {
      await press(button('Обзор'))
      await page.getByText('Codex · 7 дней', { exact: true }).waitFor()
      const tokenCard = page.getByText('Codex · токены сегодня', { exact: true }).locator('..')
      await tokenCard.getByText('123', { exact: true }).waitFor()
      await authorize()
      await m58()
      await context.close()
      continue
    }
    assert.equal(await page.title(), 'Melnikov AI Studio Monitor')
    if (!mobile) {
      const rotor = page.locator('.sidebar .mill-rotor')
      assert.equal(await rotor.evaluate((el) => getComputedStyle(el).animationDuration), '32s')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      assert.equal(await rotor.evaluate((el) => getComputedStyle(el).animationName), 'none')
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    }
    if (!mobile) {
      for (const path of [first, second, first]) {
        await button('Добавить проект').first().click()
        const box = page.getByRole('dialog')
        await button('Подключить папку', box).click()
        await box.getByLabel('Путь к папке').fill(path)
        await button('Подключить', box).click()
        if (duplicate) {
          await box.getByText('Проект уже подключён').waitFor()
          await page.keyboard.press('Escape')
        }
        await box.waitFor({ state: 'hidden' })
        if (path === second) duplicate = true
      }
      duplicate = false
      await page.keyboard.press('Control+k')
      const popup = page.getByRole('dialog')
      await popup.getByRole('textbox').fill('Сверка интерфейса')
      await popup.getByText('E-1 · Сверка интерфейса').waitFor()
      await page.keyboard.press('Escape')
    }
    await nav('Студия')
    await press(button('Центр'))
    await page.locator('.spanRow').first().waitFor()
    await page.getByLabel('Период разработки').selectOption('168')
    await page.locator('.loadItem').first().waitFor()
    await check('История запусков')
    await page.getByText('Режим наблюдения.', { exact: false }).waitFor()
    await press(button('Новая задача'))
    await check('Студия · форма')
    assert.ok(await button('Создать задачу').isDisabled())
    await press(button('Шаблоны ролей'))
    await press(page.locator('.studio .jobList button').first())
    await check('Студия · роли')
    await press(button('Обзор'))
    await press(button('Токены'))
    await page.getByLabel('Период активности').selectOption('60')
    await nav('Проекты')
    await page.locator('.projectName').filter({ hasText: 'Beta' }).waitFor()
    const alpha = page.locator('section').filter({
      has: page.locator('.projectName').filter({ hasText: 'Alpha' }),
    })
    if (!mobile) {
      for (const title of [
        'В избранное',
        'Убрать из избранного',
        'Приостановить',
        'Возобновить',
        'В архив',
        'Восстановить',
      ])
        await alpha.getByTitle(title, { exact: true }).click()
      await page.getByLabel('Поиск проектов').fill('Beta')
      await alpha.waitFor({ state: 'hidden' })
      await page.getByLabel('Поиск проектов').clear()
    }
    await press(alpha.locator('.projectName'))
    await page.getByRole('heading', { name: 'Alpha', level: 1 }).waitFor()
    await check('Карточка проекта')
    assert.ok(await button('Изменить память', page.locator('.memoryPanel')).isDisabled())
    await press(button('Поставить задачу'))
    await page.getByLabel('Задание и критерии приёмки').waitFor({ timeout: 2500 })
    assert.equal(await page.locator('.composer select option:checked').first().innerText(), 'Alpha')
    await page.goBack()
    await page.getByRole('heading', { name: 'Alpha', level: 1 }).waitFor()
    await page.locator('.personRun').filter({ hasText: 'EdgeQA' }).first().waitFor()
    await page.getByLabel('Выбор проекта').selectOption('')
    await nav('Агенты')
    await page.locator('.people').filter({ hasText: 'Alpha' }).first().waitFor()
    await press(button('Все запуски'))
    await page.locator('.agentCard').filter({ hasText: 'EdgeQA' }).waitFor()
    await press(button('Связи'))
    await press(page.locator('.branch button').filter({ hasText: 'EdgeQA' }))
    await page.getByText('Родитель · demo-root', { exact: false }).first().waitFor()
    await nav('Задачи')
    await page
      .locator('.lane summary')
      .filter({ hasText: 'Запрос для браузерной проверки' })
      .getByText('Прервано · Руководитель')
      .waitFor()
    assert.equal(await page.locator('.lane summary').filter({ hasText: 'E-1 ·' }).count(), 1)
    await press(button('Список'))
    await page.getByPlaceholder('Поиск по задачам').fill('E-1')
    await press(page.getByText('Сверка интерфейса', { exact: true }))
    await page.getByText('Владелец — tester', { exact: false }).first().waitFor()
    await nav('События')
    await page.getByPlaceholder('Поиск по содержимому').fill('demo-child')
    await page.locator('.log summary').first().waitFor()
    await nav('Поручения')
    await page.getByText('Запрос для браузерной проверки', { exact: true }).first().waitFor()
    await press(button('Хронология'))
    await press(button('Постоянные инструкции'))
    await press(page.getByText('AGENTS.md', { exact: true }))
    await page.getByText('Тестовая инструкция проекта').waitFor()
    await nav('Файлы')
    const filename = 'live-' + width + '.ts'
    writeFileSync(join(second, filename), 'export const demo=1')
    await page.locator('.log summary').filter({ hasText: filename }).first().waitFor()
    assert.equal(documents, 1, 'Получение файлов через SSE не должно перезагружать страницу')
    await nav('Ресурсы')
    await nav('Уведомления')
    await nav('Настройки')
    await page.locator('label').filter({ hasText: 'Тема' }).locator('select').selectOption('light')
    await page.locator('html[data-theme=light]').waitFor()
    await page.getByLabel(/Токенов в сутки/).fill('200')
    await press(button('Сохранить настройки'))
    await page.getByText(/Настройки сохранены/).waitFor()
    if (!mobile) {
      const [download] = await Promise.all([page.waitForEvent('download'), button('JSON').click()])
      assert.equal(JSON.parse(readFileSync(await download.path(), 'utf8'))[0].total, 123)
    }
    await authorize()
    await nav('Студия')
    await press(button('Экономия'))
    await press(button('30 дней'))
    await check('Экономия')
    await m58()
    await context.close()
  }
  console.log('warnings', warnings.length, [...new Set(warnings)].slice(0, 4))
  assert.deepEqual(failures, [])
} catch (e) {
  if (acceptanceOnly) {
    // Diagnostic only from this isolated run, before guarded cleanup. Never read production SQLite.
    let db
    try {
      db = new DatabaseSync(join(home, 'monitor.sqlite'), { readOnly: true })
      console.log(
        'M71 isolated server exit code',
        server.exitCode,
        'jobs at failure',
        db
          .prepare('SELECT data FROM studio_jobs')
          .all()
          .map((row) => {
            const j = JSON.parse(row.data)
            return {
              id: j.id,
              status: j.status,
              error: j.error,
              phase: j.acceptance?.status,
              attempts: j.acceptance?.attempts,
              runs: j.acceptance?.runs?.map((r) => [r.phase, r.status, r.summary]),
            }
          }),
      )
    } catch (diagnostic) {
      console.log('M71 isolated diagnostic unavailable', diagnostic.message)
    } finally {
      db?.close()
    }
  }
  throw e
} finally {
  await browser?.close()
  if (server.exitCode === null) {
    const exited = once(server, 'exit')
    if (url && secret)
      await fetch(url + '/api/stop', {
        method: 'POST',
        headers: { 'X-Monitor': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret }),
        signal: AbortSignal.timeout(2000),
      }).catch(() => {})
    if (server.exitCode === null) server.kill()
    await exited
  }
  const verified = realpathSync(base)
  assert.ok(verified === base && verified.startsWith(join(realpathSync(homedir()), 'Studio-M58-Browser-')))
  rmSync(base, { recursive: true, force: true, maxRetries: 5 })
}
