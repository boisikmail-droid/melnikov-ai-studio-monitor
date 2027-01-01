import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Job, StudioQuestion, Row, Project, State } from '../shared.ts'
import {
  answerInput,
  emptyAnswer,
  questionAnswerPayload,
  questionAnswerText,
  projectWaiting,
  waitingForAnswer,
} from '../client/questionUi.ts'
import { activeJob } from '../client/executionModels.ts'
import { newGitTaskReason, taskGitReason, type GitProjectStatus } from '../client/gitStatus.ts'
import { activity } from '../client/activity.ts'
import { agents } from '../client/model.ts'

const time = '2026-12-29T00:00:00Z'
const q: StudioQuestion = {
  id: 'q1',
  stepIndex: 0,
  attempt: 1,
  askedAt: time,
  text: 'Choose mode?',
  options: [
    { id: '1', label: 'Light' },
    { id: '2', label: 'Dark' },
  ],
}
const job: Job = {
  id: 'MS-1',
  project: 'p',
  title: 'fixture',
  description: 'fixture',
  index: 0,
  created: time,
  updated: time,
  status: 'Ожидает ответа',
  question: q,
  gitManaged: true,
  git: { baseBranch: 'main', baseCommit: 'base', taskBranch: 'studio/MS-1' },
  steps: [
    {
      id: 'worker',
      name: 'worker',
      instruction: 'fixture',
      write: true,
      attempt: 1,
      status: 'Ожидает ответа',
      started: time,
      ended: '2026-12-29T00:00:01Z',
      session: 's1',
      questions: [{ question: q }],
    },
  ],
}
const repo: GitProjectStatus = {
  enabled: true,
  kind: 'repo',
  branch: 'studio/MS-1',
  head: 'base',
  unborn: false,
  dirty: false,
  staged: false,
  remoteAttached: false,
  remotes: [],
  files: [],
  active: true,
}

test('Question UI has no default, binds exactly one explicit choice to current job/question/attempt', () => {
  const draft = emptyAnswer(q.id)
  assert.equal(answerInput(q, draft), undefined)
  const option = { ...draft, mode: 'option' as const, optionId: '2', text: 'unsent previous draft' }
  assert.deepEqual(questionAnswerPayload(job, option), {
    action: 'answerQuestion',
    id: job.id,
    project: job.project,
    questionId: q.id,
    attempt: 1,
    optionId: '2',
    confirm: true,
  })
  assert.equal(questionAnswerText(q, option), 'Dark')
  assert.equal(answerInput(q, { ...option, optionId: 'invalid' }), undefined)
  assert.equal(questionAnswerPayload({ ...job, question: { ...q, id: 'q2' } }, option), undefined)
  assert.equal(questionAnswerPayload({ ...job, status: 'Прервано' }, option), undefined)
  const custom = { ...option, mode: 'text' as const, text: '  Own answer  ' }
  assert.deepEqual(answerInput(q, custom), { text: 'Own answer' })
  assert.equal(answerInput(q, { ...custom, text: '  ' }), undefined)
  assert.equal(answerInput(q, { ...custom, text: 'a'.repeat(501) }), undefined)
  assert.equal(answerInput(q, { ...custom, text: 'bad\u0000control' }), undefined)
  assert.deepEqual(answerInput(q, { ...custom, text: 'a'.repeat(500) }), { text: 'a'.repeat(500) })
})
test('Waiting is not running inference, but reserves exactly its own project and blocks Git', () => {
  assert.ok(waitingForAnswer(job))
  assert.equal(activeJob(job), false)
  assert.equal(projectWaiting([job], 'p'), job)
  assert.equal(projectWaiting([job], 'other'), undefined)
  assert.equal(projectWaiting([job], 'p', job.id), undefined)
  assert.match(
    newGitTaskReason({ id: 'p', gitWorkflow: true } as Project, [job], repo),
    /ожидает вашего ответа/,
  )
  assert.equal(
    newGitTaskReason({ id: 'other', gitWorkflow: true } as Project, [job], {
      ...repo,
      active: false,
      branch: 'main',
    }),
    '',
  )
  assert.match(taskGitReason(job, repo, 'commit', false, true), /ожидает ответа/)
  assert.match(taskGitReason(job, repo, 'merge', false, true), /ожидает ответа/)
})
test('Question terminates the current elapsed model span, isolated by project even for equal native session IDs', () => {
  const row = (id: number, project: string, type: string, date: string, task: string): Row => ({
    id,
    key: String(id),
    project,
    time: date,
    session: 's1',
    type,
    title: type,
    role: 'worker',
    source: 'Студия · OpenCode',
    task,
  })
  const later = '2026-12-29T00:00:01Z',
    otherTime = '2026-12-29T00:00:02Z'
  const other: Job = {
    ...job,
    id: 'MS-2',
    project: 'other',
    question: undefined,
    status: 'В работе',
    steps: [{ ...job.steps[0], status: 'В работе', ended: undefined, questions: undefined }],
  }
  const events = [
    row(3, 'p', 'question', later, job.id),
    row(2, 'other', 'start', otherTime, other.id),
    row(1, 'p', 'start', time, job.id),
  ]
  const now = Date.parse(otherTime) + 1000
  const result = activity(events, [job, other], now, Date.parse(time) - 1000)
  assert.equal(result.rows.length, 2)
  assert.equal(result.rows.find((r) => r.project === 'p')?.live, false)
  assert.equal(result.rows.find((r) => r.project === 'p')?.status, 'Ожидает ответа')
  assert.equal(result.rows.find((r) => r.project === 'p')?.to, Date.parse(later))
  assert.equal(result.rows.find((r) => r.project === 'other')?.live, true)
  const views = agents(events, {
    projects: [],
    diagnostics: {},
    studio: { jobs: [job, other] },
  } as unknown as State)
  assert.equal(views.length, 2)
  assert.equal(views.find((a) => a.project === 'p')?.status, 'Требуется решение пользователя')
  assert.ok(views.find((a) => a.project === 'other')?.events.every((e) => e.project === 'other'))
})
