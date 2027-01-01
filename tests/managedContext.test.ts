import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createStore } from '../server/store.ts'
import { createStudio } from '../server/studio.ts'
import {
  parseSkill,
  initManagedSkills,
  listSkills,
  importSkill,
  resolveSkills,
  deleteSkill,
  skillPrompt,
} from '../server/managedSkills.ts'
import { createGraphify } from '../server/graphify.ts'
import { installed } from '../server/graphifyRuntime.ts'
import { initializeGit, baselineCommit, gitStatus } from '../server/gitWorkflow.ts'
import { saveProjectMemory } from '../server/projectMemory.ts'
import { initProjectGraph, graphSettings, setGraphEnabled, setGraphRefresh } from '../server/projectGraph.ts'
import type {
  SkillRef,
  StudioSkill,
  GraphifyContext,
  GraphifyStatus,
  GraphifyRefresh,
  Job,
} from '../shared.ts'
const cli = fileURLToPath(new URL('./fixture-opencode.mjs', import.meta.url))
const skill = (name: string, version: string, body: string) =>
  `---\nname: ${name}\ndescription: Compact synthetic skill description.\nmetadata:\n  version: "${version}"\n---\n${body}\n`
const ref = (s: SkillRef): SkillRef => ({ id: s.id, version: s.version, hash: s.hash })
const git = (cwd: string, ...args: string[]) =>
  execFileSync(process.platform === 'win32' ? 'git.exe' : 'git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: 10000,
  }).trim()
const until = async (fn: () => boolean) => {
  for (let i = 0; i < 4000; i++) {
    if (fn()) return
    await delay(15)
  }
  assert.fail('Timeout waiting for Studio fixture')
}
function setup(
  t: TestContext,
  managed = false,
  wrapGraph: (g: ReturnType<typeof createGraphify>) => ReturnType<typeof createGraphify> = (g) => g,
) {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-m63-test-'))),
    home = join(base, 'monitor'),
    alpha = join(base, 'alpha'),
    beta = join(base, 'beta'),
    trace = join(base, 'trace.jsonl')
  for (const d of [home, alpha, beta]) fs.mkdirSync(d)
  for (const root of [alpha, beta]) {
    if (managed) {
      initializeGit(root, true)
      git(root, 'config', '--local', 'user.name', 'Studio Fixture')
      git(root, 'config', '--local', 'user.email', 'fixture@example.invalid')
      if (gitStatus(root, true).unborn) baselineCommit(root, [], 'Initial empty fixture')
    }
    fs.writeFileSync(join(root, 'note.txt'), 'Synthetic fixture')
    fs.writeFileSync(join(root, 'app.js'), 'export function baselineValue() { return 7 }\n')
    if (managed)
      (git(root, 'add', '--', 'note.txt', 'app.js'),
        git(
          root,
          '-c',
          'commit.gpgsign=false',
          '-c',
          'core.hooksPath=NUL',
          'commit',
          '-qm',
          'Baseline fixture',
        ))
  }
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
      wrapGraph(createGraphify(home)),
    )
  t.after(() => {
    studio.close()
    store.close()
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    if (dirname(base) === fs.realpathSync(tmpdir()) && basename(base).startsWith('studio-m63-test-'))
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  })
  const a = store.add(alpha, managed),
    b = store.add(beta, managed)
  const command = (d: Record<string, unknown>, context?: GraphifyContext) => studio.command(d, context)
  const make = (roleId: string, person: string, skills?: SkillRef[]) =>
    (
      command({
        action: 'agent',
        roleId,
        person,
        provider: 'opencode',
        model: 'openai/alternate',
        ...(skills ? { skillRefs: skills } : {}),
      }) as { id: string }
    ).id
  const edit = (id: string, roleId: string, person: string, skills: SkillRef[]) =>
    command({
      action: 'agent',
      id,
      roleId,
      person,
      provider: 'opencode',
      model: 'openai/alternate',
      skillRefs: skills,
    })
  const lead = make('lead', 'Lead'),
    worker = make('dev', 'Writer')
  studio.saveTeam(a.id, [lead, worker])
  studio.saveTeam(b.id, [lead, worker])
  const job = (id: string) => studio.snapshot().jobs.find((j) => j.id === id)!
  const wait = async (id: string, status: string) =>
    until(() => job(id).status === status && studio.running() === 0)
  const create = (description: string, role = worker, project = a.id) => ({
    action: 'create',
    project,
    roles: [role],
    provider: 'opencode',
    title: 'Fixture',
    description,
  })
  const idFor = (d: Record<string, unknown>, ctx?: GraphifyContext) => (command(d, ctx) as { id: string }).id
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
    home,
    lead,
    worker,
    make,
    edit,
    create,
    idFor,
    command,
    wait,
    job,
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
        wrapGraph(createGraphify(home)),
      )
    },
  }
}

test('M63 managed text-only SKILL.md, exact version/hash, bounded selection, mutation and deletion guards', () => {
  const db = new DatabaseSync(':memory:')
  try {
    initManagedSkills(db)
    const builtins = listSkills(db)
    assert.equal(builtins.length, 3)
    assert.ok(builtins.every((s) => s.builtin))
    assert.equal(builtins.find((s) => s.id === 'ponytail')?.license, 'MIT')
    const one = importSkill(db, skill('manual-skill', '1', 'M63 version one.'))
    assert.deepEqual(importSkill(db, skill('manual-skill', '1', 'M63 version one.')), one)
    assert.throws(
      () => importSkill(db, skill('manual-skill', '1', 'M63 changed version one.')),
      /другим содержимым/,
    )
    const two = importSkill(db, skill('manual-skill', '2', 'M63 version two.'))
    assert.notEqual(one.hash, two.hash)
    assert.equal(resolveSkills(db, [ref(one)])[0].instructions, 'M63 version one.')
    assert.throws(() => resolveSkills(db, [ref(one), ref(two)]))
    assert.throws(() => resolveSkills(db, [{ ...ref(one), hash: 'a'.repeat(64) }]))
    for (const bad of [
      skill('UPPER', '1', 'x'),
      skill('bad--name', '1', 'x'),
      skill('ponytail', '1', 'x'),
      skill('too-long', '1', 'a '.repeat(901)),
      skill('secret-test', '1', 'api_key=SECRET_VALUE_M63'),
      skill('script-test', '1', 'x').replace('metadata:', 'allowed-tools: Bash\nmetadata:'),
      skill('duplicate-name', '1', 'x').replace('metadata:', 'name: duplicate-name\nmetadata:'),
      skill('control-test', '1', 'a\u0000b'),
    ])
      assert.throws(() => importSkill(db, bad))
    const long1 = importSkill(db, skill('long-one', '1', 'a '.repeat(800))),
      long2 = importSkill(db, skill('long-two', '1', 'b '.repeat(800)))
    assert.throws(() => resolveSkills(db, [ref(long1), ref(long2)]), /2400/)
    assert.throws(
      () =>
        deleteSkill(db, ref(one), [
          { id: 'role', name: 'Role', instruction: 'x', write: false, skillRefs: [ref(one)] },
        ]),
      /снимите назначение/,
    )
    deleteSkill(db, ref(one), [])
    assert.throws(() => resolveSkills(db, [ref(one)]))
    assert.equal(resolveSkills(db, [ref(two)])[0].instructions, 'M63 version two.')
    assert.throws(() => deleteSkill(db, ref(builtins[0]), []))
  } finally {
    db.close()
  }
})

test('M63 actual Studio mock CLI: project/rule/skill isolation, exact frozen planner/worker versions after edits and delete, no native tool expansion', async (t) => {
  const f = setup(t)
  const old = f.idFor(f.create('Old draft', f.lead)),
    oldRow = f.store.db.prepare('select data from studio_jobs where id=?').get(old)?.data
  const pony = f.studio.snapshot().skills.find((s) => s.id === 'ponytail')!,
    evidence = f.studio.snapshot().skills.find((s) => s.id === 'evidence-check')!
  const one = f.studio.skillCommand({
    action: 'import',
    markdown: skill('project-style', '1', 'M63_STYLE_ONE'),
    confirm: true,
  }) as { skill: StudioSkill }
  const two = f.studio.skillCommand({
    action: 'import',
    markdown: skill('project-style', '2', 'M63_STYLE_TWO'),
    confirm: true,
  }) as { skill: StudioSkill }
  f.command({
    action: 'role',
    id: 'lead',
    name: 'Руководитель',
    instruction: 'Read only planning',
    write: false,
    skillRefs: [ref(evidence)],
  })
  const inherited = f.make('lead', 'Inherited')
  assert.deepEqual(f.studio.snapshot().agents.find((a) => a.id === inherited)?.skillRefs, [ref(evidence)])
  f.edit(inherited, 'lead', 'Inherited', [])
  assert.equal(f.studio.snapshot().agents.find((a) => a.id === inherited)?.skillRefs, undefined)
  f.edit(f.lead, 'lead', 'Lead', [ref(evidence)])
  f.edit(f.worker, 'dev', 'Writer', [ref(pony), ref(one.skill)])
  assert.throws(
    () => f.studio.skillCommand({ action: 'delete', ...ref(one.skill), confirm: true }),
    /снимите назначение/,
  )
  const memory = saveProjectMemory(
    f.store.db,
    f.a.id,
    { architecture: 'M63_ARCH_FROZEN', stack: '', conventions: '', decisions: '', pitfalls: '' },
    null,
  )
  const id = f.idFor({
    action: 'plan',
    project: f.a.id,
    roles: [f.lead, f.worker],
    provider: 'opencode',
    planner: f.lead,
    title: 'Plan fixture',
    description: '[oc-plan] worker-id: ' + f.worker,
    confirm: true,
    memoryRevision: memory.revision,
  })
  await f.wait(id, 'На утверждении')
  assert.equal(f.job(id).skillSnapshots?.[f.worker]?.[1].hash, one.skill.hash)
  assert.ok(!JSON.stringify(f.studio.snapshot()).includes('M63_STYLE_ONE'))
  assert.ok(
    f.entries()[0].prompt.includes('evidence-check') && !f.entries()[0].prompt.includes('M63_STYLE_ONE'),
  )
  f.edit(f.worker, 'dev', 'Writer', [ref(pony), ref(two.skill)])
  f.studio.skillCommand({ action: 'delete', ...ref(one.skill), confirm: true })
  assert.equal(
    (f.studio.skillCommand({ action: 'get', ...ref(one.skill) }) as { skill: StudioSkill | null }).skill,
    null,
  )
  assert.equal(
    (
      f.studio.skillCommand({
        action: 'snapshot',
        project: f.a.id,
        job: id,
        workerId: f.worker,
        ...ref(one.skill),
      }) as { skill: StudioSkill }
    ).skill.instructions,
    'M63_STYLE_ONE',
  )
  assert.throws(() =>
    f.studio.skillCommand({
      action: 'snapshot',
      project: f.b.id,
      job: id,
      workerId: f.worker,
      ...ref(one.skill),
    }),
  )
  f.reopen()
  f.command({ action: 'approve', id, confirm: true, revision: f.job(id).plan!.revision })
  await f.wait(id, 'На проверке')
  const p = f.entries()[1].prompt
  assert.ok(
    p.includes('M63_STYLE_ONE') &&
      !p.includes('M63_STYLE_TWO') &&
      p.includes('ponytail') &&
      p.includes('M63_ARCH_FROZEN'),
  )
  assert.equal(p.split('M63_STYLE_ONE').length, 2)
  const next = f.idFor(f.create('[oc-write]'))
  f.command({ action: 'run', id: next, confirm: true })
  await f.wait(next, 'На проверке')
  assert.ok(
    f.entries()[2].prompt.includes('M63_STYLE_TWO') && !f.entries()[2].prompt.includes('M63_STYLE_ONE'),
  )
  assert.equal(f.store.db.prepare('select data from studio_jobs where id=?').get(old)?.data, oldRow)
  f.command({ action: 'run', id: old, confirm: true })
  await f.wait(old, 'На проверке')
  assert.ok(!f.entries()[3].prompt.includes('Выбранные пользователем управляемые навыки'))
  for (const entry of f.entries()) {
    assert.ok(
      !entry.policies.some(
        (r) =>
          r.effect === 'allow' &&
          (r.action === 'skill.use' ||
            r.action === 'plugin.use' ||
            r.resource.startsWith('skill:') ||
            r.resource.startsWith('shell:')),
      ),
    )
  }
  assert.ok(f.store.history(Number.MAX_SAFE_INTEGER).some((e) => e.task === id && e.type === 'skill'))
})

test('M63 actual Graphify code-only adapter + managed Git OpenCode fixture: explicit fresh attach, exact frozen skills, stale after partial write skips, no auto scan or model', async (t) => {
  if (!(await installed())) return t.skip('Pinned Windows Graphify private runtime not installed')
  const f = setup(t, true),
    pony = f.studio.snapshot().skills.find((s) => s.id === 'ponytail')!
  f.edit(f.worker, 'dev', 'Writer', [ref(pony)])
  assert.equal(
    ((await f.studio.graphCommand({ action: 'status', project: f.a.id })) as GraphifyStatus).state,
    'disabled',
  )
  await f.studio.graphCommand({ action: 'enable', project: f.a.id, enabled: true, confirm: true })
  // M63 original explicit-only context scenario, opt out of M64 auto refresh.
  await f.studio.graphCommand({ action: 'autoRefresh', project: f.a.id, enabled: false, confirm: true })
  assert.equal(f.store.state().projects.find((p) => p.id === f.a.id)?.graphify?.enabled, true)
  const built = (await f.studio.graphCommand({
    action: 'build',
    project: f.a.id,
    confirm: true,
  })) as GraphifyStatus
  assert.equal(built.state, 'ready')
  assert.ok(built.indexDigest)
  const result = (await f.studio.graphCommand({
    action: 'query',
    project: f.a.id,
    query: 'baselineValue',
    budget: 1000,
    confirm: true,
  })) as { context: GraphifyContext }
  const graph = result.context
  assert.ok(graph.text.includes('app.js') && graph.text.includes('baselineValue'))
  assert.ok(graph.chars <= 1000)
  assert.equal(f.entries().length, 0)
  assert.ok(!JSON.stringify(f.store.state()).includes(graph.text))
  const d = {
    ...f.create('[oc-question-partial]'),
    graphContextId: graph.id,
    graphPolicy: 'initial-orientation',
  }
  assert.throws(() => f.idFor(d), /не подтверждён/)
  await assert.rejects(f.studio.validateGraphRequest({ ...d, project: f.b.id }), /устарел|отсутствует/)
  fs.writeFileSync(join(f.alpha, 'app.js'), 'export function baselineValue() { return 8 }\n')
  await assert.rejects(f.studio.validateGraphRequest(d), /устарел/)
  fs.writeFileSync(join(f.alpha, 'app.js'), 'export function baselineValue() { return 7 }\n')
  const verified = await f.studio.validateGraphRequest(d)
  assert.deepEqual(verified, graph)
  const id = f.idFor(d, verified)
  const oldGraph = f.job(id).graphContext
  assert.equal(oldGraph?.id, graph.id)
  assert.ok(!Object.hasOwn(f.job(id).graphContext!, 'text'))
  const beforeBranch = gitStatus(f.alpha, true).branch
  fs.writeFileSync(join(f.alpha, 'app.js'), 'export function baselineValue() { return 9 }\n')
  await assert.rejects(f.studio.validateGraphRequest({ action: 'run', id, confirm: true }), /устарел/)
  assert.equal(f.entries().length, 0)
  assert.equal(gitStatus(f.alpha, true).branch, beforeBranch)
  fs.writeFileSync(join(f.alpha, 'app.js'), 'export function baselineValue() { return 7 }\n')
  await f.studio.validateGraphRequest({ action: 'run', id, confirm: true })
  f.command({ action: 'run', id, confirm: true })
  await f.wait(id, 'Ожидает ответа')
  assert.ok(f.job(id).graphContext?.usedAt)
  assert.equal(f.job(id).graphContext?.lastState, 'ready')
  assert.ok(
    f.entries()[0].prompt.includes('baselineValue') &&
      f.entries()[0].prompt.includes('Graphify · проверенная локальная карта'),
  )
  assert.ok(f.entries()[0].prompt.includes('ponytail'))
  assert.equal(f.entries().length, 1)
  assert.equal(
    ((await f.studio.graphCommand({ action: 'status', project: f.a.id })) as GraphifyStatus).state,
    'busy',
  )
  await assert.rejects(f.studio.graphCommand({ action: 'build', project: f.a.id, confirm: true }), /занят/)
  f.edit(f.worker, 'dev', 'Writer', [])
  const q = f.job(id).question!
  f.command({
    action: 'answerQuestion',
    id,
    project: f.a.id,
    questionId: q.id,
    attempt: q.attempt,
    optionId: '2',
    confirm: true,
  })
  await f.wait(id, 'На проверке')
  assert.equal(f.job(id).steps[0].tokens, 520)
  assert.equal(f.job(id).graphContext?.lastState, 'stale')
  assert.equal(f.entries().length, 2)
  assert.ok(f.entries()[1].prompt.includes('ponytail'))
  assert.ok(!f.entries()[1].prompt.includes('Graphify · проверенная локальная карта'))
  assert.ok(!f.entries()[1].prompt.includes('baselineValue'))
  assert.equal(
    (
      (await f.studio.graphCommand({ action: 'snapshot', project: f.a.id, job: id })) as {
        context: GraphifyContext
      }
    ).context.text,
    graph.text,
  )
  await assert.rejects(f.studio.graphCommand({ action: 'snapshot', project: f.b.id, job: id }))
  assert.ok(
    f.store
      .history(Number.MAX_SAFE_INTEGER)
      .some((e) => e.task === id && e.type === 'graph' && e.title.includes('устарел')),
  )
  assert.equal(fs.readFileSync(join(f.alpha, 'app.js'), 'utf8'), 'export const answer = 42;\n')
  assert.equal(fs.existsSync(join(f.alpha, 'graphify-out')), false)
  assert.equal(
    fs.readFileSync(join(f.beta, 'app.js'), 'utf8'),
    'export function baselineValue() { return 7 }\n',
  )
})

test('M64 migration preserves existing manual-only Graphify, new enable defaults auto without scanning', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(
      "CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('old'),('new');CREATE TABLE studio_graph_projects(project TEXT PRIMARY KEY,enabled INTEGER NOT NULL,context TEXT);INSERT INTO studio_graph_projects VALUES('old',1,NULL)",
    )
    initProjectGraph(db)
    assert.deepEqual(graphSettings(db, 'old'), { enabled: true, autoRefresh: false })
    setGraphEnabled(db, 'old', true)
    assert.equal(graphSettings(db, 'old').autoRefresh, false)
    setGraphEnabled(db, 'new', true)
    assert.deepEqual(graphSettings(db, 'new'), { enabled: true, autoRefresh: true })
    initProjectGraph(db)
    assert.equal(graphSettings(db, 'new').autoRefresh, true)
  } finally {
    db.close()
  }
})

test('M64 real Graphify post-success queue builds task branch, releases model then locks writes, Git commit and merge update exact branch/head', async (t) => {
  if (!(await installed())) return t.skip('Pinned Graphify missing')
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  const f = setup(t, true, (g) => ({
    ...g,
    async refreshIfChanged(id, root) {
      calls++
      if (calls === 1) await gate
      return g.refreshIfChanged(id, root)
    },
  }))
  const state = () => f.store.state().projects.find((p) => p.id === f.a.id)?.graphify
  try {
    await f.studio.graphCommand({ action: 'enable', project: f.a.id, enabled: true, confirm: true })
    assert.equal(state()?.autoRefresh, true)
    assert.equal(fs.existsSync(join(f.home, 'graphify-index-v1')), false)
    const id = f.idFor(f.create('[oc-write]'))
    f.command({ action: 'run', id, confirm: true })
    await until(() => f.job(id).status === 'На проверке' && f.job(id).graphRefresh?.state === 'building')
    assert.equal(f.job(id).slots, undefined)
    assert.equal(f.job(id).steps[0].status, 'Завершён')
    assert.equal(f.entries().length, 1)
    assert.throws(() => process.kill(f.entries()[0].pid, 0))
    assert.equal(calls, 1)
    const draft = f.idFor(f.create('Next task', f.lead))
    assert.throws(() => f.command({ action: 'run', id: draft, confirm: true }), /Graphify/)
    await assert.rejects(
      f.studio.gitCommand({
        action: 'commit',
        project: f.a.id,
        job: id,
        confirm: true,
        message: 'Fixture task',
      }),
      /завершите/,
    )
    const other = f.idFor(f.create('Other project read', f.lead, f.b.id))
    f.command({ action: 'run', id: other, confirm: true })
    await until(() => f.job(other).status === 'На проверке')
    assert.equal(f.job(other).graphRefresh, undefined)
    release()
    await f.wait(id, 'На проверке')
    const first = f.job(id).graphRefresh!
    assert.equal(first.state, 'ready')
    assert.equal(first.outcome, 'built')
    assert.equal(first.task, id)
    assert.equal(first.index?.branch, f.job(id).git?.taskBranch)
    assert.equal(first.index?.head, f.job(id).git?.baseCommit)
    assert.equal(f.entries().length, 2)
    assert.ok(!f.entries()[0].prompt.includes('Graphify · проверенная локальная карта'))
    f.command({ action: 'accept', id, confirm: true })
    await delay(50)
    assert.equal(calls, 1)
    await f.studio.gitCommand({
      action: 'commit',
      project: f.a.id,
      job: id,
      confirm: true,
      message: 'Fixture task',
    })
    await until(
      () =>
        state()?.refresh?.cause === 'commit' &&
        state()?.refresh?.state === 'ready' &&
        f.studio.running() === 0,
    )
    const committed = state()!.refresh!
    assert.equal(committed.index?.head, f.job(id).git?.taskHead)
    assert.notEqual(committed.index?.head, first.index?.head)
    assert.equal(committed.index?.branch, first.index?.branch)
    assert.equal(f.job(id).graphRefresh?.index?.indexDigest, first.index?.indexDigest)
    const info = f.job(id).git!
    await f.studio.gitCommand({
      action: 'merge',
      project: f.a.id,
      job: id,
      confirm: true,
      baseBranch: info.baseBranch,
      taskBranch: info.taskBranch,
    })
    await until(
      () =>
        state()?.refresh?.cause === 'merge' &&
        state()?.refresh?.state === 'ready' &&
        f.studio.running() === 0,
    )
    assert.equal(state()?.refresh?.index?.branch, info.baseBranch)
    assert.equal(state()?.refresh?.index?.head, f.job(id).git?.merged?.hash)
    assert.equal(calls, 3)
    assert.equal(f.entries().length, 2)
    assert.ok(
      f.store
        .history(Number.MAX_SAFE_INTEGER)
        .some((e) => e.task === id && e.type === 'graph' && e.source === 'Студия · Graphify'),
    )
  } finally {
    release()
    await until(() => f.studio.running() === 0)
  }
})

test('M64 real unchanged skip, disabled and failed/waiting/stopped stages never refresh, manual force and safe error/restart', async (t) => {
  if (!(await installed())) return t.skip('Pinned Graphify missing')
  let calls = 0,
    fail = false
  const f = setup(t, false, (g) => ({
    ...g,
    async refreshIfChanged(id, root) {
      calls++
      if (fail) throw new Error('test failure')
      return g.refreshIfChanged(id, root)
    },
  }))
  const state = () => f.store.state().projects.find((p) => p.id === f.a.id)?.graphify
  const run = async (desc: string, role = f.worker, project = f.a.id, status = 'На проверке') => {
    const id = f.idFor(f.create(desc, role, project))
    f.command({ action: 'run', id, confirm: true })
    await f.wait(id, status)
    return id
  }
  await f.studio.graphCommand({ action: 'enable', project: f.a.id, enabled: true, confirm: true })
  const first = await run('[oc-write]')
  assert.equal(f.job(first).graphRefresh?.outcome, 'built')
  const index = f.job(first).graphRefresh!.index!
  const read = await run('Read only', f.lead)
  assert.equal(f.job(read).graphRefresh?.outcome, 'unchanged')
  assert.equal(f.job(read).graphRefresh?.index?.indexDigest, index.indexDigest)
  assert.equal(f.job(read).graphRefresh?.index?.builtAt, index.builtAt)
  assert.equal(calls, 2)
  const blocked = await run('[oc-writefail]', f.worker, f.a.id, 'Заблокировано')
  assert.equal(f.job(blocked).graphRefresh, undefined)
  const waiting = await run('[oc-question-partial]', f.worker, f.a.id, 'Ожидает ответа')
  assert.equal(f.job(waiting).graphRefresh, undefined)
  f.command({ action: 'stop', id: waiting, confirm: true })
  assert.equal(f.job(waiting).status, 'Прервано')
  const hang = f.idFor(f.create('[oc-hang]'))
  f.command({ action: 'run', id: hang, confirm: true })
  await until(() => f.job(hang).steps[0].session != null)
  f.command({ action: 'stop', id: hang, confirm: true })
  await f.wait(hang, 'Прервано')
  assert.equal(f.job(hang).graphRefresh, undefined)
  const other = await run('[oc-write]', f.worker, f.b.id)
  assert.equal(f.job(other).graphRefresh, undefined)
  assert.equal(calls, 2)
  await f.studio.graphCommand({ action: 'autoRefresh', project: f.a.id, enabled: false, confirm: true })
  const disabled = await run('Read disabled', f.lead)
  assert.equal(f.job(disabled).graphRefresh, undefined)
  assert.equal(calls, 2)
  const forced = (await f.studio.graphCommand({
    action: 'build',
    project: f.a.id,
    confirm: true,
  })) as GraphifyStatus
  assert.equal(forced.refresh?.outcome, 'built')
  assert.equal(forced.refresh?.cause, 'manual')
  assert.equal(forced.autoRefresh, false)
  const forcedIndex = forced.indexDigest
  await f.studio.graphCommand({ action: 'autoRefresh', project: f.a.id, enabled: true, confirm: true })
  fail = true
  const failed = await run('Successful task graph failure', f.lead)
  assert.equal(f.job(failed).status, 'На проверке')
  assert.equal(f.job(failed).graphRefresh?.state, 'error')
  assert.equal(f.job(failed).graphRefresh?.index?.indexDigest, forcedIndex)
  assert.equal(calls, 3)
  const checked = (await f.studio.graphCommand({ action: 'status', project: f.a.id })) as GraphifyStatus
  assert.equal(checked.indexDigest, forcedIndex)
  const pending: GraphifyRefresh = {
    state: 'queued',
    cause: 'task',
    task: failed,
    queuedAt: new Date().toISOString(),
    index: forced.refresh?.index,
  }
  setGraphRefresh(f.store.db, f.a.id, pending)
  f.reopen()
  assert.equal(state()?.refresh?.state, 'error')
  assert.match(state()?.refresh?.error || '', /перезапуском/)
  assert.equal(f.job(failed).graphRefresh?.state, 'error')
  assert.equal(f.studio.running(), 0)
  await delay(50)
  assert.equal(calls, 3)
})

test('M67 new named worker and leader role prompts are frozen and personal edits only affect later jobs', async (t) => {
  const f = setup(t)
  const role = f.studio.snapshot().agents.find((a) => a.id === f.worker)!
  assert.ok(role.prompt)
  assert.equal(role.prompt.source, 'builtin')
  assert.equal(role.prompt.version, 'm67-v1')
  const id = f.idFor(f.create('[oc-write]'))
  const frozen = f.job(id).steps[0]
  assert.equal(frozen.instruction, role.instruction)
  assert.equal(frozen.prompt?.hash, role.prompt.hash)
  const oldRow = f.store.db.prepare('select data from studio_jobs where id=?').get(id)?.data
  f.command({
    action: 'agent',
    id: f.worker,
    roleId: 'dev',
    person: 'Writer',
    provider: 'opencode',
    model: 'openai/alternate',
    instruction: 'M67 literal personal override',
  })
  const edited = f.studio.snapshot().agents.find((a) => a.id === f.worker)!
  assert.equal(edited.instruction, 'M67 literal personal override')
  assert.equal(edited.prompt?.source, 'personal')
  assert.equal(f.store.db.prepare('select data from studio_jobs where id=?').get(id)?.data, oldRow)
  f.command({ action: 'run', id, confirm: true })
  await f.wait(id, 'На проверке')
  assert.ok(f.entries()[0].prompt.includes(frozen.instruction))
  assert.ok(!f.entries()[0].prompt.includes('M67 literal personal override'))
  const later = f.idFor(f.create('Later task'))
  assert.equal(f.job(later).steps[0].instruction, 'M67 literal personal override')
  assert.equal(f.job(later).steps[0].prompt?.source, 'personal')
  const lead = f.studio.snapshot().agents.find((a) => a.id === f.lead)!
  const plan = f.idFor({
    action: 'plan',
    project: f.a.id,
    roles: [f.lead, f.worker],
    provider: 'opencode',
    planner: f.lead,
    title: 'M67 plan',
    description: '[oc-plan] worker-id: ' + f.worker,
    confirm: true,
  })
  await f.wait(plan, 'На утверждении')
  const planner = f.job(plan).steps[0]
  assert.equal(planner.instruction, lead.instruction)
  assert.equal(planner.prompt?.hash, lead.prompt?.hash)
  assert.ok(f.entries()[1].prompt.includes(lead.instruction))
  assert.ok(
    f.store
      .history(Number.MAX_SAFE_INTEGER)
      .some((e) => e.task === plan && e.stageIndex === 0 && e.type === 'finish'),
  )
})
