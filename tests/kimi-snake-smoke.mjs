// Rehearsal of the already written, manually reviewed MS-cb829de9 output. No model calls.
// Copies only the eight static game assets. Do not execute arbitrary unreviewed sources.
import fs from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { Script } from 'node:vm'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
const source = process.argv[2]
assert.ok(source, 'Pass reviewed snake project directory')
const assets = [
  'index.html',
  'css/styles.css',
  'js/ui.js',
  'js/games.js',
  'js/input.js',
  'js/snake.js',
  'js/blocks.js',
  'js/app.js',
]
const root = fs.realpathSync(fs.mkdtempSync(join(homedir(), 'AI-Studio-QA-Kimi-')))
const copy = join(root, 'project')
fs.mkdirSync(copy)
const hash = (v) => createHash('sha256').update(v).digest('hex')
const snapshot = () =>
  Object.fromEntries(
    assets.map((file) => {
      const p = join(source, file)
      return [
        file,
        {
          sha256: hash(fs.readFileSync(p)),
          bytes: fs.statSync(p).size,
          mtime: fs.statSync(p).mtime.toISOString(),
        },
      ]
    }),
  )
const original = snapshot()
for (const file of assets) {
  const p = join(copy, file)
  fs.mkdirSync(dirname(p), { recursive: true })
  fs.copyFileSync(join(source, file), p)
  assert.equal(hash(fs.readFileSync(p)), original[file].sha256)
  if (file.endsWith('.js')) new Script(fs.readFileSync(p, 'utf8'), { filename: file })
}
const html = fs.readFileSync(join(copy, 'index.html'), 'utf8')
assert.deepEqual(
  [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((x) => x[1]),
  assets.slice(2),
)
assert.match(html, /<link rel="stylesheet" href="css\/styles.css">/)
assert.ok(html.includes('id="btnTanks"'))
const result = {
  root,
  copy,
  source,
  original,
  scriptSyntax: 'PASS',
  paths: 'PASS',
  checks: [],
  errors: [],
  deniedRequests: 0,
  pass: false,
}
const save = () => {
  result.sourceUnchanged = JSON.stringify(original) === JSON.stringify(snapshot())
  fs.writeFileSync(join(root, 'browser-smoke.json'), JSON.stringify(result, null, 2))
}
console.log('QA_WORKSPACE', root)
let browser
try {
  browser = await chromium.launch({ channel: process.env.MONITOR_BROWSER || 'msedge', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 } })
  const prefix = pathToFileURL(copy + '/').href
  await ctx.route('**/*', (route) => {
    if (route.request().url().startsWith(prefix)) return route.continue()
    result.deniedRequests++
    return route.abort()
  })
  const page = await ctx.newPage()
  page.on('pageerror', (err) => result.errors.push(err.message))
  page.on('console', (message) => {
    if (message.type() === 'error') result.errors.push(message.text())
  })
  await page.addInitScript(() => {
    const timers = new Map(),
      si = window.setInterval.bind(window),
      ci = window.clearInterval.bind(window)
    window.setInterval = (callback, delay, ...args) => {
      const id = si(callback, delay, ...args)
      timers.set(id, delay)
      return id
    }
    window.clearInterval = (id) => {
      timers.delete(id)
      return ci(id)
    }
    window.__qaTimers = () => [...timers.values()]
    window.__qaHead = () => {
      const c = document.querySelector('canvas').getContext('2d')
      for (let y = 0; y < 30; y++)
        for (let x = 0; x < 30; x++) {
          const [r, g, b] = c.getImageData(x * 20 + 5, y * 20 + 5, 1, 1).data
          if (r === 127 && g === 255 && b === 127) return [x, y]
        }
      return null
    }
    window.__qaBlocks = () => {
      const c = document.querySelector('canvas').getContext('2d'),
        colors = [
          '231,76,60',
          '52,152,219',
          '46,204,113',
          '241,196,15',
          '155,89,182',
          '230,126,34',
          '26,188,156',
        ],
        cells = []
      for (let y = 0; y < 30; y++)
        for (let x = 0; x < 30; x++) {
          const p = Array.from(c.getImageData(x * 20 + 5, y * 20 + 5, 1, 1).data)
            .slice(0, 3)
            .join(',')
          if (colors.includes(p)) cells.push([x, y])
        }
      return cells
    }
  })
  await page.goto(pathToFileURL(join(copy, 'index.html')).href)
  const checkGame = async (label, id, expected, delay) => {
    assert.equal(await page.locator('#' + id).evaluate((e) => e.classList.contains('active')), true)
    assert.ok((await page.locator('#title').textContent()).includes(expected))
    assert.equal(await page.locator('#menu button.active').count(), 1)
    assert.deepEqual(await page.evaluate(() => window.__qaTimers()), [delay])
    result.checks.push(label)
  }
  await checkGame('Змейка автозапускается, один timer 120 ms', 'btnSnake', 'Змейка', 120)
  assert.equal(await page.locator('#scoreValue').textContent(), '0')
  const head = await page.evaluate(() => window.__qaHead())
  assert.ok(head, 'Snake head not drawn')
  await page.keyboard.press('ArrowUp')
  await page.waitForFunction(
    (h) => {
      const p = window.__qaHead()
      return p && p[1] < h[1]
    },
    head,
    { timeout: 1500 },
  )
  result.checks.push('Змейка реагирует на ArrowUp, координаты головы меняются')
  await page.screenshot({ path: join(root, 'snake.png') })
  await page.locator('#btnBlocks').click()
  await checkGame(
    'Падающие блоки запускаются, старый таймер исчез, один 500 ms',
    'btnBlocks',
    'Падающие блоки',
    500,
  )
  const start = await page.evaluate(() => window.__qaBlocks())
  assert.ok(start.length > 0)
  await page.keyboard.press('ArrowLeft')
  const moved = await page.evaluate(() => window.__qaBlocks())
  assert.equal(Math.min(...moved.map((p) => p[0])), Math.min(...start.map((p) => p[0])) - 1)
  result.checks.push('Блок действительно передвинулся влево')
  await page.keyboard.press('Space')
  const bottom = await page.evaluate(() => window.__qaBlocks())
  assert.ok(Math.max(...bottom.map((p) => p[1])) >= 27)
  result.checks.push('Пробел сбрасывает блок вниз')
  await page.screenshot({ path: join(root, 'blocks.png') })
  await page.locator('#btnSnake').click()
  await checkGame('Переключение обратно к змейке, один таймер', 'btnSnake', 'Змейка', 120)
  await page.locator('#btnTanks').click()
  await checkGame(
    'Танчики остаются неактивной заглушкой, как предусмотрено планом',
    'btnSnake',
    'Змейка',
    120,
  )
  await page.waitForFunction(
    () => document.querySelector('#overlay').classList.contains('visible'),
    {},
    { timeout: 8000 },
  )
  assert.deepEqual(await page.evaluate(() => window.__qaTimers()), [])
  result.checks.push('Реальное поражение змейки показывает overlay и останавливает таймер')
  await page.locator('#restartBtn').click()
  await checkGame('Перезапуск после поражения, снова один timer', 'btnSnake', 'Змейка', 120)
  assert.equal(await page.locator('#overlay').evaluate((e) => e.classList.contains('visible')), false)
  await page.locator('#btnBlocks').click()
  await checkGame('Повторное переключение на блоки', 'btnBlocks', 'Падающие блоки', 500)
  assert.deepEqual(result.errors, [])
  assert.equal(result.deniedRequests, 0)
  result.pass = true
  result.browserVersion = browser.version()
  await ctx.close()
} catch (e) {
  result.failure = e.message
} finally {
  if (browser) await browser.close()
  save()
  console.log(
    'SMOKE_RESULT',
    JSON.stringify({
      root,
      pass: result.pass,
      checks: result.checks,
      errors: result.errors,
      failure: result.failure,
      browser: result.browserVersion,
      sourceUnchanged: result.sourceUnchanged,
    }),
  )
}
assert.equal(result.pass, true)
assert.equal(result.sourceUnchanged, true)
