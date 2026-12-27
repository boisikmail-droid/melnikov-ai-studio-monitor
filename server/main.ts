import http from 'node:http'
import fs from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { backup } from 'node:sqlite'
import { createStore } from './store.ts'
import { local, discover, diff, staticRoot, redact } from './projects.ts'
import { parseBody, requiredString, apiError } from './apiInput.ts'
import { createStudio } from './studio.ts'
import { checkLocal, startLocal } from './ollama.ts'
import { checkKimi, bindKimiKey } from './kimi.ts'
import { checkKimiCode } from './kimicode.ts'
import { availableModels } from './models.ts'

const home = resolve(process.env.MONITOR_HOME || join(homedir(), '.ai-studio-monitor'))
fs.mkdirSync(home, { recursive: true })
const runtime = join(home, 'runtime.json'),
  lock = join(home, 'server.lock')
function acquire() {
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  } catch {
    const pid = Number(fs.readFileSync(lock, 'utf8'))
    if (pid > 0)
      try {
        process.kill(pid, 0)
        console.log('Монитор уже запущен')
        process.exit(0)
      } catch (e: any) {
        if (e.code !== 'ESRCH') throw e
      }
    else throw Error('Проверьте блокировку запуска')
    fs.unlinkSync(lock)
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  }
}
acquire()
process.on('exit', () => {
  if (fs.existsSync(lock) && fs.readFileSync(lock, 'utf8') === String(process.pid)) {
    fs.rmSync(runtime, { force: true })
    fs.unlinkSync(lock)
  }
})
const clients = new Set<http.ServerResponse>()
function notify() {
  for (const c of clients) c.write('data: update\n\n')
}
const store = createStore(home, notify),
  secret = randomUUID()
bindKimiKey(() => store.preferences().kimiKey || process.env.STUDIO_KIMI_KEY || '')
const studio = createStudio(store, notify)
const control = randomUUID()
let ticket = '',
  expires = 0
let port = Number(process.env.MONITOR_PORT || store.settings.port)
const host = '127.0.0.1'
function stop() {
  studio.close()
  for (const c of clients) c.end()
  server.close()
  store.close()
  process.exit()
}
const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  )
  const send = (data: unknown, code = 200) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(data))
  }
  const deny = () => send({ error: 'Доступ запрещён' }, 403)
  const origin = 'http://' + host + ':' + port
  const h = req.headers
  const route = req.url || ''
  const authorized = h['x-studio'] === control
  const snapshot = (after?: number) => ({
    ...store.state(after),
    port,
    studio: { ...studio.snapshot(), control: authorized },
  })
  if (
    h.host !== host + ':' + port ||
    (h.origin && h.origin !== origin) ||
    (h['sec-fetch-site'] === 'cross-site' && route !== '/')
  )
    return deny()
  try {
    if (!route.startsWith('/api/')) {
      if (req.method !== 'GET' || (route !== '/' && !/^\/assets\/[\w.-]+\.(js|css)$/.test(route)))
        return send({}, 404)
      const file = join(staticRoot, route === '/' ? 'index.html' : route)
      if (!fs.existsSync(file)) return send({}, 404)
      res.setHeader(
        'Content-Type',
        route === '/' ? 'text/html; charset=utf-8' : route.endsWith('.js') ? 'text/javascript' : 'text/css',
      )
      fs.createReadStream(file)
        .on('error', () => res.destroy())
        .pipe(res)
      return
    }
    if (route === '/api/live' && req.method === 'GET') {
      if (h.origin !== origin && h['sec-fetch-site'] !== 'same-origin') return deny()
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
      res.write(': connected\n\n')
      clients.add(res)
      res.on('close', () => clients.delete(res))
      return
    }
    if (h['x-monitor'] !== '1') return deny()
    if (req.method === 'GET') {
      if (route === '/api/health') return send({ app: 'ai-studio-monitor', pid: process.pid })
      if (route === '/api/state') return send(snapshot())
      if (route === '/api/models') return send(await availableModels(store.preferences().kimiKey || ''))
      return send({}, 404)
    }
    if (req.method !== 'POST' || !h['content-type']?.startsWith('application/json')) return deny()
    let body = ''
    req.setEncoding('utf8')
    for await (const part of req) {
      body += part
      if (body.length > 32000) return send({ error: 'Запрос слишком большой' }, 413)
    }
    const d = parseBody(body)
    let result: unknown = { ok: true }
    switch (route) {
      case '/api/ticket':
        if (d.secret !== secret) return deny()
        ticket = randomUUID()
        expires = Date.now() + 60000
        return send({ ticket })
      case '/api/unlock':
        if (!ticket || d.ticket !== ticket || Date.now() > expires || h.origin !== origin) return deny()
        ticket = ''
        return send({ control })
      case '/api/studio':
        if (!authorized || h.origin !== origin) return deny()
        try {
          if (d.action === 'startLocal') return send(await startLocal())
          if (d.action === 'checkLocal') return send(await checkLocal(new AbortController().signal))
          if (d.action === 'checkKimi') return send(await checkKimi(AbortSignal.timeout(60000)))
          if (d.action === 'checkKimiCode') return send(await checkKimiCode(AbortSignal.timeout(90000)))
          if (
            (d.action === 'plan' || d.action === 'create') &&
            !studio.snapshot().teams[requiredString(d.project, 'проект')]
          )
            throw Error('Назначьте проекту руководителя и исполнителей')
          return send(studio.command(d))
        } catch (e) {
          return send({ error: e instanceof Error ? redact(e.message).slice(0, 500) : 'Ошибка студии' }, 400)
        }
      case '/api/stop':
        if (d.secret !== secret) return deny()
        if (studio.running()) return send({ error: 'Сначала остановите задачи студии' }, 409)
        res.once('finish', stop)
        return send(result)
      case '/api/discover':
        return send(discover(local(d.path)))
      case '/api/add': {
        let members: string[] | undefined
        if (d.members !== undefined) {
          if (!authorized || h.origin !== origin) return deny()
          members = studio.validateTeam(d.members)
        }
        const project = store.add(d.path)
        if (members) studio.saveTeam(project.id, members)
        result = project
        break
      }
      case '/api/create-project': {
        if (!authorized || h.origin !== origin) return deny()
        const members = d.members === undefined ? undefined : studio.validateTeam(d.members)
        const project = store.createProject(d.parent, d.name)
        if (members) studio.saveTeam(project.id, members)
        result = project
        break
      }
      case '/api/remove': {
        const id = requiredString(d.id, 'идентификатор проекта')
        if (studio.busy(id)) return send({ error: 'Сначала остановите задачу' }, 409)
        store.remove(id)
        studio.remove(id)
        break
      }
      case '/api/project': {
        const id = requiredString(d.id, 'идентификатор проекта')
        let members: string[] | undefined
        if (d.members !== undefined) {
          if (!authorized || h.origin !== origin) return deny()
          members = studio.validateTeam(d.members)
        }
        if (studio.busy(id) && (d.paused || d.archived))
          return send({ error: 'Сначала остановите задачу' }, 409)
        result = store.update(id, d)
        if (members) studio.saveTeam(id, members)
        break
      }
      case '/api/settings':
        result = store.configure(d)
        break
      case '/api/sync':
        return send(snapshot(typeof d.after === 'number' && Number.isSafeInteger(d.after) ? d.after : 0))
      case '/api/history':
        return send(
          store.history(
            typeof d.before === 'number' && Number.isSafeInteger(d.before)
              ? d.before
              : Number.MAX_SAFE_INTEGER,
            typeof d.after === 'number' && Number.isSafeInteger(d.after) && d.after >= 0 ? d.after : 0,
          ),
        )
      case '/api/diff':
        return send(await diff(store.projects.get(requiredString(d.id, 'идентификатор проекта'))!))
      case '/api/clear':
        if (d.confirm !== 'УДАЛИТЬ') return deny()
        if (studio.running()) return send({ error: 'Сначала остановите задачи студии' }, 409)
        store.clear()
        break
      case '/api/backup': {
        const file = join(home, 'backup-' + Date.now() + '.sqlite')
        await backup(store.db, file)
        return send({ file })
      }
      default:
        return send({}, 404)
    }
    send(result)
    notify()
  } catch (e) {
    send({ error: apiError(e, route) }, 400)
  }
})
server.on('error', (e: any) => {
  if (e.code === 'EADDRINUSE' && port < 65535) server.listen(++port, host)
  else throw e
})
server.once('listening', () => {
  fs.writeFileSync(runtime, JSON.stringify({ port, pid: process.pid, secret }), { mode: 0o600 })
  console.log('Melnikov AI Studio Monitor http://' + host + ':' + port)
  void store.tick()
})
server.listen(port, host)
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
