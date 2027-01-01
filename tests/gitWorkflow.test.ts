import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { dirname, basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import {
  initializeGit,
  gitStatus,
  baselineCommit,
  prepareTaskBranch,
  recordTaskFile,
  commitTask,
  mergeTask,
  pushBranch,
} from '../server/gitWorkflow.ts'
import { createStudio } from '../server/studio.ts'
import type { createStore } from '../server/store.ts'
import type { Event } from '../shared.ts'
const gitExe = process.platform === 'win32' ? 'git.exe' : 'git'
function git(root: string, ...args: string[]) {
  return execFileSync(gitExe, args, {
    cwd: root,
    windowsHide: true,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: 10000,
  }).trim()
}
function fixture(t: TestContext, cleanup = true) {
  const parent = fs.realpathSync(tmpdir()),
    base = fs.realpathSync(fs.mkdtempSync(join(parent, 'studio-m60-git-')))
  if (cleanup)
    t.after(() => {
      if (dirname(base) === parent && basename(base).startsWith('studio-m60-git-'))
        fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    })
  return base
}
function emptyRepo(t: TestContext, cleanup = true) {
  const base = fixture(t, cleanup),
    root = join(base, 'project')
  fs.mkdirSync(root)
  initializeGit(root, true)
  git(root, 'config', '--local', 'user.name', 'Studio Fixture')
  git(root, 'config', '--local', 'user.email', 'fixture@example.invalid')
  if (gitStatus(root, true).unborn) baselineCommit(root, [], 'Initial empty fixture')
  return { base, root }
}
const until = async (fn: () => boolean) => {
  for (let i = 0; i < 1000; i++) {
    if (fn()) return
    await delay(10)
  }
  assert.fail('Timeout waiting for Git workflow')
}

test('M60 actual empty Git repository: exact task branch, verified selected commit, dirty refusal, ff-only merge', (t) => {
  const { root } = emptyRepo(t),
    initial = gitStatus(root, true)
  assert.equal(initial.kind, 'repo')
  assert.equal(initial.branch, 'main')
  assert.ok(initial.head)
  assert.equal(initial.dirty, false)
  const first = prepareTaskBranch(root, 'MS-12345678')
  assert.equal(first.baseBranch, 'main')
  assert.equal(first.baseCommit, initial.head)
  assert.equal(git(root, 'branch', '--show-current'), first.taskBranch)
  fs.writeFileSync(join(root, 'app.js'), 'export const answer=42;\n')
  recordTaskFile(root, first, 'app.js')
  fs.writeFileSync(join(root, 'extra.txt'), 'unrelated')
  assert.throws(() => commitTask(root, first, 'Task commit'), /не подтверждённые/)
  assert.equal(git(root, 'diff', '--cached', '--name-only'), '')
  fs.unlinkSync(join(root, 'extra.txt'))
  fs.writeFileSync(join(root, 'app.js'), 'changed externally')
  assert.throws(() => commitTask(root, first, 'Task commit'), /не подтверждённые/)
  fs.writeFileSync(join(root, 'app.js'), 'export const answer=42;\n')
  assert.throws(() => mergeTask(root, first, first.baseBranch, first.taskBranch), /чистым/)
  assert.equal(git(root, 'branch', '--show-current'), first.taskBranch)
  const commit = commitTask(root, first, 'Task commit')
  assert.equal(first.taskHead, commit)
  assert.equal(git(root, 'show', '--format=', '--name-only', 'HEAD'), 'app.js')
  assert.equal(gitStatus(root, true).dirty, false)
  const merge = mergeTask(root, first, first.baseBranch, first.taskBranch)
  assert.equal(merge, commit)
  assert.equal(git(root, 'branch', '--show-current'), 'main')
  assert.equal(git(root, 'rev-parse', first.taskBranch), commit)
  assert.equal(fs.readFileSync(join(root, 'app.js'), 'utf8'), 'export const answer=42;\n')
  const second = prepareTaskBranch(root, 'MS-87654321')
  assert.equal(second.baseCommit, commit)
  assert.notEqual(second.taskBranch, first.taskBranch)
  assert.throws(() => prepareTaskBranch(root, 'MS-12344321'), /предыдущую ветку/)
})

test('M60 actual existing nonempty/unborn directory does not commit anything until exact baseline selection; nested and unsafe config refused', (t) => {
  const base = fixture(t),
    root = join(base, 'existing')
  fs.mkdirSync(root)
  fs.writeFileSync(join(root, 'kept.txt'), 'safe fixture')
  fs.writeFileSync(join(root, '.env'), 'SYNTHETIC_SECRET_MARKER')
  initializeGit(root, true)
  git(root, 'config', '--local', 'user.name', 'Studio Fixture')
  git(root, 'config', '--local', 'user.email', 'fixture@example.invalid')
  const status = gitStatus(root, true)
  assert.equal(status.unborn, true)
  assert.ok(status.files.some((x) => x.path === 'kept.txt'))
  assert.ok(status.omitted)
  assert.ok(!JSON.stringify(status).includes('SYNTHETIC_SECRET_MARKER'))
  assert.throws(() => baselineCommit(root, [], 'No baseline'), /действительно пустом/)
  assert.throws(() => baselineCommit(root, ['.env'], 'Bad baseline'), /точный список/)
  baselineCommit(root, ['kept.txt'], 'Initial explicit baseline')
  assert.equal(git(root, 'show', '--format=', '--name-only', 'HEAD'), 'kept.txt')
  assert.equal(fs.readFileSync(join(root, '.env'), 'utf8'), 'SYNTHETIC_SECRET_MARKER')
  assert.throws(() => prepareTaskBranch(root, 'MS-abcdef12'), /чистым/)
  const child = join(root, 'nested')
  fs.mkdirSync(child)
  assert.throws(() => initializeGit(child), /вложена/)
  assert.equal(fs.existsSync(join(child, '.git')), false)
  git(root, 'config', '--local', 'filter.unsafe.clean', 'not-a-program')
  assert.equal(gitStatus(root, true).kind, 'unsafe')
  assert.throws(() => prepareTaskBranch(root, 'MS-abcdef12'), /неподтверждённые параметры/)
})

test('M60 divergent base merge refused before switching; remote attached metadata and exact non-force push stub', async (t) => {
  const { root, base } = emptyRepo(t),
    job = prepareTaskBranch(root, 'MS-a1b2c3d4')
  fs.writeFileSync(join(root, 'task.txt'), 'task bytes')
  recordTaskFile(root, job, 'task.txt')
  const taskHash = commitTask(root, job, 'Task commit')
  git(root, 'switch', 'main')
  fs.writeFileSync(join(root, 'base.txt'), 'base changes')
  git(root, 'add', '--', 'base.txt')
  git(root, 'commit', '-m', 'Fixture base divergent')
  const baseHead = git(root, 'rev-parse', 'HEAD')
  git(root, 'switch', job.taskBranch)
  assert.throws(() => mergeTask(root, job, job.baseBranch, job.taskBranch), /разошлись/)
  assert.equal(git(root, 'branch', '--show-current'), job.taskBranch)
  assert.equal(git(root, 'rev-parse', 'main'), baseHead)
  assert.equal(git(root, 'rev-parse', 'HEAD'), taskHash)
  assert.equal(fs.readFileSync(join(root, 'task.txt'), 'utf8'), 'task bytes')
  const bare = join(base, 'bare')
  fs.mkdirSync(bare)
  git(bare, 'init', '--bare')
  git(root, 'remote', 'add', 'local', bare)
  git(root, 'remote', 'add', 'ssh', 'git@example.invalid:repo/project.git')
  git(root, 'remote', 'add', 'origin', 'https://example.invalid/repo/project.git')
  const status = gitStatus(root, true)
  assert.equal(status.remoteAttached, true)
  assert.ok(status.remotes.some((r) => r.name === 'ssh' && !r.pushable))
  assert.ok(status.remotes.some((r) => r.name === 'local' && !r.pushable))
  const remote = status.remotes.find((r) => r.name === 'origin')!
  assert.equal(remote.pushable, true)
  const invocations: string[][] = []
  const stub = async (cwd: string, args: string[]) => {
    assert.equal(cwd, root)
    invocations.push(args)
  }
  await assert.rejects(
    pushBranch(
      root,
      { remote: 'origin', branch: job.taskBranch, head: taskHash, remoteUrl: remote.url },
      stub,
    ),
    /сначала объедините/i,
  )
  git(root, 'switch', 'main')
  const request = { remote: 'origin', branch: 'main', head: baseHead, remoteUrl: remote.url }
  await assert.rejects(pushBranch(root, { ...request, head: taskHash }, stub), /изменились/)
  await assert.rejects(
    pushBranch(root, { ...request, remoteUrl: 'https://example.invalid/other.git' }, stub),
    /HTTPS push-адрес/,
  )
  await assert.rejects(pushBranch(root, { ...request, remote: 'ssh' }, stub), /HTTPS push-адрес/)
  assert.equal(invocations.length, 0)
  await pushBranch(root, request, stub)
  assert.deepEqual(invocations, [
    [
      'push',
      '--porcelain',
      '--no-verify',
      'https://example.invalid/repo/project.git',
      baseHead + ':refs/heads/main',
    ],
  ])
  assert.ok(!invocations.flat().some((a) => a.includes('force')))
  await assert.rejects(
    pushBranch(root, request, async () => {
      throw Error('fixture auth unavailable')
    }),
    /auth unavailable/,
  )
  assert.equal(git(root, 'rev-parse', 'HEAD'), baseHead)
})

test('M60 Studio managed job: native mock file evidence, exact commit and merge, root lock rejects second job and Git mutation; no-op merge after stop', async (t) => {
  const { root, base } = emptyRepo(t, false),
    db = new DatabaseSync(join(base, 'workflow.sqlite'))
  db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('p')")
  const old = process.env.STUDIO_OPENCODE,
    oldRole = process.env.AI_STUDIO_ROLE_DIR,
    oldPid = process.env.MOCK_OPENCODE_NO_PID
  process.env.STUDIO_OPENCODE = fileURLToPath(new URL('./fixture-opencode.mjs', import.meta.url))
  process.env.AI_STUDIO_ROLE_DIR = join(base, 'role', 'agents')
  process.env.MOCK_OPENCODE_NO_PID = '1'
  const events: Event[] = [],
    p = { id: 'p', path: root, git: true, gitWorkflow: true }
  const studio = createStudio(
    {
      db,
      projects: new Map([['p', p]]),
      emit: (_: string, e: Event) => events.push(e),
    } as unknown as ReturnType<typeof createStore>,
    () => {},
    async () => {
      assert.fail('legacy')
    },
    async () => '',
    true,
    true,
  )
  t.after(() => {
    studio.close()
    db.close()
    for (const [k, v] of [
      ['STUDIO_OPENCODE', old],
      ['AI_STUDIO_ROLE_DIR', oldRole],
      ['MOCK_OPENCODE_NO_PID', oldPid],
    ] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    const parent = fs.realpathSync(tmpdir())
    if (dirname(base) === parent && basename(base).startsWith('studio-m60-git-'))
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  })
  const worker = (
    studio.command({
      action: 'agent',
      roleId: 'dev',
      provider: 'opencode',
      model: 'openai/alternate',
      person: 'Git writer',
    }) as { id: string }
  ).id
  const reader = (
    studio.command({
      action: 'agent',
      roleId: 'lead',
      provider: 'opencode',
      model: 'openai/alternate',
      person: 'Git read',
    }) as { id: string }
  ).id
  studio.saveTeam('p', [worker, reader])
  const create = (desc: string, agent = worker) =>
    (
      studio.command({
        action: 'create',
        project: 'p',
        roles: [agent],
        provider: 'opencode',
        title: 'Fixture',
        description: desc,
        mode: 'ECO',
      }) as { id: string }
    ).id
  const jobId = create('[oc-write]')
  let job = () => studio.snapshot().jobs.find((j) => j.id === jobId)!
  assert.equal(job().git, undefined)
  studio.command({ action: 'run', id: jobId, confirm: true })
  await until(() => job().status === 'На проверке')
  assert.ok(job().git?.files?.some((f) => f.path === 'app.js'))
  assert.ok(job().git?.taskBranch)
  assert.throws(() => studio.command({ action: 'deleteJob', id: jobId, confirm: true }), /Merge/)
  assert.throws(() => studio.assertRemovable('p'), /Merge/)
  await studio.gitCommand({
    action: 'commit',
    project: 'p',
    job: jobId,
    message: 'Fixture task',
    confirm: true,
  })
  assert.ok(job().git?.commits?.length)
  await studio.gitCommand({
    action: 'merge',
    project: 'p',
    job: jobId,
    baseBranch: job().git!.baseBranch,
    taskBranch: job().git!.taskBranch,
    confirm: true,
  })
  assert.ok(job().git?.merged)
  studio.assertRemovable('p')
  studio.command({ action: 'deleteJob', id: jobId, confirm: true })
  assert.equal(fs.readFileSync(join(root, 'app.js'), 'utf8'), 'export const answer = 42;\n')
  const hang = create('[oc-hang]', reader),
    other = create('another read', reader)
  studio.command({ action: 'run', id: hang, confirm: true })
  await until(() => events.some((e) => e.task === hang && e.type === 'start'))
  assert.throws(() => studio.command({ action: 'run', id: other, confirm: true }), /одна задача/)
  await assert.rejects(
    studio.gitCommand({ action: 'push', project: 'p', confirm: true }),
    /завершите выполняющуюся/,
  )
  studio.command({ action: 'stop', id: hang })
  const current = () => studio.snapshot().jobs.find((j) => j.id === hang)!
  await until(() => current().status === 'Прервано')
  await studio.gitCommand({
    action: 'merge',
    project: 'p',
    job: hang,
    baseBranch: current().git!.baseBranch,
    taskBranch: current().git!.taskBranch,
    confirm: true,
  })
  assert.ok(current().git?.merged)
  assert.equal(git(root, 'branch', '--show-current'), 'main')
  studio.command({ action: 'deleteJob', id: hang, confirm: true })
  studio.command({ action: 'deleteJob', id: other, confirm: true })
})
