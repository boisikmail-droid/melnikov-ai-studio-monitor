import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import {
  initializeGit,
  baselineCommit,
  prepareTaskBranch,
  recordTaskFile,
  commitTask,
  gitStatus,
  inspectTaskDiscard,
  discardTask,
} from '../server/gitWorkflow.ts'
import { createStudio } from '../server/studio.ts'
import type { createStore } from '../server/store.ts'
import type { Event, GitJobInfo, Job } from '../shared.ts'

const id = 'MS-a1b2c3d4'
function git(root: string, ...args: string[]) {
  return execFileSync(process.platform === 'win32' ? 'git.exe' : 'git', args, {
    cwd: root,
    windowsHide: true,
    encoding: 'utf8',
    timeout: 10000,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    },
  }).trim()
}
function repo(t: TestContext, baseline: Record<string, string> = {}) {
  const parent = fs.realpathSync(tmpdir()),
    base = fs.realpathSync(fs.mkdtempSync(join(parent, 'studio-m70-git-'))),
    root = join(base, 'project')
  fs.mkdirSync(root)
  for (const [file, bytes] of Object.entries(baseline)) fs.writeFileSync(join(root, file), bytes)
  initializeGit(root, false)
  git(root, 'config', '--local', 'user.name', 'Studio Fixture')
  git(root, 'config', '--local', 'user.email', 'fixture@example.invalid')
  baselineCommit(root, Object.keys(baseline), 'Fixture baseline')
  const beforeCleanup: (() => void)[] = []
  t.after(() => {
    for (const close of beforeCleanup) close()
    if (dirname(base) === parent && basename(base).startsWith('studio-m70-git-'))
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  })
  return { base, root, job: prepareTaskBranch(root, id), beforeCleanup }
}
function own(root: string, job: GitJobInfo, file: string, text: string) {
  fs.writeFileSync(join(root, file), text)
  recordTaskFile(root, job, file)
}
test('M70 actual Git: recorded untracked index and tracked modification preserved on recovery branch; clean original base without merge', (t) => {
  const { root, job } = repo(t, { 'tracked.txt': 'base\n' })
  own(root, job, 'tracked.txt', 'task edit\n')
  own(root, job, 'index.html', '<p>failed part</p>\n')
  const preview = inspectTaskDiscard(root, id, job)
  assert.equal(preview.needsCommit, true)
  assert.deepEqual(
    preview.files.map((f) => f.path),
    ['index.html', 'tracked.txt'],
  )
  assert.deepEqual(preview.committedPaths, [])
  const saved: GitJobInfo[] = []
  const result = discardTask(root, id, job, preview, (next) => saved.push(next))
  assert.equal(result.ok, true)
  assert.equal(git(root, 'branch', '--show-current'), 'main')
  assert.equal(git(root, 'rev-parse', 'main'), job.baseCommit)
  assert.equal(git(root, 'rev-parse', job.taskBranch), result.recoveryCommit)
  assert.equal(git(root, 'show', result.recoveryCommit + ':index.html'), '<p>failed part</p>')
  assert.equal(git(root, 'show', result.recoveryCommit + ':tracked.txt'), 'task edit')
  assert.equal(fs.readFileSync(join(root, 'tracked.txt'), 'utf8'), 'base\n')
  assert.equal(fs.existsSync(join(root, 'index.html')), false)
  assert.equal(gitStatus(root, true).dirty, false)
  assert.equal(saved[0].discardPending?.phase, 'prepared')
  assert.equal(saved[1].discardPending?.phase, 'ready')
  assert.equal(job.discardPending, undefined)
  // After safe switch but before card deletion, a fresh explicit preview can
  // finish exactly the saved operation, with no second recovery commit.
  const after = inspectTaskDiscard(root, id, saved[1])
  assert.equal(after.recoveryReady, true)
  assert.equal(after.currentBranch, 'main')
  assert.deepEqual(
    discardTask(root, id, saved[1], after, () => assert.fail('duplicate persist')),
    result,
  )
  const next = prepareTaskBranch(root, 'MS-11223344')
  assert.equal(next.baseCommit, job.baseCommit)
})
test('M70 actual Git: previous confirmed clean task commit stays as recovery ref, no empty commit', (t) => {
  const { root, job } = repo(t)
  own(root, job, 'index.html', '<p>already committed</p>\n')
  const head = commitTask(root, job, 'Prior task')
  const preview = inspectTaskDiscard(root, id, job)
  assert.equal(preview.needsCommit, false)
  assert.deepEqual(preview.committedPaths, [{ path: 'index.html', status: 'A' }])
  const result = discardTask(root, id, job, preview, () => {})
  assert.equal(result.recoveryCommit, head)
  assert.equal(git(root, 'rev-parse', 'main'), job.baseCommit)
  assert.equal(git(root, 'rev-parse', job.taskBranch), head)
  assert.equal(fs.existsSync(join(root, 'index.html')), false)
})
test('M70 clean failed branch with previously recorded file already removed: preserves branch, no recovery commit', (t) => {
  const { root, job } = repo(t)
  own(root, job, 'index.html', '<p>old partial file</p>\n')
  fs.unlinkSync(join(root, 'index.html')) // simulate prior manual removal in the disposable fixture
  const preview = inspectTaskDiscard(root, id, job)
  assert.equal(preview.needsCommit, false)
  assert.deepEqual(preview.files, [])
  assert.deepEqual(preview.committedPaths, [])
  const result = discardTask(root, id, job, preview, () => {})
  assert.equal(result.recoveryCommit, job.baseCommit)
  assert.equal(git(root, 'branch', '--show-current'), 'main')
  assert.equal(git(root, 'rev-parse', job.taskBranch), job.baseCommit)
  assert.equal(fs.existsSync(join(root, 'index.html')), false)
  assert.equal(gitStatus(root, true).dirty, false)
  prepareTaskBranch(root, 'MS-11223344')
})
test('M70 refuses unknown/user-edited/staged/ignored/reparse/hidden-index/base or task ref drift and normalization', (t) => {
  {
    const { root, job } = repo(t)
    own(root, job, 'index.html', 'owned\n')
    fs.writeFileSync(join(root, 'unknown.txt'), 'user\n')
    assert.throws(() => inspectTaskDiscard(root, id, job), /не подтверждённые/)
    assert.equal(fs.readFileSync(join(root, 'unknown.txt'), 'utf8'), 'user\n')
    fs.unlinkSync(join(root, 'unknown.txt')) // disposable test fixture only
    fs.writeFileSync(join(root, 'index.html'), 'user change\n')
    assert.throws(() => inspectTaskDiscard(root, id, job), /не подтверждённые/)
    fs.writeFileSync(join(root, 'index.html'), 'owned\n')
    git(root, 'add', '--', 'index.html')
    assert.throws(() => inspectTaskDiscard(root, id, job), /индексе/)
    assert.equal(git(root, 'branch', '--show-current'), job.taskBranch)
    assert.equal(git(root, 'diff', '--cached', '--name-only'), 'index.html')
  }
  {
    const { root, job } = repo(t, { 'tracked.txt': 'base\n', '.gitignore': 'ignore.txt\n' })
    git(root, 'update-index', '--assume-unchanged', 'tracked.txt')
    assert.throws(() => inspectTaskDiscard(root, id, job), /скрытые флаги/)
    git(root, 'update-index', '--no-assume-unchanged', 'tracked.txt')
    git(root, 'update-index', '--skip-worktree', 'tracked.txt')
    assert.throws(() => inspectTaskDiscard(root, id, job), /скрытые флаги/)
    git(root, 'update-index', '--no-skip-worktree', 'tracked.txt')
    fs.writeFileSync(join(root, 'ignore.txt'), 'ignored user data\n')
    assert.throws(() => inspectTaskDiscard(root, id, job), /игнорируемые/)
    assert.equal(fs.readFileSync(join(root, 'ignore.txt'), 'utf8'), 'ignored user data\n')
  }
  {
    const { root, base, job } = repo(t)
    fs.mkdirSync(join(base, 'other'))
    fs.symlinkSync(join(base, 'other'), join(root, 'link'), 'junction')
    assert.throws(() => inspectTaskDiscard(root, id, job), /ссылка|reparse/)
    assert.equal(git(root, 'branch', '--show-current'), job.taskBranch)
  }
  {
    const { root, job } = repo(t)
    git(root, 'switch', 'main')
    fs.writeFileSync(join(root, 'base.txt'), 'new base\n')
    git(root, 'add', 'base.txt')
    git(root, 'commit', '-m', 'External base')
    const base = git(root, 'rev-parse', 'HEAD')
    git(root, 'switch', job.taskBranch)
    assert.throws(() => inspectTaskDiscard(root, id, job), /базовая ветка изменилась/)
    assert.equal(git(root, 'rev-parse', 'main'), base)
    assert.equal(git(root, 'branch', '--show-current'), job.taskBranch)
  }
  {
    const { root, job } = repo(t)
    fs.writeFileSync(join(root, 'external.txt'), 'external commit\n')
    git(root, 'add', 'external.txt')
    git(root, 'commit', '-m', 'External task commit')
    assert.throws(() => inspectTaskDiscard(root, id, job), /HEAD ветки задачи изменился/)
    assert.equal(fs.readFileSync(join(root, 'external.txt'), 'utf8'), 'external commit\n')
  }
  {
    const { root, job } = repo(t)
    git(root, 'config', '--local', 'core.autocrlf', 'true')
    own(root, job, 'index.html', '<p>a</p>\r\n')
    assert.throws(() => inspectTaskDiscard(root, id, job), /нормализация/)
    assert.equal(fs.readFileSync(join(root, 'index.html'), 'utf8'), '<p>a</p>\r\n')
    assert.equal(git(root, 'diff', '--cached', '--name-only'), '')
  }
})
test('M70 refuses external branch switch before recovery ref update and normalized clean prior bytes', (t) => {
  {
    const { root, job } = repo(t)
    own(root, job, 'index.html', 'owned\n')
    const preview = inspectTaskDiscard(root, id, job)
    assert.throws(
      () =>
        discardTask(root, id, job, preview, () => {
          git(root, 'switch', 'main')
        }),
      /ветку задачи/,
    )
    assert.equal(git(root, 'rev-parse', 'main'), job.baseCommit)
    assert.equal(git(root, 'rev-parse', job.taskBranch), job.baseCommit)
    assert.equal(fs.readFileSync(join(root, 'index.html'), 'utf8'), 'owned\n')
  }
  {
    const { root, job } = repo(t)
    own(root, job, 'index.html', 'previous commit\n')
    commitTask(root, job, 'Prior task')
    git(root, 'config', '--local', 'core.autocrlf', 'true')
    fs.writeFileSync(join(root, 'index.html'), 'previous commit\r\n')
    // Sync the index stat cache; normalized content still has the same blob.
    git(root, 'add', '--', 'index.html')
    assert.equal(git(root, 'diff', '--cached', '--name-only'), '')
    assert.equal(gitStatus(root, true).dirty, false)
    assert.throws(() => inspectTaskDiscard(root, id, job), /байты сохранённого файла/)
    assert.equal(fs.readFileSync(join(root, 'index.html'), 'utf8'), 'previous commit\r\n')
  }
})
test('M70 stale preview and partial recovery persistence refuse safely; commit retained and task branch not left', (t) => {
  const { root, job } = repo(t)
  own(root, job, 'index.html', 'first\n')
  const stale = inspectTaskDiscard(root, id, job)
  own(root, job, 'index.html', 'second\n')
  assert.throws(
    () => discardTask(root, id, job, stale, () => assert.fail('stale persistence')),
    /предварительный просмотр устарел/,
  )
  const fresh = inspectTaskDiscard(root, id, job)
  let prepared: GitJobInfo | undefined
  assert.throws(
    () =>
      discardTask(root, id, job, fresh, (next) => {
        if (next.discardPending?.phase === 'prepared') prepared = next
        else throw Error('fixture durable save failed')
      }),
    /durable save failed/,
  )
  assert.ok(prepared)
  assert.equal(git(root, 'branch', '--show-current'), job.taskBranch)
  assert.equal(git(root, 'show', 'HEAD:index.html'), 'second')
  assert.notEqual(git(root, 'rev-parse', 'HEAD'), job.baseCommit)
  assert.equal(git(root, 'rev-parse', 'main'), job.baseCommit)
  assert.throws(() => inspectTaskDiscard(root, id, prepared!), /recovery commit или ветка изменились/)
})
test('M70 actual Studio card deletion is atomic; previous events retained and verified clean base supports retry after DB failure', async (t) => {
  const { root, base, job, beforeCleanup } = repo(t)
  own(root, job, 'index.html', '<p>partial</p>\n')
  const db = new DatabaseSync(join(base, 'studio.sqlite'))
  db.exec(
    "CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('p');CREATE TABLE studio_jobs(id TEXT PRIMARY KEY,project TEXT,data TEXT);CREATE TABLE events(id INTEGER PRIMARY KEY,project TEXT,data TEXT)",
  )
  const card = {
    id,
    project: 'p',
    title: 'Failed fixture',
    description: 'Partial work',
    status: 'Заблокировано',
    index: 0,
    created: '2027-01-01T00:00:00Z',
    updated: '2027-01-01T00:00:00Z',
    provider: 'opencode',
    gitManaged: true,
    git: job,
    steps: [
      {
        id: 'dev',
        name: 'Worker',
        instruction: 'write',
        provider: 'opencode',
        write: true,
        status: 'Заблокировано',
        attempt: 1,
        tokens: 130,
        files: ['index.html'],
      },
    ],
  } as Job
  db.prepare('INSERT INTO studio_jobs VALUES(?,?,?)').run(id, 'p', JSON.stringify(card))
  db.prepare('INSERT INTO events(project,data) VALUES(?,?)').run(
    'p',
    JSON.stringify({ task: id, type: 'usage', usage: { total: 130 } }),
  )
  const old = process.env.AI_STUDIO_ROLE_DIR
  process.env.AI_STUDIO_ROLE_DIR = join(base, 'role', 'agents')
  const studio = createStudio(
    {
      db,
      projects: new Map([['p', { id: 'p', path: root, git: true, gitWorkflow: true }]]),
      emit: (p: string, e: Event) =>
        db.prepare('INSERT INTO events(project,data) VALUES(?,?)').run(p, JSON.stringify(e)),
    } as unknown as ReturnType<typeof createStore>,
    () => {},
    async () => assert.fail('no model'),
    async () => '',
    true,
    true,
  )
  beforeCleanup.push(() => {
    studio.close()
    db.close()
    if (old === undefined) delete process.env.AI_STUDIO_ROLE_DIR
    else process.env.AI_STUDIO_ROLE_DIR = old
  })
  const args = { project: 'p', job: id }
  const preview = await studio.discardGitCommand({ action: 'discardPreview', ...args })
  assert.ok('revision' in preview)
  assert.equal(db.prepare('SELECT data FROM studio_jobs WHERE id=?').get(id)?.data, JSON.stringify(card))
  await assert.rejects(
    studio.discardGitCommand({ action: 'discard', ...args, revision: preview.revision }),
    /Подтвердите/,
  )
  await assert.rejects(
    studio.discardGitCommand({ action: 'discard', ...args, confirm: true, revision: 'a'.repeat(64) }),
    /устарел/,
  )
  // DB deletion failure after successful Git work: the ready marker survives,
  // card remains, branch still recoverable; retry only removes metadata.
  db.exec(
    "CREATE TRIGGER fixture_fail_delete BEFORE DELETE ON studio_jobs BEGIN SELECT RAISE(FAIL,'fixture failure'); END",
  )
  await assert.rejects(
    studio.discardGitCommand({ action: 'discard', ...args, confirm: true, revision: preview.revision }),
    /карточка не удалена/,
  )
  assert.equal(git(root, 'branch', '--show-current'), 'main')
  assert.equal(studio.snapshot().jobs.length, 1)
  assert.equal(studio.snapshot().jobs[0].git?.discardPending?.phase, 'ready')
  const recovery = git(root, 'rev-parse', job.taskBranch)
  assert.equal(git(root, 'show', recovery + ':index.html'), '<p>partial</p>')
  db.exec('DROP TRIGGER fixture_fail_delete')
  const updated = await studio.discardGitCommand({ action: 'discardPreview', ...args })
  assert.ok('revision' in updated && updated.recoveryReady)
  const result = await studio.discardGitCommand({
    action: 'discard',
    ...args,
    confirm: true,
    revision: updated.revision,
  })
  assert.ok('ok' in result && result.recoveryCommit === recovery)
  assert.equal(studio.snapshot().jobs.length, 0)
  assert.equal(db.prepare('SELECT count(*) n FROM studio_jobs').get()?.n, 0)
  const archive = JSON.parse(
    String(db.prepare('SELECT data FROM studio_git_discarded WHERE job=?').get(id)?.data),
  )
  assert.equal(archive.recoveryCommit, recovery)
  assert.equal(archive.tokens, 130)
  assert.equal(
    JSON.parse(String(db.prepare('SELECT data FROM events WHERE id=1').get()?.data)).usage.total,
    130,
  )
  await assert.rejects(studio.discardGitCommand({ action: 'discardPreview', ...args }), /Нет подтверждённой/)
})
