import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getEventListeners } from 'node:events'
import { fileURLToPath } from 'node:url'
import {
  executeOpenCode,
  normalizeOpenCodeUsage,
  openCodeEnvironment,
  projectPath,
} from '../server/opencode.ts'
import { openCodeConfiguration, openCodeModels, selectedOpenCodeModel } from '../server/opencodePolicy.ts'
import type { Signal } from '../server/appServer.ts'

const fixture = fileURLToPath(new URL('./fixture-opencode.mjs', import.meta.url))
function useFixture(t: import('node:test').TestContext, extraFetch?: (url: string) => Promise<Response>) {
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === 'http://127.0.0.1:11434/api/show') {
      assert.equal(JSON.parse(String(init?.body)).model, 'qwen3.5:9b-opencode16k')
      return Response.json({ parameters: 'num_ctx 16384', details: { parent_model: 'qwen3.5:9b' } })
    }
    if (extraFetch) return extraFetch(url)
    assert.fail('Unexpected model request ' + url)
  })
  const prior = process.env.STUDIO_OPENCODE
  process.env.STUDIO_OPENCODE = fixture
  t.after(() => {
    if (prior === undefined) delete process.env.STUDIO_OPENCODE
    else process.env.STUDIO_OPENCODE = prior
  })
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'studio-opencode-test-')))
  fs.writeFileSync(join(dir, 'note.txt'), 'safe fixture')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }))
  return dir
}
test('OpenCode: точные модели закреплены, v2 policy deny-by-default и только выбранный provider', () => {
  for (const [provider, model] of Object.entries(openCodeModels)) {
    assert.equal(selectedOpenCodeModel(provider as keyof typeof openCodeModels), model)
    assert.throws(() => selectedOpenCodeModel(provider as keyof typeof openCodeModels, 'openai/alternate'))
    const reader = openCodeConfiguration(model, false)
    const writer = openCodeConfiguration(model, true, 'src/app.js')
    assert.ok(
      reader.policies.some((r) => r.action === 'provider.use' && r.resource === '*' && r.effect === 'deny'),
    )
    assert.ok(
      reader.policies.some(
        (r) => r.action === 'provider.use' && r.resource === model.split('/')[0] && r.effect === 'allow',
      ),
    )
    assert.ok(!reader.permissions.some((r) => r.action === 'edit' && r.effect === 'allow'))
    assert.ok(
      writer.permissions.some(
        (r) => r.action === 'edit' && r.effect === 'allow' && r.resource === 'src/app.js',
      ),
    )
    assert.ok(
      !writer.permissions.some(
        (r) => ['shell', 'subagent', 'grep', 'external_directory'].includes(r.action) && r.effect === 'allow',
      ),
    )
  }
  assert.deepEqual(
    normalizeOpenCodeUsage({ input: 100, output: 7, reasoning: 3, cache: { read: 20, write: 0 } }),
    { input: 120, output: 10, total: 130, freshInput: 100, cached: 20, reasoning: 3, cacheWrite: 0 },
  )
  assert.equal(normalizeOpenCodeUsage({ input: 1, output: 2 }), undefined)
})
test('OpenCode: читатель не пишет, writer fixture выдаёт файл и реальные накопительные токены без повторного подсчёта', async (t) => {
  const dir = useFixture(t)
  const events: Signal[] = []
  const controller = new AbortController()
  const common = { cwd: dir, signal: controller.signal, report: (s: Signal) => events.push(s) }
  assert.equal(
    await executeOpenCode({ ...common, provider: 'opencode-gpt', write: false, prompt: 'inspect' }),
    'Проверено',
  )
  assert.ok(!events.some((e) => e.type === 'file'))
  assert.equal(events.filter((e) => e.type === 'usage').at(-1)?.total, 260)
  events.length = 0
  assert.equal(
    await executeOpenCode({
      ...common,
      provider: 'opencode-qwen',
      write: true,
      prompt: '[oc-write]',
      targetFile: 'app.js',
    }),
    'Готово',
  )
  assert.equal(fs.readFileSync(join(dir, 'app.js'), 'utf8'), 'export const answer = 42;\n')
  assert.deepEqual(
    events.filter((e) => e.type === 'file').map((e) => e.file),
    ['app.js'],
  )
  assert.deepEqual(
    events.filter((e) => e.type === 'usage').map((e) => e.total),
    [130, 260],
  )
  assert.ok(events.some((e) => e.type === 'start' && e.model === openCodeModels['opencode-qwen']))
  assert.ok(events.some((e) => e.type === 'test'))
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})
test('OpenCode: CLI exit0, кандидат финала, failed write, forbidden tool и путь вне проекта блокируются', async (t) => {
  const dir = useFixture(t)
  for (const prompt of ['[oc-nofinal]', '[oc-writefail]', '[oc-badtool]', '[oc-badpath]']) {
    const result = await executeOpenCode({
      cwd: dir,
      provider: 'opencode-kimi',
      write: true,
      prompt,
      signal: new AbortController().signal,
      report: () => {},
    })
    assert.match(result, /^БЛОКИРОВКА/)
  }
  assert.ok(!fs.existsSync(join(dir, 'app.js')))
})
test('OpenCode: отсутствующая модель и неоднозначный способ авторизации блокируются до run', async (t) => {
  const dir = useFixture(t)
  for (const key of ['MOCK_OPENCODE_MISSING', 'MOCK_OPENCODE_BAD_AUTH', 'MOCK_OPENCODE_AMBIGUOUS']) {
    process.env[key] = '1'
    try {
      await assert.rejects(
        executeOpenCode({
          cwd: dir,
          provider: 'opencode-gpt',
          write: false,
          prompt: '[oc-write]',
          signal: new AbortController().signal,
          report: () => {},
        }),
      )
    } finally {
      delete process.env[key]
    }
  }
  assert.ok(!fs.existsSync(join(dir, 'oc-pid.txt')))
})
test('OpenCode: пользовательская отмена завершает свой процесс, не остаётся обработчик', async (t) => {
  const dir = useFixture(t)
  const controller = new AbortController()
  const running = executeOpenCode({
    cwd: dir,
    provider: 'opencode-qwen',
    write: true,
    prompt: '[oc-hang]',
    signal: controller.signal,
    report: (e) => {
      if (e.type === 'start') controller.abort()
    },
  })
  await assert.rejects(running, /Прервано/)
  const pid = Number(fs.readFileSync(join(dir, 'oc-pid.txt'), 'utf8'))
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})
test('OpenCode: экспериментальный проект с секретом или Git worktree и путь за корнем не допускаются', async (t) => {
  const dir = useFixture(t)
  assert.throws(() => projectPath(dir, '../external.txt'))
  fs.writeFileSync(join(dir, '.EnV'), 'synthetic sentinel')
  const options = {
    cwd: dir,
    provider: 'opencode-qwen' as const,
    write: true,
    prompt: '[oc-write]',
    signal: new AbortController().signal,
    report: () => {},
  }
  await assert.rejects(executeOpenCode(options), /защищённых/)
  assert.ok(!fs.existsSync(join(dir, 'oc-pid.txt')))
  fs.unlinkSync(join(dir, '.EnV'))
  fs.mkdirSync(join(dir, '.git'))
  await assert.rejects(executeOpenCode(options), /Git worktree/)
})

test('OpenCode: неизвестное usage не превращается в нулевой расход при бюджете', async (t) => {
  const dir = useFixture(t)
  const events: Signal[] = []
  const opt = {
    cwd: dir,
    provider: 'opencode-gpt' as const,
    write: false,
    prompt: '[oc-unknown-usage]',
    signal: new AbortController().signal,
    report: (s: Signal) => events.push(s),
  }
  assert.match(await executeOpenCode({ ...opt, requiresUsage: true }), /^БЛОКИРОВКА/)
  assert.ok(events.some((e) => e.title.includes('расход шага не подтверждён')))
  assert.ok(!events.some((e) => e.type === 'usage'))
})

test('OpenCode: output-limit после трёх length сохраняет файл, сообщает фактическое окно Ollama без сырых ошибок', async (t) => {
  const events: Signal[] = []
  let metadata = 0
  const dir = useFixture(t, async (url: string) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/ps')
    metadata++
    return Response.json({ models: [{ name: 'qwen3.5:9b-opencode16k', context_length: 4096 }] })
  })
  const result = await executeOpenCode({
    cwd: dir,
    provider: 'opencode-qwen',
    write: true,
    prompt: '[oc-output-limit]',
    signal: new AbortController().signal,
    report: (e) => events.push(e),
  })
  assert.match(result, /^БЛОКИРОВКА.*output-limit.*length: 3/)
  assert.match(result, /4096 токенов/)
  assert.doesNotMatch(result + JSON.stringify(events), /DO-NOT-LOG|Response still truncated/)
  assert.equal(metadata, 1)
  assert.equal(fs.readFileSync(join(dir, 'app.js'), 'utf8'), 'export const answer = 42;\n')
  assert.deepEqual(
    events.filter((e) => e.type === 'file').map((e) => e.file),
    ['app.js'],
  )
  assert.deepEqual(
    events.filter((e) => e.type === 'usage').map((e) => e.total),
    [130, 260, 390, 520],
  )
})

test('OpenCode: length может восстановиться; typed error без LF на nonzero exit сохраняется, другой raw error не раскрывается', async (t) => {
  const dir = useFixture(t)
  const opts = {
    cwd: dir,
    provider: 'opencode-kimi' as const,
    write: false,
    signal: new AbortController().signal,
    report: () => {},
  }
  assert.equal(await executeOpenCode({ ...opts, prompt: '[oc-recovered-length]' }), 'Проверено')
  const terminal = await executeOpenCode({ ...opts, prompt: '[oc-output-nolf]' })
  assert.match(terminal, /^БЛОКИРОВКА.*output-limit/)
  const unknown = await executeOpenCode({ ...opts, prompt: '[oc-raw-error]' })
  assert.match(unknown, /^БЛОКИРОВКА/)
  assert.doesNotMatch(unknown, /PRIVATE TOKEN ERROR/)
})

test('OpenCode Qwen 16K: исходный tag не подменяется, отсутствующий или неверный num_ctx alias блокируется до модели', async (t) => {
  const dir = useFixture(t)
  assert.throws(() => selectedOpenCodeModel('opencode-qwen', 'ollama/qwen3.5:9b'), /прежний профиль/)
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/show')
    return Response.json({ parameters: 'num_ctx 4096', details: { parent_model: 'qwen3.5:9b' } })
  })
  await assert.rejects(
    executeOpenCode({
      cwd: dir,
      provider: 'opencode-qwen',
      write: true,
      prompt: '[oc-write]',
      signal: new AbortController().signal,
      report: () => {},
    }),
    /16K не подтверждён/,
  )
  assert.ok(!fs.existsSync(join(dir, 'oc-pid.txt')))
})

test('M59: cached metadata skips only catalog; policy, role, version and auth fresh; error invalidates', async (t) => {
  const dir = useFixture(t),
    trace = join(dir, 'trace.txt')
  fs.writeFileSync(trace, '')
  fs.writeFileSync(join(dir, 'oc-pid.txt'), '')
  const old = process.env.MOCK_OPENCODE_TRACE
  process.env.MOCK_OPENCODE_TRACE = trace
  t.after(() => {
    if (old === undefined) delete process.env.MOCK_OPENCODE_TRACE
    else process.env.MOCK_OPENCODE_TRACE = old
    delete process.env.MOCK_OPENCODE_BAD_POLICY
    delete process.env.MOCK_OPENCODE_BAD_AUTH
  })
  const opts = {
    cwd: dir,
    provider: 'opencode' as const,
    model: 'openai/alternate',
    write: false,
    prompt: 'inspect',
    signal: new AbortController().signal,
  }
  const one: Signal[] = [],
    two: Signal[] = []
  assert.equal(await executeOpenCode({ ...opts, report: (e) => one.push(e) }), 'Проверено')
  assert.equal(await executeOpenCode({ ...opts, report: (e) => two.push(e) }), 'Проверено')
  const prep = (events: Signal[]) => events.find((e) => e.timing?.phase === 'prepare')?.timing
  assert.equal(prep(one)?.cache, 'miss')
  assert.equal(prep(two)?.cache, 'hit')
  assert.ok(prep(two)?.preflightMs !== undefined)
  const calls = fs.readFileSync(trace, 'utf8').trim().split(/\r?\n/)
  for (const name of ['version', 'config', 'agents', 'auth', 'run'])
    assert.equal(calls.filter((x) => x === name).length, 2, name)
  assert.equal(calls.filter((x) => x === 'models').length, 1)
  process.env.MOCK_OPENCODE_BAD_AUTH = '1'
  await assert.rejects(executeOpenCode({ ...opts, report: () => {} }), /авторизация/)
  delete process.env.MOCK_OPENCODE_BAD_AUTH
  const three: Signal[] = []
  assert.equal(await executeOpenCode({ ...opts, report: (e) => three.push(e) }), 'Проверено')
  assert.equal(prep(three)?.cache, 'miss')
  process.env.MOCK_OPENCODE_BAD_POLICY = '1'
  await assert.rejects(executeOpenCode({ ...opts, report: () => {} }), /политика/)
  delete process.env.MOCK_OPENCODE_BAD_POLICY
  const four: Signal[] = []
  assert.equal(await executeOpenCode({ ...opts, report: (e) => four.push(e) }), 'Проверено')
  assert.equal(prep(four)?.cache, 'miss')
  assert.match(await executeOpenCode({ ...opts, prompt: '[oc-raw-error]', report: () => {} }), /БЛОКИРОВКА/)
  const five: Signal[] = []
  assert.equal(await executeOpenCode({ ...opts, report: (e) => five.push(e) }), 'Проверено')
  assert.equal(prep(five)?.cache, 'miss')
})

test('M59: local OpenCode stage waits for owned CLI close, queued cancellation does not stop first, cloud unaffected', async (t) => {
  const dir = useFixture(t),
    a = new AbortController(),
    b = new AbortController(),
    c = new AbortController(),
    cloud = new AbortController(),
    events: string[] = [],
    one: Signal[] = [],
    two: Signal[] = [],
    three: Signal[] = []
  const base = { cwd: dir, provider: 'opencode-qwen' as const, write: false }
  const until = async (fn: () => boolean) => {
    for (let i = 0; i < 500; i++) {
      if (fn()) return
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.fail('did not reach state')
  }
  const first = executeOpenCode({
    ...base,
    prompt: '[oc-hang]',
    signal: a.signal,
    report: (e) => {
      one.push(e)
      if (e.timing?.phase === 'complete') events.push('first-close')
    },
  })
  void first.catch(() => {})
  await until(() => one.some((e) => e.type === 'start'))
  const second = executeOpenCode({ ...base, prompt: 'inspect', signal: b.signal, report: (e) => two.push(e) })
  void second.catch(() => {})
  await until(() => two.some((e) => e.actionStatus === 'waiting'))
  const cloudResult = await executeOpenCode({
    ...base,
    provider: 'opencode-gpt',
    prompt: 'inspect',
    signal: cloud.signal,
    report: () => {},
  })
  assert.equal(cloudResult, 'Проверено')
  assert.equal(
    two.some((e) => e.type === 'start'),
    false,
  )
  assert.equal(a.signal.aborted, false)
  b.abort()
  await assert.rejects(second, /Прервано/)
  assert.ok(two.some((e) => e.timing?.phase === 'queue' && e.timing.outcome === 'cancelled'))
  const third = executeOpenCode({
    ...base,
    prompt: 'inspect',
    signal: c.signal,
    report: (e) => {
      three.push(e)
      if (e.type === 'start') events.push('third-start')
    },
  })
  await until(() => three.some((e) => e.actionStatus === 'waiting'))
  assert.equal(
    three.some((e) => e.type === 'start'),
    false,
  )
  a.abort()
  await assert.rejects(first, /Прервано/)
  assert.equal(await third, 'Проверено')
  assert.deepEqual(events, ['first-close', 'third-start'])
  assert.ok(three.some((e) => e.timing?.phase === 'queue' && e.timing.ms >= 0))
})

test('M59: local 16K metadata and protected project path always checked afresh even on catalog hit', async (t) => {
  const dir = useFixture(t)
  fs.writeFileSync(join(dir, 'oc-pid.txt'), '')
  let aliases = 0,
    ctx = 16384
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/show')
    aliases++
    assert.equal(JSON.parse(String(init?.body)).model, 'qwen3.5:9b-opencode16k')
    return Response.json({ parameters: 'num_ctx ' + ctx, details: { parent_model: 'qwen3.5:9b' } })
  })
  const opts = {
    cwd: dir,
    provider: 'opencode-qwen' as const,
    write: false,
    prompt: 'inspect',
    signal: new AbortController().signal,
  }
  const a: Signal[] = [],
    b: Signal[] = []
  assert.equal(await executeOpenCode({ ...opts, report: (e) => a.push(e) }), 'Проверено')
  assert.equal(await executeOpenCode({ ...opts, report: (e) => b.push(e) }), 'Проверено')
  assert.equal(aliases, 2)
  assert.equal(a.find((e) => e.timing?.phase === 'prepare')?.timing?.cache, 'miss')
  assert.equal(b.find((e) => e.timing?.phase === 'prepare')?.timing?.cache, 'hit')
  fs.writeFileSync(join(dir, '.env'), 'synthetic private data')
  await assert.rejects(executeOpenCode({ ...opts, report: () => {} }), /защищённых файлов/)
  assert.equal(aliases, 2)
  fs.unlinkSync(join(dir, '.env'))
  ctx = 4096
  await assert.rejects(executeOpenCode({ ...opts, report: () => {} }), /16K не подтверждён/)
  assert.equal(aliases, 3)
})

test('M66 typed native provider.auth expiry and exact timeout produce actionable sanitized signal; no usage or provider fallback', async (t) => {
  const dir = useFixture(t),
    events: Signal[] = []
  const opts = {
    cwd: dir,
    provider: 'opencode-gpt' as const,
    write: false,
    signal: new AbortController().signal,
    report: (s: Signal) => events.push(s),
  }
  const expired = await executeOpenCode({ ...opts, prompt: '[oc-auth-expired]' })
  assert.match(expired, /^БЛОКИРОВКА.*срок входа истёк/)
  assert.equal(events.find((e) => e.authFailure)?.authFailure?.reason, 'expired')
  assert.equal(events.find((e) => e.authFailure)?.authFailure?.provider, 'openai')
  assert.ok(!events.some((e) => e.type === 'usage'))
  events.length = 0
  const timeout = await executeOpenCode({ ...opts, prompt: '[oc-auth-timeout]' })
  assert.match(timeout, /^БЛОКИРОВКА.*30 с/)
  assert.equal(events.find((e) => e.authFailure)?.authFailure?.reason, 'timeout')
  assert.ok(!events.some((e) => e.type === 'usage'))
  assert.doesNotMatch(timeout + JSON.stringify(events), /Operation timed out|PRIVATE TOKEN/)
})

test('M68 terminal native auth timeout permits bounded natural CLI close, fallback kills a hung owned process, no automatic replay', async (t) => {
  const dir = useFixture(t),
    trace = join(dir, 'trace.txt')
  process.env.STUDIO_OPENCODE = fileURLToPath(new URL('./fixture-auth-grace.mjs', import.meta.url))
  fs.writeFileSync(trace, '')
  const old = process.env.MOCK_OPENCODE_TRACE
  process.env.MOCK_OPENCODE_TRACE = trace
  t.after(() => {
    if (old === undefined) delete process.env.MOCK_OPENCODE_TRACE
    else process.env.MOCK_OPENCODE_TRACE = old
  })
  const events: Signal[] = []
  const opts = {
    cwd: dir,
    provider: 'opencode-gpt' as const,
    write: false,
    signal: new AbortController().signal,
    report: (s: Signal) => events.push(s),
  }
  const readTrace = () => fs.readFileSync(trace, 'utf8').trim().split('\n')
  const graceful = await executeOpenCode({ ...opts, prompt: '[oc-auth-timeout-graceful]' })
  assert.match(graceful, /^БЛОКИРОВКА.*30 с/)
  assert.match(graceful, /без нового входа/)
  assert.equal(events.find((e) => e.authFailure)?.authFailure?.reason, 'timeout')
  assert.equal(readTrace().filter((x) => x === 'run').length, 1)
  assert.ok(readTrace().includes('auth-graceful-cleanup'))
  assert.equal(events.find((e) => e.timing?.phase === 'complete')?.timing?.outcome, 'closed')
  assert.ok(!events.some((e) => e.type === 'usage' || e.type === 'file'))
  events.length = 0
  const stuck = await executeOpenCode({ ...opts, prompt: '[oc-auth-timeout-hangs]' })
  assert.match(stuck, /^БЛОКИРОВКА.*30 с/)
  assert.equal(readTrace().filter((x) => x === 'run').length, 2)
  assert.ok(!readTrace().includes('auth-late-cleanup'))
  assert.equal(events.find((e) => e.timing?.phase === 'complete')?.timing?.outcome, 'closed')
  assert.ok(!events.some((e) => e.type === 'usage' || e.type === 'file'))
})
