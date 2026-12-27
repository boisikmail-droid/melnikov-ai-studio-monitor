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
const catalogOnly = process.argv.includes('--catalog')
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
    MONITOR_PORT: '17416',
    AI_STUDIO_ROLE_DIR: join(base, 'agents'),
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
    await page.getByRole('heading', { name: 'Студия', level: 1 }).waitFor()
    if (catalogOnly) {
      await press(button('Обзор'))
      await page.getByText('Codex · 7 дней', { exact: true }).waitFor()
      const localTokens = page.getByText('Codex · токены сегодня', { exact: true }).locator('..')
      await localTokens.getByText('123', { exact: true }).waitFor()
      const { ticket } = await (
        await fetch(url + '/api/ticket', {
          method: 'POST',
          headers: { 'X-Monitor': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret }),
        })
      ).json()
      await page.goto('about:blank')
      await page.goto(url + '/#studio=' + ticket)
      const name = 'Catalog-' + width
      await nav('Проекты')
      await press(button('Добавить проект').first())
      const dialog = page.getByRole('dialog')
      await dialog.getByText('Команда проекта · 0').waitFor()
      if (!mobile) await dialog.getByText(/Собственных агентов пока нет/).waitFor()
      await press(button('Отмена', dialog))
      await nav('Конструктор')
      const role = page.locator('.agentBuilder form select').first()
      await role.selectOption({ label: 'Фуллстек-разработчик' })
      assert.match(
        await page.getByLabel('Инструкции агента').inputValue(),
        /контракт между интерфейсом и API/,
      )
      await role.selectOption({ label: 'Документатор' })
      assert.match(await page.getByLabel('Инструкции агента').inputValue(), /docs\/STATE.md/)
      await page.getByLabel('Имя агента').fill(name)
      await press(button('Создать агента'))
      await page.getByRole('heading', { name, exact: true }).waitFor()
      const leader = 'Planner-' + width
      await role.selectOption({ label: 'Руководитель' })
      await page.locator('.agentBuilder form select').nth(1).selectOption('codex')
      await page.getByLabel('Имя агента').fill(leader)
      await press(button('Создать агента'))
      await page.getByRole('heading', { name: leader, exact: true }).waitFor()
      await nav('Проекты')
      await press(button('Добавить проект').first())
      await dialog.getByLabel('Родительская папка').fill(base)
      await dialog.getByLabel('Имя директории').fill(name)
      await dialog.getByRole('checkbox', { name: new RegExp(name) }).check()
      await dialog.getByRole('checkbox', { name: new RegExp(leader) }).check()
      await press(button('Создать проект', dialog).last())
      await dialog.waitFor({ state: 'hidden' })
      const root = join(base, name)
      assert.ok(existsSync(join(root, 'AGENTS.md')))
      assert.ok(existsSync(join(root, 'docs', 'STATE.md')))
      writeFileSync(
        join(sessions, 'rollout-' + name + '.jsonl'),
        line('session_meta', { id: name, cwd: root }) +
          line('event_msg', {
            type: 'token_count',
            rate_limits: {
              primary: { window_minutes: 300, used_percent: 8 },
              secondary: { window_minutes: 10080, used_percent: 23 },
            },
          }),
      )
      await nav('Студия')
      await press(button('Обзор'))
      await page.getByText('Codex · 5 часов', { exact: true }).waitFor()
      await page.getByText('Codex · 7 дней', { exact: true }).waitFor()
      await nav('Ресурсы')
      await page.getByText('5 часов', { exact: true }).waitFor()
      await page.getByText('7 дней', { exact: true }).waitFor()
      await nav('Студия')
      await press(button('Новая задача'))
      await page.locator('.composer select').first().selectOption({ label: name })
      await page.getByRole('heading', { name: 'На задачу · 1 из 2' }).waitFor()
      const leaderCheckbox = page.getByRole('checkbox', { name: new RegExp(leader) })
      assert.equal(await leaderCheckbox.isChecked(), true)
      assert.equal(await leaderCheckbox.isEnabled(), true)
      assert.equal(await page.locator('.composer .stage input[type=checkbox]').first().isChecked(), true)
      const workerCheckbox = page.getByRole('checkbox', { name: new RegExp(name) })
      assert.equal(await workerCheckbox.isChecked(), false)
      const titleField = page.getByPlaceholder('Например, добавить поиск по товарам')
      const descriptionField = page.getByPlaceholder('Что должно измениться и как проверить результат?')
      const finalReviewCheckbox = page.getByRole('checkbox', {
        name: 'Финальная приёмка первым агентом',
        exact: true,
      })
      const participantsHint = page.getByText(
        'Для ручной задачи с финальной приёмкой выберите минимум двух участников.',
        { exact: true },
      )
      const createButton = button('Создать задачу')
      const planButton = button('Поручить план руководителю')
      const studioRequest = (action) =>
        page.waitForRequest(
          (req) => req.url() === url + '/api/studio' && req.postDataJSON().action === action,
        )
      assert.equal(await finalReviewCheckbox.isChecked(), false)
      await titleField.fill('План тестовой задачи')
      await descriptionField.fill('Подготовить план тестовой задачи')
      assert.equal(await createButton.isEnabled(), true)
      await finalReviewCheckbox.check()
      await participantsHint.waitFor()
      assert.equal(await createButton.isDisabled(), true)
      assert.equal(await planButton.isEnabled(), true)
      await page.getByText('Финальную приёмку плана проведёт ' + leader + '.', { exact: true }).waitFor()
      await check('Форма финальной приёмки')
      await page.route(url + '/api/studio', async (route) => {
        if (route.request().postDataJSON().action !== 'plan') return route.continue()
        await route.fulfill({ json: { id: 'TEST-PLAN' } })
      })
      page.once('dialog', (prompt) => prompt.accept())
      const [planRequest] = await Promise.all([studioRequest('plan'), press(planButton)])
      const plan = planRequest.postDataJSON()
      assert.equal(plan.finalReview, true)
      assert.equal(plan.roles.length, 1)
      assert.ok(plan.planner.startsWith('agent:'))
      assert.ok(!plan.roles.includes(plan.planner))
      assert.equal(plan.provider, 'qwen')
      await press(button('Новая задача'))
      assert.equal(await finalReviewCheckbox.isChecked(), false)
      await leaderCheckbox.uncheck()
      await workerCheckbox.check()
      await titleField.fill('Ручная задача ' + width)
      await descriptionField.fill('Проверить ручную задачу с одним исполнителем')
      const [manualRequest] = await Promise.all([studioRequest('create'), press(createButton)])
      const manual = manualRequest.postDataJSON()
      assert.equal(manual.finalReview, false)
      assert.deepEqual(manual.roles, plan.roles)
      await page
        .getByText('Ручная задача ' + width, { exact: true })
        .first()
        .waitFor()
      await press(button('Новая задача'))
      await titleField.fill('Ручная задача с приёмкой ' + width)
      await descriptionField.fill('Проверить ручную задачу с двумя участниками')
      await finalReviewCheckbox.check()
      await participantsHint.waitFor()
      assert.equal(await createButton.isDisabled(), true)
      await leaderCheckbox.check()
      await participantsHint.waitFor({ state: 'hidden' })
      assert.equal(await createButton.isEnabled(), true)
      const [reviewRequest] = await Promise.all([studioRequest('create'), press(createButton)])
      const review = reviewRequest.postDataJSON()
      assert.equal(review.finalReview, true)
      assert.deepEqual(review.roles, [...manual.roles, plan.planner])
      await page
        .getByText('Ручная задача с приёмкой ' + width, { exact: true })
        .first()
        .waitFor()
      const reviewStep = page.locator('.stage').filter({
        has: page.getByText('Финальная приёмка · Только чтение', { exact: true }),
      })
      await reviewStep.getByText('3. ' + name, { exact: false }).waitFor()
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
    const { ticket } = await (
      await fetch(url + '/api/ticket', {
        method: 'POST',
        headers: { 'X-Monitor': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret }),
      })
    ).json()
    await page.goto('about:blank')
    await page.goto(url + '/#studio=' + ticket)
    await press(button('Экономия'))
    await press(button('30 дней'))
    await check('Экономия')
    if (!mobile) {
      const path = join(base, 'Gamma')
      mkdirSync(path)
      await press(button('Добавить проект').first())
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Путь к папке').fill(path)
      assert.ok(await dialog.getByRole('checkbox', { name: /Тимур/ }).isChecked())
      await dialog.getByRole('checkbox', { name: /Злата/ }).check()
      await press(button('Добавить', dialog))
      await dialog.waitFor({ state: 'hidden' })
    }
    await nav('Агенты')
    const gamma = page.locator('.people').filter({ hasText: 'Gamma' })
    await gamma.locator('.worker').filter({ hasText: 'Злата' }).waitFor()
    if (!mobile)
      for (const project of ['Alpha', 'Beta']) {
        const block = page.locator('.people').filter({ hasText: project })
        await press(button('Изменить команду', block))
        await block.getByRole('checkbox', { name: /Амира/ }).check()
        await block.getByRole('checkbox', { name: /Тимур/ }).check()
        await press(button('Сохранить команду', block))
        await block.locator('.worker').filter({ hasText: 'Тимур' }).waitFor()
      }
    await check('Команды по проектам')
    if (process.env.STUDIO_CAPTURE) await page.screenshot({ path: 'teams-' + width + '.png', fullPage: true })
    await nav('Задачи')
    await page.getByLabel('Выбор проекта').selectOption({ label: 'Alpha' })
    await press(button('Поставить задачу'))
    assert.ok(await page.locator('.composer').getByRole('checkbox', { name: /Тимур/ }).isChecked())
    await page.getByLabel('Выбор проекта').selectOption('')
    await nav('Студия')
    await press(button('Новая задача'))
    await page.locator('.studio select').selectOption({ label: 'Alpha' })
    assert.equal(await page.locator('.studio .stage input[type=checkbox]').count(), 2)
    if (process.env.STUDIO_START) {
      const field = page.getByLabel('Задание и критерии приёмки')
      await field.fill('Черновик для проверки запуска')
      await press(button('Запустить Ollama и Qwen'))
      await page.getByText('Ollama в сети · Qwen ответила · studio-qwen:7b').waitFor({ timeout: 190000 })
      assert.equal(await field.inputValue(), 'Черновик для проверки запуска')
      await check('Запуск Qwen')
    }
    if (process.env.STUDIO_LOCAL) {
      await press(button('Проверить Ollama'))
      await page.getByText('Доступна · studio-qwen:7b').waitFor()
    }
    await page.getByLabel('Задание и критерии приёмки').fill('Исправить опечатку в заголовке')
    await press(button('Подобрать команду'))
    await button('Применить ECO').waitFor()
    await check('Подбор команды')
    await press(button('Применить ECO'))
    await press(button('Центр'))
    if (!mobile)
      for (const project of ['Alpha', 'Beta']) {
        await press(button('Новая задача'))
        await page.locator('.studio select').selectOption({ label: project })
        await page.getByLabel('Название', { exact: true }).fill('Проверить интерфейс ' + project)
        await page.getByLabel('Задание и критерии приёмки').fill('Проверить форму')
        await press(button('Создать задачу'))
        await button('Запустить').waitFor()
        await press(button('Центр'))
      }
    await page.locator('.workNow').getByText('Сейчас нет активных задач студии').waitFor()
    await press(button('Открыть задачу', page.locator('.workNow')))
    await button('Запустить').waitFor()
    await press(button('Центр'))
    for (const project of ['Alpha', 'Beta'])
      await press(page.locator('.parallelList label').filter({ hasText: project }))
    await check('Центр · группа')
    if (process.env.STUDIO_CAPTURE)
      await page.screenshot({
        path: 'center-' + width + '.png',
        fullPage: true,
      })
    let confirmation = ''
    page.once('dialog', async (dialog) => {
      confirmation = dialog.message()
      await dialog.dismiss()
    })
    await press(button('Запустить вместе · 2'))
    assert.ok(confirmation.includes(first) && confirmation.includes(second))
    assert.ok(confirmation.includes('Все задачи выполняются локально'))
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
