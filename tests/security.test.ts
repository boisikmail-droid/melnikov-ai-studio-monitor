import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redact, local, inspect, diff, tasks } from '../server/projects.ts'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import fs from 'node:fs'
test('Маскирование учётных данных и заголовков', () => {
  for (const s of [
    'Authorization: Basic PRIVATE123',
    'Cookie: a=123; b=PRIVATE123',
    'postgresql://dev:PRIVATE123@host',
    'pwd=PRIVATE123',
    '"api_key": "PRIVATE123"',
    'Bearer PRIVATE123',
    'secret="PRIVATE123"',
    'пароль: PRIVATE123',
    'sk-test-PRIVATE123',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nPRIVATE123\n-----END OPENSSH PRIVATE KEY-----',
  ]) {
    assert.doesNotMatch(redact(s), /PRIVATE123/)
  }
  assert.throws(() => local('../'))
  assert.throws(() => local('\\\\host\\share'))
  assert.equal(
    tasks(
      '## В работе\n### A-1 · Тест\n- Владелец — tester\n- Критерий — Исполнитель завершил доработку: 1 тест',
      'p',
    )[0].owner,
    'tester',
  )
})
test('Обычный Git diff и отказ для локальных фильтров', async (t) => {
  const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'asm-git-')))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', args, { cwd, windowsHide: true, stdio: 'pipe' })
  git('init', '-q')
  const file = join(cwd, 'example.txt')
  fs.writeFileSync(file, 'line one\n')
  git('add', 'example.txt')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=NUL',
    'commit',
    '-qm',
    'test',
  )
  fs.writeFileSync(file, 'line two\n')
  const p = inspect({ id: 'test', path: cwd } as any)
  const changes = await diff(p)
  assert.equal(changes.added, 1)
  assert.equal(changes.removed, 1)
  git('config', 'filter.check.required', 'true')
  await assert.rejects(diff(p))
})
