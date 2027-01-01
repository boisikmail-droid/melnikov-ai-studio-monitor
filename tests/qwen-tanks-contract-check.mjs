// Execute only the reviewed, exact-reworked scripts in this isolated rehearsal fixture.
// Never point at a production project or unreviewed output. The hashes come from the predetermined exact patches.
import fs from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
const root = process.argv[2]
assert.ok(root)
const baseline = JSON.parse(fs.readFileSync(join(root, 'report.json'), 'utf8'))
assert.equal(baseline.root, root)
const project = join(root, 'project')
const hash = (value) => createHash('sha256').update(value).digest('hex')
const reports = ['model', 'adapter'].map((mode) =>
  JSON.parse(fs.readFileSync(join(root, 'rework-' + mode + '.json'), 'utf8')),
)
const sources = reports.map((r) => {
  const code = fs.readFileSync(join(project, r.target), 'utf8')
  assert.ok(r.pass && r.exact && r.untouched && r.afterHash === hash(code))
  return code
})
assert.equal(hash(fs.readFileSync(baseline.sourcePath, 'utf8')), baseline.sourceHash)
const c = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } })
const run = (s) => vm.runInContext(s, c, { timeout: 1000 })
run('window=globalThis')
run(sources[0])
const model = JSON.parse(
  run(`JSON.stringify((function(){
var m=createTanksModel(30,30); var methods=['reset','move','shoot','tick','state'].every(k=>typeof m[k]==='function');m.reset();var initial=m.state();var result={methods,initialEnemies:initial.enemies.length,dir:[initial.player.dx,initial.player.dy],obstacles:initial.obstacles.length};m.move(-1,0);result.move=[m.state().player.x,m.state().player.y,m.state().player.dx,m.state().player.dy];m.shoot();result.bullet=[m.state().bullets[0].dx,m.state().bullets[0].dy];m.reset();var s=m.state();s.enemies.splice(0,s.enemies.length,{x:s.player.x,y:s.player.y-1.5});m.shoot();m.tick();result.hit=[m.state().score,m.state().enemies.length,m.state().bullets.length];m.reset();s=m.state();s.enemies.splice(0,s.enemies.length,{x:1,y:28.5});m.tick();result.defeat=m.state().over;m.reset();result.reset=[m.state().score,m.state().over,m.state().enemies.length];return result})())`),
)
assert.deepEqual(model, {
  methods: true,
  initialEnemies: 3,
  dir: [0, -1],
  obstacles: 10,
  move: [14, 29, -1, 0],
  bullet: [-1, 0],
  hit: [10, 0, 0],
  defeat: true,
  reset: [0, false, 3],
})
run(sources[1])
const adapter = JSON.parse(
  run(`JSON.stringify((function(){
var factory=window.createTanksModel, captured; window.createTanksModel=function(cols,rows){captured=factory(cols,rows);return captured};
var timers={},n=0;window.setInterval=function(fn){timers[++n]=fn;return n};window.clearInterval=function(id){delete timers[id]};
var count=function(){return Object.keys(timers).length}, tick=function(){Object.keys(timers).forEach(id=>timers[id]())};
var visible=false,draws=0,prevented=false;
var env={ctx:{clearRect:function(){draws++},fillRect:function(){}},cell:20,cols:30,rows:30,scoreEl:{},bestEl:{},overlay:{classList:{add:function(){visible=true},remove:function(){visible=false}}},overlayTitle:{},finalScoreEl:{}};
var game=createTanksGame(env); var result={methods:['start','stop','handleKey','isRunning','getBest'].every(k=>typeof game[k]==='function')};
game.start();result.start=[game.isRunning(),count(),draws>0,visible];game.start();result.restartTimer=count();
game.handleKey({key:'ArrowLeft',preventDefault:function(){prevented=true}});result.move=[captured.state().player.x,captured.state().player.dx];result.arrowsPreventDefault=prevented;
game.handleKey({key:' ',preventDefault:function(){prevented=true}});result.shoot=[captured.state().bullets.length,prevented];game.stop();result.stop=[game.isRunning(),count(),visible];
game.start();var s=captured.state();s.enemies.splice(0,s.enemies.length,{x:s.player.x,y:s.player.y-1.5});game.handleKey({key:' ',preventDefault:function(){}});tick();result.score=Number(env.scoreEl.textContent);s=captured.state();s.enemies.splice(0,s.enemies.length,{x:1,y:28.5});tick();result.defeat=[game.isRunning(),count(),visible,Number(env.finalScoreEl.textContent),game.getBest()];game.start();result.bestRestart=[game.getBest(),Number(env.bestEl.textContent),Number(env.scoreEl.textContent),visible,count()];game.stop();return result})())`),
)
const { arrowsPreventDefault, ...adapterCore } = adapter
assert.deepEqual(adapterCore, {
  methods: true,
  start: [true, 1, true, false],
  restartTimer: 1,
  move: [14, -1],
  shoot: [1, true],
  stop: [false, 0, false],
  score: 10,
  defeat: [false, 0, true, 10, 10],
  bestRestart: [10, 10, 0, false, 1],
})
const audit = {
  model,
  adapter,
  corePass: true,
  limitations: arrowsPreventDefault
    ? []
    : ['Стрелки/WASD двигают танк, но preventDefault вызывается только для пробела.'],
  browser: { pass: false, checks: [], errors: [] },
}
const save = () => fs.writeFileSync(join(root, 'contract-runtime.json'), JSON.stringify(audit, null, 2))
save()
console.log('VM_CONTRACT', JSON.stringify({ model, adapter }))
let browser
try {
  browser = await chromium.launch({ channel: process.env.MONITOR_BROWSER || 'msedge', headless: true })
  const context = await browser.newContext({ viewport: { width: 1000, height: 800 } })
  const prefix = pathToFileURL(project + '/').href
  await context.route('**/*', (route) =>
    route.request().url().startsWith(prefix) ? route.continue() : route.abort(),
  )
  const page = await context.newPage()
  page.on('pageerror', (err) => audit.browser.errors.push(err.message))
  page.on('console', (message) => {
    if (message.type() === 'error') audit.browser.errors.push(message.text())
  })
  await page.addInitScript(() => {
    const active = new Set()
    const set = window.setInterval.bind(window),
      clear = window.clearInterval.bind(window)
    window.setInterval = (...args) => {
      const id = set(...args)
      active.add(id)
      return id
    }
    window.clearInterval = (id) => {
      active.delete(id)
      return clear(id)
    }
    window.__qaTimerCount = () => active.size
  })
  await page.goto(pathToFileURL(join(project, 'index.html')).href)
  const check = async (label, id, title, n = 1) => {
    assert.equal(await page.locator('#' + id).evaluate((e) => e.classList.contains('active')), true)
    assert.ok((await page.locator('#title').textContent()).includes(title))
    assert.equal(await page.locator('#menu button.active').count(), 1)
    assert.equal(await page.evaluate(() => window.__qaTimerCount()), n)
    audit.browser.checks.push(label)
  }
  await check('Змейка стартует по умолчанию', 'btnSnake', 'Змейка')
  await page.locator('#btnBlocks').click()
  await check('Блоки запускаются', 'btnBlocks', 'Падающие блоки')
  await page.locator('#btnTanks').click()
  await check('Танчики запускаются', 'btnTanks', 'Танчики')
  const green = (x, y) =>
    page.evaluate(
      ([a, b]) =>
        Array.from(
          document
            .querySelector('canvas')
            .getContext('2d')
            .getImageData(a * 20 + 5, b * 20 + 5, 1, 1).data,
        ),
      [x, y],
    )
  assert.deepEqual(await green(15, 29), [76, 175, 80, 255])
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await green(14, 29), [76, 175, 80, 255])
  audit.browser.checks.push('Стрелка влево действительно перемещает зелёный танк')
  await page.keyboard.press('Space')
  audit.browser.checks.push('Пробел обработан без ошибок')
  await page.screenshot({ path: join(root, 'tanks-browser.png') })
  await page.waitForFunction(
    () => document.querySelector('#overlay').classList.contains('visible'),
    {},
    { timeout: 13000 },
  )
  assert.equal(await page.evaluate(() => window.__qaTimerCount()), 0)
  audit.browser.checks.push('Реальное поражение показало overlay и остановило таймер')
  await page.locator('#restartBtn').click()
  await check('Перезапуск после поражения', 'btnTanks', 'Танчики')
  assert.equal(await page.locator('#overlay').evaluate((e) => e.classList.contains('visible')), false)
  await page.locator('#btnSnake').click()
  await check('Переключение обратно к змейке', 'btnSnake', 'Змейка')
  await page.locator('#btnBlocks').click()
  await check('Повторное переключение на блоки', 'btnBlocks', 'Падающие блоки')
  assert.deepEqual(audit.browser.errors, [])
  audit.browser.pass = true
  audit.browser.version = browser.version()
  await context.close()
} catch (e) {
  audit.browser.failure = e.message
} finally {
  if (browser) await browser.close()
  save()
  console.log('BROWSER_CONTRACT', JSON.stringify(audit.browser))
}
assert.equal(audit.browser.pass, true)
