import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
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
const base = realpathSync(mkdtempSync(join(tmpdir(), 'asm-edge-')))
const home = join(base, 'monitor'),
  codex = join(base, 'codex'),
  sessions = join(codex, 'sessions')
const first = join(base, 'Alpha'),
  second = join(base, 'Beta')
for (const dir of [sessions, join(first, 'docs'), second]) mkdirSync(dir, { recursive: true })
writeFileSync(
  join(first, 'docs', 'TASKS.md'),
  '## В работе\n### E-1 · Сверка интерфейса\n- Владелец — tester\n',
)
writeFileSync(join(first, 'AGENTS.md'), 'Тестовая инструкция проекта')
writeFileSync(join(second, 'package.json'), '{}')
const line = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n'
writeFileSync(
  join(sessions, 'rollout-root.jsonl'),
  line('session_meta', { id: 'demo-root', cwd: first }) +
    line('event_msg', { type: 'task_started' }) +
    line('event_msg', { type: 'user_message', message: 'Запрос для браузерной проверки' }) +
    line('token_usage_record', {
      thread_id: 'demo-root',
      response_id: 'first',
      usage: { input_tokens: 100, output_tokens: 23, total_tokens: 123 },
    }) +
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
  env: { ...process.env, MONITOR_HOME: home, CODEX_HOME: codex, MONITOR_PORT: '17416' },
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
  browser = await chromium.launch({ channel: process.env.MONITOR_BROWSER || 'msedge' })
  console.log('Browser', browser.version(), url)
  const pages = [
    'Обзор',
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
  for (const width of [1440, 360]) {
    const mobile = width === 360
    const context = await browser.newContext({
      viewport: { width, height: mobile ? 800 : 900 },
      hasTouch: mobile,
      locale: 'ru-RU',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(9500)
    let duplicate = false,
      documents = 0
    page.on('pageerror', (e) => failures.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error' && !(duplicate && m.text().includes('400'))) failures.push(m.text())
      if (m.type() === 'warning') warnings.push(m.text())
    })
    page.on('requestfailed', (r) => {
      if (r.failure()?.errorText !== 'net::ERR_ABORTED') failures.push(r.url() + ' ' + r.failure()?.errorText)
    })
    page.on('response', (r) => {
      if (r.request().resourceType() === 'document') documents++
      if (r.status() >= 400 && !(duplicate && r.status() === 400 && r.url() === url + '/api/add'))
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
    await page.goto(url)
    await page.getByRole('heading', { name: 'Обзор', level: 1 }).waitFor()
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
        await box.getByLabel('Путь к папке').fill(path)
        await button('Добавить', box).click()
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
    await nav('Обзор')
    await press(button('Токены'))
    await page.getByLabel('Период активности').selectOption('60')
    await nav('Проекты')
    await page.locator('.projectName').filter({ hasText: 'Beta' }).waitFor()
    const alpha = page
      .locator('section')
      .filter({ has: page.locator('.projectName').filter({ hasText: 'Alpha' }) })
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
    await page.getByLabel('Выбор проекта').selectOption('')
    await nav('Агенты')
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
    await context.close()
  }
  console.log('warnings', warnings.length, [...new Set(warnings)].slice(0, 4))
  assert.deepEqual(failures, [])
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
  rmSync(base, { recursive: true, force: true, maxRetries: 5 })
}
