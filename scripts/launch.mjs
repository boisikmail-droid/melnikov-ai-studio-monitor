import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const home = process.env.MONITOR_HOME || join(homedir(), '.ai-studio-monitor')
const runtime = join(home, 'runtime.json')
const headers = { 'X-Monitor': '1', 'Content-Type': 'application/json' }
const shell = process.env.ComSpec || 'cmd.exe'

async function running() {
  try {
    const { port, pid, secret } = JSON.parse(readFileSync(runtime, 'utf8'))
    if (
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      !Number.isInteger(pid) ||
      pid <= 0 ||
      typeof secret !== 'string' ||
      !secret
    )
      return
    const url = 'http://127.0.0.1:' + port
    const res = await fetch(url + '/api/health', {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    })
    if (!res.ok) return
    const health = await res.json()
    if (health.app === 'ai-studio-monitor' && health.pid === pid) return { url, pid, secret }
  } catch (error) {
    // A stale record is normal. Access errors must not cause another start.
    const code = error.cause?.code || error.code
    if (code === 'EPERM' || code === 'EACCES')
      throw Error(
        'Нет доступа к runtime.json или 127.0.0.1. Проверьте права пользователя и доступ к локальной сети.',
      )
    if (error.name === 'TimeoutError')
      throw Error('Истекло время проверки монитора. Повторите попытку через несколько секунд.')
  }
}

function installOrBuild(install) {
  const command = install ? 'npm.cmd ci --include=dev --no-audit --no-fund' : 'npm.cmd run build'
  const result = spawnSync(shell, ['/d', '/c', command], { stdio: 'inherit', windowsHide: true })
  if (result.status !== 0)
    throw Error('Не удалось выполнить ' + command + '. Проверьте npm и сообщения выше.')
}

function needsBuild() {
  if (!existsSync('dist/index.html')) return true
  const built = statSync('dist/index.html').mtimeMs
  const sources = ['index.html', 'package-lock.json', 'shared.ts']
  if (existsSync('client')) {
    for (const file of readdirSync('client', { recursive: true })) sources.push(join('client', file))
  }
  return sources.some((file) => existsSync(file) && statSync(file).mtimeMs > built)
}

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 18) || (major === 23 && minor < 6))
    throw Error('Установите Node.js 22.18+ LTS или 24+ LTS.')
  const action = process.argv[2]
  let active = await running()
  if (action === 'stop') {
    if (!active) {
      console.log('Работающий Melnikov AI Studio Monitor не обнаружен. Другие процессы не затронуты.')
      return
    }
    const result = await fetch(active.url + '/api/stop', {
      method: 'POST',
      headers,
      body: JSON.stringify({ secret: active.secret }),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (result.status === 409) throw Error('Сначала остановите выполняющиеся задачи в разделе «Студия».')
    if (!result.ok) throw Error('Монитор не подтвердил остановку.')
    await result.body?.cancel()
    for (let i = 0; i < 50; i++) {
      await delay(150)
      if ((await running())?.pid !== active.pid) {
        console.log('Melnikov AI Studio Monitor остановлен.')
        return
      }
    }
    throw Error('Монитор продолжает отвечать. Принудительная остановка не выполнялась.')
  }
  if (action === 'install') {
    if (active) throw Error('Перед переустановкой запустите stop.bat.')
    installOrBuild(true)
    installOrBuild(false)
    console.log('Установка завершена. Запустите start.bat.')
    return
  }
  if (action !== 'start') throw Error('Выберите install, start или stop.')
  if (!active) {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
    const missing = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).some(
      (name) => !existsSync(join('node_modules', name, 'package.json')),
    )
    if (missing) installOrBuild(true)
    if (missing || needsBuild()) installOrBuild(false)
    const child = spawn(process.execPath, ['server/main.ts'], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    })
    let failed = false
    child.once('error', () => {
      failed = true
    })
    child.unref()
    const deadline = Date.now() + 45000
    while (!active && Date.now() < deadline) {
      await delay(250)
      active = await running()
      if (failed || child.exitCode !== null) break
    }
    if (!active)
      throw Error('Сервер не подтвердил запуск. Для диагностики выполните npm start в каталоге проекта.')
  }
  console.log('Melnikov AI Studio Monitor — ' + active.url)
  if (process.env.MONITOR_NO_BROWSER !== '1') {
    const res = await fetch(active.url + '/api/ticket', {
      method: 'POST',
      headers,
      body: JSON.stringify({ secret: active.secret }),
      redirect: 'error',
    })
    if (!res.ok) throw Error('Для обновления студии остановите предыдущую версию через stop.bat.')
    const { ticket } = await res.json()
    if (!/^[a-f0-9-]{36}$/.test(ticket)) throw Error('Ошибка авторизации студии')
    const result = spawnSync(shell, ['/d', '/c', 'start', active.url + '/#studio=' + ticket], {
      windowsHide: true,
    })
    if (result.status !== 0) throw Error('Откройте указанный адрес в браузере вручную.')
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
