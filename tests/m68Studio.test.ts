import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import type { Job, State } from '../shared.ts'

// Exercise the real Studio HTTP entry point, isolated storage/branches and subprocess runner.
// This child-only mock supplies exact Ollama alias metadata without opening the real Ollama port.
// All other outbound fetches fail closed. Native CLI is the existing synthetic fixture, not OpenCode.
const fakeFetch = `globalThis.fetch = async (url, init) => {
  if (String(url) !== 'http://127.0.0.1:11434/api/show' || init?.method !== 'POST' || JSON.parse(init.body).model !== 'qwen3.5:9b-opencode16k') throw Error('M68 fixture forbids outgoing requests');
  return Response.json({parameters:'num_ctx 16384', details:{parent_model:'qwen3.5:9b'}});
}`
const preload = 'data:text/javascript;base64,' + Buffer.from(fakeFetch).toString('base64')
const cli = fileURLToPath(new URL('./fixture-opencode.mjs', import.meta.url))
const server = fileURLToPath(new URL('../server/main.ts', import.meta.url))
const qwen = 'ollama/qwen3.5:9b-opencode16k'
const gpt = 'openai/gpt-6.3-astra'
const until = async <T>(read: () => Promise<T | undefined>) => {
  for (let i = 0; i < 250; i++) {
    const value = await read()
    if (value !== undefined) return value
    await delay(80)
  }
  assert.fail('M68 timed out waiting for isolated Studio')
}

test(
  'M68 actual Studio HTTP: historical Qwen scope, exact edit permissions, invalid paths and typed GPT auth timeout',
  { timeout: 90000 },
  async () => {
    const base = fs.realpathSync(fs.mkdtempSync(join(homedir(), 'studio-m68-http-')))
    const home = join(base, 'monitor'),
      trace = join(base, 'trace.jsonl')
    let child: ChildProcess | undefined,
      runtime: { port: number; pid: number; secret: string } | undefined,
      control = '',
      logs = ''
    const call = async (route: string, body?: object, authorized = true, expected = 200) => {
      assert.ok(runtime)
      const origin = 'http://127.0.0.1:' + runtime.port
      const r = await fetch(origin + '/api/' + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'X-Monitor': '1',
          'Content-Type': 'application/json',
          Origin: origin,
          ...(authorized && control ? { 'X-Studio': control } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      })
      const data = await r.json()
      assert.equal(r.status, expected, route + ': ' + JSON.stringify(data).slice(0, 500))
      return data
    }
    const start = async () => {
      assert.equal(child, undefined)
      control = ''
      runtime = undefined
      const reservation = createServer()
      reservation.listen(0, '127.0.0.1')
      await once(reservation, 'listening')
      const addr = reservation.address()
      assert.ok(addr && typeof addr !== 'string')
      await new Promise<void>((resolve, reject) => reservation.close((e) => (e ? reject(e) : resolve())))
      const env = {
        ...process.env,
        MONITOR_HOME: home,
        MONITOR_PORT: String(addr.port),
        MONITOR_NO_BROWSER: '1',
        CODEX_HOME: join(base, 'codex'),
        AI_STUDIO_ROLE_DIR: join(base, 'roles'),
        STUDIO_OPENCODE: cli,
        MOCK_OPENCODE_MEMORY_TRACE: trace,
        MOCK_OPENCODE_NO_PID: '1',
      }
      // Never inherit another test's behavior markers.
      for (const key of Object.keys(env))
        if (
          key.startsWith('MOCK_OPENCODE_') &&
          !['MOCK_OPENCODE_MEMORY_TRACE', 'MOCK_OPENCODE_NO_PID'].includes(key)
        )
          delete (env as NodeJS.ProcessEnv)[key]
      child = spawn(process.execPath, ['--import', preload, server], {
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const own = child
      own.stdout?.on('data', (x) => (logs += String(x)))
      own.stderr?.on('data', (x) => (logs += String(x)))
      runtime = await until(async () => {
        if (own.exitCode !== null) assert.fail('Isolated Studio failed: ' + logs.slice(-1000))
        try {
          const info = JSON.parse(fs.readFileSync(join(home, 'runtime.json'), 'utf8'))
          if (info.pid === own.pid) return info
        } catch {}
      })
      // Runtime secret belongs only to the fixture and is never logged/exported.
      const ticket = await call('ticket', { secret: runtime!.secret }, false)
      control = (await call('unlock', ticket, false)).control
      assert.ok(control)
    }
    const stop = async () => {
      if (!child) return
      const own = child
      try {
        if (own.exitCode === null && runtime) {
          const closed = once(own, 'exit')
          try {
            await call('stop', { secret: runtime.secret })
            await Promise.race([closed, delay(3000)])
          } catch {
            // Failure path: finally terminates only this test's known child.
          }
        }
      } finally {
        if (own.exitCode === null && own.signalCode === null) {
          const closed = once(own, 'exit')
          own.kill()
          await closed
        }
        child = undefined
        runtime = undefined
      }
    }
    const command = (body: object) => call('studio', body)
    const state = async () => (await call('state')) as State
    const job = async (id: string) => (await state()).studio!.jobs.find((j) => j.id === id)!
    const wait = async (id: string) =>
      until(async () => {
        const j = await job(id)
        if (j && !['В работе', 'В очереди', 'В плане'].includes(j.status)) return j
      })
    const entries = () =>
      fs.existsSync(trace)
        ? fs
            .readFileSync(trace, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map(
              (l) =>
                JSON.parse(l) as {
                  model: string
                  prompt: string
                  permissions: { action: string; resource: string; effect: string }[]
                  policies: { action: string; resource: string; effect: string }[]
                },
            )
        : []
    const makeProject = async (name: string, members: string[]) => {
      const root = join(base, name)
      fs.mkdirSync(root)
      fs.writeFileSync(join(root, 'note.txt'), 'Do not modify this fixture file.\n')
      const p = await call('add', { path: root, members })
      const git = (...args: string[]) =>
        execFileSync(process.platform === 'win32' ? 'git.exe' : 'git', args, {
          cwd: root,
          windowsHide: true,
          encoding: 'utf8',
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
          timeout: 10000,
        }).trim()
      git('config', '--local', 'user.name', 'Studio Fixture')
      git('config', '--local', 'user.email', 'fixture@example.invalid')
      await call('git', {
        action: 'baseline',
        project: p.id,
        files: ['note.txt'],
        message: 'Fixture baseline',
        confirm: true,
      })
      return { ...p, root }
    }
    const plan = async (project: string, lead: string, worker: string, marker = '') => {
      const { id } = await command({
        action: 'plan',
        project,
        provider: 'opencode',
        planner: lead,
        roles: [worker],
        title: 'Synthetic M68 snake',
        description: '[oc-m68-target] ' + marker + '\nworker-id: ' + worker,
        mode: 'ECO',
        confirm: true,
      })
      return await wait(id)
    }
    const verifyWrites = async (j: Job, root: string, expected: string[]) => {
      assert.equal(j.status, 'На проверке', j.error)
      assert.deepEqual(
        j.steps.slice(1).map((s) => s.model),
        expected.map(() => qwen),
      )
      assert.deepEqual(
        j.steps.slice(1).flatMap((s) => s.files || []),
        expected,
      )
      assert.deepEqual(
        j.steps.slice(1).map((s) => s.tokens),
        expected.map(() => 260),
      )
      assert.deepEqual(fs.readdirSync(root).sort(), ['.git', 'note.txt', ...expected].sort())
      assert.equal(fs.readFileSync(join(root, 'note.txt'), 'utf8'), 'Do not modify this fixture file.\n')
      for (const f of expected) assert.ok(fs.statSync(join(root, f)).isFile())
      const own = entries()
        .filter((e) => e.model === qwen)
        .slice(-expected.length)
      assert.equal(own.length, expected.length)
      for (const [i, e] of own.entries()) {
        assert.deepEqual(
          e.permissions.filter((p) => p.action === 'edit' && p.effect === 'allow'),
          [{ action: 'edit', resource: expected[i], effect: 'allow' }],
        )
        assert.deepEqual(
          e.policies.filter(
            (p) => p.action === 'tool.use' && p.resource.startsWith('edit:') && p.effect === 'allow',
          ),
          [{ action: 'tool.use', resource: 'edit:' + expected[i], effect: 'allow' }],
        )
        assert.ok(e.permissions.some((p) => p.action === 'external_directory' && p.effect === 'deny'))
        assert.ok(
          e.policies.some(
            (p) => p.action === 'tool.use' && p.resource === 'edit:.git/**' && p.effect === 'deny',
          ),
        )
        assert.ok(
          !e.policies.some(
            (p) => p.action === 'provider.use' && p.effect === 'allow' && p.resource !== 'ollama',
          ),
        )
      }
    }
    try {
      await start()
      const { id: lead } = await command({
        action: 'agent',
        roleId: 'lead',
        person: 'Fixture GPT',
        provider: 'opencode',
        model: gpt,
      })
      const { id: worker } = await command({
        action: 'agent',
        roleId: 'dev',
        person: 'Fixture Qwen',
        provider: 'opencode',
        model: qwen,
      })
      const legacy = await makeProject('Legacy', [lead, worker])
      const old = await plan(legacy.id, lead, worker)
      assert.equal(old.status, 'На утверждении', old.error)
      assert.equal(old.steps.length, 4)
      // Recreate only the schema/status of the user's old approved error, in a disposable DB.
      // No production DB/credentials/project files are read or modified. The already successful planner stage is left exact.
      const legacyPlanner = JSON.parse(JSON.stringify(old.steps[0]))
      await stop()
      const db = new DatabaseSync(join(home, 'monitor.sqlite'))
      try {
        const row = db.prepare('select data from studio_jobs where id=?').get(old.id) as { data: string }
        const saved = JSON.parse(row.data)
        saved.plan.approved = true
        saved.status = 'Ошибка'
        saved.index = 1
        saved.error = 'OpenCode: недопустимый путь.'
        for (const s of saved.steps.slice(1)) delete s.targetFile
        Object.assign(saved.steps[1], {
          status: 'Ошибка',
          attempt: 1,
          started: saved.updated,
          ended: saved.updated,
          summary: saved.error,
        })
        db.prepare('update studio_jobs set data=? where id=?').run(JSON.stringify(saved), old.id)
      } finally {
        db.close()
      }
      await start()
      assert.equal((await job(old.id)).status, 'Ошибка')
      assert.equal((await job(old.id)).plan?.approved, true)
      const before = entries().length
      await command({ action: 'run', id: old.id, confirm: true })
      const resumed = await wait(old.id)
      await verifyWrites(resumed, legacy.root, ['index.html', 'style.css', 'script.js'])
      assert.deepEqual(resumed.steps[0], legacyPlanner)
      assert.deepEqual(
        resumed.steps.slice(1).map((s) => s.attempt),
        [2, 1, 1],
      )
      assert.deepEqual(
        entries()
          .slice(before)
          .map((e) => e.model),
        [qwen, qwen, qwen],
      )

      const fresh = await makeProject('Fresh', [lead, worker])
      const newPlan = await plan(fresh.id, lead, worker, '[oc-m68-standalone]')
      assert.equal(newPlan.status, 'На утверждении', newPlan.error)
      await command({ action: 'approve', id: newPlan.id, revision: newPlan.plan!.revision, confirm: true })
      await verifyWrites(await wait(newPlan.id), fresh.root, ['app.js'])

      for (const bad of ['traversal', 'absolute', 'multiple']) {
        const project = await makeProject('Invalid-' + bad, [lead, worker])
        const count = entries().filter((e) => e.model === qwen).length
        const invalid = await plan(project.id, lead, worker, '[oc-m68-invalid:' + bad + ']')
        assert.ok(['Ошибка', 'Заблокировано'].includes(invalid.status), invalid.status + ' ' + invalid.error)
        assert.equal(invalid.plan?.approved, undefined)
        assert.equal(entries().filter((e) => e.model === qwen).length, count)
        assert.deepEqual(fs.readdirSync(project.root).sort(), ['.git', 'note.txt'])
        assert.equal(fs.existsSync(join(base, 'outside.js')), false)
      }
      // Typed auth timeout is a fixture event, not real provider or OAuth.
      // Explicit retry should resume only the failed stage and preserve the approval gate.
      const auth = await makeProject('Auth', [lead, worker])
      const beforeAuth = entries().length
      const blocked = await plan(auth.id, lead, worker, '[oc-m68-timeout-once] [oc-m68-standalone]')
      assert.equal(blocked.status, 'Заблокировано', blocked.error)
      assert.equal(blocked.steps[0].authFailure?.reason, 'timeout')
      assert.equal(blocked.steps[0].authFailure?.provider, 'openai')
      assert.match(blocked.steps[0].authFailure?.message || '', /30 с/)
      assert.equal(blocked.steps[0].model, gpt)
      assert.equal(blocked.plan?.approved, undefined)
      assert.equal(blocked.steps.length, 1)
      assert.deepEqual(fs.readdirSync(auth.root).sort(), ['.git', 'note.txt'])
      assert.equal(entries().length, beforeAuth + 1, 'No auto retry after auth failure')
      const deny = {
        action: 'retryAuth',
        id: blocked.id,
        stepIndex: blocked.index,
        attempt: blocked.steps[blocked.index].attempt,
        confirm: true,
      }
      await call('studio', deny, false, 403)
      await call('studio', { ...deny, confirm: false }, true, 400)
      await call('studio', { ...deny, attempt: deny.attempt + 1 }, true, 400)
      await call('studio', { ...deny, budget: 0 }, true, 400)
      assert.equal(entries().length, beforeAuth + 1)
      const originalBranch = blocked.git?.taskBranch
      assert.ok(originalBranch)
      await command(deny)
      const recovered = await wait(blocked.id)
      assert.equal(recovered.id, blocked.id)
      assert.equal(recovered.status, 'На утверждении', recovered.error)
      assert.equal(recovered.git?.taskBranch, originalBranch)
      assert.equal(recovered.steps[0].id, blocked.steps[0].id)
      assert.equal(recovered.steps[0].model, gpt)
      assert.equal(recovered.steps[0].attempt, 2)
      assert.equal(recovered.steps[0].authFailure, undefined)
      assert.equal(recovered.plan?.approved, undefined)
      assert.deepEqual(
        entries()
          .slice(beforeAuth)
          .map((e) => e.model),
        [gpt, gpt],
      )
      await call('studio', deny, true, 400) // successful stage cannot be retried under an auth action
      await command({
        action: 'approve',
        id: recovered.id,
        revision: recovered.plan!.revision,
        confirm: true,
      })
      await verifyWrites(await wait(recovered.id), auth.root, ['app.js'])
      // A writer-auth failure after one earlier successful stage must not reset that stage.
      const { id: cloudWorker } = await command({
        action: 'agent',
        roleId: 'dev',
        person: 'Fixture GPT writer',
        provider: 'opencode',
        model: gpt,
      })
      const writerAuth = await makeProject('WriterAuth', [lead, worker, cloudWorker])
      const writerCount = entries().length
      const { id: writerId } = await command({
        action: 'plan',
        project: writerAuth.id,
        provider: 'opencode',
        planner: lead,
        roles: [worker, cloudWorker],
        title: 'Synthetic writer retry',
        description:
          '[oc-m68-target] [oc-m68-writer-timeout]\nworker-id: ' +
          worker +
          '\ncloud-worker-id: ' +
          cloudWorker,
        mode: 'ECO',
        confirm: true,
      })
      const writerPlan = await wait(writerId)
      assert.equal(writerPlan.status, 'На утверждении', writerPlan.error)
      await command({ action: 'approve', id: writerId, revision: writerPlan.plan!.revision, confirm: true })
      const writerBlocked = await wait(writerId)
      assert.equal(writerBlocked.status, 'Заблокировано', writerBlocked.error)
      assert.equal(writerBlocked.index, 2)
      assert.deepEqual(
        writerBlocked.steps.map((s) => s.status),
        ['Завершён', 'Завершён', 'Заблокировано'],
      )
      assert.equal(writerBlocked.steps[2].authFailure?.reason, 'timeout')
      assert.equal(fs.readFileSync(join(writerAuth.root, 'app.js'), 'utf8'), 'export const answer = 42;\n')
      assert.equal(fs.existsSync(join(writerAuth.root, 'result.js')), false)
      const writerPrior = JSON.parse(JSON.stringify(writerBlocked.steps.slice(0, 2)))
      const writerBranch = writerBlocked.git?.taskBranch
      assert.deepEqual(
        entries()
          .slice(writerCount)
          .map((e) => e.model),
        [gpt, qwen, gpt],
      )
      // Only explicit user retry; no new planner or earlier worker invocation.
      await command({
        action: 'retryAuth',
        id: writerId,
        stepIndex: writerBlocked.index,
        attempt: writerBlocked.steps[writerBlocked.index].attempt,
        confirm: true,
      })
      const writerDone = await wait(writerId)
      assert.equal(writerDone.status, 'На проверке', writerDone.error)
      assert.deepEqual(writerDone.steps.slice(0, 2), writerPrior)
      assert.equal(writerDone.git?.taskBranch, writerBranch)
      assert.equal(writerDone.plan?.revision, writerPlan.plan?.revision)
      assert.equal(writerDone.plan?.approved, true)
      assert.equal(writerDone.steps[2].attempt, 2)
      assert.equal(writerDone.steps[2].model, gpt)
      assert.deepEqual(
        entries()
          .slice(writerCount)
          .map((e) => e.model),
        [gpt, qwen, gpt, gpt],
      )
      assert.equal(fs.readFileSync(join(writerAuth.root, 'result.js'), 'utf8'), 'export const result = 68;\n')
      assert.equal(fs.readFileSync(join(writerAuth.root, 'app.js'), 'utf8'), 'export const answer = 42;\n')
    } finally {
      await stop()
      // Delete only the temporary fixture we made.
      assert.ok(
        base.startsWith(
          fs.realpathSync(homedir()) + (process.platform === 'win32' ? '\\' : '/') + 'studio-m68-http-',
        ),
      )
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  },
)
