import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Job, Project } from '../shared.ts'
import {
  newGitTaskReason,
  taskGitReason,
  branchState,
  gitRevision,
  type GitProjectStatus,
  type GitJob,
} from '../client/gitStatus.ts'

const project = { id: 'p', gitWorkflow: true } as Project
const ready: GitProjectStatus = {
  enabled: true,
  kind: 'repo',
  branch: 'main',
  head: 'base',
  unborn: false,
  dirty: false,
  staged: false,
  remoteAttached: false,
  remotes: [],
  files: [],
  active: false,
}
const baseJob: Job = {
  id: 'MS-1',
  project: 'p',
  status: 'На проверке',
  steps: [],
  title: 'fixture',
  description: 'fixture',
  created: '2026-12-29T00:00:00Z',
  updated: '2026-12-29T00:00:00Z',
  index: 0,
  gitManaged: true,
}
const task: GitJob = {
  ...baseJob,
  git: {
    baseBranch: 'main',
    baseCommit: 'base',
    taskBranch: 'studio/MS-1',
    taskHead: 'base',
    files: [{ path: 'app.js', sha256: 'hash' }],
  },
}
test('New Git task gating preserves old card history; rejects unknown, dirty/unborn, and concurrent branch', () => {
  assert.match(newGitTaskReason({ id: 'p' } as Project, [], undefined), /Включите Git/)
  assert.match(newGitTaskReason(project, [], undefined), /Не подтверждён/)
  assert.equal(newGitTaskReason(project, [], ready), '')
  assert.match(newGitTaskReason(project, [], { ...ready, unborn: true }), /начальный коммит/)
  assert.match(newGitTaskReason(project, [], { ...ready, dirty: true }), /незакоммиченные/)
  assert.match(newGitTaskReason(project, [{ ...baseJob, status: 'В работе' }], ready), /уже выполняется/)
  assert.match(newGitTaskReason(project, [task], ready), /Завершите Git-ветку/)
  assert.equal(
    newGitTaskReason(
      project,
      [{ ...task, git: { ...task.git!, merged: { hash: 'merge', time: '2026-12-29' } } }],
      ready,
    ),
    '',
  )
})
test('Commit/merge UI guard rejects active, staged, conflicts, unexpected files and mismatched branch', () => {
  const clean = { ...ready, branch: 'studio/MS-1' }
  const work = { ...clean, dirty: true, files: [{ path: 'app.js', status: ' M' }] }
  assert.equal(taskGitReason(task, work, 'commit', false, true), '')
  assert.match(
    taskGitReason(
      task,
      { ...work, files: [...work.files, { path: 'outside', status: '??' }] },
      'commit',
      false,
      true,
    ),
    /вне подтверждённых/,
  )
  assert.match(taskGitReason(task, { ...work, staged: true }, 'commit', false, true), /индексе/)
  assert.match(
    taskGitReason(task, { ...work, files: [{ path: 'app.js', status: 'UU' }] }, 'commit', false, true),
    /конфликт/,
  )
  assert.match(taskGitReason(task, { ...work, omitted: 1 }, 'commit', false, true), /скрытые/)
  assert.match(taskGitReason(task, ready, 'commit', false, true), /не совпадает/)
  assert.match(taskGitReason({ ...task, status: 'В работе' }, work, 'commit', false, true), /Остановите/)
  assert.match(taskGitReason(task, work, 'merge', false, true), /закоммитьте/)
  assert.match(taskGitReason(task, { ...clean, head: 'external' }, 'merge', false, true), /HEAD/)
  assert.equal(taskGitReason(task, clean, 'merge', false, true), '') // no-change branch may merge no-op
  assert.match(taskGitReason(task, clean, 'merge', false, false), /Нет права/)
})
test('Git history shows actual branch and merged status, revision changes after commit', () => {
  assert.equal(branchState(baseJob), 'Ветка при запуске')
  assert.match(branchState(task), /studio\/MS-1/)
  const committed = {
    ...task,
    git: { ...task.git!, taskHead: 'commit', commits: [{ hash: 'commit', time: '2026-12-29' }] },
  }
  assert.notEqual(gitRevision([task], 'p'), gitRevision([committed], 'p'))
  assert.match(branchState(committed), /Есть коммит/)
  assert.equal(
    branchState({ ...committed, git: { ...committed.git, merged: { hash: 'commit', time: '2026-12-29' } } }),
    'Слито в main',
  )
})
