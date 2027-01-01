// Explicit one-time deployment of three named experimental profiles. No model runs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, resolve, dirname, basename } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { DatabaseSync, backup } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
if (!process.argv.includes('--apply')) throw Error('Explicit --apply required; no changes made.')
const repo = fileURLToPath(new URL('../', import.meta.url))
const home = resolve(process.env.MONITOR_HOME || join(homedir(), '.ai-studio-monitor'))
const dbPath = join(home, 'monitor.sqlite')
const profileDir = join(
  process.env.AI_STUDIO_ROLE_DIR ? dirname(process.env.AI_STUDIO_ROLE_DIR) : join(repo, '.ai-studio'),
  'profiles',
)
const definitions = [
  { person: 'OpenCode GPT', roleId: 'lead', provider: 'opencode-gpt', model: 'openai/gpt-6.3-astra' },
  {
    person: 'OpenCode Kimi',
    roleId: 'dev',
    provider: 'opencode-kimi',
    model: 'kimi-code-plan-global/kimi-for-coding',
  },
  {
    person: 'OpenCode Qwen',
    roleId: 'dev',
    provider: 'opencode-qwen',
    model: 'ollama/qwen3.5:9b-opencode16k',
  },
]
const hash = (value) => createHash('sha256').update(value).digest('hex')
const runtime = () => JSON.parse(fs.readFileSync(join(home, 'runtime.json'), 'utf8'))
let info = runtime()
let url = 'http://127.0.0.1:' + info.port
const request = async (route, body, control) => {
  const response = await fetch(url + '/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'X-Monitor': '1',
      'Content-Type': 'application/json',
      Origin: url,
      Connection: 'close',
      ...(control ? { 'X-Studio': control } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(100000),
  })
  const json = await response.json()
  if (!response.ok) throw Error('API ' + route + ' отказано: ' + response.status)
  return json
}
const idle = (state) =>
  assert.equal(
    state.studio.jobs.filter((j) => ['В работе', 'Остановка'].includes(j.status)).length,
    0,
    'Active jobs: deployment aborted',
  )
function snapshot(database) {
  const read = new DatabaseSync(database, { readOnly: true })
  try {
    const out = {}
    for (const table of ['studio_agents', 'studio_jobs', 'studio_teams']) {
      const key = table === 'studio_teams' ? 'project' : 'id'
      out[table] = Object.fromEntries(
        read
          .prepare('SELECT ' + key + ' AS id,data FROM ' + table + ' ORDER BY ' + key)
          .all()
          .map((row) => [row.id, hash(String(row.data))]),
      )
    }
    return out
  } finally {
    read.close()
  }
}
let beforeHealth = await request('health')
assert.equal(beforeHealth.pid, info.pid)
const beforeState = await request('state')
idle(beforeState)
for (const def of definitions) {
  const existing = beforeState.studio.agents.filter((a) => a.person === def.person)
  assert.ok(existing.length <= 1, 'Duplicate candidate ' + def.person)
  if (existing.length)
    assert.ok(
      existing[0].provider === def.provider &&
        existing[0].roleId === def.roleId &&
        existing[0].preferredModel === def.model,
      'Conflicting existing profile ' + def.person,
    )
}
let backupDir, old, oldProfiles
const resumeIndex = process.argv.indexOf('--resume')
if (resumeIndex >= 0) {
  backupDir = fs.realpathSync(process.argv[resumeIndex + 1] || '')
  assert.equal(dirname(backupDir), fs.realpathSync(homedir()))
  assert.ok(basename(backupDir).startsWith('AI-Studio-M56-Backup-'))
  const metadata = JSON.parse(fs.readFileSync(join(backupDir, 'before.json'), 'utf8'))
  assert.equal(hash(fs.readFileSync(join(backupDir, 'monitor.sqlite'))), metadata.backupSha)
  beforeHealth = metadata.health
  old = metadata.rows
  oldProfiles = metadata.profileHashes
  assert.notEqual(info.pid, beforeHealth.pid, 'Restart not yet completed; no resume')
  const now = snapshot(dbPath)
  for (const table of Object.keys(old))
    for (const [id, digest] of Object.entries(old[table]))
      assert.equal(now[table][id], digest, 'Existing row changed before resume ' + table + '/' + id)
  for (const [file, digest] of Object.entries(oldProfiles))
    assert.equal(
      hash(fs.readFileSync(join(profileDir, file))),
      digest,
      'Existing profile changed before resume',
    )
  console.log('RESUMING', backupDir, 'current PID', info.pid)
} else {
  // Consistent SQLite online backup (includes committed WAL content), not a live file copy.
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)
  backupDir = fs.mkdtempSync(join(homedir(), 'AI-Studio-M56-Backup-' + stamp + '-'))
  const backupFile = join(backupDir, 'monitor.sqlite')
  const originalDb = new DatabaseSync(dbPath, { readOnly: true })
  try {
    await backup(originalDb, backupFile)
  } finally {
    originalDb.close()
  }
  const bdb = new DatabaseSync(backupFile, { readOnly: true })
  try {
    assert.equal(bdb.prepare('PRAGMA quick_check').get().quick_check, 'ok')
  } finally {
    bdb.close()
  }
  old = snapshot(backupFile)
  const saved = join(backupDir, 'profiles')
  fs.mkdirSync(saved)
  oldProfiles = {}
  for (const entry of fs.readdirSync(profileDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.toml')) continue
    const p = join(profileDir, entry.name)
    const bytes = fs.readFileSync(p)
    fs.writeFileSync(join(saved, entry.name), bytes, { flag: 'wx' })
    oldProfiles[entry.name] = hash(bytes)
  }
  fs.writeFileSync(
    join(backupDir, 'before.json'),
    JSON.stringify(
      {
        health: beforeHealth,
        rows: old,
        profileHashes: oldProfiles,
        backupSha: hash(fs.readFileSync(backupFile)),
      },
      null,
      2,
    ),
  )
  console.log(
    'BACKUP',
    backupDir,
    'profiles',
    Object.keys(oldProfiles).length,
    'jobs',
    Object.keys(old.studio_jobs).length,
  )
  idle(await request('state'))
  const launch = (action) => {
    const res = spawnSync(process.execPath, [join(repo, 'scripts', 'launch.mjs'), action], {
      cwd: repo,
      env: { ...process.env, MONITOR_NO_BROWSER: '1' },
      windowsHide: true,
      stdio: 'inherit',
    })
    assert.equal(res.status, 0, 'Studio launcher ' + action + ' failed')
  }
  launch('stop')
  launch('start')
}
info = runtime()
url = 'http://127.0.0.1:' + info.port
const afterHealth = await request('health')
assert.equal(afterHealth.pid, info.pid)
assert.notEqual(afterHealth.pid, beforeHealth.pid)
idle(await request('state'))
const ticket = (await request('ticket', { secret: info.secret })).ticket
const control = (await request('unlock', { ticket })).control
assert.equal(typeof control, 'string')
const current = await request('state')
const added = []
for (const def of definitions) {
  idle(await request('state'))
  const existing = current.studio.agents.find((a) => a.person === def.person)
  if (existing) {
    added.push({ id: existing.id, ...def })
    continue
  }
  const { id } = await request('studio', { action: 'agent', ...def }, control)
  assert.match(id, /^agent:/)
  added.push({ id, ...def })
}
const state = await request('state')
idle(state)
for (const def of added) {
  const agent = state.studio.agents.find((a) => a.id === def.id)
  assert.ok(
    agent &&
      agent.person === def.person &&
      agent.provider === def.provider &&
      agent.preferredModel === def.model &&
      agent.roleId === def.roleId,
    'profile mismatch',
  )
  assert.equal(agent.write, def.roleId === 'dev')
}
const after = snapshot(dbPath)
for (const table of Object.keys(old)) {
  for (const [id, digest] of Object.entries(old[table]))
    assert.equal(after[table][id], digest, 'Existing row changed: ' + table + '/' + id)
}
assert.equal(Object.keys(after.studio_jobs).length, Object.keys(old.studio_jobs).length)
assert.equal(Object.keys(after.studio_teams).length, Object.keys(old.studio_teams).length)
for (const [file, digest] of Object.entries(oldProfiles))
  assert.equal(hash(fs.readFileSync(join(profileDir, file))), digest, 'Existing profile changed ' + file)
const ready = await request('studio', { action: 'checkOpenCode' }, control)
assert.ok(
  definitions.every((d) => ready.name.includes(d.model + ' · доступна')),
  'Readiness not confirmed',
)
const html = await (await fetch(url)).text()
const asset = html.match(/<script[^>]+src="([^"]+\.js)"/)?.[1]
assert.ok(asset)
const js = await (await fetch(url + asset)).text()
assert.ok(
  ['opencode-gpt', 'opencode-kimi', 'opencode-qwen'].every((id) => js.includes(id)),
  'New UI bundle absent',
)
const report = {
  backupDir,
  beforeHealth,
  afterHealth,
  added,
  ready: ready.name,
  clientAsset: asset,
  oldRowsPreserved: true,
  oldProfilesPreserved: true,
  jobCount: state.studio.jobs.length,
  profileCount: state.studio.agents.length,
}
fs.writeFileSync(join(backupDir, 'after.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
