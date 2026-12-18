import os from 'node:os'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
const run = promisify(execFile)
const ticks = () =>
  os
    .cpus()
    .reduce(
      ([idle, all], c) => [idle + c.times.idle, all + Object.values(c.times).reduce((a, b) => a + b, 0)],
      [0, 0],
    )
let last = ticks(),
  used = process.cpuUsage(),
  time = performance.now()
let processes: string[] = [],
  ports: string[] = []
export async function systemList() {
  if (process.platform !== 'win32') return
  const dir = join(process.env.SystemRoot!, 'System32')
  const cmd = async (name: string, args: string[]) =>
    (await run(join(dir, name + '.exe'), args, { windowsHide: true, timeout: 8000 })).stdout.split(/\r?\n/)
  const entries = await cmd('tasklist', ['/FO', 'CSV', '/NH'])
  const names = new Map<string, string>()
  for (const e of entries) {
    const [name, pid] = e.replaceAll('"', '').split(',')
    if (pid) names.set(pid, name)
  }
  processes = [...names]
    .filter(([, n]) =>
      /^(node|python[\d.]*|codex|deno|bun|java|dotnet|cargo|go|git|php|ruby|rustc|code)\.exe$/i.test(n),
    )
    .map(([id, n]) => n + ' · PID ' + id)
  ports = (await cmd('netstat', ['-ano', '-p', 'tcp']))
    .filter((s) => s.includes('LISTENING'))
    .map((s) => {
      const [, addr, , , pid] = s.trim().split(/\s+/)
      return addr + ' · ' + (names.get(pid) || 'PID ' + pid)
    })
}
export function sample(dir: string) {
  const [i, t] = ticks(),
    now = performance.now(),
    delta = process.cpuUsage(used)
  const cpu = t > last[1] ? Math.round(100 * (1 - (i - last[0]) / (t - last[1]))) : 0
  const self = Math.round(((delta.user + delta.system) / (now - time) / 10 / os.cpus().length) * 100) / 100
  last = [i, t]
  used = process.cpuUsage()
  time = now
  const disk = fs.statfsSync(dir)
  return {
    cpu,
    self,
    ram: Math.round(100 * (1 - os.freemem() / os.totalmem())),
    total: os.totalmem(),
    free: disk.bavail * disk.bsize,
    rss: process.memoryUsage().rss,
    processes,
    ports,
  }
}
