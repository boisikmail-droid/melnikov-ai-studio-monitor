// Apply only the user-approved existing OpenCode Qwen profile update after the isolated replay.
// Explicit --apply --backup required. No model calls, no project/team changes.
import fs from 'node:fs'
import { join, dirname, basename, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { DatabaseSync, backup } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
if (!process.argv.includes('--apply') || !process.argv.includes('--backup'))
  throw Error('Explicit --apply --backup required')
const backupDir = fs.realpathSync(process.argv[process.argv.indexOf('--backup') + 1])
assert.equal(dirname(backupDir), fs.realpathSync(homedir()))
assert.ok(basename(backupDir).startsWith('Ollama-OpenCode16K-'))
const snapshot = JSON.parse(fs.readFileSync(join(backupDir, 'before.json')))
const aliasInfo = JSON.parse(fs.readFileSync(join(backupDir, 'alias-created.json')))
assert.equal(aliasInfo.weightsIdentical, true)
const repo = fileURLToPath(new URL('../', import.meta.url)),
  home = resolve(process.env.MONITOR_HOME || join(homedir(), '.ai-studio-monitor')),
  dbPath = join(home, 'monitor.sqlite')
const profileId = 'agent:93a09767-9600-4b30-ae0d-0cdaf1de4426',
  oldModel = 'ollama/qwen3.5:9b',
  newModel = 'ollama/qwen3.5:9b-opencode16k'
const dir = join(repo, '.ai-studio', 'profiles'),
  profileFile = join(dir, profileId.slice(6) + '.toml')
const hash = (v) => createHash('sha256').update(v).digest('hex')
const cfg = join(homedir(), '.config', 'opencode', 'opencode.json')
assert.equal(hash(fs.readFileSync(cfg)), hash(fs.readFileSync(join(backupDir, 'opencode-after.json'))))
const runtime = () => JSON.parse(fs.readFileSync(join(home, 'runtime.json'), 'utf8'))
let info = runtime(),
  url = 'http://127.0.0.1:' + info.port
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
  if (!response.ok) throw Error('Studio ' + route + ' ' + response.status)
  return response.json()
}
const idle = (state) =>
  assert.equal(
    state.studio.jobs.filter((j) => ['В работе', 'Остановка'].includes(j.status)).length,
    0,
    'Active jobs: deployment aborted',
  )
const beforeHealth = await request('health'),
  beforeState = await request('state')
assert.equal(beforeHealth.pid, info.pid)
idle(beforeState)
const current = beforeState.studio.agents.find((a) => a.id === profileId)
assert.ok(current && current.provider === 'opencode-qwen' && current.preferredModel === oldModel)
assert.equal(hash(fs.readFileSync(profileFile)), snapshot.profileSha)
function rows() {
  const d = new DatabaseSync(dbPath, { readOnly: true })
  try {
    return Object.fromEntries(
      ['studio_agents', 'studio_jobs', 'studio_teams'].map((t) => [
        t,
        Object.fromEntries(
          d
            .prepare('select ' + (t === 'studio_teams' ? 'project' : 'id') + ' as id,data from ' + t)
            .all()
            .map((row) => [row.id, hash(String(row.data))]),
        ),
      ]),
    )
  } finally {
    d.close()
  }
}
const beforeRows = rows()
assert.equal(
  beforeRows.studio_jobs['MS-feb34780'],
  snapshot.old.studio_jobs['MS-feb34780'],
  'Incident changed externally; do not overwrite',
)
const profiles = () =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.toml'))
      .map((e) => [e.name, hash(fs.readFileSync(join(dir, e.name)))]),
  )
const beforeProfiles = profiles()
const d = new DatabaseSync(dbPath, { readOnly: true })
try {
  await backup(d, join(backupDir, 'monitor-deploy-before.sqlite'))
} finally {
  d.close()
}
const b = new DatabaseSync(join(backupDir, 'monitor-deploy-before.sqlite'), { readOnly: true })
try {
  assert.equal(b.prepare('pragma quick_check').get().quick_check, 'ok')
} finally {
  b.close()
}
fs.writeFileSync(
  join(backupDir, 'deploy-before.json'),
  JSON.stringify({ health: beforeHealth, rows: beforeRows, profiles: beforeProfiles }, null, 2),
)
idle(await request('state'))
const launch = (action) => {
  let r = spawnSync(process.execPath, [join(repo, 'scripts', 'launch.mjs'), action], {
    cwd: repo,
    env: { ...process.env, MONITOR_NO_BROWSER: '1' },
    windowsHide: true,
    stdio: 'inherit',
  })
  assert.equal(r.status, 0, 'Studio launcher ' + action + ' failed')
}
launch('stop')
launch('start')
info = runtime()
url = 'http://127.0.0.1:' + info.port
const afterHealth = await request('health')
assert.notEqual(afterHealth.pid, beforeHealth.pid)
assert.equal(afterHealth.pid, info.pid)
idle(await request('state'))
const ticket = (await request('ticket', { secret: info.secret })).ticket,
  control = (await request('unlock', { ticket })).control
const result = await request(
  'studio',
  {
    action: 'agent',
    id: profileId,
    person: current.person,
    roleId: current.roleId,
    provider: current.provider,
    model: newModel,
    instruction: current.instruction,
  },
  control,
)
assert.equal(result.id, profileId)
const after = await request('state')
idle(after)
const change = after.studio.agents.find((a) => a.id === profileId)
assert.deepEqual(change, { ...current, preferredModel: newModel })
const afterRows = rows()
for (const table of Object.keys(beforeRows)) {
  assert.deepEqual(Object.keys(afterRows[table]).sort(), Object.keys(beforeRows[table]).sort())
  for (const [id, digest] of Object.entries(beforeRows[table]))
    if (!(table === 'studio_agents' && id === profileId))
      assert.equal(afterRows[table][id], digest, table + ' ' + id + ' changed')
}
for (const [file, digest] of Object.entries(beforeProfiles))
  if (file !== basename(profileFile)) assert.equal(profiles()[file], digest, 'Other profile changed')
const exact = fs
  .readFileSync(join(backupDir, 'profile-before.toml'), 'utf8')
  .replace('model = "' + oldModel + '"', 'model = "' + newModel + '"')
assert.equal(fs.readFileSync(profileFile, 'utf8'), exact)
const ready = await request('studio', { action: 'checkOpenCode' }, control)
assert.match(ready.name, /ollama\/qwen3\.5:9b-opencode16k · доступна/)
const models = await request('models')
assert.deepEqual(models['opencode-qwen'], [newModel])
const report = {
  backupDir,
  beforeHealth,
  afterHealth,
  profile: profileId,
  person: change.person,
  model: change.preferredModel,
  unchangedOtherRows: true,
  unchangedOtherProfiles: true,
  unchangedIncident: true,
  jobCount: after.studio.jobs.length,
  profileCount: after.studio.agents.length,
  ready: ready.name,
  sourceSha: hash(fs.readFileSync(profileFile)),
}
fs.writeFileSync(join(backupDir, 'deploy-after.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
