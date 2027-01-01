import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Job, StudioRole } from '../shared.ts'
import { architectureNotes } from '../server/architecture.ts'
import { maxSteps, nextBatch, parsePlan, reportFor } from '../server/planner.ts'
import { fitMessages } from '../server/localContext.ts'
import { tokens } from '../server/economy.ts'

const pool: StudioRole[] = [{ id: 'review', name: 'Review', instruction: 'Read', write: false }]
function steps(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    phase: i < 2 ? 'API' : 'Интеграция',
    role: 'review',
    contract: 'list(): Item[]',
    task: 'Сверка ' + i,
    after: [] as number[],
  }))
}
const parse = (items: unknown[]) => parsePlan(JSON.stringify({ summary: 'План', steps: items }), pool)

test('32 шага. Соседние фазы не смешиваются даже при доступных слотах', () => {
  const plan = parse(steps(32))
  const job = { plan: { approved: true, pool }, steps: [{ status: 'Завершён' }, ...plan.steps] } as Job
  assert.equal(job.steps[1].contract, 'list(): Item[]')
  assert.deepEqual(nextBatch(job, 4), [1, 2])
  job.steps[1].status = 'Завершён'
  assert.deepEqual(nextBatch(job, 4), [2])
  job.steps[2].status = 'Завершён'
  assert.deepEqual(nextBatch(job, 4), [3, 4, 5, 6])
  assert.match(reportFor(job), /Интеграция/)
  assert.throws(() => parse(steps(maxSteps + 1)))
  assert.throws(() => parse([...steps(3), steps(1)[0]]))
  assert.throws(() => parse([{ ...steps(1)[0], after: [1] }]))
  assert.throws(() => parse([{ ...steps(1)[0], contract: 42 }]))
  assert.equal(parse([{ role: 'review', task: 'legacy', after: [] }]).steps.length, 1)
})

test('Архитектурные подсказки для крупных модулей, классов и методов не включают исходник', () => {
  const source = 'class InternalName {\n run(){\n' + '// line\n'.repeat(306) + '}\n}'
  for (const file of ['page.tsx', 'test.js', 'api.ts']) {
    const notes = architectureNotes(file, source)
    assert.equal(notes.length, 3)
    assert.match(notes.join(' '), /Класс.*Функция/)
    assert.doesNotMatch(notes.join(' '), /InternalName/)
  }
  assert.deepEqual(architectureNotes('tiny.ts', 'export const a = 1'), [])
  assert.deepEqual(architectureNotes('text.md', source), [])
  assert.equal(architectureNotes('main.css', ' '.repeat(12001)).length, 1)
})

test('При переполнении сохраняются правила, поручение и последняя пара сообщений', () => {
  const messages = [
    { role: 'system', content: 'policy' },
    { role: 'user', content: 'task' },
    { role: 'assistant', content: 'old' },
    { role: 'user', content: 'long text '.repeat(1000) },
    { role: 'assistant', content: 'recent' },
    { role: 'user', content: 'Результат действия (данные):\n' + 'many rows '.repeat(1000) },
  ]
  assert.equal(fitMessages(messages, 700), true)
  assert.deepEqual(
    messages.slice(0, 3).map((m) => m.content),
    ['policy', 'task', 'recent'],
  )
  assert.match(messages[3].content, /сокращён/)
  assert.ok(messages.reduce((n, m) => n + tokens(m.content) + 10, 0) <= 700)
  assert.equal(fitMessages(messages, 700), false)
  assert.throws(() => fitMessages(messages.slice(0, 2), 1), /Сократите/)
})

test('План может уменьшить права этапа, но не расширить роль', () => {
  const worker = { id: 'worker', name: 'Worker', instruction: 'Edit', write: true }
  const parse = (item: Record<string, unknown>) =>
    parsePlan(JSON.stringify({ summary: 'План', steps: [{ task: 'Проверить', after: [], ...item }] }), [
      ...pool,
      worker,
    ])
  assert.equal(parse({ role: 'worker', readOnly: true }).steps[0].write, false)
  assert.equal(parse({ role: 'worker', readOnly: false }).steps[0].write, true)
  assert.equal(
    parse({ role: 'worker', task: 'Проверь результат в режиме чтения. Отчёт.' }).steps[0].write,
    false,
  )
  assert.equal(
    parse({ role: 'worker', task: 'Сначала изучи в режиме чтения, потом исправь код.' }).steps[0].write,
    true,
  )
  assert.equal(parse({ role: 'review', readOnly: false, write: true }).steps[0].write, false)
  assert.throws(() => parse({ role: 'worker', readOnly: 'false' }))
})
