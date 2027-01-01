import fs from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { DatabaseSync, backup } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
const home = homedir(),
  base = 'qwen3.5:9b',
  alias = 'qwen3.5:9b-opencode16k'
const dir = fs.mkdtempSync(
  join(home, 'Ollama-OpenCode16K-' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '-'),
)
const hash = (v) => createHash('sha256').update(v).digest('hex')
const get = async (url, body) => {
  const r = await fetch(url, {
    headers: { 'X-Monitor': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  })
  assert.ok(r.ok)
  return r.json()
}
const state = await get('http://127.0.0.1:4317/api/state')
assert.equal(state.studio.jobs.filter((j) => ['В работе', 'Остановка'].includes(j.status)).length, 0)
assert.equal((await get('http://127.0.0.1:11434/api/ps')).models.length, 0, 'Ollama busy')
const tags = await get('http://127.0.0.1:11434/api/tags')
assert.ok(tags.models.some((m) => m.name === base))
assert.ok(!tags.models.some((m) => m.name === alias), 'Alias already exists: abort creation')
const root = join(home, '.ollama', 'models', 'manifests', 'registry.ollama.ai', 'library', 'qwen3.5')
const file = join(root, '9b'),
  raw = fs.readFileSync(file),
  manifest = JSON.parse(raw)
const original = await get('http://127.0.0.1:11434/api/show', { model: base })
fs.writeFileSync(join(dir, 'base-manifest.json'), raw)
const cfg = join(home, '.config', 'opencode', 'opencode.json')
const cfgBytes = fs.readFileSync(cfg)
fs.writeFileSync(join(dir, 'opencode-before.json'), cfgBytes)
const profile = join(
  'C:/AI-Studio-Monitor',
  '.ai-studio',
  'profiles',
  '93a09767-9600-4b30-ae0d-0cdaf1de4426.toml',
)
fs.copyFileSync(profile, join(dir, 'profile-before.toml'))
const db = new DatabaseSync(join(home, '.ai-studio-monitor', 'monitor.sqlite'), { readOnly: true })
const old = {}
try {
  for (const table of ['studio_agents', 'studio_jobs', 'studio_teams']) {
    const key = table === 'studio_teams' ? 'project' : 'id'
    old[table] = Object.fromEntries(
      db
        .prepare('select ' + key + ' as id,data from ' + table + ' order by ' + key)
        .all()
        .map((row) => [row.id, hash(String(row.data))]),
    )
  }
  await backup(db, join(dir, 'monitor-before.sqlite'))
} finally {
  db.close()
}
const safeDb = new DatabaseSync(join(dir, 'monitor-before.sqlite'), { readOnly: true })
try {
  assert.equal(safeDb.prepare('pragma quick_check').get().quick_check, 'ok')
} finally {
  safeDb.close()
}
const sourceFiles = Object.fromEntries(
  fs
    .readdirSync('C:/nttcn2', { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(html|css|js|mjs)$/.test(e.name))
    .map((e) => [e.name, hash(fs.readFileSync(join('C:/nttcn2', e.name)))]),
)
const before = {
  base,
  alias,
  baseDigest: tags.models.find((m) => m.name === base).digest,
  baseManifestSha: hash(raw),
  layers: manifest.layers.map((l) => ({ mediaType: l.mediaType, digest: l.digest, size: l.size })),
  parameters: original.parameters,
  details: original.details,
  capabilities: original.capabilities,
  openCodeConfigSha: hash(cfgBytes),
  profileSha: hash(fs.readFileSync(profile)),
  old,
  sourceFiles,
  studioPid: (await get('http://127.0.0.1:4317/api/health')).pid,
  cacheType: process.env.OLLAMA_KV_CACHE_TYPE,
}
fs.writeFileSync(join(dir, 'before.json'), JSON.stringify(before, null, 2))
fs.writeFileSync(join(dir, 'Modelfile'), 'FROM ' + base + '\nPARAMETER num_ctx 16384\n')
console.log('BACKUP', dir)
assert.equal((await get('http://127.0.0.1:11434/api/ps')).models.length, 0, 'Ollama busy before create')
const create = spawnSync('ollama', ['create', alias, '-f', join(dir, 'Modelfile')], {
  cwd: dir,
  windowsHide: true,
  stdio: 'inherit',
})
assert.equal(create.status, 0, 'Alias create failed')
const aliasRaw = fs.readFileSync(
  join(home, '.ollama', 'models', 'manifests-v2', 'ollama.com', 'library', 'qwen3.5', '9b-opencode16k'),
)
const aliasManifest = JSON.parse(aliasRaw)
const weights = (m) =>
  m.layers
    .filter((l) => /model|projector|adapter/i.test(l.mediaType))
    .map((l) => ({ mediaType: l.mediaType, digest: l.digest, size: l.size }))
assert.deepEqual(weights(aliasManifest), weights(manifest))
assert.equal(hash(fs.readFileSync(file)), before.baseManifestSha)
const aliasInfo = await get('http://127.0.0.1:11434/api/show', { model: alias })
assert.match(aliasInfo.parameters, /^num_ctx\s+16384$/m)
const afterTags = await get('http://127.0.0.1:11434/api/tags')
assert.equal(afterTags.models.find((m) => m.name === base).digest, before.baseDigest)
const report = {
  dir,
  alias,
  baseDigest: before.baseDigest,
  aliasDigest: afterTags.models.find((m) => m.name === alias).digest,
  parameters: aliasInfo.parameters,
  weightsIdentical: true,
  baseManifestUnchanged: true,
  baseParametersUnchanged:
    (await get('http://127.0.0.1:11434/api/show', { model: base })).parameters === original.parameters,
  baseDetails: original.details,
  aliasDetails: aliasInfo.details,
  cacheType: process.env.OLLAMA_KV_CACHE_TYPE,
}
fs.writeFileSync(join(dir, 'alias-created.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
