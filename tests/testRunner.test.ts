import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import {
  acceptanceAvailable,
  acceptanceTestPath,
  validateAcceptance,
  runAcceptance,
} from '../server/testRunner.ts'
import { parseAcceptance, snapshotAssets } from '../server/testRunnerScope.ts'

const suite = (
  cases: unknown[] = [
    {
      id: 'start',
      steps: [
        { action: 'expectVisible', selector: '#start' },
        { action: 'fill', selector: '#name', value: 'Studio' },
        { action: 'click', selector: '#start' },
        { action: 'expectText', selector: '#status', text: 'Hello Studio' },
        { action: 'expectValue', selector: '#name', value: 'Studio' },
        { action: 'expectCount', selector: '#status', count: 1 },
      ],
    },
    {
      id: 'keyboard',
      steps: [
        { action: 'expectText', selector: '#status', text: 'Ready' },
        { action: 'press', key: 'ArrowRight' },
        { action: 'expectText', selector: '#status', text: 'Moved' },
      ],
    },
  ],
) => ({ version: 1, profile: 'html-js-v1', entry: 'index.html', cases })

function fixture(t: import('node:test').TestContext, contents = suite()) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'studio-acceptance-fixture-')))
  t.after(() => {
    const rel = path.relative(fs.realpathSync(tmpdir()), fs.realpathSync(root))
    if (!rel.startsWith('..') && !path.isAbsolute(rel) && /^studio-acceptance-fixture-[^\\/]+$/.test(rel))
      fs.rmSync(root, { force: true, recursive: true })
  })
  fs.mkdirSync(path.join(root, 'tests'))
  fs.writeFileSync(path.join(root, acceptanceTestPath), JSON.stringify(contents))
  return root
}
const html =
  '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><input id="name"><button id="start">Start</button><p id="status">Ready</p><script src="script.js"></script>'
const script =
  "document.querySelector('#start').onclick=()=>document.querySelector('#status').textContent='Hello '+document.querySelector('#name').value; document.addEventListener('keydown',e=>{if(e.key==='ArrowRight')document.querySelector('#status').textContent='Moved'})"
function app(root: string, js = script) {
  fs.writeFileSync(path.join(root, 'index.html'), html)
  fs.writeFileSync(path.join(root, 'style.css'), '#status { color: green }')
  fs.writeFileSync(path.join(root, 'script.js'), js)
}
const signal = () => new AbortController().signal

test('M71 schema is closed, no empty tests, no executable test commands, strict paths/selectors', () => {
  assert.equal(parseAcceptance(JSON.stringify(suite())).cases.length, 2)
  for (const invalid of [
    { ...suite(), cases: [] },
    { ...suite(), entry: '../index.html' },
    { ...suite(), entry: 'C:/index.html' },
    { ...suite(), entry: 'tests/helper.js' },
    { ...suite(), shell: 'node' },
    suite([{ id: 'x', steps: [{ action: 'eval', code: 'process.exit()' }] }]),
    suite([{ id: 'x', steps: [{ action: 'click', selector: '#start' }] }]),
    suite([{ id: 'x', steps: [{ action: 'expectVisible', selector: 'css=#x >> text=secret' }] }]),
    suite([{ id: 'x', steps: [{ action: 'expectCount', selector: '#x', count: -1 }] }]),
  ])
    assert.throws(() => parseAcceptance(JSON.stringify(invalid)))
})

test('M71 absent entry is a real red baseline; changed test hash blocks', async (t) => {
  const root = fixture(t)
  const approved = validateAcceptance(root)
  assert.equal(approved.count, 2)
  const red = await runAcceptance(root, approved.sha256, signal())
  assert.equal(red.status, 'failed')
  assert.equal(red.checks[0].id, 'entry-missing')
  assert.match(red.fingerprint || '', /^[a-f0-9]{64}$/)
  assert.equal((await runAcceptance(root, 'a'.repeat(64), signal())).status, 'blocked')
})

test('M71 virtual snapshot denies protected source and links, cannot serve test code', (t) => {
  const root = fixture(t)
  app(root)
  fs.writeFileSync(path.join(root, 'api-key.js'), 'SYNTHETIC_PROTECTED_DATA')
  fs.writeFileSync(path.join(root, 'tests', 'arbitrary.js'), 'SYNTHETIC_TEST_CODE')
  const snapshot = snapshotAssets(root)
  assert.equal(snapshot.assets.size, 3)
  assert.ok([...snapshot.assets.keys()].every((url) => url.startsWith('https://studio-acceptance.invalid/')))
  assert.doesNotMatch(JSON.stringify([...snapshot.assets.keys()]), /api-key|arbitrary/)
  fs.linkSync(path.join(root, 'script.js'), path.join(root, 'other.js'))
  assert.throws(() => snapshotAssets(root))
})

test('M71 manifest may not be a hard link', (t) => {
  const root = fixture(t)
  fs.linkSync(path.join(root, acceptanceTestPath), path.join(root, 'copied.json'))
  assert.throws(() => validateAcceptance(root))
})

test(
  'M71 real sandboxed Edge runs HTML/CSS/JS and independent deterministic checks',
  { skip: !acceptanceAvailable() },
  async (t) => {
    const root = fixture(t)
    app(root)
    const approved = validateAcceptance(root)
    const result = await runAcceptance(root, approved.sha256, signal())
    assert.equal(result.status, 'passed', JSON.stringify(result))
    assert.deepEqual(
      result.checks.map((c) => [c.id, c.status]),
      [
        ['start', 'passed'],
        ['keyboard', 'passed'],
      ],
    )
    fs.writeFileSync(path.join(root, 'script.js'), 'document.querySelector("#start").onclick=()=>{};')
    const failed = await runAcceptance(root, approved.sha256, signal())
    assert.equal(failed.status, 'failed', JSON.stringify(failed))
    assert.match(failed.fingerprint || '', /^[a-f0-9]{64}$/)
    assert.deepEqual(
      failed.checks.map((c) => c.status),
      ['failed', 'failed'],
    )
    const repeated = await runAcceptance(root, approved.sha256, signal())
    assert.equal(repeated.fingerprint, failed.fingerprint)
  },
)

test(
  'M71 real Edge is offline even for ambient localhost; CSP, WebRTC and WebSocket requests blocked',
  { skip: !acceptanceAvailable() },
  async (t) => {
    let hits = 0
    const spy = createServer((_, res) => {
      hits++
      res.end('SYNTHETIC_LOCAL_ONLY')
    })
    spy.on('upgrade', (_req, socket) => {
      hits++
      socket.destroy()
    })
    await new Promise<void>((resolve) => spy.listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise<void>((resolve) => spy.close(() => resolve())))
    const addr = spy.address()
    assert.ok(addr && typeof addr !== 'string')
    const endpoint = 'http://127.0.0.1:' + addr.port
    const root = fixture(
      t,
      suite([{ id: 'isolation', steps: [{ action: 'expectText', selector: '#status', text: 'isolated' }] }]),
    )
    app(
      root,
      "if(typeof require==='undefined'&&typeof process==='undefined'&&typeof RTCPeerConnection==='undefined'&&typeof WebTransport==='undefined'){document.querySelector('#status').textContent='isolated'}",
    )
    const approved = validateAcceptance(root)
    assert.equal((await runAcceptance(root, approved.sha256, signal())).status, 'passed')
    fs.writeFileSync(
      path.join(root, 'script.js'),
      "fetch('" +
        endpoint +
        "/private').catch(()=>{}); new Image().src='" +
        endpoint +
        "/pixel'; try{new WebSocket('ws://127.0.0.1:" +
        addr.port +
        "/socket')}catch{}; document.querySelector('#status').textContent='isolated';",
    )
    const result = await runAcceptance(root, approved.sha256, signal())
    assert.equal(result.status, 'blocked', JSON.stringify(result))
    assert.equal(hits, 0)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|SYNTHETIC_LOCAL_ONLY|127\.0\.0\.1/)
  },
)

test('M71 cancellation and snapshot source limits fail closed', async (t) => {
  const root = fixture(t)
  app(root)
  const approved = validateAcceptance(root)
  const ctrl = new AbortController()
  ctrl.abort()
  assert.equal((await runAcceptance(root, approved.sha256, ctrl.signal)).status, 'blocked')
  fs.writeFileSync(path.join(root, 'script.js'), ' '.repeat(512 * 1024 + 1))
  assert.equal((await runAcceptance(root, approved.sha256, signal())).status, 'blocked')
})

test(
  'M71 cancellation during busy renderer is bounded and returns no accepted result',
  { skip: !acceptanceAvailable() },
  async (t) => {
    const root = fixture(
      t,
      suite([{ id: 'busy', steps: [{ action: 'expectText', selector: '#status', text: 'Ready' }] }]),
    )
    app(root, 'while(true) {}')
    const approved = validateAcceptance(root)
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 4500)
    const started = Date.now()
    try {
      const result = await runAcceptance(root, approved.sha256, ctrl.signal)
      assert.equal(result.status, 'blocked', JSON.stringify(result))
      assert.ok(Date.now() - started < 15000, 'Cancellation did not close the browser in time')
    } finally {
      clearTimeout(timer)
    }
  },
)
