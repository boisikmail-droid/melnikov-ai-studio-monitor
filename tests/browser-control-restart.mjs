import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-control-restart-')))
const home = join(base, 'monitor'),
  project = join(base, 'test-project'),
  runtime = join(home, 'runtime.json')
for (const d of [project, join(base, 'roles'), join(base, 'codex')]) fs.mkdirSync(d)
fs.writeFileSync(join(project, 'note.txt'), 'Test only. No model calls.')
const free = createServer()
await new Promise((ok) => free.listen(0, '127.0.0.1', ok))
const port = free.address().port
await new Promise((ok) => free.close(ok))
const url = 'http://127.0.0.1:' + port,
  headers = { 'X-Monitor': '1', 'Content-Type': 'application/json', Origin: url }
let server, info, browser
async function start() {
  server = spawn(process.execPath, ['server/main.ts'], {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      MONITOR_HOME: home,
      CODEX_HOME: join(base, 'codex'),
      MONITOR_PORT: String(port),
      AI_STUDIO_ROLE_DIR: join(base, 'roles'),
      STUDIO_KIMI_KEY: '',
    },
  })
  for (let i = 0; i < 200 && !fs.existsSync(runtime) && server.exitCode === null; i++) await delay(50)
  assert.ok(fs.existsSync(runtime), 'Isolated server did not start')
  info = JSON.parse(fs.readFileSync(runtime, 'utf8'))
  assert.equal(info.pid, server.pid)
  assert.equal(info.port, port)
}
async function request(route, body, control) {
  return fetch(url + '/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...headers, ...(control ? { 'X-Studio': control } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  })
}
async function call(route, body, control) {
  const response = await request(route, body, control)
  assert.ok(response.ok, route + ' ' + response.status)
  return response.json()
}
const freshTicket = () => call('ticket', { secret: info.secret })
async function stop() {
  if (!server || server.exitCode !== null) return
  const exit = once(server, 'exit')
  await call('stop', { secret: info.secret })
  await Promise.race([exit, delay(2500)])
  assert.ok(server.exitCode !== null, 'Isolated Studio did not stop gracefully')
}
const errors = []
async function openForm(page, projectId, ticket) {
  await page.goto(url + (ticket ? '/#studio=' + ticket : ''))
  await page.locator('aside nav button[title="Студия"]').click()
  await page.getByRole('heading', { name: 'Студия', level: 1 }).waitFor()
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click()
  await page.locator('.composer select').first().selectOption(projectId)
  await page.getByLabel('Название', { exact: true }).fill('Тестовый черновик')
  await page
    .getByLabel('Задание и критерии приёмки')
    .fill('Локальный фиктивный тест формы, модель не запускать.')
  await page.getByRole('checkbox', { name: /Kimi QA Worker/ }).check()
  await page.getByText('Внимание: Kimi Code CLI расходует подписку', { exact: false }).first().waitFor()
  const buttons = ['Подобрать команду', 'Создать задачу', 'Поручить план руководителю'].map((name) =>
    page.getByRole('button', { name, exact: true }),
  )
  return { estimate: buttons[0], create: buttons[1], plan: buttons[2], buttons }
}
try {
  await start()
  const pidBefore = info.pid
  const auth = (await call('unlock', await freshTicket())).control
  const leader = (
    await call(
      'studio',
      {
        action: 'agent',
        person: 'QA Planner',
        roleId: 'lead',
        provider: 'codex',
        instruction: 'Do not execute',
      },
      auth,
    )
  ).id
  const worker = (
    await call(
      'studio',
      {
        action: 'agent',
        person: 'Kimi QA Worker',
        roleId: 'fullstack',
        provider: 'kimi-code',
        instruction: 'Do not execute',
      },
      auth,
    )
  ).id
  const added = await call('add', { path: project, members: [leader, worker] }, auth)
  browser = await chromium.launch({ channel: process.env.MONITOR_BROWSER || 'msedge', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctx.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(url + '/')
      ? route.continue()
      : route.abort(),
  )
  const old = await ctx.newPage()
  old.on('pageerror', (e) => errors.push(e.message))
  let draft = await openForm(old, added.id, (await freshTicket()).ticket)
  for (const b of draft.buttons)
    assert.ok(await b.isEnabled(), 'Valid form enabled: ' + (await b.textContent()))
  // Each validation condition is independently observable; never click Plan or Run.
  await old.getByLabel('Название', { exact: true }).fill('')
  assert.equal(await draft.create.isEnabled(), false)
  assert.match(await old.locator('#create-job-disabled-reason').textContent(), /Название/)
  assert.equal(await draft.estimate.isEnabled(), true)
  assert.equal(await draft.plan.isEnabled(), true)
  await old.getByLabel('Название', { exact: true }).fill('QA authorised draft')
  await old.getByLabel('Задание и критерии приёмки').fill('')
  for (const b of draft.buttons) assert.equal(await b.isEnabled(), false)
  assert.match(await old.locator('#create-job-disabled-reason').textContent(), /Задание и критерии приёмки/)
  await old.getByLabel('Задание и критерии приёмки').fill('Локальный черновик, не запускать')
  await old.getByLabel('Бюджет задачи в токенах').fill('-1')
  assert.equal(await draft.create.isEnabled(), false)
  assert.equal(await draft.plan.isEnabled(), false)
  assert.equal(await draft.estimate.isEnabled(), true)
  assert.match(await old.locator('#create-job-disabled-reason').textContent(), /бюджет/)
  await old.getByLabel('Бюджет задачи в токенах').fill('0')
  for (const b of draft.buttons) assert.equal(await b.isEnabled(), true)
  // Prove the write endpoint works with a harmless isolated planned draft; no model starts.
  await draft.create.click()
  await old.getByText('QA authorised draft', { exact: true }).first().waitFor()
  const jobs = (await call('state', undefined, auth)).studio.jobs
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].status, 'В плане')
  assert.ok(jobs[0].steps.every((s) => s.attempt === 0 && !s.session && !s.tokens))
  await old.getByRole('button', { name: 'Новая задача', exact: true }).click()
  await old.getByLabel('Название', { exact: true }).fill('Несохранённый тестовый черновик')
  await old.getByLabel('Задание и критерии приёмки').fill('Тест сохранения старого черновика')
  draft = {
    buttons: ['Подобрать команду', 'Создать задачу', 'Поручить план руководителю'].map((name) =>
      old.getByRole('button', { name, exact: true }),
    ),
  }
  for (const b of draft.buttons) assert.ok(await b.isEnabled())
  await stop()
  await start()
  assert.notEqual(info.pid, pidBefore)
  await old.getByText(/Режим наблюдения/).waitFor({ timeout: 15000 })
  assert.match(await old.locator('#create-job-disabled-reason').textContent(), /start\.bat.*новую вкладку/)
  assert.equal(
    await old.getByLabel('Название', { exact: true }).inputValue(),
    'Несохранённый тестовый черновик',
  )
  for (const b of draft.buttons) assert.equal(await b.isEnabled(), false)
  assert.equal(
    (
      await request(
        'studio',
        { action: 'estimate', project: added.id, roles: [worker], description: 'Не запускать' },
        auth,
      )
    ).status,
    403,
  )
  assert.equal((await call('state')).studio.control, false)
  // A fresh launcher ticket opens an authorised page on the same live server.
  const fresh = await ctx.newPage()
  fresh.on('pageerror', (e) => errors.push(e.message))
  const newDraft = await openForm(fresh, added.id, (await freshTicket()).ticket)
  for (const b of newDraft.buttons) assert.ok(await b.isEnabled())
  assert.equal(await fresh.locator('#create-job-disabled-reason').count(), 0)
  const health = await call('health')
  assert.equal(health.pid, info.pid)
  assert.equal((await call('state')).studio.jobs.length, 1)
  assert.deepEqual(errors, [])
  console.log(
    'PASS valid Kimi form; title/description validation; one isolated draft/no model; real server restart revokes stale control, preserves old draft; fresh ticket enables new form; old token 403',
  )
  await ctx.close()
} finally {
  if (browser) await browser.close()
  if (server && server.exitCode === null)
    await stop().catch(() => {
      server.kill()
    })
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
}
