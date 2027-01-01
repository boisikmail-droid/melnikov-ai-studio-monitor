import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { createStore } from '../server/store.ts'
import { createStudio } from '../server/studio.ts'
import { executeOpenCode } from '../server/opencode.ts'
import {
  parseQuestion,
  waitingForAnswer,
  questionMarker,
  QuestionConflict,
  QuestionNotFound,
} from '../server/questions.ts'
import { initializeGit, gitStatus, baselineCommit } from '../server/gitWorkflow.ts'
import { saveProjectMemory } from '../server/projectMemory.ts'
import type { Job } from '../shared.ts'
import type { Signal } from '../server/executionTypes.ts'
const cli = fileURLToPath(new URL('./fixture-opencode.mjs', import.meta.url))
const until = async (fn: () => boolean) => {
  for (let i = 0; i < 1000; i++) {
    if (fn()) return
    await delay(15)
  }
  assert.fail('Timeout waiting for M62')
}
const envelope = (value: unknown) => questionMarker + '\n' + JSON.stringify(value)
const good = { question: 'Choose a mode?', reason: 'Two alternatives', options: ['Light', 'Dark'] }
const git = (cwd: string, ...args: string[]) =>
  execFileSync(process.platform === 'win32' ? 'git.exe' : 'git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: 10000,
  }).trim()
function setup(t: TestContext, managed = false) {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-m62-test-'))),
    home = join(base, 'monitor'),
    alpha = join(base, 'alpha'),
    beta = join(base, 'beta'),
    trace = join(base, 'trace.jsonl')
  for (const d of [home, alpha, beta]) fs.mkdirSync(d)
  if (managed) {
    for (const root of [alpha, beta]) {
      initializeGit(root, true)
      git(root, 'config', '--local', 'user.name', 'Studio Fixture')
      git(root, 'config', '--local', 'user.email', 'fixture@example.invalid')
      if (gitStatus(root, true).unborn) baselineCommit(root, [], 'Initial empty fixture')
    }
  } else for (const root of [alpha, beta]) fs.writeFileSync(join(root, 'note.txt'), 'Synthetic fixture')
  const env = {
    MONITOR_HOME: home,
    CODEX_HOME: join(base, 'codex'),
    STUDIO_OPENCODE: cli,
    AI_STUDIO_ROLE_DIR: join(base, 'roles'),
    MOCK_OPENCODE_MEMORY_TRACE: trace,
    MOCK_OPENCODE_NO_PID: '1',
  }
  const prior = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  Object.assign(process.env, env)
  let store = createStore(home, () => {}),
    studio = createStudio(
      store,
      () => {},
      async () => {
        assert.fail('Legacy engine')
      },
      async () => '',
      true,
      managed,
    )
  t.after(() => {
    studio.close()
    store.close()
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    if (dirname(base) === fs.realpathSync(tmpdir()) && basename(base).startsWith('studio-m62-test-'))
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  })
  const a = store.add(alpha, managed),
    b = store.add(beta, managed)
  const make = (roleId: string, person: string) =>
    (
      studio.command({
        action: 'agent',
        roleId,
        person,
        provider: 'opencode',
        model: 'openai/alternate',
      }) as { id: string }
    ).id
  const lead = make('lead', 'Lead'),
    worker = make('dev', 'Writer')
  studio.saveTeam(a.id, [lead, worker])
  studio.saveTeam(b.id, [lead, worker])
  const command = (d: Record<string, unknown>) => studio.command(d)
  const create = (description: string, role = lead, project = a.id, budget = 0) =>
    (
      command({
        action: 'create',
        project,
        roles: [role],
        provider: 'opencode',
        title: 'Fixture',
        description,
        budget,
      }) as { id: string }
    ).id
  const job = (id: string) => studio.snapshot().jobs.find((j) => j.id === id)!
  const wait = async (id: string, status: string) =>
    until(() => job(id).status === status && studio.running() === 0)
  const run = (id: string) => command({ action: 'run', id, confirm: true })
  const answer = (id: string, fields: Record<string, unknown> = { optionId: '2' }) => {
    const q = job(id).question!
    return command({
      action: 'answerQuestion',
      id,
      project: job(id).project,
      questionId: q.id,
      attempt: q.attempt,
      confirm: true,
      ...fields,
    })
  }
  const entries = () =>
    fs.existsSync(trace)
      ? fs
          .readFileSync(trace, 'utf8')
          .trim()
          .split('\n')
          .map(
            (l) =>
              JSON.parse(l) as {
                prompt: string
                model: string
                agent: string
                pid: number
                policies: { action: string; resource: string; effect: string }[]
              },
          )
      : []
  return {
    a,
    b,
    alpha,
    beta,
    lead,
    worker,
    create,
    command,
    run,
    wait,
    job,
    answer,
    entries,
    get studio() {
      return studio
    },
    get store() {
      return store
    },
    reopen() {
      studio.close()
      store.close()
      store = createStore(home, () => {})
      studio = createStudio(
        store,
        () => {},
        async () => {
          assert.fail('Legacy engine')
        },
        async () => '',
        true,
        managed,
      )
    },
  }
}

test('M62 strict final question parser, bounded unique choices and no control/credentials/extra fields', () => {
  const parsed = parseQuestion(envelope(good))
  assert.equal(parsed.kind, 'question')
  assert.equal(parseQuestion('Example quoted: ' + envelope(good)).kind, 'none')
  for (const invalid of [
    envelope({ ...good, extra: true }),
    envelope({ ...good, options: ['Light', ' light '] }),
    envelope({ ...good, options: ['One'] }),
    envelope({ ...good, options: ['One', 'Two', 'Three', 'Four', 'Five'] }),
    envelope({ ...good, question: 'x '.repeat(251) }),
    envelope({ ...good, reason: 'x '.repeat(151) }),
    envelope({ ...good, options: ['x '.repeat(61), 'Other'] }),
    envelope({ ...good, question: 'x\u0000y' }),
    envelope({ ...good, question: 'api_key=SECRET_VALUE_M62' }),
    envelope(good) + '\nMore text',
    questionMarker + ' {}',
    questionMarker + '\n{bad JSON',
  ])
    assert.equal(parseQuestion(invalid).kind, 'invalid')
})

test('M62 planner pauses without CLI/slot, persists across reopen, strict answer nonce, frozen memory and explicit plan approval', async (t) => {
  const f = setup(t)
  const old = f.create('Existing draft')
  const oldRow = f.store.db.prepare('select data from studio_jobs where id=?').get(old)?.data
  const memory = saveProjectMemory(
    f.store.db,
    f.a.id,
    { architecture: 'M62_FIRST_MEMORY', stack: '', conventions: '', decisions: '', pitfalls: '' },
    null,
  )
  const id = (
    f.command({
      action: 'plan',
      project: f.a.id,
      roles: [f.lead, f.worker],
      provider: 'opencode',
      planner: f.lead,
      title: 'Plan fixture',
      description: '[oc-question-plan] worker-id: ' + f.worker,
      confirm: true,
      memoryRevision: memory.revision,
    }) as { id: string }
  ).id
  await f.wait(id, waitingForAnswer)
  const first = structuredClone(f.job(id)),
    q = first.question!,
    session = first.steps[0].session
  assert.equal(first.steps[0].status, waitingForAnswer)
  assert.equal(first.steps[0].tokens, 130)
  assert.equal(first.slots, undefined)
  assert.equal(f.studio.running(), 0)
  assert.equal(f.studio.busy(f.a.id), true)
  assert.equal(f.studio.busy(f.b.id), false)
  assert.equal(f.entries().length, 1)
  assert.throws(() => process.kill(f.entries()[0].pid, 0))
  const stored = f.store.db.prepare('select data from studio_jobs where id=?').get(id)?.data
  f.reopen()
  assert.deepEqual(JSON.parse(JSON.stringify(f.job(id))), JSON.parse(JSON.stringify(first)))
  assert.equal(f.store.db.prepare('select data from studio_jobs where id=?').get(id)?.data, stored)
  assert.equal(f.store.db.prepare('select data from studio_jobs where id=?').get(old)?.data, oldRow)
  assert.throws(() => f.create('New competing task'), /существующей задачи/)
  assert.throws(() => f.run(old), /Папки пересекаются|одна задача/)
  assert.throws(() => f.command({ action: 'deleteJob', id, confirm: true }), /ответьте/)
  assert.throws(() => f.command({ action: 'run', id, confirm: true }), /ответьте/)
  assert.throws(() => f.answer(id, { project: f.b.id }), QuestionNotFound)
  assert.throws(() => f.answer(id, { questionId: 'wrong' }), QuestionConflict)
  assert.throws(() => f.answer(id, { attempt: q.attempt + 1 }), QuestionConflict)
  assert.throws(() => f.answer(id, { optionId: 'invalid' }))
  assert.throws(() => f.answer(id, { text: 'Both', optionId: '2' }))
  assert.throws(() => f.answer(id, { text: 'api_key=SECRET_VALUE_M62' }))
  assert.throws(() => f.answer(id, { text: 'x '.repeat(251) }))
  assert.throws(() => f.answer(id, { optionId: '1', budget: 999999 }))
  f.studio.saveTeam(f.a.id, [f.worker])
  assert.throws(() => f.answer(id), /Назначенный исполнитель/)
  assert.equal(f.job(id).question?.id, q.id)
  f.studio.saveTeam(f.a.id, [f.lead, f.worker])
  assert.equal(f.entries().length, 1)
  const other = f.create('Independent read', f.lead, f.b.id)
  f.run(other)
  await f.wait(other, 'На проверке')
  const next = saveProjectMemory(
    f.store.db,
    f.a.id,
    { ...memory.sections, architecture: 'M62_SECOND_MEMORY' },
    memory.revision,
  )
  assert.notEqual(next.revision, memory.revision)
  f.answer(id, { text: 'Выбираем тёмную тему без новых зависимостей' })
  assert.throws(
    () =>
      f.command({
        action: 'answerQuestion',
        id,
        project: f.a.id,
        questionId: q.id,
        attempt: q.attempt,
        optionId: '1',
        confirm: true,
      }),
    QuestionConflict,
  )
  await f.wait(id, 'На утверждении')
  const planned = f.job(id)
  assert.equal(planned.question, undefined)
  assert.equal(planned.steps[0].attempt, 2)
  assert.equal(planned.steps[0].tokens, 260)
  assert.notEqual(planned.steps[0].session, session)
  assert.equal(planned.steps[0].questions?.[0].answer?.text, 'Выбираем тёмную тему без новых зависимостей')
  assert.equal(planned.plan?.approved, undefined)
  assert.equal(fs.existsSync(join(f.alpha, 'app.js')), false)
  assert.equal(planned.projectMemory?.revision, memory.revision)
  const second = f.entries()[2]
  assert.ok(second.prompt.includes('M62_FIRST_MEMORY') && !second.prompt.includes('M62_SECOND_MEMORY'))
  assert.ok(second.prompt.includes(q.text))
  assert.ok(second.prompt.includes('Выбираем тёмную тему без новых зависимостей'))
  assert.ok(second.agent.includes('reader'))
  assert.ok(
    !second.policies.some(
      (r) =>
        r.effect === 'allow' &&
        (r.resource.startsWith('edit:') ||
          r.resource.startsWith('shell:') ||
          r.resource.startsWith('question:')),
    ),
  )
  f.command({ action: 'approve', id, confirm: true, revision: planned.plan!.revision })
  await f.wait(id, 'На проверке')
  assert.equal(f.job(id).steps[1].model, 'openai/alternate')
  assert.equal(fs.readFileSync(join(f.alpha, 'app.js'), 'utf8'), 'export const answer = 42;\n')
  assert.ok(f.entries().at(-1)?.prompt.includes('Выбираем тёмную тему без новых зависимостей'))
  const relevant = f.store.history(Number.MAX_SAFE_INTEGER).filter((e) => e.task === id)
  assert.ok(relevant.some((e) => e.type === 'question'))
  assert.ok(relevant.some((e) => e.type === 'answer' && e.attempt === 1))
  assert.ok(!JSON.stringify(relevant).includes('SECRET_VALUE_M62'))
})

test('M62 managed Git writer preserves partial bytes while waiting; exact branch guard before answer; cancel no run', async (t) => {
  const f = setup(t, true),
    id = f.create('[oc-question-partial]', f.worker),
    draft = f.create('Later', f.lead)
  f.run(id)
  await f.wait(id, waitingForAnswer)
  const first = structuredClone(f.job(id)),
    q = first.question!,
    branch = first.git!.taskBranch
  assert.equal(git(f.alpha, 'branch', '--show-current'), branch)
  assert.equal(fs.readFileSync(join(f.alpha, 'app.js'), 'utf8'), 'export const answer = 1;\n')
  assert.deepEqual(first.steps[0].files, ['app.js'])
  assert.equal(first.steps[0].tokens, 260)
  assert.equal(first.git?.files?.length, 1)
  assert.equal((await f.studio.gitCommand({ action: 'status', project: f.a.id })).active, true)
  for (const action of ['commit', 'merge', 'push'])
    await assert.rejects(
      f.studio.gitCommand({ action, project: f.a.id, job: id, confirm: true }),
      /завершите выполняющуюся/,
    )
  assert.throws(() => f.run(draft), /одна задача/)
  assert.throws(() => f.command({ action: 'deleteJob', id, confirm: true }), /ответьте/)
  fs.writeFileSync(join(f.alpha, 'app.js'), 'external fixture edit')
  assert.throws(() => f.answer(id), /не подтверждённые|изменил/)
  assert.equal(f.job(id).question?.id, q.id)
  assert.equal(f.job(id).steps[0].questions?.[0].answer, undefined)
  assert.equal(f.entries().length, 1)
  fs.writeFileSync(join(f.alpha, 'app.js'), 'export const answer = 1;\n')
  f.answer(id)
  await f.wait(id, 'На проверке')
  const finished = f.job(id)
  assert.equal(finished.git!.taskBranch, branch)
  assert.equal(finished.steps[0].attempt, 2)
  assert.equal(finished.steps[0].tokens, 520)
  assert.deepEqual(finished.steps[0].files, ['app.js'])
  assert.equal(finished.steps[0].questions?.[0].answer?.optionId, '2')
  assert.equal(fs.readFileSync(join(f.alpha, 'app.js'), 'utf8'), 'export const answer = 42;\n')
  assert.notEqual(f.entries()[0].pid, f.entries()[1].pid)
  await f.studio.gitCommand({
    action: 'commit',
    project: f.a.id,
    job: id,
    message: 'Fixture task',
    confirm: true,
  })
  await f.studio.gitCommand({
    action: 'merge',
    project: f.a.id,
    job: id,
    baseBranch: finished.git!.baseBranch,
    taskBranch: branch,
    confirm: true,
  })
  const canceled = f.create('[oc-question]', f.lead)
  f.run(canceled)
  await f.wait(canceled, waitingForAnswer)
  const cancelQ = f.job(canceled).question!,
    count = f.entries().length
  assert.throws(() => f.command({ action: 'stop', id: canceled }), /Подтвердите/)
  f.command({ action: 'stop', id: canceled, confirm: true })
  assert.equal(f.job(canceled).status, 'Прервано')
  assert.equal(f.job(canceled).question, undefined)
  assert.ok(f.job(canceled).steps[0].questions?.[0].cancelledAt)
  assert.equal(f.entries().length, count)
  assert.equal(f.studio.busy(f.a.id), false)
  assert.throws(
    () =>
      f.command({
        action: 'answerQuestion',
        id: canceled,
        project: f.a.id,
        questionId: cancelQ.id,
        attempt: cancelQ.attempt,
        optionId: '1',
        confirm: true,
      }),
    QuestionConflict,
  )
  assert.equal(fs.readFileSync(join(f.alpha, 'app.js'), 'utf8'), 'export const answer = 42;\n')
})

test('M62 repeated and max-three clarification guards, no re-run after budget exhaustion', async (t) => {
  const f = setup(t)
  const repeated = f.create('[oc-question-repeat]')
  f.run(repeated)
  await f.wait(repeated, waitingForAnswer)
  f.answer(repeated)
  await f.wait(repeated, 'Заблокировано')
  assert.equal(f.job(repeated).question, undefined)
  assert.equal(f.job(repeated).steps[0].questions?.length, 1)
  assert.match(f.job(repeated).steps[0].result || '', /Повторный вопрос/)
  const many = f.create('[oc-question-many]')
  f.run(many)
  for (let n = 0; n < 3; n++) {
    await f.wait(many, waitingForAnswer)
    f.answer(many)
  }
  await f.wait(many, 'Заблокировано')
  assert.equal(f.job(many).question, undefined)
  assert.equal(f.job(many).steps[0].questions?.length, 3)
  assert.equal(f.job(many).steps[0].tokens, 520)
  const limit = f.create('[oc-question]', f.lead, f.a.id, 130)
  f.run(limit)
  await f.wait(limit, 'Лимит токенов')
  assert.equal(f.job(limit).question, undefined)
  assert.equal(f.job(limit).steps[0].questions, undefined)
  assert.equal(f.studio.busy(f.a.id), false)
})

test('M62 real fixture stream: only full terminal model text is eligible, malformed/secret/length/error/tool/failed write/syntax not waiting', async (t) => {
  const f = setup(t)
  for (const marker of [
    'malformed',
    'secret',
    'length',
    'error',
    'nofinal',
    'native',
    'failed-write',
    'syntax',
  ]) {
    const signals: Signal[] = []
    const result = await executeOpenCode({
      cwd: f.alpha,
      provider: 'opencode',
      model: 'openai/alternate',
      write: marker === 'failed-write' || marker === 'syntax',
      prompt: '[oc-question-' + marker + ']',
      signal: new AbortController().signal,
      report: (s) => signals.push(s),
    })
    assert.match(result, /^БЛОКИРОВКА/i, marker)
    assert.equal(parseQuestion(result).kind, 'none')
    assert.ok(!JSON.stringify({ result, signals }).includes('SECRET_VALUE_M62'))
  }
  for (const marker of ['tool', 'quoted']) {
    const result = await executeOpenCode({
      cwd: f.beta,
      provider: 'opencode',
      model: 'openai/alternate',
      write: false,
      prompt: '[oc-question-' + marker + ']',
      signal: new AbortController().signal,
      report: () => {},
    })
    assert.equal(parseQuestion(result).kind, 'none')
    assert.doesNotMatch(result, /^БЛОКИРОВКА/)
  }
  const result = await executeOpenCode({
    cwd: f.beta,
    provider: 'opencode',
    model: 'openai/alternate',
    write: true,
    prompt: '[oc-question]',
    signal: new AbortController().signal,
    report: () => {},
  })
  assert.equal(parseQuestion(result).kind, 'question')
  assert.equal(fs.existsSync(join(f.beta, 'app.js')), false)
})

test('M62 local fixture releases model slot during waiting; offline after explicit answer never spawns a model run', async (t) => {
  const f = setup(t)
  let online = true
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/show')
    assert.equal(JSON.parse(String(init?.body)).model, 'qwen3.5:9b-opencode16k')
    if (!online) throw Error('Synthetic local provider offline')
    return Response.json({ parameters: 'num_ctx 16384', details: { parent_model: 'qwen3.5:9b' } })
  })
  const local = (
    f.command({
      action: 'agent',
      roleId: 'lead',
      person: 'Local fixture',
      provider: 'opencode',
      model: 'ollama/qwen3.5:9b-opencode16k',
    }) as { id: string }
  ).id
  f.studio.saveTeam(f.a.id, [local])
  f.studio.saveTeam(f.b.id, [local])
  const first = f.create('[oc-question]', local, f.a.id),
    other = f.create('Independent local read', local, f.b.id)
  f.run(first)
  await f.wait(first, waitingForAnswer)
  assert.equal(f.job(first).steps[0].model, 'ollama/qwen3.5:9b-opencode16k')
  assert.equal(f.studio.running(), 0)
  f.run(other)
  await f.wait(other, 'На проверке')
  assert.equal(f.job(other).steps[0].model, 'ollama/qwen3.5:9b-opencode16k')
  assert.equal(f.entries().length, 2)
  online = false
  f.answer(first)
  await f.wait(first, 'Ошибка')
  assert.equal(f.entries().length, 2, 'offline preflight must not spawn another run')
  assert.equal(f.job(first).steps[0].tokens, 130)
  assert.equal(f.job(first).question, undefined)
  assert.equal(f.job(first).steps[0].questions?.[0].answer?.optionId, '2')
  assert.match(f.job(first).error || '', /Ollama|Qwen/)
})
