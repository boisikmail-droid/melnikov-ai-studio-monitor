import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { homedir } from 'node:os'
import type { Stage } from '../shared.ts'
import { openRegisteredProjectFolder, registeredFolder } from '../server/openProjectFolder.ts'
import { startStageActivity, observeStageActivity } from '../server/stageActivity.ts'

test('M67 exact registered folder only, native local/reparse checks and fixed Explorer argument', async (t) => {
  if (process.platform !== 'win32') return t.skip('Windows Explorer native path guard')
  const home = fs.realpathSync(homedir()),
    base = fs.realpathSync(fs.mkdtempSync(join(home, 'Studio-M67-Folder-Fixture-')))
  const root = join(base, 'project space'),
    other = join(base, 'other'),
    file = join(base, 'not-folder.txt'),
    alias = join(base, 'junction')
  fs.mkdirSync(root)
  fs.mkdirSync(other)
  fs.writeFileSync(file, 'synthetic')
  fs.symlinkSync(root, alias, 'junction')
  t.after(() => {
    if (
      dirname(base).toLowerCase() === home.toLowerCase() &&
      basename(base).startsWith('Studio-M67-Folder-Fixture-')
    )
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  })
  const projects = new Map([
    ['registered', { path: root }],
    ['bad-file', { path: file }],
    ['bad-junction', { path: alias }],
    ['missing', { path: join(base, 'missing') }],
  ])
  const calls: { file: string; args: string[] }[] = []
  const launch = async (file: string, args: string[]) => {
    calls.push({ file, args })
  }
  assert.equal(registeredFolder(root), root)
  assert.deepEqual(
    await openRegisteredProjectFolder(projects, { project: 'registered', confirm: true }, launch),
    { ok: true },
  )
  assert.equal(calls.length, 1)
  assert.equal(basename(calls[0].file).toLowerCase(), 'explorer.exe')
  assert.deepEqual(calls[0].args, [root])
  for (const query of [
    { project: 'registered', confirm: false },
    { project: 'registered', confirm: true, path: other },
    { project: other, confirm: true },
    { project: 'unknown', confirm: true },
    { project: 'bad-file', confirm: true },
    { project: 'bad-junction', confirm: true },
    { project: 'missing', confirm: true },
  ])
    await assert.rejects(openRegisteredProjectFolder(projects, query, launch))
  assert.equal(calls.length, 1)
  assert.equal(fs.readFileSync(file, 'utf8'), 'synthetic')
})
test('M67 current stage activity is only observed facts, ignores usage/timing and rejects outside/protected paths', () => {
  const step: Stage = {
    id: 'worker',
    name: 'Worker',
    instruction: 'Read only',
    write: false,
    status: 'В работе',
    attempt: 2,
  }
  const root = process.cwd()
  startStageActivity(step, 'Подключение OpenCode')
  assert.equal(step.activity?.type, 'prepare')
  assert.equal(step.activity?.attempt, 2)
  observeStageActivity(step, root, {
    type: 'tool',
    title: 'OpenCode · read · завершено',
    action: 'read',
    actionStatus: 'completed',
    file: 'app.js',
  })
  assert.equal(step.activity?.action, 'read')
  assert.equal(step.activity?.file, 'app.js')
  const prior = step.activity
  observeStageActivity(step, root, { type: 'usage', title: 'Usage', total: 100 })
  observeStageActivity(step, root, {
    type: 'timing',
    title: 'Timing',
    timing: { phase: 'first-event', ms: 10 },
  })
  assert.deepEqual(step.activity, prior)
  observeStageActivity(step, root, { type: 'file', title: 'Invalid', file: '../outside.js' })
  observeStageActivity(step, root, { type: 'file', title: 'Invalid', file: '.env' })
  assert.deepEqual(step.activity, prior)
  observeStageActivity(step, root, {
    type: 'message',
    title: 'Synthetic private text',
    text: 'Synthetic private text',
  })
  assert.equal(step.activity?.title, 'Получено сообщение исполнителя')
  assert.doesNotMatch(JSON.stringify(step.activity), /Synthetic private text/)
  step.attempt++
  startStageActivity(step, 'Подготовка следующей попытки')
  assert.equal(step.activity?.attempt, 3)
  assert.equal(step.activity?.file, undefined)
})
