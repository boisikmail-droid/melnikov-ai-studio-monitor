import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { python } from '../server/graphifyAttributes.ts'
import { createGraphify } from '../server/graphify.ts'
import { graphEnv, installed, version } from '../server/graphifyRuntime.ts'
import { snapshot } from '../server/graphifyScope.ts'
import {
  initializeGit,
  baselineCommit,
  prepareTaskBranch,
  recordTaskFile,
  commitTask,
  mergeTask,
} from '../server/gitWorkflow.ts'
import { setTimeout as delay } from 'node:timers/promises'

async function fixture(t: { after: (f: () => Promise<void>) => unknown }) {
  const base = await fs.mkdtemp(path.join(tmpdir(), 'studio-graphify-test-'))
  t.after(async () => {
    if (
      path.dirname(base) === tmpdir() &&
      path.basename(base).startsWith('studio-graphify-test-') &&
      path.relative(await fs.realpath(base), base) === ''
    )
      await fs.rm(base, { recursive: true, force: true })
  })
  const root = path.join(base, 'sample'),
    home = path.join(base, 'studio')
  await fs.mkdir(root)
  await fs.mkdir(home)
  return { root, home, base, api: createGraphify(home) }
}
test('Graphify isolates source files, skips protected paths, junctions and hardlinks; refuses large source', async (t) => {
  if (process.platform === 'win32' && !(await installed()))
    return t.skip('private runtime required for native Windows file attribute checks')
  const { root, base } = await fixture(t)
  const dest = path.join(base, 'copy'),
    outside = path.join(base, 'outside')
  await fs.mkdir(dest)
  await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, 'Else.js'), 'function shouldNotAppear() {}')
  const s = (file: string, data: string) => fs.writeFile(path.join(root, file), data)
  await s('math.js', 'export function double(n) { return n*2 }')
  await s('privateKey.js', 'export function secret(){}')
  await s('.env', 'DUMMY=DO_NOT_READ')
  await s('settings.php', '<?php echo 1;')
  await s('personal.pdf', 'private')
  await s('embedded.js', 'const api_key = "test-marker-not-a-real-credential"')
  await fs.mkdir(path.join(root, 'node_modules'))
  await s('node_modules/lib.js', 'function nope(){}')
  await fs.symlink(outside, path.join(root, 'link'), 'junction')
  await fs.link(path.join(outside, 'Else.js'), path.join(root, 'hard.js'))
  if (process.platform === 'win32') {
    const placeholder = path.join(root, 'offline.js')
    await s('offline.js', 'function neverHydrate(){}')
    execFileSync(
      python,
      [
        '-I',
        '-B',
        '-c',
        'import sys,ctypes; k=ctypes.windll.kernel32; f=sys.argv[1]; assert k.SetFileAttributesW(f,0x1000)',
        placeholder,
      ],
      { windowsHide: true },
    )
    // An offline marker on our own temporary local file exercises the native metadata gate; no cloud storage used.
  }
  assert.deepEqual((await snapshot(root, dest)).files, ['math.js'])
  assert.deepEqual(await fs.readdir(dest), ['math.js'])
  await s('tooBig.js', 'a'.repeat(256 * 1024 + 1))
  await assert.rejects(snapshot(root), /256/)
})
test('Graphify runtime env is built from allowlist without model keys, proxies or Python/project paths', () => {
  const env = graphEnv('SYNTHETIC')
  for (const key of Object.keys(env))
    assert.doesNotMatch(key, /KEY|TOKEN|PROXY|GIT_|API_|PYTHONPATH|OPENCODE/i)
  assert.equal(env.GRAPHIFY_BACKEND, 'none')
  assert.equal(env.GRAPHIFY_QUERY_LOG_DISABLE, '1')
  assert.equal(env.PATH, '')
})
test(
  'real Graphify extracts PHP/Java/JS, validates freshness, scope, safe base→task branch, content change and bounds',
  { timeout: 60000 },
  async (t) => {
    if (!(await installed())) return t.skip('pinned private Windows Graphify runtime is not installed')
    const { root, home, api } = await fixture(t),
      id = 'synthetic-A'
    await fs.mkdir(path.join(root, '.git', 'refs', 'heads'), { recursive: true })
    const head = '7'.repeat(40)
    await fs.writeFile(path.join(root, '.git', 'refs', 'heads', 'main'), head)
    await fs.writeFile(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main')
    await fs.writeFile(
      path.join(root, 'Probe.php'),
      '<?php class Probe { public function answer() { return 42; } }',
    )
    await fs.writeFile(path.join(root, 'Counter.java'), 'class Counter { int value() { return 7; } }')
    await fs.mkdir(path.join(root, 'lib'))
    const math = path.join(root, 'lib', 'math.js')
    const js = 'export function double(n) { return n*2 }\nexport function sum(x) { return double(x)+1 }\n'
    await fs.writeFile(math, js)
    assert.equal((await api.status(id, root)).state, 'missing')
    const info = await api.build(id, root)
    assert.equal(info.state, 'ready')
    assert.equal(info.files, 3)
    assert.equal(info.version, version)
    assert.ok(info.nodes! >= 8 && info.edges! >= 5)
    const ref = info.indexDigest!
    const found = await api.query(id, root, 'double', 500)
    assert.match(found.text, /lib\/math.js:1 double/)
    assert.match(found.text, /--calls \(EXTRACTED\)-->/)
    assert.ok(found.chars <= 500)
    assert.doesNotMatch(found.text, /return |studio-graphify-test-/)
    assert.match((await api.query(id, root, 'answer', 500)).text, /Probe.php:1/)
    assert.match((await api.query(id, root, 'value', 500)).text, /Counter.java:1/)
    assert.deepEqual(await api.query(id, root, 'double', 500), found)
    await assert.rejects(api.query(id, root, 'double', 999999))
    assert.equal(await api.verify('other', root, ref), false)
    assert.equal(await api.verify(id, root, ref), true)
    await fs.writeFile(path.join(root, '.git', 'refs', 'heads', 'task'), head)
    await fs.writeFile(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/task')
    assert.equal((await api.status(id, root)).state, 'stale')
    assert.equal(await api.verify(id, root, ref), false)
    const transition = { baseBranch: 'main', baseCommit: head, taskBranch: 'task' }
    assert.equal(await api.verify(id, root, ref, transition), true)
    await fs.writeFile(math, js + '\n// updated bytes\n')
    assert.equal(await api.verify(id, root, ref, transition), false)
    await assert.rejects(api.query(id, root, 'double', 500), /устарел/)
    const newer = await api.build(id, root)
    assert.notEqual(newer.indexDigest, ref)
    assert.equal((await fs.readdir(root)).includes('graphify-out'), false)
    assert.ok(!(await fs.readdir(path.join(home, 'graphify-index-v1'))).some((n) => n.startsWith('build-')))
    assert.equal((await api.status(id, root)).state, 'ready')
  },
)

test(
  'M64 real refresh only when snapshot changes, forced rebuild, actual Git commit/merge and failure preservation',
  { timeout: 90000 },
  async (t) => {
    if (!(await installed())) return t.skip('pinned private Windows Graphify runtime is not installed')
    const { root, home, api } = await fixture(t),
      id = 'synthetic-m64',
      file = path.join(root, 'sample.js')
    const initialCode = 'export function initial() { return 1 }\n'
    const updatedCode = initialCode + 'export function updated() { return initial()+1 }\n'
    initializeGit(root)
    await fs.appendFile(
      path.join(root, '.git', 'config'),
      '\n[user]\n name = Studio Graphify Fixture\n email = fixture@example.invalid\n',
    )
    await fs.writeFile(file, initialCode)
    const initialHead = baselineCommit(root, ['sample.js'], 'Initial synthetic baseline')
    const first = await api.refreshIfChanged(id, root)
    assert.equal(first.outcome, 'built')
    assert.equal(first.index.branch, 'main')
    assert.equal(first.index.head, initialHead)
    const dir = path.join(home, 'graphify-index-v1'),
      names = await fs.readdir(dir)
    assert.equal(names.length, 1)
    const indexFile = path.join(dir, names[0])
    const prior = await fs.readFile(indexFile),
      originalTime = (await fs.stat(indexFile)).mtimeMs
    await delay(30)
    const noOp = await api.refreshIfChanged(id, root)
    assert.deepEqual(noOp, { outcome: 'unchanged', index: first.index })
    assert.deepEqual(await fs.readFile(indexFile), prior)
    assert.equal((await fs.stat(indexFile)).mtimeMs, originalTime)
    // Manual Build deliberately supersedes a ready index without waiting for source changes.
    const forced = await api.build(id, root)
    assert.ok(forced.builtAt! > first.index.builtAt!)
    assert.ok((await fs.stat(indexFile)).mtimeMs > originalTime)
    const task = prepareTaskBranch(root, 'MS-abcd1234')
    const newBranch = await api.refreshIfChanged(id, root)
    assert.equal(newBranch.outcome, 'built')
    assert.equal(newBranch.index.branch, task.taskBranch)
    assert.equal(newBranch.index.head, initialHead)
    assert.notEqual(newBranch.index.indexDigest, forced.indexDigest)
    // A task changes source before Git commit; bytes, not commit only, must invalidate.
    await fs.writeFile(file, updatedCode)
    const changed = await api.refreshIfChanged(id, root)
    assert.equal(changed.outcome, 'built')
    assert.equal(changed.index.head, initialHead)
    assert.match((await api.query(id, root, 'updated', 500)).text, /sample.js:2 updated/)
    recordTaskFile(root, task, 'sample.js')
    const committed = commitTask(root, task, 'Update one synthetic function')
    const commitRefresh = await api.refreshIfChanged(id, root)
    assert.equal(commitRefresh.outcome, 'built')
    assert.equal(commitRefresh.index.head, committed)
    assert.notEqual(commitRefresh.index.indexDigest, changed.index.indexDigest)
    const merge = mergeTask(root, task, task.baseBranch, task.taskBranch)
    assert.equal(merge, committed)
    const merged = await api.refreshIfChanged(id, root)
    assert.equal(merged.outcome, 'built')
    assert.equal(merged.index.branch, 'main')
    assert.equal(merged.index.head, committed)
    assert.notEqual(merged.index.indexDigest, commitRefresh.index.indexDigest)
    const good = await fs.readFile(indexFile)
    // Automatic and manual callers share the build guard.
    const pending = api.refreshIfChanged(id, root)
    await assert.rejects(api.build(id, root))
    assert.equal((await pending).outcome, 'unchanged')
    // An inadmissible new source must NOT replace the last successful index.
    const large = path.join(root, 'large.js')
    await fs.writeFile(large, 'z'.repeat(256 * 1024 + 1))
    await assert.rejects(api.refreshIfChanged(id, root), /256/)
    await assert.rejects(api.build(id, root), /256/)
    assert.deepEqual(await fs.readFile(indexFile), good)
    assert.equal((await api.status(id, root)).state, 'stale')
    assert.equal(await api.verify(id, root, merged.index.indexDigest!), false)
    await fs.unlink(large)
    assert.equal((await api.refreshIfChanged(id, root)).outcome, 'unchanged')
    assert.deepEqual(await fs.readFile(indexFile), good)
    assert.deepEqual(await fs.readdir(dir), names)
    // Simulate an external edit just after the isolated copy was written. No timing
    // dependency or production hooks: the actual Graphify extractor still runs.
    const realWrite = fs.writeFile.bind(fs)
    let interfered = false
    const intercept = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
      const result = await realWrite(...args)
      if (
        !interfered &&
        typeof args[0] === 'string' &&
        args[0].startsWith(dir + path.sep + 'build-') &&
        args[0].endsWith(path.sep + 'src' + path.sep + 'sample.js')
      ) {
        interfered = true
        await realWrite(file, updatedCode + '\nexport function external() { return 3 }\n')
      }
      return result
    })
    try {
      await assert.rejects(api.build(id, root))
      assert.equal(interfered, true)
    } finally {
      intercept.mock.restore()
    }
    assert.deepEqual(await fs.readFile(indexFile), good)
    assert.equal((await api.status(id, root)).state, 'stale')
    assert.deepEqual(await fs.readdir(dir), names)
  },
)
