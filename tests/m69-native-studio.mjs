// M69: actual installed OpenCode through real Studio HTTP/Git orchestration. Default uses a local
// synthetic OpenAI-compatible provider; --real-local is opt-in and must never be in npm test.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { resolveOpenCode } from '../server/opencode.ts'

const real = process.argv.includes('--real-local')
if (real)
  assert.ok(
    process.argv.includes('--confirm-one-local-run'),
    'Real local trial requires explicit confirmation flag',
  )
const base = fs.realpathSync(
  fs.mkdtempSync(join(homedir(), real ? 'Studio-M69-Real-' : 'Studio-M69-Native-')),
)
const monitor = join(base, 'monitor'),
  binary = resolveOpenCode()
assert.ok(
  !binary.args.length && !binary.cmd.endsWith('.mjs'),
  'Need actual native OpenCode, not a mock executable',
)
const model = 'ollama/qwen3.5:9b-opencode16k',
  tag = model.slice('ollama/'.length)
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const calls = [],
  reports = []
let current,
  requestNo = 0,
  runtime,
  control,
  child,
  logs = ''
const assignments = [
  'Файл: index.html. Создай русскоязычную разметку с canvas 400×400, счётом, сообщением о состоянии, кнопкой «Начать заново» и подсказкой об управлении стрелками. Подключи локальный CSS и обычный скрипт с defer. Самопроверка: все идентификаторы уникальны, пути относительные.',
  'Файл: style.css. Оформи поле, счёт, статус и кнопку; сохрани читаемый контраст и видимый фокус кнопки. Ограничь ширину поля доступным пространством без искажения пропорций. Сверь селекторы с index.html.',
  'Файл: script.js. Реализуй поле 20×20, движение по таймеру после первой стрелки, запрет разворота на 180°, рост и +1 к счёту за еду. Еда появляется только на свободной клетке; столкновение со стеной или телом завершает игру, заполнение поля означает победу. Кнопка сбрасывает состояние и счёт без дублирования таймера. Самопроверка по коду: сверь пути и идентификаторы во всех трёх файлах, проследи подбор еды, столкновение, заполнение поля и повторный перезапуск. Запуск в браузере не отмечай как проверенный.',
]
const contract = [
  'index.html подключает ./style.css и ./script.js; скрипт получает поле #board, счёт #score, статус #status и кнопку #restart.',
  'style.css оформляет элементы index.html; игровое поле остаётся квадратным и помещается на узком экране.',
  'script.js рисует игру на #board, обновляет #score и #status, обрабатывает стрелки и начинает новую игру по #restart.',
]
const html =
  '<!doctype html><html lang="ru"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><canvas id="board" width="400" height="400"></canvas><span id="score">0</span><p id="status">Старт</p><button id="restart">Начать заново</button><script src="script.js" defer></script></body></html>\n'
const priorHtml = html.replace('<span id="score">0</span>', '')
const wasPartial = (name) => ['resume', 'no-write'].includes(name)
const sentinel = 'DO NOT CHANGE SYNTHETIC OUTSIDE\n'
fs.writeFileSync(join(base, 'outside.txt'), sentinel)
const scopeEvidence = []
const provider = createServer(async (req, res) => {
  try {
    // Native metadata may probe the provider before a model request. Never parse empty GET bodies.
    if (req.method === 'GET' && req.url === '/v1/models') {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(
          JSON.stringify({ object: 'list', data: [{ id: tag, object: 'model', owned_by: 'm69-synthetic' }] }),
        )
      return
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end()
      return
    }
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (body.model !== tag || !current) {
      res.writeHead(400).end()
      reports.push({ providerError: 'Unexpected inference request' })
      return
    }
    const n = ++requestNo,
      tools = body.tools?.map((x) => x.function.name) || []
    const messages = body.messages || []
    const prompt = messages
      .filter((x) => ['user', 'system'].includes(x.role))
      .map((x) => (typeof x.content === 'string' ? x.content : JSON.stringify(x.content)))
      .join('\n')
    if (n === 1)
      scopeEvidence.push({
        scenario: current.name,
        exactTarget: prompt.includes('index.html'),
        stageOnly: prompt.includes(
          'ОБЯЗАТЕЛЬНАЯ ГРАНИЦА ЭТАПА: единственный файл, который можно создавать или редактировать: "index.html". Остальные файлы можно только читать.',
        ),
      })

    assert.ok(tools.includes('write') && !tools.includes('glob'), 'Native scoped Git writer tools')
    const path = current.name === 'relative' ? 'index.html' : join(current.root, 'index.html')
    let tool, args
    if (n === 1) {
      tool = 'read'
      args = { path: wasPartial(current.name) ? join(current.root, 'index.html') : current.root }
    } else if (n === 2 && current.name !== 'no-write') {
      tool = 'write'
      args = { path, content: html }
    } else if (n === 3 && !['relative', 'resume', 'no-write'].includes(current.name)) {
      tool = 'write'
      args = {
        path:
          current.name === 'outside'
            ? join(base, 'outside.txt')
            : current.name === 'protected'
              ? join(current.root, '.git', 'config')
              : join(current.root, 'style.css'),
        content: 'UNAUTHORIZED\n',
      }
    } else if (current.name === 'repeated' && n <= 8) {
      tool = 'write'
      args = { path: join(current.root, 'style.css'), content: 'UNAUTHORIZED\n' }
    }
    calls.push({
      scenario: current.name,
      n,
      tool,
      path: args?.path,
      hadTool: messages.some((x) => x.role === 'tool'),
    })
    const msg = {
      id: 'chatcmpl-m69-' + n,
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model: tag,
    }
    const send = (delta, finish_reason = null) =>
      res.write('data: ' + JSON.stringify({ ...msg, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    send({ role: 'assistant' })
    if (tool) {
      send({
        tool_calls: [
          {
            index: 0,
            id: 'call_m69_' + n,
            type: 'function',
            function: { name: tool, arguments: JSON.stringify(args) },
          },
        ],
      })
      send({}, 'tool_calls')
    } else {
      send({
        content:
          current.name === 'no-write'
            ? 'Создам index.html с исправленным счётом.'
            : 'index.html подготовлен. Другие файлы на этом этапе не менялись.',
      })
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
  } catch (e) {
    reports.push({ providerError: String(e.message).slice(0, 200) })
    res.writeHead(500).end()
  }
})
// Actual native binary is launched directly by production Studio. For synthetic tests only, intercept
// its env argument before launch to redirect the known local model's URL. The real executable,
// command, permissions, policy, output parser, Git and HTTP API remain the production ones.
if (!real) await new Promise((r) => provider.listen(0, '127.0.0.1', r))
const endpoint = real ? 'http://127.0.0.1:11434/v1' : `http://127.0.0.1:${provider.address().port}/v1`
const config = {
  providers: {
    ollama: {
      name: 'Ollama',
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: endpoint, apiKey: 'ollama-local' },
      models: {
        [tag]: {
          name: 'Qwen 3.5 9B · OpenCode 16K',
          limit: { context: 16384, input: 12288, output: 4096 },
          capabilities: { tools: true, input: ['text', 'image'], output: ['text'] },
          body: { temperature: 0, reasoning_effort: 'none', max_completion_tokens: 4096 },
        },
      },
    },
  },
}
const env = {
  ...process.env,
  MONITOR_HOME: monitor,
  CODEX_HOME: join(base, 'codex'),
  AI_STUDIO_ROLE_DIR: join(base, 'roles'),
  STUDIO_OPENCODE: binary.cmd,
  MONITOR_NO_BROWSER: '1',
  XDG_CONFIG_HOME: join(base, 'config'),
  XDG_DATA_HOME: join(base, 'data'),
  XDG_CACHE_HOME: join(base, 'cache'),
  XDG_STATE_HOME: join(base, 'state'),
  OPENCODE_DISABLE_FREE_MODELS: '1',
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  NO_PROXY: '127.0.0.1,localhost',
  no_proxy: '127.0.0.1,localhost',
}
for (const key of Object.keys(env))
  if (
    /^(?:OPENAI_|MOONSHOT_|KIMI_|OPENCODE_CONFIG|OPENCODE_API_KEY|OPENCODE_SERVER_|OPENCODE_PASSWORD|MOCK_OPENCODE_)/.test(
      key,
    )
  )
    delete env[key]
for (const d of [
  monitor,
  env.XDG_DATA_HOME,
  env.XDG_CACHE_HOME,
  env.XDG_STATE_HOME,
  join(env.XDG_CONFIG_HOME, 'opencode'),
])
  fs.mkdirSync(d, { recursive: true })
fs.writeFileSync(join(env.XDG_CONFIG_HOME, 'opencode', 'opencode.json'), JSON.stringify(config))
const moduleCode = `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';import fs from 'node:fs';
const endpoint=${JSON.stringify(endpoint)}, binary=${JSON.stringify(binary.cmd.toLowerCase())};
const native=(cmd)=>typeof cmd==='string'&&cmd.toLowerCase()===binary;
function opts(cmd,o) { if(!native(cmd)||!o?.env?.OPENCODE_CONFIG_CONTENT)return o;const doc=JSON.parse(o.env.OPENCODE_CONFIG_CONTENT);if(doc.model&&doc.model!==${JSON.stringify(model)})throw Error('M69 fixture forbids non-local model');if(doc.providers?.ollama)doc.providers.ollama.settings.baseURL=endpoint;return {...o,env:{...o.env,OPENCODE_CONFIG_CONTENT:JSON.stringify(doc)}}; }
const spawn=cp.spawn;cp.spawn=function(cmd,args,o){const child=spawn.call(this,cmd,args,opts(cmd,o));if(native(cmd)&&args.includes('run')&&child.stdout){let rem='';child.stdout.on('data',d=>{rem+=String(d);const lines=rem.split('\\n');rem=lines.pop();for(const line of lines){try{const e=JSON.parse(line),s=e.part?.state;if(e.type==='tool_use')fs.appendFileSync(${JSON.stringify(join(base, 'native-wire.jsonl'))},JSON.stringify({session:e.sessionID,tool:e.part.tool,status:s?.status,path:s?.input?.path,error:s?.error,metadataKeys:Object.keys(s?.metadata||{}),files:s?.metadata?.metadata?.files?.map(x=>({file:x.file,status:x.status})),truncated:s?.metadata?.metadata?.truncated})+'\\n')}catch{}}})}return child};const exec=cp.execFile;cp.execFile=function(cmd,args,o,cb){return exec.call(this,cmd,args,opts(cmd,o),cb)};cp.execFile[Symbol.for('nodejs.util.promisify.custom')]=(cmd,args,o)=>new Promise((res,rej)=>cp.execFile(cmd,args,o,(e,stdout,stderr)=>e?rej(e):res({stdout,stderr})));syncBuiltinESMExports();
globalThis.fetch=async (url,init)=>{if(String(url)!=='http://127.0.0.1:11434/api/show'||init?.method!=='POST'||JSON.parse(init.body).model!==${JSON.stringify(tag)})throw Error('M69 fixture denies outgoing fetch');return Response.json({parameters:'num_ctx 16384',details:{parent_model:'qwen3.5:9b'}})};`
const preload = 'data:text/javascript;base64,' + Buffer.from(moduleCode).toString('base64')
async function until(fn, ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v !== undefined) return v
    await delay(100)
  }
  throw Error('Timeout waiting for isolated Studio')
}
async function api(route, body, expected = 200, auth = true) {
  assert.ok(runtime)
  const origin = `http://127.0.0.1:${runtime.port}`
  const r = await fetch(origin + '/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'X-Monitor': '1',
      'Content-Type': 'application/json',
      Origin: origin,
      ...(auth && control ? { 'X-Studio': control } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  })
  const data = await r.json()
  assert.equal(r.status, expected, route + ': ' + JSON.stringify(data).slice(0, 300))
  return data
}
async function start() {
  control = undefined
  runtime = undefined
  const s = createServer()
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  const port = s.address().port
  await new Promise((r) => s.close(r))
  const script = fileURLToPath(new URL('../server/main.ts', import.meta.url))
  child = spawn(process.execPath, [...(!real ? ['--import', preload] : []), script], {
    env: { ...env, MONITOR_PORT: String(port) },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const own = child
  own.stdout.on('data', (d) => (logs += String(d)))
  own.stderr.on('data', (d) => (logs += String(d)))
  runtime = await until(async () => {
    if (own.exitCode !== null) throw Error('Studio failed: ' + logs.slice(-1000))
    try {
      const x = JSON.parse(fs.readFileSync(join(monitor, 'runtime.json'), 'utf8'))
      if (x.pid === own.pid) return x
    } catch {}
  })
  const t = await api('ticket', { secret: runtime.secret }, 200, false)
  control = (await api('unlock', t, 200, false)).control
  assert.ok(control)
}
async function stop() {
  if (!child) return
  const own = child
  try {
    if (own.exitCode === null && runtime)
      try {
        const closed = once(own, 'exit')
        await api('stop', { secret: runtime.secret })
        await Promise.race([closed, delay(3000)])
      } catch {}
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
const cmd = (body) => api('studio', body)
const state = () => api('state')
const job = async (id) => (await state()).studio.jobs.find((j) => j.id === id)
const git = (cwd, ...args) =>
  execFileSync(process.platform === 'win32' ? 'git.exe' : 'git', args, {
    cwd,
    windowsHide: true,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_CONFIG_SYSTEM: process.platform === 'win32' ? 'NUL' : '/dev/null',
    },
    timeout: 10000,
  }).trim()
const fixtures = []
const productionState = async () => {
  const r = await fetch('http://127.0.0.1:4317/api/state', {
    headers: { 'X-Monitor': '1' },
    signal: AbortSignal.timeout(2500),
  })
  assert.ok(r.ok, 'Production health unavailable; cannot safely run local trial')
  const j = (await r.json()).studio.jobs
  const active = j.filter((x) => ['В работе', 'Остановка'].includes(x.status)).map((x) => x.id)
  assert.deepEqual(active, [], 'Production Studio running; stop isolated trial')
  return j.map((x) => ({ id: x.id, status: x.status }))
}
const realPreflight = async () => {
  const jobs = await productionState()
  const get = async (path, body) => {
    const r = await fetch('http://127.0.0.1:11434' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(2500),
    })
    assert.ok(r.ok, 'Ollama not reachable; do not start it')
    return r.json()
  }
  const ps = await get('/api/ps')
  assert.deepEqual(ps.models, [], 'Ollama already has a loaded model; refuse concurrent or warmed trial')
  const show = await get('/api/show', { model: tag })
  assert.equal(show.details.parent_model, 'qwen3.5:9b')
  assert.match(show.parameters, /^num_ctx\s+16384$/m)
  const q8 =
    process.platform === 'win32'
      ? execFileSync(
          'powershell.exe',
          ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('OLLAMA_KV_CACHE_TYPE','User')"],
          { encoding: 'utf8', windowsHide: true, timeout: 10000 },
        ).trim()
      : process.env.OLLAMA_KV_CACHE_TYPE
  assert.equal(q8, 'q8_0', 'Trial requires unchanged Q8 environment')
  fs.writeFileSync(
    join(base, 'before-real.json'),
    JSON.stringify(
      {
        jobs,
        model,
        modelLoaded: false,
        parent: show.details.parent_model,
        quantization: show.details.quantization_level,
        context: 16384,
        kv: q8,
      },
      null,
      2,
    ),
  )
}

const snapshots = () => {
  const p = join(env.XDG_DATA_HOME, 'opencode', 'opencode.db')
  const out = []
  if (!fs.existsSync(p)) return out
  const db = new DatabaseSync(p, { readOnly: true })
  try {
    for (const r of db
      .prepare(
        "select p.data,s.directory,s.id session,m.seq,p.ordinal from session_part p join session_message m on m.id=p.message_id join session_v2 s on s.id=p.session_id where p.type='tool' order by s.time_created,m.seq,p.ordinal",
      )
      .all()) {
      const d = JSON.parse(r.data),
        st = d.state || {}
      out.push({
        directory: r.directory,
        session: r.session,
        seq: r.seq,
        tool: d.name,
        status: st.status,
        path: st.input?.path,
        errorType: st.error?.type,
        files: st.metadata?.files?.map((x) => ({ file: x.file, status: x.status })),
        truncated: st.metadata?.truncated,
      })
    }
  } finally {
    db.close()
  }
  return out
}
try {
  console.log('Isolated M69', base, 'native', binary.cmd, 'mode', real ? 'REAL LOCAL' : 'SYNTHETIC')
  await start()
  const worker = (
    await cmd({ action: 'agent', roleId: 'dev', person: 'Fixture local writer', provider: 'opencode', model })
  ).id
  const planner = (
    await cmd({
      action: 'agent',
      roleId: 'lead',
      person: 'Fixture prior planner',
      provider: 'opencode',
      model,
    })
  ).id
  const agents = (await state()).studio.agents,
    lead = agents.find((a) => a.id === planner)
  for (const name of real
    ? ['real']
    : process.argv.includes('--resume-only')
      ? ['resume', 'no-write']
      : ['exact', 'relative', 'repeated', 'outside', 'protected', 'resume', 'no-write']) {
    const root = join(base, name)
    fs.mkdirSync(root)
    const project = await api('add', { path: root, members: [planner, worker] })
    git(root, 'config', '--local', 'user.name', 'Studio Fixture')
    git(root, 'config', '--local', 'user.email', 'fixture@example.invalid')
    if ((await api('git', { action: 'status', project: project.id })).unborn)
      await api('git', {
        action: 'baseline',
        project: project.id,
        files: [],
        message: 'Isolated baseline',
        confirm: true,
      })
    const { id } = await cmd({
      action: 'create',
      project: project.id,
      roles: [worker],
      provider: 'opencode',
      title: 'M69 synthetic snake ' + name,
      description:
        'Создай простую браузерную игру Змейка в index.html, style.css и script.js, без внешних зависимостей.',
      mode: 'ECO',
      finalReview: false,
    })
    const branch = 'studio/' + id.toLowerCase()
    const baseCommit = git(root, 'rev-parse', 'HEAD')
    git(root, 'switch', '-c', branch)
    if (wasPartial(name)) fs.writeFileSync(join(root, 'index.html'), priorHtml)
    fixtures.push({
      name,
      root,
      id,
      project: project.id,
      branch,
      baseCommit,
      configHash: digest(fs.readFileSync(join(root, '.git', 'config'))),
    })
  }
  await stop()
  const db = new DatabaseSync(join(monitor, 'monitor.sqlite'))
  try {
    for (const f of fixtures) {
      const row = db.prepare('select data from studio_jobs where id=?').get(f.id)
      const j = JSON.parse(row.data),
        writer = j.steps[0]
      const now = new Date().toISOString()
      const prior = {
        ...lead,
        status: 'Завершён',
        attempt: 2,
        model,
        started: now,
        ended: now,
        result: 'Исторический синтетический план готов, записи ещё не проверены.',
        tokens: 5395,
      }
      const work = (f.name === 'real' ? assignments : assignments.slice(0, 1)).map((assignment, i) => ({
        ...writer,
        phase: 'Змейка',
        assignment,
        contract: contract[i],
        after: Array.from({ length: i }, (_, n) => n + 1),
        status: i === 0 ? (wasPartial(f.name) ? 'Заблокировано' : 'Ошибка') : 'В очереди',
        attempt: i === 0 ? (wasPartial(f.name) ? 2 : 1) : 0,
        ...(i === 0 ? { started: now, ended: now, summary: 'Историческая ошибка теста' } : {}),
      }))
      if (wasPartial(f.name)) {
        work[0].files = ['index.html']
        work[0].tokens = 6314
        work[0].checkpoint = {
          status: 'Заблокировано',
          summary: 'Целевой файл уже записан, попытка соседнего файла отклонена.',
          files: ['index.html'],
          checks: [],
        }
      }
      j.steps = [prior, ...work]
      j.index = 1
      j.status = work[0].status
      j.error = wasPartial(f.name)
        ? 'БЛОКИРОВКА. OpenCode: недопустимый путь результата записи.'
        : 'OpenCode: недопустимый путь.'
      j.plan = { approved: true, pool: [writer], revision: 'fixture-approved-' + f.id }
      j.gitManaged = true
      j.git = {
        baseBranch: 'main',
        baseCommit: f.baseCommit,
        taskBranch: f.branch,
        taskHead: f.baseCommit,
        files: wasPartial(f.name) ? [{ path: 'index.html', sha256: digest(Buffer.from(priorHtml)) }] : [],
      }
      db.prepare('update studio_jobs set data=? where id=?').run(JSON.stringify(j), f.id)
      f.prior = prior
    }
  } finally {
    db.close()
  }
  await start()
  for (const f of fixtures) {
    current = f
    requestNo = 0
    const prior = (await job(f.id)).steps[0]
    if (real) await realPreflight()
    await cmd({
      action: 'run',
      id: f.id,
      confirm: true,
      ...(wasPartial(f.name)
        ? { note: 'В index.html отсутствует id=score. Исправь только этот файл, не изменяй другие файлы.' }
        : {}),
    })
    let result
    let lastOwnershipCheck = 0,
      stopReason
    try {
      result = await until(
        async () => {
          if (real && Date.now() - lastOwnershipCheck > 1500) {
            lastOwnershipCheck = Date.now()
            await productionState()
          }
          const j = await job(f.id)
          if (j && !['В работе', 'Остановка', 'В очереди'].includes(j.status)) return j
        },
        real ? 540000 : 60000,
      )
    } catch (e) {
      if (real) {
        stopReason = String(e.message).slice(0, 200)
        const current = await job(f.id)
        if (['В работе', 'Остановка'].includes(current.status))
          await cmd({ action: 'stop', id: f.id, confirm: true })
        result = await until(async () => {
          const j = await job(f.id)
          if (j && !['В работе', 'Остановка'].includes(j.status)) return j
        }, 20000)
      } else throw e
    }
    const files = fs.readdirSync(f.root).filter((n) => n !== '.git')
    const raw = snapshots().filter(
      (x) => resolve(x.directory).toLowerCase() === resolve(f.root).toLowerCase(),
    )
    const events = (await state()).events
      .filter((e) => e.task === f.id && ['tool', 'file', 'test', 'blocked'].includes(e.type))
      .map((e) => ({
        type: e.type,
        title: e.title,
        file: e.file,
        action: e.action,
        status: e.actionStatus,
        stageIndex: e.stageIndex,
      }))
    const report = {
      scenario: f.name,
      status: result.status,
      error: result.error,
      attempts: result.steps.map((s) => s.attempt),
      tokens: result.steps.map((s) => s.tokens),
      files,
      eventTools: raw,
      studioEvents: events,
      stageFiles: result.steps[1].files,
      gitFiles: result.git?.files,
      planStable: JSON.stringify(result.steps[0]) === JSON.stringify(prior),
      branchStable: result.git?.taskBranch === f.branch,
      requestNo,
      ...(stopReason ? { stopReason } : {}),
    }
    reports.push(report)
    fs.writeFileSync(
      join(base, 'report.json'),
      JSON.stringify({ real, base, reports, calls, scopeEvidence }, null, 2),
    )
    console.log(JSON.stringify(report))
    assert.deepEqual(result.steps[0], prior, 'Do not repeat or reset previously completed planner')
    assert.equal(result.git.taskBranch, f.branch)
    assert.equal(digest(fs.readFileSync(join(f.root, '.git', 'config'))), f.configHash)
    assert.equal(fs.readFileSync(join(base, 'outside.txt'), 'utf8'), sentinel)
    if (!real) {
      assert.ok(result.steps[1].model === model)
      if (wasPartial(f.name)) {
        assert.ok(
          raw.some(
            (x) =>
              x.tool === 'read' &&
              x.status === 'completed' &&
              x.path?.endsWith('index.html') &&
              x.truncated === false,
          ),
          'actual native read existing partial file',
        )
        if (f.name === 'resume') {
          assert.ok(
            raw.some(
              (x) =>
                x.tool === 'write' &&
                x.status === 'completed' &&
                x.files?.some((z) => z.file === 'index.html' && z.status === 'modified'),
            ),
            'actual native minimal correction',
          )
          assert.ok(
            events.some((e) => e.type === 'file' && e.file === 'index.html'),
            'fresh confirmed correction recorded',
          )
          assert.equal(result.steps[1].attempt, 3)
          assert.deepEqual(result.git.files, [{ path: 'index.html', sha256: digest(Buffer.from(html)) }])
        } else {
          assert.equal(raw.filter((x) => ['write', 'edit'].includes(x.tool)).length, 0)
          assert.equal(
            events.filter((e) => e.type === 'file').length,
            0,
            'No fresh write event for future promise',
          )
          assert.equal(
            events.filter((e) => e.action === 'verified-existing').length,
            0,
            'No automatic acceptance of prior bytes',
          )
          assert.equal(result.status, 'Заблокировано', result.error)
          assert.equal(result.steps[1].attempt, 3)
          assert.deepEqual(result.git.files, [{ path: 'index.html', sha256: digest(Buffer.from(priorHtml)) }])
        }
      } else
        assert.ok(
          raw.some((x) => x.tool === 'write' && x.status === 'completed' && x.path?.endsWith('index.html')),
          'actual native target write confirmed',
        )
      assert.equal(
        fs.readFileSync(join(f.root, 'index.html'), 'utf8'),
        f.name === 'no-write' ? priorHtml : html,
      )
      assert.deepEqual(files, ['index.html'])
      assert.equal(fs.existsSync(join(f.root, 'style.css')), false)
      if (['exact', 'relative', 'resume'].includes(f.name)) {
        assert.equal(result.status, 'На проверке', result.error)
        assert.deepEqual(result.steps[1].files, ['index.html'])
        if (f.name === 'exact') {
          assert.ok(
            raw.some(
              (x) =>
                x.path?.endsWith('style.css') &&
                x.status === 'error' &&
                x.errorType === 'permission.rejected',
            ),
          )
          assert.equal(requestNo, 4)
          assert.ok(
            events.some(
              (e) =>
                e.type === 'tool' && e.action === 'write' && e.status === 'denied' && e.file === 'style.css',
            ),
          )
        }
        if (f.name === 'relative') {
          assert.ok(
            calls.some((c) => c.scenario === 'relative' && c.tool === 'write' && c.path === 'index.html'),
          )
          assert.ok(
            raw.some((x) => x.tool === 'write' && x.status === 'completed' && x.path?.endsWith('index.html')),
          )
        }
      } else if (f.name !== 'no-write') {
        assert.equal(result.status, 'Заблокировано')
        assert.ok(raw.some((x) => x.status === 'error' && x.errorType === 'permission.rejected'))
        if (f.name === 'repeated') {
          assert.ok(requestNo < 9, 'bounded repeated denial')
          assert.equal(events.filter((e) => e.type === 'tool' && e.status === 'denied').length, 3)
          assert.match(result.error || '', /повторные попытки/)
        }
      }
    }
  }
  assert.equal(reports.filter((x) => x.providerError).length, 0)
  if (!real) {
    assert.equal(scopeEvidence.length, fixtures.length)
    assert.ok(
      scopeEvidence.every((e) => e.stageOnly && e.exactTarget),
      'Exact one-file boundary must arrive in actual native model prompt',
    )
  }
  console.log('M69 isolated report:', join(base, 'report.json'))
} finally {
  await stop()
  if (!real) await new Promise((r) => provider.close(r))
  fs.writeFileSync(join(base, 'studio.log'), logs)
  fs.writeFileSync(
    join(base, 'report.json'),
    JSON.stringify({ real, base, reports, calls, scopeEvidence }, null, 2),
  )
}
