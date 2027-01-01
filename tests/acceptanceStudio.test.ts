import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { createStore } from '../server/store.ts'
import { createStudio } from '../server/studio.ts'
import { initializeGit, baselineCommit } from '../server/gitWorkflow.ts'
import { acceptanceAvailable } from '../server/testRunner.ts'
import type { Job } from '../shared.ts'
const cli = fileURLToPath(new URL('./fixture-opencode.mjs', import.meta.url))
const git = (cwd: string, ...args: string[]) =>
  execFileSync(process.platform === 'win32' ? 'git.exe' : 'git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim()
test(
  'M71 actual planned Studio cycle stops repeated red, lead and tester exactly once, same branch and test hash',
  { skip: !acceptanceAvailable(), timeout: 120000 },
  async (t) => {
    const parent = fs.realpathSync(tmpdir()),
      base = fs.realpathSync(fs.mkdtempSync(join(parent, 'studio-m71-plan-'))),
      root = join(base, 'project'),
      home = join(base, 'monitor'),
      trace = join(base, 'trace.jsonl')
    fs.mkdirSync(root)
    fs.mkdirSync(home)
    initializeGit(root, false)
    git(root, 'config', '--local', 'user.name', 'Studio Fixture')
    git(root, 'config', '--local', 'user.email', 'fixture@example.invalid')
    fs.writeFileSync(
      join(root, 'index.html'),
      '<!doctype html><button id="start">Start</button><div id="status">Idle</div><script src="app.js"></script>',
    )
    fs.writeFileSync(
      join(root, 'app.js'),
      'document.querySelector("#start").addEventListener("click",()=>{document.querySelector("#status").textContent="Not yet"})\n',
    )
    const initial = baselineCommit(root, ['index.html', 'app.js'], 'Fixture baseline')
    const env = {
        MONITOR_HOME: home,
        CODEX_HOME: join(base, 'codex'),
        STUDIO_OPENCODE: cli,
        AI_STUDIO_ROLE_DIR: join(base, 'roles'),
        MOCK_OPENCODE_MEMORY_TRACE: trace,
        MOCK_OPENCODE_NO_PID: '1',
      },
      prior = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
    Object.assign(process.env, env)
    const store = createStore(home, () => {}),
      studio = createStudio(
        store,
        () => {},
        async () => assert.fail('Legacy engine'),
        async () => '',
        true,
        true,
      )
    t.after(() => {
      studio.close()
      store.close()
      for (const [k, v] of Object.entries(prior)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      if (dirname(base) === parent && basename(base).startsWith('studio-m71-plan-'))
        fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    })
    const project = store.add(root, true),
      command = (d: Record<string, unknown>) => studio.command(d),
      make = (roleId: string, person: string) =>
        (
          command({ action: 'agent', roleId, person, provider: 'opencode', model: 'openai/alternate' }) as {
            id: string
          }
        ).id
    const lead = make('lead', 'Fixture lead'),
      qa = make('qa', 'Fixture tester'),
      dev = make('dev', 'Fixture developer')
    studio.saveTeam(project.id, [lead, qa, dev])
    const id = (
      command({
        action: 'plan',
        project: project.id,
        title: 'M71 planned repeat',
        description: '[oc-m71-cycle] [oc-m71-repeat] Исправь поведение кнопки Start.',
        roles: [lead, dev],
        planner: lead,
        provider: 'opencode',
        acceptance: { profile: 'html-js-v1', testerId: qa },
        confirm: true,
        mode: 'ECO',
        memoryRevision: null,
      }) as { id: string }
    ).id
    const get = () => studio.snapshot().jobs.find((j) => j.id === id) as Job
    const until = async (fn: () => boolean) => {
      for (let i = 0; i < 2000; i++) {
        if (fn()) return
        await delay(40)
      }
      assert.fail(
        'Timeout: ' +
          JSON.stringify({ status: get().status, error: get().error, acceptance: get().acceptance?.status }),
      )
    }
    await until(() => get().status !== 'В работе')
    let j = get()
    assert.equal(j.status, 'На утверждении', j.error)
    assert.deepEqual(
      j.steps.map((s) => s.id),
      [lead, qa, dev],
    )
    assert.deepEqual(
      j.steps.map((s) => s.acceptanceRole),
      [undefined, 'tester', 'developer'],
    )
    assert.equal(j.steps[0].attempt, 1)
    const planRevision = j.plan!.revision!
    const branch = j.git!.taskBranch
    command({ action: 'approve', id, revision: planRevision, confirm: true })
    await until(() => get().status !== 'В работе')
    j = get()
    assert.equal(j.status, 'Заблокировано', j.error)
    assert.match(j.acceptance?.stopReason || '', /Повторилась та же ошибка/)
    assert.equal(j.acceptance?.attempts, 2)
    assert.deepEqual(
      j.acceptance?.runs.map((r) => [r.phase, r.status]),
      [
        ['baseline', 'failed'],
        ['verification', 'failed'],
        ['verification', 'failed'],
      ],
    )
    assert.equal(j.acceptance?.runs[1].fingerprint, j.acceptance?.runs[2].fingerprint)
    assert.deepEqual(
      j.steps.map((s) => s.attempt),
      [1, 1, 2],
    )
    assert.equal(j.plan!.revision, planRevision)
    assert.equal(j.git!.taskBranch, branch)
    assert.equal(git(root, 'rev-parse', j.git!.baseBranch), initial)
    assert.equal(git(root, 'branch', '--show-current'), branch)
    assert.match(fs.readFileSync(join(root, 'app.js'), 'utf8'), /Another wrong/)
    const calls = fs
      .readFileSync(trace, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    assert.equal(calls.length, 4)
    assert.equal(calls.filter((c) => c.agent.includes('reader')).length, 1)
    assert.equal(calls.filter((c) => c.prompt.includes('Специальный режим независимого автора')).length, 1)
    assert.throws(() => command({ action: 'run', id, confirm: true, note: 'again' }), /Цикл приёмки завершён/)
  },
)
