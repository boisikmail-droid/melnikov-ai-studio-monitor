import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Job, Stage, StudioRole } from '../shared.ts'
import { plannedTargetFile } from '../server/plannedTarget.ts'
import { plannedOpenCodeTarget, preparePlan } from '../server/planner.ts'
import { openCodeConfiguration } from '../server/opencodePolicy.ts'
import { projectPath } from '../server/opencode.ts'

const historical = [
  'Файл: index.html. Создай русскоязычную разметку с canvas 400×400, счётом, сообщением о состоянии, кнопкой «Начать заново» и подсказкой об управлении стрелками. Подключи локальный CSS и обычный скрипт с defer. Самопроверка: все идентификаторы уникальны, пути относительные.',
  'Файл: style.css. Оформи поле, счёт, статус и кнопку; сохрани читаемый контраст и видимый фокус кнопки. Ограничь ширину поля доступным пространством без искажения пропорций. Сверь селекторы с index.html.',
  'Файл: script.js. Реализуй поле 20×20, движение по таймеру после первой стрелки, запрет разворота на 180°, рост и +1 к счёту за еду.',
]
test('M68: real approved one-line directives keep exactly one filename; canonical and quoted forms', () => {
  assert.deepEqual(historical.map(plannedTargetFile), ['index.html', 'style.css', 'script.js'])
  for (const [assignment, expected] of [
    ['Файл: src/example.ts\r\nСделай одно изменение.', 'src/example.ts'],
    ['файл: ./src/example.ts\nПроверь код.', 'src/example.ts'],
    ['Файл: src\\main.js. Create the function.', 'src/main.js'],
    ['Файл: "src/with spaces.js". Создай функцию.', 'src/with spaces.js'],
    ['Файл: `src/with spaces.js`\nСделай изменение', 'src/with spaces.js'],
    ["Файл: 'src/with spaces.js'", 'src/with spaces.js'],
    ['Файл: «модули/игра.js». Измени модуль.', 'модули/игра.js'],
    ['Файл: Dockerfile\nСоздай образ.', 'Dockerfile'],
  ])
    assert.equal(plannedTargetFile(assignment), expected, assignment)
})
test('M68: ambiguous/unsafe directives fail closed instead of being trimmed to a different file', () => {
  for (const assignment of [
    undefined,
    '',
    'Сначала прочитай file: index.html',
    'Файл: index.html.',
    'Файл: index.html.. Создай страницу.',
    'Файл: index.html, style.css',
    'Файл: index.html и style.css',
    'Файл: index.html. style.css и script.js',
    'Файл: index.html. или style.css',
    'Файл: index.html. or other.js',
    'Файл: index.html. Файл: style.css',
    'Файл: index.html. Создай страницу. Файл: style.css',
    'Файл: index.html\nФайл: style.css',
    'Файл: "index.html" "style.css"',
    'Файл: folder name/file.js',
    'Файл: ../other.js. Создай функцию.',
    'Файл: src/../other.js',
    'Файл: C:\\other.js',
    'Файл: C:other.js',
    'Файл: \\\\server\\share\\x.js',
    'Файл: //server/share/x.js',
    'Файл: /other.js',
    'Файл: x.js:stream',
    'Файл: "x.js "',
    'Файл: "x.js."',
    'Файл: src//x.js',
    'Файл: ./../x.js',
    'Файл: src/*',
    'Файл: a?.js',
    'Файл: a[bc].js',
    'Файл: @(a).js',
    'Файл: {a,b}.js',
    'Файл: CON.js',
    'Файл: folder/LPT1.js',
    'Файл: COM².txt',
  ]) {
    assert.throws(() => plannedTargetFile(assignment), /один точный относительный путь/, String(assignment))
  }
})
const coder: StudioRole = {
  id: 'agent:local',
  roleId: 'dev',
  name: 'Local',
  instruction: 'write small files',
  provider: 'opencode',
  preferredModel: 'ollama/qwen3.5:9b-opencode16k',
  write: true,
}
const job = {
  title: 'Игра',
  description: 'Создай змейку',
  provider: 'opencode',
  plan: { pool: [coder] },
} as Job
test('M68: new plan freezes exact target; legacy unchanged; mismatch rejected; cloud/read-only not restricted', () => {
  const raw = JSON.stringify({
    summary: 'three files',
    steps: historical.map((task, i) => ({ role: coder.id, task, after: i ? [i] : [] })),
  })
  const plan = preparePlan(job, raw)
  assert.deepEqual(
    plan.steps.map((s) => s.targetFile),
    ['index.html', 'style.css', 'script.js'],
  )
  assert.deepEqual(
    plan.steps.map((s) => s.assignment),
    historical,
  )
  const legacy = { ...plan.steps[0] }
  delete legacy.targetFile
  assert.equal(plannedOpenCodeTarget(legacy, 'opencode'), 'index.html')
  assert.equal(legacy.targetFile, undefined)
  assert.throws(
    () => plannedOpenCodeTarget({ ...legacy, targetFile: 'style.css' }, 'opencode'),
    /не совпадает/,
  )
  assert.throws(
    () =>
      preparePlan(
        job,
        JSON.stringify({ summary: 'bad', steps: [{ role: coder.id, task: 'Файл: a.js, b.js', after: [] }] }),
      ),
    /один точный/,
  )
  assert.equal(
    plannedOpenCodeTarget({ ...legacy, write: false, assignment: 'review' }, 'opencode'),
    undefined,
  )
  assert.equal(
    plannedOpenCodeTarget(
      { ...legacy, preferredModel: 'openai/gpt-6.2-sol', assignment: 'multi-file' },
      'opencode',
    ),
    undefined,
  )
  const policy = openCodeConfiguration(
    coder.preferredModel!,
    true,
    plannedOpenCodeTarget(legacy, 'opencode'),
    true,
  )
  assert.deepEqual(
    policy.permissions
      .filter((rule) => rule.action === 'edit' && rule.effect === 'allow')
      .map((rule) => rule.resource),
    ['index.html'],
  )
  assert.deepEqual(
    policy.policies
      .filter(
        (rule) => rule.action === 'tool.use' && rule.effect === 'allow' && rule.resource.startsWith('edit:'),
      )
      .map((rule) => rule.resource),
    ['edit:index.html'],
  )
})
test('M68: safe planner syntax cannot bypass actual project-path and protected-file validation', () => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'asm-m68-target-')))
  try {
    assert.equal(projectPath(root, plannedTargetFile(historical[0])), 'index.html')
    for (const file of ['.env', '.git/config', 'privateKey.js', 'data.sqlite'])
      assert.throws(() => projectPath(root, plannedTargetFile('Файл: ' + file)), /разрешённых файлов/)
    fs.mkdirSync(join(root, 'actual'))
    fs.symlinkSync(join(root, 'actual'), join(root, 'link'), 'junction')
    assert.throws(
      () => projectPath(root, plannedTargetFile('Файл: link/file.js')),
      /ссылка|нестандартный файл/,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
