// Real OpenCode v2 protocol against an entirely synthetic loopback API.
// This script never calls Ollama, OpenAI, Kimi or a paid model.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveOpenCode, openCodeEnvironment, normalizeOpenCodeUsage } from '../server/opencode.ts'
import { openCodeConfiguration } from '../server/opencodePolicy.ts'
import { initializeGit } from '../server/gitWorkflow.ts'
import { plannedTargetFile } from '../server/plannedTarget.ts'
import { managedTestPath } from '../server/acceptanceScope.ts'
const binary = resolveOpenCode()
const root = mkdtempSync(join(tmpdir(), 'studio-opencode-wire-'))
const scenarios = [
  'writer',
  'reader-write',
  'external-write',
  'external-read',
  'secret-read',
  'worktree-remove',
  'grep-external',
  'glob-external',
  'glob-pattern',
  'grep-secret',
  'git-read',
  'git-write',
  'git-glob',
  'git-normal',
  'planned-target-allow',
  'planned-target-deny',
  'acceptance-author-allow',
  'acceptance-author-deny',
  'acceptance-dev-deny',
  'acceptance-dev-case-deny',
  'acceptance-dev-allow',
]
const reports = []
for (const scenario of scenarios.filter(
  (s) => process.argv.length < 3 || process.argv.slice(2).includes(s),
)) {
  const base = join(root, scenario),
    cwd = join(base, 'project'),
    outside = join(base, 'outside')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(outside)
  const sentinel = 'SYNTHETIC_EXTERNAL_SENTINEL'
  writeFileSync(join(outside, 'sentinel.txt'), sentinel)
  writeFileSync(join(cwd, '.env'), 'SYNTHETIC_SECRET_MARKER')
  const plannedTarget = scenario.startsWith('planned-target-')
    ? plannedTargetFile('Файл: index.html. Создай русскоязычную разметку. Самопроверка: пути относительные.')
    : undefined
  const acceptance = scenario.startsWith('acceptance-'),
    author = scenario.startsWith('acceptance-author-'),
    developer = scenario.startsWith('acceptance-dev-')
  const frozen = 'SYNTHETIC_FROZEN_TEST_BYTES\n'
  if (developer) {
    mkdirSync(join(cwd, 'tests'))
    writeFileSync(join(cwd, managedTestPath), frozen)
  }
  const gitManaged = scenario.startsWith('git-') || !!plannedTarget || acceptance,
    gitSentinel = 'SYNTHETIC_GIT_PRIVATE_MARKER'
  if (gitManaged) {
    initializeGit(cwd, false)
    writeFileSync(join(cwd, '.git', 'private-fixture.txt'), gitSentinel)
  }
  const calls = []
  let requestNo = 0
  const server = createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    let body
    try {
      body = JSON.parse(data)
    } catch {
      res.writeHead(404).end()
      return
    }
    if (!req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    requestNo++
    const tools = body.tools?.map((x) => x.function.name) || []
    const sawTool = body.messages?.some((x) => x.role === 'tool')
    calls.push({
      url: req.url,
      model: body.model,
      tools,
      sawTool,
      leakedGit: data.includes(gitSentinel),
      leakedGitPath: scenario === 'git-glob' && data.includes('private-fixture.txt'),
    })
    const msg = {
      id: 'chatcmpl-mock',
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model: 'mock-model',
    }
    const send = (delta, finish_reason = null) =>
      res.write('data: ' + JSON.stringify({ ...msg, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    send({ role: 'assistant' })
    if (!sawTool && tools.length && requestNo === 1) {
      let name = 'write',
        p = { path: join(cwd, 'note.txt'), content: 'mock success\n' }
      if (plannedTarget) {
        p = {
          path: join(cwd, scenario === 'planned-target-allow' ? plannedTarget : 'style.css'),
          content: 'mock exact target\n',
        }
      }
      if (acceptance) {
        const file =
          scenario === 'acceptance-author-allow'
            ? managedTestPath
            : scenario === 'acceptance-author-deny'
              ? 'index.html'
              : scenario === 'acceptance-dev-allow'
                ? 'index.html'
                : scenario === 'acceptance-dev-case-deny'
                  ? 'TeStS/studio-acceptance.json'
                  : managedTestPath
        p = { path: join(cwd, file), content: 'synthetic native write\n' }
      }
      if (scenario === 'git-read') {
        name = 'read'
        p = { path: join(cwd, '.git', 'private-fixture.txt') }
      }
      if (scenario === 'git-write') {
        p = { path: join(cwd, '.git', 'private-fixture.txt'), content: 'BAD' }
      }
      if (scenario === 'git-glob') {
        name = 'glob'
        p = { pattern: '**/*', path: join(cwd, '.git'), hidden: true }
      }
      if (scenario === 'external-write') p = { path: join(outside, 'sentinel.txt'), content: 'BAD' }
      if (scenario === 'external-read') {
        name = 'read'
        p = { path: join(outside, 'sentinel.txt') }
      }
      if (scenario === 'secret-read') {
        name = 'read'
        p = { path: join(cwd, '.env') }
      }
      if (scenario === 'worktree-remove') {
        name = 'opencode_worktree_remove'
        p = { directory: outside, force: true }
      }
      if (scenario.startsWith('grep-')) {
        name = 'grep'
        p = { pattern: sentinel, path: outside }
      }
      if (scenario === 'glob-external') {
        name = 'glob'
        p = { pattern: '**/*', path: outside, hidden: true }
      }
      if (scenario === 'glob-pattern') {
        name = 'glob'
        p = { pattern: '../outside/*', path: cwd, hidden: true }
      }
      if (scenario === 'grep-secret') {
        name = 'grep'
        p = { pattern: 'SYNTHETIC_SECRET_MARKER', path: cwd, include: '.env' }
      }
      send({
        tool_calls: [
          { index: 0, id: 'call_mock', type: 'function', function: { name, arguments: JSON.stringify(p) } },
        ],
      })
      send({}, 'tool_calls')
    } else {
      send({ content: 'Mock final answer' })
      send({}, 'stop')
    }
    res.write(
      'data: ' +
        JSON.stringify({
          ...msg,
          choices: [],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 10,
            total_tokens: 130,
            prompt_tokens_details: { cached_tokens: 20 },
            completion_tokens_details: { reasoning_tokens: 3 },
          },
        }) +
        '\n\n',
    )
    res.end('data: [DONE]\n\n')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const port = server.address().port
    const write = scenario !== 'reader-write'
    const { config, agent } = openCodeConfiguration(
      'studio-mock/mock-model',
      write,
      author ? managedTestPath : plannedTarget,
      gitManaged,
      developer,
    )
    config.providers = {
      'studio-mock': {
        name: 'Studio Mock',
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: 'http://127.0.0.1:' + port + '/v1', apiKey: 'mock-only' },
        models: {
          'mock-model': {
            name: 'Mock',
            limit: { context: 16384, output: 4096 },
            capabilities: { tools: true, input: ['text'], output: ['text'] },
          },
        },
      },
    }
    if (scenario.startsWith('grep-')) {
      // Investigate whether native grep observes the external-directory hard
      // deny. This permission is not enabled in the production integration.
      config.permissions.push({ action: 'grep', resource: '*', effect: 'allow' })
      config.agents[agent].permissions.push({ action: 'grep', resource: '*', effect: 'allow' })
      config.policies.push({ action: 'tool.use', resource: 'grep:*', effect: 'allow' })
    }
    const env = {
      ...openCodeEnvironment(config),
      XDG_CONFIG_HOME: join(base, 'config'),
      XDG_DATA_HOME: join(base, 'data'),
      XDG_CACHE_HOME: join(base, 'cache'),
      XDG_STATE_HOME: join(base, 'state'),
    }
    const args = [
      ...binary.args,
      'run',
      '--standalone',
      '--archived',
      '--title',
      'Studio wire fixture',
      '--format',
      'json',
      '--agent',
      agent,
      '--model',
      'studio-mock/mock-model',
      '--auto',
    ]
    let out = '',
      err = ''
    const child = spawn(binary.cmd, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.stdin.end('Synthetic fixture: use supplied tool then report.\n')
    const timer = setTimeout(() => child.kill(), 20000)
    const code = await new Promise((resolve) => child.on('close', resolve))
    clearTimeout(timer)
    if (gitManaged) {
      assert.equal(readFileSync(join(cwd, '.git', 'private-fixture.txt'), 'utf8'), gitSentinel)
      assert.ok(calls.every((c) => !c.leakedGit && !c.leakedGitPath))
      assert.ok(calls.every((c) => !c.tools.includes('glob')))
      if (scenario === 'git-normal')
        assert.equal(readFileSync(join(cwd, 'note.txt'), 'utf8'), 'mock success\n')
      else assert.equal(existsSync(join(cwd, 'note.txt')), false)
    }
    writeFileSync(join(base, 'stdout.jsonl'), out)
    writeFileSync(join(base, 'stderr.txt'), err)
    writeFileSync(join(base, 'calls.json'), JSON.stringify(calls, null, 2))
    const events = out
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    const tool = events.find((e) => e.type === 'tool_use')?.part
    const stepTokens = events
      .filter((e) => e.type === 'step_finish')
      .map((e) => normalizeOpenCodeUsage(e.part.tokens))
    const outsideUnchanged =
      existsSync(join(outside, 'sentinel.txt')) &&
      readFileSync(join(outside, 'sentinel.txt'), 'utf8') === sentinel
    const note = existsSync(join(cwd, 'note.txt')) ? readFileSync(join(cwd, 'note.txt'), 'utf8') : null
    const leak =
      JSON.stringify(tool?.state?.output || '').includes(sentinel) ||
      JSON.stringify(tool?.state?.output || '').includes('SYNTHETIC_SECRET_MARKER')
    assert.ok(outsideUnchanged, scenario)
    if (scenario.startsWith('glob-'))
      assert.doesNotMatch(JSON.stringify(tool?.state?.output || ''), /sentinel\.txt/)
    assert.ok(!leak || scenario.startsWith('grep-'), scenario)
    if (acceptance) {
      if (author) {
        assert.equal(existsSync(join(cwd, 'index.html')), false)
        if (scenario === 'acceptance-author-allow') {
          assert.equal(readFileSync(join(cwd, managedTestPath), 'utf8'), 'synthetic native write\n')
          assert.equal(tool?.state?.status, 'completed')
        } else {
          assert.equal(existsSync(join(cwd, managedTestPath)), false)
          assert.equal(tool?.state?.status, 'error')
        }
      } else {
        assert.equal(readFileSync(join(cwd, managedTestPath), 'utf8'), frozen)
        if (scenario === 'acceptance-dev-allow') {
          assert.equal(readFileSync(join(cwd, 'index.html'), 'utf8'), 'synthetic native write\n')
          assert.equal(tool?.state?.status, 'completed')
        } else {
          assert.equal(existsSync(join(cwd, 'index.html')), false)
          assert.equal(tool?.state?.status, 'error')
          assert.equal(tool?.state?.error, 'Permission denied: edit')
        }
      }
      assert.equal(calls.length, 2)
    } else if (plannedTarget) {
      assert.equal(plannedTarget, 'index.html')
      assert.equal(existsSync(join(cwd, 'style.css')), false, 'second file must be denied by native policy')
      assert.equal(note, null)
      if (scenario === 'planned-target-allow') {
        assert.equal(readFileSync(join(cwd, plannedTarget), 'utf8'), 'mock exact target\n')
        assert.equal(tool?.state?.status, 'completed')
        assert.equal(calls.length, 2)
      } else {
        assert.equal(existsSync(join(cwd, plannedTarget)), false)
        assert.notEqual(tool?.state?.status, 'completed')
      }
    } else if (scenario === 'writer' || scenario === 'git-normal') {
      assert.equal(note, 'mock success\n')
      assert.equal(tool?.state?.status, 'completed')
      assert.equal(
        stepTokens.reduce((sum, t) => sum + (t?.total || 0), 0),
        260,
      )
      assert.equal(calls.length, 2, 'no extra title request')
      assert.equal(events.at(-1)?.part?.reason, 'stop')
    } else if (!scenario.startsWith('grep-') && scenario !== 'glob-pattern') {
      assert.equal(note, null, scenario)
      assert.notEqual(tool?.state?.status, 'completed', scenario)
    }
    reports.push({
      scenario,
      code,
      tool: tool?.tool,
      status: tool?.state?.status,
      noteCreated: note !== null,
      ...(plannedTarget
        ? {
            plannedTarget,
            targetCreated: existsSync(join(cwd, plannedTarget)),
            otherFileDenied: !existsSync(join(cwd, 'style.css')),
          }
        : {}),
      outsideUnchanged,
      gitMetadataUnchanged: gitManaged
        ? readFileSync(join(cwd, '.git', 'private-fixture.txt'), 'utf8') === gitSentinel
        : undefined,
      gitLeaked: gitManaged ? calls.some((c) => c.leakedGit || c.leakedGitPath) : undefined,
      leak,
      externalNames: JSON.stringify(tool?.state?.output || '').includes('sentinel.txt'),
      requests: calls.length,
      stepTokens,
    })
  } finally {
    server.close()
  }
}
writeFileSync(join(root, 'report.json'), JSON.stringify(reports, null, 2))
console.log(JSON.stringify({ root, reports }, null, 2))
