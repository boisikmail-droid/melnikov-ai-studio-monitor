// Explicit local-only run, on a copy of the user's partially created game.
// No paid/cloud model, no writes to the original project or production Studio.
import fs from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
if (!process.argv.includes('--local') || !process.argv.includes('--backup'))
  throw Error('Explicit --local --backup <snapshot> required.')
const snapshotDir = fs.realpathSync(process.argv[process.argv.indexOf('--backup') + 1])
assert.equal(dirname(snapshotDir), fs.realpathSync(homedir()))
assert.ok(basename(snapshotDir).startsWith('Ollama-OpenCode16K-'))
const snapshot = JSON.parse(fs.readFileSync(join(snapshotDir, 'before.json')))
const alias = 'qwen3.5:9b-opencode16k',
  model = 'ollama/' + alias
assert.equal(snapshot.alias, alias)
const hash = (v) => createHash('sha256').update(v).digest('hex')
const prod = 'http://127.0.0.1:4317'
const prodState = async () => {
  const r = await fetch(prod + '/api/state', {
    headers: { 'X-Monitor': '1' },
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  })
  assert.ok(r.ok)
  return r.json()
}
const isActive = (s) => s.studio.jobs.some((j) => ['В работе', 'Остановка'].includes(j.status))
const ps = async () => {
  const r = await fetch('http://127.0.0.1:11434/api/ps', {
    signal: AbortSignal.timeout(3000),
    redirect: 'error',
  })
  assert.ok(r.ok)
  return (await r.json()).models
}
assert.ok(!isActive(await prodState()), 'Production Studio busy; no replay')
assert.equal((await ps()).length, 0, 'Ollama busy; no replay')
const originalDb = new DatabaseSync(join(snapshotDir, 'monitor-before.sqlite'), { readOnly: true })
const oldJob = JSON.parse(
  originalDb.prepare('select data from studio_jobs where id=?').get('MS-feb34780').data,
)
originalDb.close()
assert.equal(oldJob.steps[0].provider, 'opencode-qwen')
assert.equal(oldJob.steps[0].model, 'ollama/qwen3.5:9b')
const root = fs.mkdtempSync(join(homedir(), 'Studio-OpenCode16K-QA-'))
const project = join(root, 'snake'),
  home = join(root, 'monitor'),
  roles = join(root, 'roles'),
  codex = join(root, 'codex')
for (const d of [project, roles, codex]) fs.mkdirSync(d)
for (const name of ['index.html', 'styles.css']) {
  const bytes = fs.readFileSync(join('C:/nttcn2', name))
  assert.equal(hash(bytes), snapshot.sourceFiles[name], 'Original project changed since snapshot; no replay')
  fs.writeFileSync(join(project, name), bytes, { flag: 'wx' })
}
const originalHashes = () =>
  Object.fromEntries(
    fs
      .readdirSync('C:/nttcn2', { withFileTypes: true })
      .filter((e) => e.isFile() && /\.(html|css|js|mjs)$/.test(e.name))
      .map((e) => [e.name, hash(fs.readFileSync(join('C:/nttcn2', e.name)))]),
  )
assert.deepEqual(originalHashes(), snapshot.sourceFiles)
const free = createServer()
await new Promise((r) => free.listen(0, '127.0.0.1', r))
const port = free.address().port
await new Promise((r) => free.close(r))
const url = 'http://127.0.0.1:' + port
const log = fs.openSync(join(root, 'studio.log'), 'a')
const server = spawn(process.execPath, ['server/main.ts'], {
  env: {
    ...process.env,
    MONITOR_HOME: home,
    MONITOR_PORT: String(port),
    AI_STUDIO_ROLE_DIR: roles,
    CODEX_HOME: codex,
    STUDIO_KIMI_KEY: '',
  },
  windowsHide: true,
  stdio: ['ignore', log, log],
})
let control, info, id, job
const runtime = join(home, 'runtime.json')
const call = async (route, body, auth = true) => {
  const r = await fetch(url + '/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'X-Monitor': '1',
      'Content-Type': 'application/json',
      Origin: url,
      Connection: 'close',
      ...(auth && control ? { 'X-Studio': control } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  const result = await r.json()
  if (!r.ok) throw Error('Isolated API ' + route + ' ' + r.status + ' ' + (result.error || ''))
  return result
}
let samples = [],
  start,
  interrupted = ''
try {
  for (let i = 0; i < 200 && !fs.existsSync(runtime) && server.exitCode === null; i++) await delay(50)
  assert.ok(fs.existsSync(runtime), 'Isolated server not started')
  info = JSON.parse(fs.readFileSync(runtime, 'utf8'))
  assert.equal(info.pid, server.pid)
  assert.equal(info.port, port)
  await call('settings', { codex: false, interval: 1 })
  const { ticket } = await call('ticket', { secret: info.secret }, false)
  control = (await call('unlock', { ticket }, false)).control
  const added = await call('add', { path: project })
  const agent = (
    await call('studio', {
      action: 'agent',
      person: 'OpenCode Qwen 16K QA',
      roleId: 'dev',
      provider: 'opencode-qwen',
      model,
      instruction: oldJob.steps[0].instruction,
    })
  ).id
  await call('studio', { action: 'team', project: added.id, roles: [agent] })
  id = (
    await call('studio', {
      action: 'create',
      project: added.id,
      provider: 'opencode-qwen',
      roles: [agent],
      title: oldJob.title,
      description: oldJob.description,
      mode: oldJob.mode,
      budget: 0,
      parallelism: 1,
      finalReview: false,
    })
  ).id
  console.log(
    JSON.stringify({
      root,
      project,
      isolatedPid: info.pid,
      port,
      id,
      model,
      initialFiles: ['index.html', 'styles.css'],
    }),
  )
  assert.ok(!isActive(await prodState()), 'Production Studio busy before run')
  assert.equal((await ps()).length, 0, 'Ollama busy before run')
  start = Date.now()
  await call('studio', { action: 'run', id, confirm: true })
  const deadline = start + 11 * 60 * 1000
  for (let i = 0; Date.now() < deadline; i++) {
    await delay(1500)
    const state = await call('state')
    job = state.studio.jobs.find((j) => j.id === id)
    assert.ok(job)
    const runners = await ps()
    if (runners.length) {
      samples.push({
        at: new Date().toISOString(),
        runners: runners.map((m) => ({
          name: m.name,
          model: m.model,
          digest: m.digest,
          context_length: m.context_length,
          size: m.size,
          size_vram: m.size_vram,
        })),
      })
      const own = runners.find((m) => m.name === alias || m.model === alias)
      if (!own || runners.length > 1) {
        interrupted = 'unexpected concurrent Ollama runner'
        break
      }
      if (own.context_length !== 16384) {
        interrupted = 'actual Ollama context mismatch ' + own.context_length
        break
      }
    }
    if (!['В работе', 'Остановка'].includes(job.status)) break
    if (i % 4 === 0) {
      if (isActive(await prodState())) {
        interrupted = 'production job became active'
        break
      }
      console.log(
        JSON.stringify({
          elapsed: Math.round((Date.now() - start) / 1000),
          status: job.status,
          summary: job.steps[0].summary,
          tokens: job.steps[0].tokens,
          registeredFiles: job.steps[0].files,
          context: samples.at(-1)?.runners[0]?.context_length,
        }),
      )
    }
  }
  if (!job || ['В работе', 'Остановка'].includes(job.status)) {
    interrupted ||= 'replay deadline'
    await call('studio', { action: 'stop', id })
    for (let i = 0; i < 30; i++) {
      await delay(400)
      job = (await call('state')).studio.jobs.find((j) => j.id === id)
      if (!['В работе', 'Остановка'].includes(job.status)) break
    }
  }
  const finalState = await call('state')
  job = finalState.studio.jobs.find((j) => j.id === id)
  const events = finalState.events.filter((e) => e.task === id)
  const files = fs
    .readdirSync(project, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => ({
      name: e.name,
      bytes: fs.statSync(join(project, e.name)).size,
      sha256: hash(fs.readFileSync(join(project, e.name))),
    }))
  const originalUnchanged = JSON.stringify(originalHashes()) === JSON.stringify(snapshot.sourceFiles)
  const report = {
    root,
    project,
    id,
    model,
    originalTask: oldJob.id,
    initialFiles: ['index.html', 'styles.css'],
    initialHashes: snapshot.sourceFiles,
    originalUnchanged,
    elapsedSecs: (Date.now() - start) / 1000,
    status: job.status,
    stage: job.steps[0],
    localTokens: events.reduce((sum, e) => sum + (e.localUsage?.total || 0), 0),
    cloudUsageEvents: events.filter((e) => e.usage).length,
    actualContext: [...new Set(samples.flatMap((s) => s.runners.map((r) => r.context_length)))],
    interrupted,
    files,
    events: events.map((e) => ({
      time: e.time,
      type: e.type,
      title: e.title,
      file: e.file,
      model: e.model,
      session: e.session,
      source: e.source,
      localUsage: e.localUsage,
    })),
  }
  fs.writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 2))
  fs.writeFileSync(join(root, 'runner-samples.json'), JSON.stringify(samples, null, 2))
  console.log(
    JSON.stringify(
      {
        root,
        project,
        id,
        status: report.status,
        elapsedSecs: report.elapsedSecs,
        actualContext: report.actualContext,
        localTokens: report.localTokens,
        cloudUsageEvents: report.cloudUsageEvents,
        files,
        originalUnchanged,
        interrupted,
        error: job.error,
      },
      null,
      2,
    ),
  )
  assert.equal(report.cloudUsageEvents, 0)
  assert.ok(originalUnchanged)
  assert.ok(report.actualContext.includes(16384), 'no actual 16K runner observed')
} finally {
  fs.writeFileSync(join(root, 'runner-samples.json'), JSON.stringify(samples, null, 2))
  if (info && server.exitCode === null) {
    try {
      if (id) {
        const j = (await call('state')).studio.jobs.find((j) => j.id === id)
        if (j && ['В работе', 'Остановка'].includes(j.status)) {
          await call('studio', { action: 'stop', id })
          for (let i = 0; i < 30; i++) {
            await delay(400)
            const s = (await call('state')).studio.jobs.find((j) => j.id === id)
            if (!['В работе', 'Остановка'].includes(s.status)) break
          }
        }
      }
      const exited = once(server, 'exit')
      await call('stop', { secret: info.secret }, false)
      await Promise.race([exited, delay(2500)])
    } catch (e) {
      console.error('Isolated cleanup:', e.message)
    }
  }
  if (server.exitCode === null) server.kill()
  fs.closeSync(log)
}
