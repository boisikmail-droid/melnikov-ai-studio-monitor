import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execute, rpcTimeout } from '../server/appServer.ts'

// Запускаем Node напрямую вместо изменения production-запуска Codex ради .cmd.
function fixture(t: TestContext, timeout = '600') {
  const previous = process.env.STUDIO_RPC_TIMEOUT
  process.env.STUDIO_RPC_TIMEOUT = timeout
  t.after(() => {
    if (previous === undefined) delete process.env.STUDIO_RPC_TIMEOUT
    else process.env.STUDIO_RPC_TIMEOUT = previous
  })
  let closed: Promise<unknown> | undefined
  const launch = (cwd: string) => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        `
      const lines = require('node:readline').createInterface({ input: process.stdin });
      lines.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.id && msg.method === 'initialize')
          console.log(JSON.stringify({ id: msg.id, result: { ok: true } }));
      });
      setInterval(() => {}, 1000);
    `,
      ],
      { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
    )
    closed = once(child, 'close')
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    })
    return child
  }
  return { launch, closed: () => closed! }
}

test('RPC Codex: таймаут account/read и остановка зависшего процесса', { timeout: 8000 }, async (t) => {
  const fake = fixture(t)
  const started = Date.now()
  await assert.rejects(
    execute(
      {
        cwd: process.cwd(),
        prompt: 'тест',
        write: false,
        signal: new AbortController().signal,
        report: () => {},
      },
      fake.launch,
    ),
    /Codex не ответил на account\/read/,
  )
  assert.ok(Date.now() - started < 5000)
  await fake.closed()
})

test('RPC Codex: отмена прерывает ожидание и завершает процесс', { timeout: 8000 }, async (t) => {
  const fake = fixture(t, '10000')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 150)
  try {
    await assert.rejects(
      execute(
        { cwd: process.cwd(), prompt: 'тест', write: false, signal: controller.signal, report: () => {} },
        fake.launch,
      ),
      /Прервано/,
    )
    await fake.closed()
  } finally {
    clearTimeout(timer)
  }
})

test('RPC Codex: корректный диапазон таймаута, иначе 20 секунд', () => {
  for (const value of ['', '0', '-1', 'Infinity', 'NaN', '100.5', '2147483648'])
    assert.equal(rpcTimeout(value), 20000)
  assert.equal(rpcTimeout('100'), 100)
  assert.equal(rpcTimeout('60000'), 60000)
})

test(
  'Codex на Windows не запускает CMD/BAT через оболочку',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'studio rpc '))
    const file = join(dir, 'fake codex.cmd')
    writeFileSync(file, '@exit /b 0\r\n')
    const previous = process.env.STUDIO_CODEX
    process.env.STUDIO_CODEX = file
    t.after(() => {
      if (previous === undefined) delete process.env.STUDIO_CODEX
      else process.env.STUDIO_CODEX = previous
      rmSync(dir, { recursive: true, force: true })
    })
    await assert.rejects(
      execute({
        cwd: dir,
        prompt: 'тест',
        write: false,
        signal: new AbortController().signal,
        report: () => {},
      }),
      /CMD\/BAT/,
    )
  },
)
