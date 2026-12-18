import http from 'node:http'
import fs from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { backup } from 'node:sqlite'
import { createStore } from './store.ts'
import { local, discover, diff } from './projects.ts'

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
let port = Number(process.env.MONITOR_PORT || store.settings.port)
const host = '127.0.0.1'
function stop() {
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
  const send = (data: any, code = 200) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(data))
  }
  const deny = () => send({ error: 'Доступ запрещён' }, 403)
  const origin = 'http://' + host + ':' + port
  const h = req.headers
  const route = req.url || ''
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
      const file = join('dist', route === '/' ? 'index.html' : route)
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
      if (route === '/api/state') return send({ ...store.state(), port })
      return send({}, 404)
    }
    if (req.method !== 'POST' || !h['content-type']?.startsWith('application/json')) return deny()
    let body = ''
    req.setEncoding('utf8')
    for await (const part of req) {
      body += part
      if (body.length > 32000) return send({}, 413)
    }
    const d = JSON.parse(body)
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw Error()
    let result: any = { ok: true }
    switch (route) {
      case '/api/stop':
        if (d.secret !== secret) return deny()
        res.once('finish', stop)
        return send(result)
      case '/api/discover':
        return send(discover(local(d.path)))
      case '/api/add':
        result = store.add(d.path)
        break
      case '/api/remove':
        store.remove(d.id)
        break
      case '/api/project':
        result = store.update(d.id, d)
        break
      case '/api/settings':
        result = store.configure(d)
        break
      case '/api/sync':
        return send({ ...store.state(Number.isSafeInteger(d.after) ? d.after : 0), port })
      case '/api/history':
        return send(store.history(Number.isSafeInteger(d.before) ? d.before : Number.MAX_SAFE_INTEGER))
      case '/api/diff':
        return send(await diff(store.projects.get(d.id)!))
      case '/api/clear':
        if (d.confirm !== 'УДАЛИТЬ') return deny()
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
  } catch (e: any) {
    send(
      {
        error:
          e.message === 'duplicate'
            ? 'Проект уже подключён'
            : route === '/api/diff'
              ? 'Git diff недоступен. Проверьте Git, HEAD и размер изменений.'
              : 'Проверьте данные и доступ к локальной папке',
      },
      400,
    )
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
