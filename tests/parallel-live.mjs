import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export async function parallelLive({ page, button, call, root }) {
  const names = ['Amber', 'Indigo']
  for (const name of names) {
    const path = join(root, name)
    fs.mkdirSync(path)
    await call('add', { path })
  }
  await page.reload()
  for (const name of names) {
    await button('Новая задача').click()

    await page.locator('.studio select').selectOption({ label: name })
    await page.getByLabel('Название', { exact: true }).fill('Проверка ' + name)
    await page
      .getByLabel('Задание и критерии приёмки')
      .fill(
        'Изолированный тест. Одной командой создай в текущей папке только result.txt с единственным словом ' +
          name +
          ' и прочитай его для проверки. Ответь только этим словом. Других действий не требуется.',
      )
    await button('Изменить команду').click()
    await page.getByRole('checkbox', { name: /Мирослав/ }).check()
    await page.getByRole('checkbox', { name: /Ярослав/ }).check()
    await button('Сохранить команду').click()
    await button('Изменить команду').waitFor()
    await button('Создать задачу').click()
    await button('Запустить').waitFor()
    await button('Центр').click()
  }
  const plan = await call('state')
  assert.equal(plan.studio.jobs.length, 2)
  for (const j of plan.studio.jobs) {
    assert.deepEqual(
      j.steps.map((s) => s.roleId),
      ['lead', 'dev', 'lead'],
    )
    const project = plan.projects.find((p) => p.id === j.project)
    assert.ok(names.includes(project.name) && project.path === join(root, project.name))
    assert.equal(j.title, 'Проверка ' + project.name)
  }
  for (const name of names) await page.locator('.parallelList label').filter({ hasText: name }).click()
  await button('Запустить вместе · 2').click()
  let state,
    previous = ''
  for (let i = 0; i < 180; i++) {
    await delay(1000)
    state = await call('state')
    const label = state.studio.jobs
      .map((j) => j.title + ' — ' + j.status)
      .sort()
      .join(', ')
    if (label !== previous) console.log(label)
    previous = label
    if (!state.studio.jobs.some((j) => j.status === 'В работе')) break
  }
  const starts = [],
    ends = [],
    sessions = new Set()
  for (const j of state.studio.jobs) {
    assert.equal(j.status, 'На проверке', j.error || j.status)
    const name = state.projects.find((p) => p.id === j.project).name
    const step = j.steps[1]
    assert.ok(step.session && step.tokens > 0)
    sessions.add(step.session)
    const events = state.events.filter((e) => e.session === step.session)
    assert.ok(events.every((e) => e.project === j.project && e.task === j.id))
    starts.push(Date.parse(events.find((e) => e.type === 'start').time))
    ends.push(Date.parse(events.find((e) => e.type === 'finish').time))
    assert.equal(
      step.tokens,
      events.reduce((sum, e) => sum + (e.usage?.total || 0), 0),
    )
    assert.equal(fs.readFileSync(join(root, name, 'result.txt'), 'utf8').trim(), name)
    assert.ok(step.result.includes(name))
    console.log(name, step.tokens, 'tokens')
  }
  assert.equal(sessions.size, 2)
  const overlap = Math.min(...ends) - Math.max(...starts)
  assert.ok(overlap > 0)
  console.log('overlap', overlap, 'ms')
  for (const name of names) await page.locator('.spanRow').filter({ hasText: name }).waitFor()
}
