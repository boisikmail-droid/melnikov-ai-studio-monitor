// --local uses only Ollama. --live uses Codex and its quota. Projects and monitor DB are temporary.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import fs from 'node:fs'
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { parallelLive } from './parallel-live.mjs'
const local = process.argv.includes('--local')
if (!local && !process.argv.includes('--live')) throw Error('Explicit --live or --local required')
const root = fs.mkdtempSync(join(homedir(), 'studio-live-'))
const home = join(root, 'profile'),
  project = join(root, 'Calculator')
fs.mkdirSync(project)
const server = spawn(process.execPath, ['server/main.ts'], {
  env: { ...process.env, MONITOR_HOME: home, MONITOR_PORT: '17580' },
  windowsHide: true,
  stdio: ['ignore', 'ignore', 'inherit'],
})
let browser, url, secret
const call = async (path, data) => {
  const res = await fetch(url + '/api/' + path, {
    method: data ? 'POST' : 'GET',
    headers: { 'X-Monitor': '1', 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
  })
  assert.equal(res.status, 200)
  return res.json()
}
try {
  const runtime = join(home, 'runtime.json')
  for (let n = 0; n < 100 && !fs.existsSync(runtime); n++) await delay(100)
  const info = JSON.parse(fs.readFileSync(runtime, 'utf8'))
  secret = info.secret
  url = 'http://127.0.0.1:' + info.port
  await call('settings', { codex: false, interval: 1 })
  const { ticket } = await call('ticket', { secret })
  browser = await chromium.launch({ channel: 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  page.setDefaultTimeout(7500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('dialog', (d) => d.accept())
  await page.goto(url + '/#studio=' + ticket)
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const team = process.argv.includes('--team')
  if (local || team || process.argv.includes('--planner')) {
    fs.writeFileSync(join(project, 'sample.txt'), 'ORBIT-573')
    await call('add', { path: project })
    await page.reload()
    await button('Новая задача').click()
    await page.locator('.studio select').selectOption({ label: 'Calculator' })
    await button('Изменить команду').click()
    for (const name of local
      ? ['Амира', 'Лейла']
      : team
        ? ['Мирослав', 'Ярослав', 'Злата', 'Владимир']
        : ['Мирослав', 'Злата'])
      await page.getByRole('checkbox', { name: new RegExp(name) }).check()
    await button('Сохранить команду').click()
    await button('Изменить команду').waitFor()
    if (team) await button('STANDARD').click()
    await page
      .getByLabel('Задание и критерии приёмки')
      .fill(
        team
          ? 'Тест студии. Ровно три шага. 1. Разработчик (dev) меняет в sample.txt ORBIT-573 на ORBIT-574. 2. Тестировщик (qa) читает файл и проверяет новое значение. 3. Ревьюер (review) проверяет, что в папке единственный файл sample.txt и значение верное. Шаги 2 и 3 независимы, у каждого after=[1]. Каждый работает только над своим шагом, достаточно одной команды, в отчёте укажи фактическое значение.'
          : 'Проверь значение в sample.txt. Нужен ровно один шаг тестировщика без изменения файлов. В отчёте укажи значение из файла.',
      )
    await button('Поручить план руководителю').click()
    const current = async () => (await call('state')).studio.jobs[0]
    async function waitForStatus(expected) {
      for (let i = 0; i < 120; i++) {
        await delay(1000)
        const job = await current()
        if (job.status === 'В работе') continue
        assert.equal(job.status, expected, job.error || job.status)
        return job
      }
      throw Error('Таймаут')
    }
    const proposed = await waitForStatus('На утверждении')
    if (local) assert.equal(proposed.provider, 'qwen')
    assert.deepEqual(
      proposed.steps.map((s) => s.roleId),
      team ? ['lead', 'dev', 'lead', 'qa', 'lead', 'review', 'lead'] : ['lead', 'qa', 'lead'],
    )
    assert.ok(proposed.steps.every((s) => s.write === (team && s.roleId === 'dev')))
    assert.ok(proposed.steps.slice(1).every((s) => s.attempt === 0))
    assert.equal(fs.readFileSync(join(project, 'sample.txt'), 'utf8'), 'ORBIT-573')
    if (team)
      assert.deepEqual(
        proposed.steps.slice(1).map((s) => s.after),
        [[], [1], [2], [3], [4], [5]],
      )
    console.log('Read-only plan ready, waiting for approval')
    await page.setViewportSize({ width: 360, height: 800 })
    await button('Утвердить и запустить').waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.getByLabel('Замечания к плану').fill('Уточнить')
    assert.ok(await button('Утвердить и запустить').isDisabled())
    await page.getByLabel('Замечания к плану').clear()
    await button('Утвердить и запустить').click()
    if (local)
      await page
        .locator('.jobPulse')
        .filter({ hasText: /Лейла.*попытка/ })
        .waitFor()
    const finished = await waitForStatus('На проверке')
    if (team) {
      assert.equal(fs.readFileSync(join(project, 'sample.txt'), 'utf8').trim(), 'ORBIT-574')
      assert.deepEqual(fs.readdirSync(project), ['sample.txt'])
      const { events } = await call('state')
      assert.equal(new Set(finished.steps.map((s) => s.session)).size, 7)
      const intervals = finished.steps.map((s) => {
        const log = events.filter((e) => e.session === s.session && e.task === finished.id)
        assert.ok(s.session && s.tokens > 0)
        assert.equal(
          s.tokens,
          log.reduce((sum, e) => sum + (e.usage?.total || 0), 0),
        )
        if (s.roleId !== 'lead') {
          assert.match(s.result, /ORBIT-574/)
          assert.ok(finished.plan.report.includes(s.result.slice(0, 1200)))
        }
        return {
          start: Date.parse(log.find((e) => e.type === 'start').time),
          end: Date.parse(log.find((e) => e.type === 'finish').time),
        }
      })
      assert.ok(intervals.slice(1).every((item, i) => intervals[i].end <= item.start))
    } else assert.match(finished.plan.report, /ORBIT-573/)
    console.log(
      'Report verified, tokens',
      finished.steps.map((s) => s.tokens),
    )
    await page.setViewportSize({ width: 1440, height: 940 })
    await page.getByText('Итоговый отчёт', { exact: true }).waitFor()
    await button('Принять работу').click()
    await page.locator('.studio b').filter({ hasText: 'Готово' }).first().waitFor()
    assert.equal((await current()).status, 'Готово')
    if (local) {
      const { events } = await call('state')
      assert.ok(events.every((e) => !e.usage))
      assert.deepEqual(
        events
          .filter((e) => e.type === 'start')
          .map((e) => e.name)
          .sort(),
        ['Амира', 'Амира', 'Лейла'],
      )
      await button('Экономия').click()
      const total = finished.steps.reduce((n, s) => n + s.tokens, 0)
      assert.ok(total > 0)
      await page
        .locator('.economy .tokenStats')
        .first()
        .getByText(total.toLocaleString('ru-RU'), { exact: true })
        .waitFor()
      await page.locator('aside nav button[title="Агенты"]').click()
      const block = page.locator('.people').filter({ hasText: 'Calculator' })
      await block.getByRole('button', { name: 'Изменить команду' }).click()
      await block.getByRole('checkbox', { name: /Лейла/ }).uncheck()
      await block.getByRole('button', { name: 'Сохранить команду' }).click()
      await block.getByRole('button', { name: 'Изменить команду' }).waitFor()
      assert.equal(await block.locator('.worker').count(), 1)
      await block.locator('details summary').click()
      await block.locator('.personRun').filter({ hasText: 'Лейла' }).waitFor()
      await block.locator('select').selectOption({ label: 'Лейла · Тестировщик · Qwen' })
      assert.equal(await block.locator('.personRun').count(), 1)
      console.log('History kept after reassignment')
    }
  } else if (process.argv.includes('--parallel')) {
    await parallelLive({ page, button, call, root })
  } else {
    await button('Добавить проект').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Путь к папке').fill(project)
    await dialog.getByRole('checkbox', { name: /Амира/ }).uncheck()
    await dialog.getByRole('checkbox', { name: /Тимур/ }).uncheck()
    for (const name of ['Мирослав', 'Ярослав', 'Злата'])
      await dialog.getByRole('checkbox', { name: new RegExp(name) }).check()
    await dialog.getByRole('button', { name: 'Добавить', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await button('Новая задача').click()

    await page.locator('.studio select').selectOption({ label: 'Calculator' })
    await page.getByLabel('Название', { exact: true }).fill('Сложение чисел')
    await page
      .getByLabel('Задание и критерии приёмки')
      .fill(
        'Изолированный тест. Руководителю — подготовить план одной строкой, без вызова инструментов. Разработчику — создать единственный файл sum.js с module.exports = (a,b) => a+b. Тестировщику — проверить через node -e, что сумма 2 и 3 равна 5. Каждой роли достаточно одной команды и краткого ответа.',
      )

    await button('Создать задачу').click()
    await button('Запустить').click()
    const state = async () => (await call('state')).studio.jobs[0]
    for (let i = 0; i < 100 && !(await state()).steps[0].session; i++) await delay(100)
    await button('Остановить').click()
    await button('Продолжить').waitFor({ timeout: 15000 })
    console.log('stop:', (await state()).status)
    await button('Продолжить').click()
    let job,
      old = ''
    for (let i = 0; i < 200; i++) {
      await delay(1000)
      job = await state()
      const label = job.status + ' · ' + job.steps[job.index].name
      if (label !== old) {
        console.log(label)
        old = label
      }
      if (job.status !== 'В работе') break
    }
    if (job.status !== 'На проверке')
      console.log(
        job.error,
        job.steps.map((s) => s.summary),
      )
    assert.equal(job.status, 'На проверке')
    assert.ok(fs.existsSync(join(project, 'sum.js')))
    const data = await call('state')
    assert.ok(data.events.some((e) => e.type === 'file'))
    assert.equal(job.steps.filter((s) => s.session && s.tokens > 0).length, 5)
    assert.equal(
      job.steps.reduce((n, s) => n + s.tokens, 0),
      data.events.reduce((n, e) => n + (e.usage?.total || 0), 0),
    )
    console.log(
      'usage',
      job.steps.map((s) => s.tokens),
      'test',
      job.steps.at(-1).result.slice(0, 200),
    )
    await button('Принять работу').click()
    await page
      .locator('.studio b')
      .getByText('Готово', { exact: true })
      .first()
      .waitFor({ timeout: 1500 })
      .catch(() => {})
    assert.equal((await state()).status, 'Готово')
  }
  assert.deepEqual(errors, [])
  console.log('PASS')
} finally {
  await browser?.close()
  if (url && secret) {
    const job = (await call('state')).studio.jobs[0]
    if (!job || job.status !== 'В работе') await call('stop', { secret }).catch(() => {})
  }
  await delay(1800)
  if (server.exitCode === null) server.kill()
  await delay(500)
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
