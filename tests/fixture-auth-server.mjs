import http from 'node:http'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const [scenario, trace, ...args] = process.argv.slice(2)
const mark = (v) => fs.appendFileSync(trace, JSON.stringify(v) + '\n')
if (args.includes('--version')) {
  console.log('opencode v2.7.0')
  process.exit(0)
}
assert.deepEqual(args, ['--log-level', 'none', 'serve', '--stdio', '--hostname', '127.0.0.1', '--port', '0'])
assert.ok(process.env.OPENCODE_PASSWORD)
assert.ok(!args.some((a) => /sk-kimi-/i.test(a)))
assert.ok(!process.env.OPENAI_API_KEY && !process.env.KIMI_API_KEY && !process.env.MOONSHOT_API_KEY)
const password = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_PASSWORD).toString('base64')
const cfg = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT)
assert.ok(cfg.policies.some((p) => p.action === 'tool.use' && p.resource === '*' && p.effect === 'deny'))
let connected = false,
  polls = 0
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const send = (code, body) => {
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(body === undefined ? '' : JSON.stringify(body))
  }
  if (req.headers.authorization !== password) return send(401)
  if (url.pathname === '/api/info') return send(200, { version: '2.7.0', pid: process.pid })
  const m = /^\/api\/integration\/(openai|kimi-code-plan-global)(.*)$/.exec(url.pathname)
  if (!m) return send(404)
  assert.equal(url.searchParams.get('location[directory]'), process.cwd())
  const [, provider, tail] = m
  const method = provider === 'openai' ? 'oauth' : 'key'
  const envelope = (data) => ({ location: { directory: process.cwd() }, data })
  if (req.method === 'GET' && !tail) {
    mark({ action: 'inspect', provider })
    const con =
      scenario === 'mixed'
        ? [{ type: 'credential', method: 'key', id: 'wrong' }]
        : [{ type: 'credential', method, id: 'old' }]
    if (connected) con.unshift({ type: 'credential', method, id: 'new' })
    return send(
      200,
      envelope({
        id: provider,
        methods: [{ type: method, id: provider === 'openai' ? 'chatgpt-token-sharing' : 'key' }],
        connections: con,
      }),
    )
  }
  let body = ''
  for await (const c of req) body += c
  if (req.method === 'POST' && tail === '/connect/key') {
    assert.equal(provider, 'kimi-code-plan-global')
    assert.deepEqual(JSON.parse(body), { key: 'sk-kimi-synthetic-fixture' })
    mark({ action: 'key', provider })
    connected = true
    return send(204)
  }
  if (req.method === 'POST' && tail === '/connect/oauth') {
    assert.equal(provider, 'openai')
    assert.deepEqual(JSON.parse(body), { methodID: 'chatgpt-token-sharing' })
    mark({ action: 'oauth', provider })
    return send(
      200,
      envelope({
        attemptID: 'fixture_attempt',
        mode: 'auto',
        url:
          scenario === 'bad-url'
            ? 'https://example.invalid/'
            : 'https://auth.openai.com/api/accounts/authorize?client_id=fixture&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A40501%2Fauth%2Fcallback',
      }),
    )
  }
  if (req.method === 'GET' && tail === '/connect/oauth/fixture_attempt') {
    mark({ action: 'poll', provider })
    polls++
    if (scenario === 'pending' || polls < 2) return send(200, envelope({ status: 'pending' }))
    connected = true
    return send(200, envelope({ status: 'complete' }))
  }
  if (req.method === 'DELETE' && tail === '/connect/oauth/fixture_attempt') {
    mark({ action: 'cancel', provider })
    return send(204)
  }
  return send(404)
})
process.stdin.resume()
process.stdin.on('end', () => {
  server.close(() => {
    mark({ action: 'closed' })
    process.exit(0)
  })
  server.closeAllConnections()
})
server.listen(0, '127.0.0.1', () =>
  console.log(JSON.stringify({ url: 'http://127.0.0.1:' + server.address().port })),
)
