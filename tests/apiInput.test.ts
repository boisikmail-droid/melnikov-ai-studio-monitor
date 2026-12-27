import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { apiError, InputError, parseBody } from '../server/apiInput.ts'
import { appVersion } from '../server/version.ts'
import { parseStudioCommand } from '../server/studioCommands.ts'

test('Версия API и Codex берётся из package.json', () => {
  assert.equal(
    appVersion,
    JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version,
  )
})
test('Ошибки JSON и полей понятны, внутренние ошибки не раскрывают секреты', () => {
  assert.throws(() => parseBody('{'), /Некорректный JSON/)
  for (const raw of ['null', '[]', '1']) assert.throws(() => parseBody(raw), /JSON-объект/)
  assert.equal(apiError(new InputError('Недопустимый порт'), '/api/settings'), 'Недопустимый порт')
  assert.equal(apiError(Error('duplicate'), '/api/add'), 'Проект уже подключён')
  const error = Error('SQLite internal secret value')
  assert.doesNotMatch(apiError(error, '/api/create-project'), /secret/)
  assert.notEqual(apiError(error, '/api/create-project'), apiError(error, '/api/settings'))
})
test('Типизированные команды не допускают неверные формы и не принимают подмену прав', () => {
  for (const value of [
    null,
    [],
    { action: 'unknown' },
    { action: 'parallel', ids: [1, 2] },
    { action: 'run', id: 'job', confirm: 'yes' },
    { action: 'run', id: 'job', budget: '100' },
    { action: 'agent', roleId: 'dev', person: 'Иван', provider: 'unknown' },
  ])
    assert.throws(() => parseStudioCommand(value))
  const role = parseStudioCommand({
    action: 'role',
    name: 'Роль',
    instruction: 'Проверить',
    write: false,
    extra: true,
  })
  assert.equal(role.action, 'role')
  assert.ok(!('extra' in role))
  assert.equal(parseStudioCommand({ action: 'run', id: 'job', confirm: true, budget: 100 }).action, 'run')
})
