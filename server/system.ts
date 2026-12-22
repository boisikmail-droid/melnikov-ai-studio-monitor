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

  if (process.platform === 'win32' && !pending && Date.now() >= nextGpu) {
    pending = true
    void refreshGpu().finally(() => {
      pending = false
      nextGpu = Date.now() + 3000
    })
  }
  return {
    cpu,
    self,
    ram: Math.round(100 * (1 - os.freemem() / os.totalmem())),
    total: os.totalmem(),
    free: disk.bavail * disk.bsize,
    rss: process.memoryUsage().rss,
    processes,
    ports,
    gpus,
  }
}

let pending = false,
  nextGpu = 0
let gpus: { name: string; id: string; load: number }[] | undefined

// powershell.exe лежит не в System32, а в WindowsPowerShell\v1.0; при отсутствии — ищем в PATH
const psExe = () => {
  const p = join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  return fs.existsSync(p) ? p : 'powershell.exe'
}

// Основной путь: перечень адаптеров и загрузка по физическим индексам из счётчиков
// производительности GPU (Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine).
// Запасной: только список адаптеров + nvidia-smi для загрузки.
const gpuScript = [
  "$adapters = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name })",
  '$sums = @{}',
  "Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | ForEach-Object {",
  "  if ($_.Name -match 'phys_(\\d+)') {",
  '    $p = [int]$Matches[1]',
  '    $sums[$p] = [math]::Round($sums[$p] + $_.UtilizationPercentage, 1)',
  '  }',
  '}',
  '$count = [math]::Max($adapters.Count, $sums.Count)',
  'if ($count -gt 0) {',
  '  for ($i = 0; $i -lt $count; $i++) {',
  '    $name = $adapters[$i]',
  '    if (-not $name) { $name = \'GPU \' + $i }',
  '    $load = 0',
  '    if ($sums.ContainsKey($i)) { $load = $sums[$i] }',
  '    Write-Output ($i.ToString() + "`t" + $name + "`t" + $load.ToString())',
  '  }',
  '}',
].join('\n')

async function refreshGpu() {
  let current: { name: string; id: string; load: number }[] | undefined
  if (process.platform === 'win32') {
    try {
      const output = (
        await run(psExe(), ['-NoProfile', '-Command', gpuScript], {
          windowsHide: true,
          timeout: 8000,
        })
      ).stdout
      current = output
        .split(/\r?\n/)
        .filter((line) => line.includes('\t'))
        .map((line) => {
          const [index, name, load] = line.trim().split('\t')
          return { name: name || 'GPU ' + index, id: 'phys_' + index, load: Number(load) || 0 }
        })
      if (!current.length) current = undefined
    } catch (e) {
      current = undefined
    }
    if (!current) {
      try {
        const gpuOutput = (
          await run(
            psExe(),
            ['-NoProfile', '-Command', 'Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }'],
            { windowsHide: true, timeout: 8000 },
          )
        ).stdout
        current = gpuOutput
          .split(/\r?\n/)
          .filter((line) => line.trim() !== '')
          .map((line) => ({ name: line.trim(), id: '', load: 0 }))

        // Пробуем получить загрузку через nvidia-smi, если он работает
        try {
          const nvidiaOutput = (
            await run('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], {
              windowsHide: true,
              timeout: 8000,
            })
          ).stdout
          const loads = nvidiaOutput
            .split(/\r?\n/)
            .filter((line) => line.trim() !== '')
            .map((line) => parseInt(line.trim()))
          if (loads.length > 0) {
            current.forEach((gpu, index) => {
              if (index < loads.length) {
                gpu.load = loads[index]
              }
            })
          }
        } catch (e) {
          // nvidia-smi недоступен или NVML не инициализировался — остаются нулевые загрузки
        }
      } catch (e) {
        current = undefined
      }
    }
  }

  gpus = current
}
