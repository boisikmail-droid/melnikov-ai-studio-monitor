import { chromium } from 'playwright'
import fs from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const root = fs.realpathSync(process.argv[2] || '')
assert.equal(dirname(root), fs.realpathSync(homedir()))
assert.ok(basename(root).startsWith('Studio-OpenCode16K-QA-'))
const project = join(root, 'snake'),
  report = JSON.parse(fs.readFileSync(join(root, 'report.json')))
assert.equal(report.status, 'На проверке')
const hash = (value) => createHash('sha256').update(value).digest('hex')
const initial = Object.fromEntries(report.files.map((f) => [f.name, f.sha256]))
for (const [file, digest] of Object.entries(initial))
  assert.equal(hash(fs.readFileSync(join(project, file))), digest)
assert.deepEqual(Object.keys(initial).sort(), ['index.html', 'script.js', 'styles.css'])
const script = fs.readFileSync(join(project, 'script.js'), 'utf8')
assert.ok(
  !/\b(?:fetch|XMLHttpRequest|WebSocket|eval)\s*\(|\bnew\s+Function\s*\(|https?:\/\//.test(script),
  'Not a reviewed simple local game',
)
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const checks = [],
  errors = [],
  dialogs = [],
  external = []
const check = (name, ok) => {
  assert.ok(ok, name)
  checks.push(name)
}
try {
  const context = await browser.newContext({ viewport: { width: 1000, height: 800 }, offline: true })
  await context.route('**/*', (r) => {
    if (
      r
        .request()
        .url()
        .startsWith(pathToFileURL(project + '/').href)
    )
      return r.continue()
    external.push(r.request().url())
    return r.abort()
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('dialog', async (d) => {
    dialogs.push(d.message())
    await d.accept()
  })
  await page.addInitScript(() => {
    const seq = [0.55, 0.5, 0.1, 0.1]
    let i = 0
    Math.random = () => seq[i++] ?? 0.1
    let counter = 0
    const timers = new Map()
    window.setTimeout = (fn, _delay, ...args) => {
      const id = ++counter
      timers.set(id, () => fn(...args))
      return id
    }
    window.clearTimeout = (id) => timers.delete(id)
    window.__snakeTestTick = (n) => {
      for (let i = 0; i < n; i++) {
        const p = timers.entries().next().value
        if (!p) break
        timers.delete(p[0])
        p[1]()
      }
    }
  })
  await page.goto(pathToFileURL(join(project, 'index.html')).href)
  const button = page.locator('#startBtn'),
    score = page.locator('#score')
  const pixel = (x, y) =>
    page
      .locator('#gameCanvas')
      .evaluate(
        (canvas, { x, y }) =>
          Array.from(canvas.getContext('2d').getImageData(x * 20 + 5, y * 20 + 5, 1, 1).data),
        { x, y },
      )
  const head = '110,255,199,255'
  check(
    'canvas 400x400 and start button',
    (await page.locator('#gameCanvas').evaluate((c) => c.width === 400 && c.height === 400)) &&
      (await button.isEnabled()),
  )
  await button.click()
  check(
    'running and deterministic food score +10',
    (await button.isDisabled()) && (await score.innerText()) === '10',
  )
  check('snake head rendered', String(await pixel(11, 10)) === head)
  await page.keyboard.press('ArrowLeft')
  await page.evaluate(() => window.__snakeTestTick(1))
  check('reverse direction rejected', String(await pixel(12, 10)) === head)
  await page.keyboard.press('ArrowUp')
  await page.evaluate(() => window.__snakeTestTick(1))
  check('arrow changes direction', String(await pixel(12, 9)) === head)
  await page.screenshot({ path: join(root, 'browser-game.png') })
  await page.evaluate(() => window.__snakeTestTick(12))
  check(
    'wall collision reports score and stops',
    dialogs.some((s) => s.includes('10')) && (await button.isEnabled()),
  )
  await page.evaluate(() => window.__snakeTestTick(3))
  check('game over timer does not continue', dialogs.length === 1)
  await button.click()
  check('restart reset score', (await button.isDisabled()) && (await score.innerText()) === '0')
  check('no JS errors and no external network', errors.length === 0 && external.length === 0)
  await page.screenshot({ path: join(root, 'browser-restart.png') })
  await context.close()
} finally {
  await browser.close()
}
for (const [file, digest] of Object.entries(initial))
  assert.equal(hash(fs.readFileSync(join(project, file))), digest)
const result = { root, checks, errors, dialogs, external, unchanged: true }
fs.writeFileSync(join(root, 'browser-smoke.json'), JSON.stringify(result, null, 2))
console.log(JSON.stringify(result))
