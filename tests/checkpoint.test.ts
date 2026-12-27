import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Stage } from '../shared.ts'
import { checkpoint, checkpointText } from '../server/checkpoint.ts'
import { commandSignal, type Signal } from '../server/appServer.ts'
import { handleLine, type LineState } from '../server/kimicode.ts'
import { planPrompt } from '../server/planner.ts'

const stage: Stage = {
  id: 'dev',
  name: 'Разработчик',
  instruction: '',
  write: true,
  attempt: 1,
  status: 'done',
}

test('Явные разделы после длинного итога, приоритет проблемы и маскирование', () => {
  const result = [
    'текст '.repeat(160),
    '## Критерии приёмки',
    '- Файл создан',
    '- Тест прошёл',
    '**Проблемы:** сбой token=private-value',
    'Следующий шаг: повторить тест',
  ].join('\n')
  const c = checkpoint({ ...stage, result })
  assert.deepEqual(c.criteria, ['Файл создан', 'Тест прошёл'])
  assert.deepEqual(c.issues, ['сбой token=[скрыто]'])
  assert.equal(c.nextStep, 'повторить тест')
  const saved = { ...stage, checkpoint: c }
  assert.equal(checkpointText(saved, 14), 'Проблемы: сбой')
  assert.equal(checkpointText(saved, 0), '')
  assert.match(checkpointText(saved), /Следующий шаг: повторить тест/)
  assert.doesNotMatch(JSON.stringify(c), /private-value/)
})

test('Свободный текст не создаёт фактов, старый формат читается', () => {
  const summary = 'Обсудили проблемы и следующий шаг'
  const c = checkpoint({ ...stage, summary, checks: ['npm test', 'npm test'] })
  assert.deepEqual(c, { status: 'done', files: [], checks: ['npm test'], summary })
  assert.equal(
    checkpointText({ ...stage, checkpoint: c }),
    'Статус: done · Файлы: нет · Проверки: npm test · Итог: ' + summary,
  )
  assert.equal(checkpoint({ ...stage, result: 'Проблемы: нет' }).issues, undefined)
})

test('Метки проверок не содержат аргументов, коды 0 и ошибки различаются', () => {
  const ok = commandSignal('pwsh -Command "npm run check --token private-value"', 0)
  assert.equal(ok.check, 'npm run check · код 0')
  const bad = commandSignal('node --test private-value.ts', 2)
  assert.equal(bad.type, 'error')
  assert.equal(bad.check, 'node --test · код 2')
  const other = commandSignal('echo pytest private-value', 'private-value')
  assert.equal(other.check, undefined)
  assert.doesNotMatch(JSON.stringify([ok, bad, other]), /private-value/)
})

test('Kimi Code связывает код с вызовом и не копирует вывод команды', () => {
  const events: Signal[] = []
  const state: LineState = { answer: '', changed: new Set(), session: 's', started: true }
  const send = (item: unknown) => handleLine(JSON.stringify(item), state, (e) => events.push(e), 'm')
  send({
    role: 'assistant',
    tool_calls: ['npm test', 'pytest'].map((command, id) => ({
      id: String(id),
      function: { name: 'Shell', arguments: JSON.stringify({ command: command + ' private-value' }) },
    })),
  })
  send({ role: 'tool', tool_call_id: '1', exit_code: 3, content: 'private-value' })
  send({ role: 'tool', tool_call_id: '0', content: 'exit_code: 0' })
  assert.deepEqual(
    events.map((e) => e.check),
    ['npm test', 'pytest', 'pytest · код 3'],
  )
  assert.doesNotMatch(JSON.stringify(events), /private-value/)
})

test('Планировщик сохраняет id и не навязывает поставщика', () => {
  const prompt = planPrompt([{ ...stage, id: 'custom:dev' }])
  assert.match(prompt, /custom:dev/)
  assert.doesNotMatch(prompt, /GPT|Qwen|Kimi|Codex/i)
})
