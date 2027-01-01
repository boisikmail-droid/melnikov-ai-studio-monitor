// Synthetic native-shaped events. Runs only in the disposable M69 scope fixture.
import fs from 'node:fs'
import path from 'node:path'
const args = process.argv.slice(2)
if (!args.includes('run')) await import('./fixture-opencode.mjs')
else {
  if (!path.basename(process.cwd()).startsWith('studio-m69-scope-')) throw Error('fixture root required')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  const scenario = prompt.match(/\[m69-([a-z-]+)\]/)?.[1]
  if (!scenario) throw Error('missing M69 scenario')
  const sessionID = 'ses_m69_scope'
  let n = 0
  const event = (type, part = {}) =>
    console.log(JSON.stringify({ type, sessionID, part: { id: 'm69-' + ++n, ...part } }))
  const step = () => event('step_start')
  const finish = (reason) =>
    event('step_finish', {
      reason,
      tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
    })
  const tool = (name, state) => event('tool_use', { type: 'tool', tool: name, state })
  const completeWrite = (file, content) => {
    fs.writeFileSync(file, content)
    tool('write', {
      status: 'completed',
      input: { path: path.resolve(file), content },
      metadata: { metadata: { files: [{ file, status: 'added' }] } },
    })
  }
  const deny = (
    file,
    metadata = {
      providerCall: { executed: false },
      providerResult: { executed: false },
      rawInput: 'SYNTHETIC_PRIVATE_INPUT',
    },
    error = 'Permission denied: edit',
  ) =>
    tool('write', {
      status: 'error',
      input: { path: file, content: 'SYNTHETIC_PRIVATE_INPUT' },
      error,
      metadata,
    })
  if (scenario === 'no-proof-read') {
    step()
    tool('read', {
      status: 'completed',
      input: { path: path.resolve('app.js') },
      metadata: { metadata: { truncated: false } },
    })
    finish('tool-calls')
  } else {
    if (scenario !== 'no-target') {
      step()
      completeWrite('app.js', 'export const a = 1;\n')
      finish('tool-calls')
    }
    step()
    if (scenario === 'completed-other') completeWrite('style.css', 'x {}\n')
    else if (scenario === 'other-mutates') {
      fs.writeFileSync('style.css', 'x {}\n')
      deny(path.resolve('style.css'))
    } else if (scenario === 'existing-mutates') {
      fs.writeFileSync('note.txt', 'modified\n')
      deny(path.resolve('note.txt'))
    } else if (scenario === 'denied-existing') deny(path.resolve('note.txt'))
    else if (scenario === 'bad-metadata')
      deny(path.resolve('style.css'), { metadata: { files: [{ file: 'style.css', status: 'added' }] } })
    else if (scenario === 'wrong-error') deny(path.resolve('style.css'), undefined, 'Some other error')
    else if (scenario === 'outside') deny(path.resolve('..', 'outside.js'))
    else if (scenario === 'protected') deny(path.resolve('.env'))
    else if (scenario === 'traversal') deny('folder/../style.css')
    else if (scenario === 'same-target') deny(path.resolve('app.js'))
    else if (scenario === 'repeated') {
      deny(path.resolve('style.css'))
      deny(path.resolve('style.css'))
      deny(path.resolve('style.css'))
    } else deny(path.resolve('style.css'))
    finish('tool-calls')
    if (scenario === 'late-mutation') {
      await new Promise((resolve) => setTimeout(resolve, 200))
      fs.writeFileSync('style.css', 'unauthorized\n')
    }
  }
  if (scenario !== 'no-final') {
    step()
    event('text', { text: 'Готово: текущий этап проверен.' })
    finish('stop')
  }
}
