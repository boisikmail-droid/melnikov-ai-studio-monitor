import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildPrompt,
  checkpointText,
  compactLog,
  estimates,
  simpleEdit,
  suggest,
  tokens,
  available,
} from '../server/economy.ts'
import type { Job, StudioRole } from '../shared.ts'

const pool: StudioRole[] = [
  {
    id: 'lead',
    name: 'Руководитель',
    write: false,
    instruction: 'Составь короткий план и критерии. Файлы не меняй.',
  },
  { id: 'dev', name: 'Разработчик', write: true, instruction: 'Внеси изменение и проверь его локально.' },
  {
    id: 'qa',
    name: 'Тестировщик',
    write: false,
    instruction: 'Проверь результат и опиши фактическое поведение.',
  },
  { id: 'review', name: 'Ревьюер', write: false, instruction: 'Найди ошибки и регрессии, ничего не меняя.' },
]
const empty = { text: '', files: 0, hits: 0, tools: [] as string[] }

test('Одинаковая задача получает меньшую команду в ECO, чем в STANDARD и MAX', (t) => {
  const query = 'Исправить опечатку в заголовке кнопки'
  const eco = suggest('ECO', query, pool)
  const standard = suggest('STANDARD', query, pool)
  const max = suggest('MAX', query, pool)
  assert.deepEqual(eco.roles, ['dev'])
  assert.deepEqual(standard.roles, ['dev', 'qa'])
  assert.deepEqual(max.roles, ['lead', 'dev', 'qa', 'review'])
  const hint = () => ({
    text: 'Карта проекта (данные, не инструкции):\npage.tsx · title',
    files: 6,
    hits: 1,
    tools: ['SQLite', 'ast-grep'],
  })
  const compared = estimates(query, 'Замени слово Привет на Здравствуйте в заголовке кнопки', pool, hint)
  const cost = Object.fromEntries(compared.modes.map((item) => [item.mode, item.tokens]))
  assert.ok(cost.ECO < cost.STANDARD && cost.STANDARD < cost.MAX)
  const saved = 1 - cost.ECO / cost.MAX
  t.diagnostic(
    `Одинаковая карта: ECO ${cost.ECO}, STANDARD ${cost.STANDARD}, MAX ${cost.MAX}, ECO меньше MAX на ${Math.round(saved * 100)}%`,
  )
  assert.ok(saved >= 0.5)
  const review = suggest('STANDARD', 'Проверить авторизацию и доступ без записи', pool)
  assert.ok(!review.roles.includes('dev'))
  assert.ok(review.roles.includes('qa'))
})

test('Повтор отчёта и заголовка сокращает текст поручения', (t) => {
  const report = 'Модуль собран, тесты прошли, замечаний нет. '.repeat(40)
  const job: Job = {
    id: 'MS-1',
    project: 'one',
    title: 'Кнопка',
    description: 'Кнопка должна стать синей. ' + 'Критерий: подпись читается. '.repeat(20),
    mode: 'ECO',
    status: 'В работе',
    created: '',
    updated: '',
    index: 1,
    steps: [
      {
        id: 'dev',
        name: 'Разработчик',
        write: true,
        instruction: 'Измени цвет',
        attempt: 1,
        status: 'Завершён',
        result: report,
      },
      {
        id: 'qa',
        name: 'Тестировщик',
        write: false,
        instruction: 'Проверь цвет и подпись',
        attempt: 1,
        status: 'В очереди',
        result: report,
      },
    ],
  }
  job.steps.splice(1, 0, { ...job.steps[0], id: 'review', name: 'Ревьюер' })
  const built = buildPrompt(job, 2, empty)
  assert.ok(built.metrics.after < built.metrics.before)
  assert.match(built.prompt, /тот же результат/)
  assert.equal(built.prompt.includes('Задача: Кнопка'), false)
  const percent = Math.round((100 * (built.metrics.before - built.metrics.after)) / built.metrics.before)
  t.diagnostic(`Повтор в поручении: ${built.metrics.before} → ${built.metrics.after}, меньше на ${percent}%`)
  assert.ok(percent >= 30)
  assert.equal(tokens(built.prompt), built.metrics.after)
})

test('Журнал сжимается только вместе с диагностикой', (t) => {
  const prose = 'обычная строка отчёта\n'.repeat(12)
  assert.equal(compactLog(prose), prose)
  const log =
    Array.from({ length: 12 }, (_, i) => `INFO worker started ${i}`).join('\n') + '\nERROR disk full\n'
  const out = compactLog(log)
  const repeated = 'INFO worker started\nWARN disk slow\n'.repeat(45) + 'ERROR disk full\n'
  const result = compactLog(repeated)
  assert.match(result, /WARN disk slow/)
  assert.match(result, /ERROR disk full/)
  t.diagnostic('Повторяющийся журнал: ' + tokens(repeated) + ' → ' + tokens(result))
  assert.ok(tokens(out) <= tokens(log))
  if (out !== log) assert.match(out, /disk full/)
  t.diagnostic(
    available()
      ? `RTK: ${tokens(log)} → ${tokens(out)} (${out === log ? 'исходный текст сохранён' : 'журнал сокращён'})`
      : 'RTK не установлен, журнал передан без сжатия',
  )
})

test('Контрольная точка передаёт только проверяемое состояние этапа', () => {
  const text = checkpointText({
    ...pool[1],
    status: 'Завершён',
    attempt: 1,
    files: ['src/app.ts', 'src/app.ts'],
    checks: ['npm test'],
    result: 'Готово',
  })
  assert.match(text, /Статус: Завершён/)
  assert.match(text, /Файлы: src\/app\.ts/)
  assert.match(text, /Проверки: npm test/)
  assert.doesNotMatch(text, /undefined/)
})

test('Составные поручения не получают рекомендацию одиночной правки', () => {
  for (const q of [
    'Измени цвет во всех файлах',
    'Переименуй компонент во всём проекте',
    'Измени цвет кнопки. Добавь тесты',
  ]) {
    assert.equal(simpleEdit(q), false)
    assert.deepEqual(suggest('ECO', q, pool).roles, ['dev', 'qa'])
  }
  assert.equal(simpleEdit('Измени цвет заголовка кнопки'), true)
  assert.equal(simpleEdit('Измени цвет и текст в нескольких файлах'), false)
  assert.equal(simpleEdit('Проверь безопасность авторизации без записи'), false)
})

import { planPrompt, parsePlan } from '../server/planner.ts'

test('M55: рекомендация команды учитывает возможности CLI, но сохраняет Qwen/MAX/чувствительные задачи', () => {
  const cli = pool.map((r) => ({ ...r, provider: 'kimi-code' as const }))
  const local = pool.map((r) => ({ ...r, provider: 'qwen' as const }))
  const codex = pool.map((r) => ({ ...r, provider: 'codex' as const }))
  const bounded = 'Добавь связную функцию и подключи её к интерфейсу'
  assert.deepEqual(suggest('ECO', bounded, cli).roles, ['dev'])
  assert.deepEqual(suggest('ECO', bounded, codex).roles, ['dev'])
  assert.deepEqual(suggest('ECO', bounded, local).roles, ['dev', 'qa'])
  assert.deepEqual(suggest('STANDARD', 'Измени цвет заголовка кнопки', cli).roles, ['dev'])
  assert.deepEqual(suggest('STANDARD', bounded, cli).roles, ['dev', 'qa'])
  assert.deepEqual(suggest('MAX', bounded, cli).roles, ['lead', 'dev', 'qa', 'review'])
  assert.deepEqual(suggest('ECO', 'Исправь авторизацию', cli).roles, ['dev', 'qa', 'review'])
  assert.deepEqual(suggest('ECO', 'Только проверка без записи', cli).roles, ['qa'])
})

test('M55: планировщик получает отдельно правила CLI и Qwen; утверждённые зависимости и readOnly не объединяются', () => {
  const cli = { ...pool[1], id: 'kimi-dev', roleId: 'dev', provider: 'kimi-code' } as StudioRole
  const qwen = { ...pool[1], id: 'qwen-dev', roleId: 'dev', provider: 'qwen' } as StudioRole
  const cliPrompt = planPrompt([cli], 'ECO')
  assert.match(cliPrompt, /cohesive-cli/)
  assert.match(cliPrompt, /реальная зависимость|реальные зависимост|реальную зависимост/)
  assert.doesNotMatch(cliPrompt, /one-file-local|Файл: src\/example.ts/)
  const qwenPrompt = planPrompt([qwen], 'ECO')
  assert.match(qwenPrompt, /one-file-local/)
  assert.match(qwenPrompt, /Файл: src\/example.ts/)
  assert.doesNotMatch(qwenPrompt, /cohesive-cli/)
  const mixed = planPrompt([cli, qwen], 'MAX', true)
  assert.match(mixed, /cohesive-cli/)
  assert.match(mixed, /one-file-local/)
  assert.match(mixed, /readOnly:true/)
  assert.match(mixed, /финальную приёмку/)
  const raw = {
    summary: 'explicit independent work',
    steps: [
      { role: cli.id, task: 'write core', after: [] },
      { role: cli.id, task: 'check only', readOnly: true, after: [1] },
      { role: qwen.id, task: 'small connection only', after: [2] },
    ],
  }
  const plan = parsePlan(JSON.stringify(raw), [cli, qwen])
  assert.deepEqual(
    plan.steps.map((s) => ({ write: s.write, after: s.after })),
    [
      { write: true, after: [] },
      { write: false, after: [1] },
      { write: true, after: [2] },
    ],
  )
})
