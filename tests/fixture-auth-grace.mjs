// Test-only adapter for the native terminal error close grace; metadata
// commands use the ordinary validated fixture, no real model or account.
import fs from 'node:fs'
const args = process.argv.slice(2)
if (!args.includes('run')) {
  await import('./fixture-opencode.mjs')
} else {
  const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}')
  if (
    !args.includes('--standalone') ||
    !args.includes('--archived') ||
    args[args.indexOf('--model') + 1] !== config.model ||
    !config.agents?.[args[args.indexOf('--agent') + 1]]
  )
    throw Error('wrong fixture policy or model')
  const trace = process.env.MOCK_OPENCODE_TRACE
  if (!trace) throw Error('missing test trace')
  fs.appendFileSync(trace, 'run\n')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  const hangs = prompt.includes('[oc-auth-timeout-hangs]')
  if (!hangs && !prompt.includes('[oc-auth-timeout-graceful]')) throw Error('unexpected fixture prompt')
  console.log(
    JSON.stringify({
      type: 'error',
      sessionID: 'ses_fixture',
      error: { type: 'provider.auth', message: "Operation timed out after '30s'" },
    }),
  )
  // Simulate native cleanup completing or stalling without doing any work.
  await new Promise((resolve) => setTimeout(resolve, hangs ? 6000 : 250))
  fs.appendFileSync(trace, hangs ? 'auth-late-cleanup\n' : 'auth-graceful-cleanup\n')
  process.exitCode = 1
}
