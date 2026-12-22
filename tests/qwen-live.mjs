import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createStudio } from '../server/studio.ts'
if (!process.argv.includes('--local')) throw Error('Explicit --local required')
const cwd = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-qwen-')))
const db = new DatabaseSync(':memory:')
db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('one')")
const events = []
let cloud = 0
const studio = createStudio(
  {
    db,
    projects: new Map([['one', { id: 'one', path: cwd }]]),
    emit(_, e) {
      events.push(e)
      if (e.type !== 'usage') console.log(e.title)
    },
  },
  () => {},
  async () => {
    cloud++
    throw Error('unexpected cloud')
  },
)
try {
  fs.writeFileSync(join(cwd, 'sample.txt'), 'ORBIT-573')
  const pair = process.argv.includes('--pair')
  if (pair) {
    fs.writeFileSync(join(cwd, 'price.ts'), 'export const price = (qty: number) => qty + 7')
    fs.writeFileSync(join(cwd, 'label.ts'), "export const label = 'OLD'")
  }
  const plan = process.argv.includes('--plan')
  const { id } = studio.command({
    action: plan ? 'plan' : 'create',
    confirm: true,
    project: 'one',
    provider: 'qwen',
    mode: 'ECO',
    roles: ['dev', 'qa'],
    title: 'Замена значения',
    description: pair
      ? 'В price.ts исправь расчёт стоимости: количество нужно умножать на 7 вместо сложения. В label.ts замени OLD на TOTAL. Не меняй другие файлы. Тестировщик должен прочитать оба файла и сообщить значение label и результат price(3).'
      : 'Нужны два шага. Разработчик меняет в sample.txt ORBIT-573 на ORBIT-574. Тестировщик после этого читает файл и сообщает фактическое значение. Запуск программ не нужен.',
  })
  if (!plan) studio.command({ action: 'run', id, confirm: true })
  async function wait() {
    for (let i = 0; i < 600; i++) {
      await delay(1000)
      const j = studio.snapshot().jobs[0]
      if (j.status !== 'В работе') {
        if (j.error) console.log(j.error)
        return j
      }
    }
    throw Error('timeout')
  }
  if (plan) {
    const j = await wait()
    assert.equal(j.status, 'На утверждении')
    assert.equal(fs.readFileSync(join(cwd, 'sample.txt'), 'utf8'), 'ORBIT-573')
    assert.deepEqual(
      j.steps.map((s) => s.id),
      ['lead', 'dev', 'qa'],
    )
    studio.command({ action: 'approve', id, revision: j.plan.revision, confirm: true })
  }
  const j = await wait()
  assert.equal(j.status, 'На проверке')
  if (pair) {
    const code = fs.readFileSync(join(cwd, 'price.ts'), 'utf8')
    assert.match(code, /qty\s*\*\s*7/)
    assert.match(fs.readFileSync(join(cwd, 'label.ts'), 'utf8'), /['"]TOTAL['"]/)
    assert.match(j.steps.at(-1).result, /21/)
    assert.match(j.steps.at(-1).result, /TOTAL/)
  } else {
    assert.equal(fs.readFileSync(join(cwd, 'sample.txt'), 'utf8').trim(), 'ORBIT-574')
    assert.match(j.steps.at(-1).result, /ORBIT-574/)
  }
  assert.equal(cloud, 0)
  assert.ok(events.every((e) => !e.usage))
  assert.ok(j.steps.every((s) => s.tokens > 0))
  assert.equal(
    events.reduce((n, e) => n + (e.localUsage?.total || 0), 0),
    j.steps.reduce((n, s) => n + s.tokens, 0),
  )
  studio.command({ action: 'accept', id })
  console.log(
    'PASS',
    j.steps.map((s) => s.tokens),
  )
} finally {
  studio.close()
  db.close()
  fs.rmSync(cwd, { recursive: true, force: true })
}
