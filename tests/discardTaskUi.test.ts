import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Job, Project } from '../shared.ts'
import { canDiscardTask, parseDiscardPreview, parseDiscardResult } from '../client/discardTaskUi.ts'
import { newGitTaskReason, type GitProjectStatus } from '../client/gitStatus.ts'
const base = 'a'.repeat(40),
  head = 'b'.repeat(40),
  rev = 'c'.repeat(64),
  recovery = 'd'.repeat(40)
const job: Job = {
  id: 'MS-1',
  project: 'p',
  title: 'Failed fixture',
  description: 'fixture',
  created: '',
  updated: '',
  index: 0,
  steps: [],
  status: 'Заблокировано',
  gitManaged: true,
  git: { baseBranch: 'main', baseCommit: base, taskBranch: 'studio/ms-1', taskHead: head, files: [] },
}
const preview = {
  job: job.id,
  project: job.project,
  taskBranch: 'studio/ms-1',
  taskHead: head,
  baseBranch: 'main',
  baseHead: base,
  paths: [{ path: 'app.js', status: '??' }],
  committedPaths: [],
  needsCommit: true,
  revision: rev,
}
test('M70 discarded action only for eligible unmerged inactive Git history, not active/waiting/review or merged', () => {
  for (const status of ['Ошибка', 'Заблокировано', 'Прервано', 'Лимит токенов'] as const)
    assert.ok(canDiscardTask({ ...job, status }))
  for (const status of [
    'В работе',
    'Остановка',
    'Ожидает ответа',
    'На проверке',
    'Готово',
    'На утверждении',
    'В плане',
  ] as const)
    assert.equal(canDiscardTask({ ...job, status }), false)
  assert.equal(canDiscardTask({ ...job, gitManaged: false }), false)
  assert.equal(canDiscardTask({ ...job, git: { ...job.git!, merged: { hash: head, time: '' } } }), false)
  assert.match(
    newGitTaskReason({ id: 'p', gitWorkflow: true } as Project, [job], {} as GitProjectStatus),
    /Удалить задачу без слияния/,
  )
})
test('M70 preview/result match exact card branch, head, revision and complete path list', () => {
  assert.deepEqual(parseDiscardPreview(preview, job), preview)
  const committed = { ...preview, committedPaths: [{ path: 'old.js', status: 'M' }], recoveryReady: false }
  assert.deepEqual(parseDiscardPreview(committed, job), committed)
  for (const patch of [
    { job: 'wrong' },
    { project: 'wrong' },
    { taskBranch: 'studio/other' },
    { taskHead: base },
    { baseBranch: 'other' },
    { baseHead: 'not-hash' },
    { needsCommit: 'true' },
    { revision: '' },
    { paths: [{ path: 'x', status: '\n' }] },
    { paths: [...preview.paths, ...preview.paths] },
  ])
    assert.equal(parseDiscardPreview({ ...preview, ...patch }, job), undefined)
  assert.equal(parseDiscardPreview(preview, { ...job, status: 'На проверке' }), undefined)
  const exact = { ok: true, recoveryBranch: 'studio/ms-1', recoveryCommit: recovery, baseBranch: 'main' }
  assert.deepEqual(parseDiscardResult(exact, preview), exact)
  for (const patch of [
    { ok: false },
    { recoveryBranch: 'other' },
    { recoveryCommit: 'bad' },
    { baseBranch: 'other' },
  ])
    assert.equal(parseDiscardResult({ ...exact, ...patch }, preview), undefined)
})
