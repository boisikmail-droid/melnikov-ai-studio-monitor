import type { Job } from '../shared.ts'

export const backgroundWaiting = { ECO: 15, STANDARD: 20, MAX: 60 } as const
// Installed CLI has up to 8s of native cleanup after resume_hint.
export const terminalGraceMs = 10_000

// Scope these native print-policy settings to the CLI child only. Do not change
// the Bash foreground or detached task timeout: long useful builds are allowed.
export function backgroundEnvironment(mode: Job['mode'] = 'STANDARD') {
  return {
    KIMI_CODE_BACKGROUND_PRINT_BACKGROUND_MODE: 'steer',
    KIMI_CODE_BACKGROUND_PRINT_WAIT_CEILING_S: String(backgroundWaiting[mode]),
  }
}

// Installed CLI print writer exposes tool output as plain text or JSON text
// blocks, not the private wire. Require the paired call and the exact protocol
// header, never infer an active task from arbitrary file or assistant text.
function toolText(content: unknown): string {
  if (typeof content !== 'string') return ''
  try {
    const value = JSON.parse(content)
    if (Array.isArray(value) && value[0]?.type === 'text' && typeof value[0].text === 'string')
      return value[0].text
  } catch {
    // ordinary text
  }
  return content
}

export const printCeiling = (stderr: string) =>
  /(?:^|\r?\n)\s*Warning:\s*print (?:turn wait ceiling|goal wait ceiling|steer ceiling|steer max turns) reached\b/i.test(
    stderr,
  )

type Call = { name: string; taskId?: string }
export class KimiBackgroundTracker {
  private calls = new Map<string, Call>()
  private tasks = new Map<string, 'running' | 'failed'>()

  call(id: string, name: string, args: Record<string, unknown>) {
    if (name === 'Bash') this.calls.set(id, { name })
    else if (['TaskOutput', 'TaskStop'].includes(name) && typeof args.task_id === 'string')
      this.calls.set(id, { name, taskId: args.task_id })
  }

  result(id: string, content: unknown, error: boolean): boolean {
    const call = this.calls.get(id)
    this.calls.delete(id)
    if (!call) return false
    const text = toolText(content).replace(/\r\n/g, '\n')
    if (call.name === 'Bash') {
      if (error) return false
      const match =
        /^task_id: ([^\s]+)\npid: \d+\ndescription: [\s\S]*?\nstatus: running\n(?:detached_by_user: true\n)?automatic_notification: true\n(?:next_step: [^\n]*\n)+human_shell_hint: The task is visible in the background-task panel\.(?:\n\nforeground_output:|$)/u.exec(
          text,
        )
      if (!match) return false
      this.tasks.set(match[1], 'running')
      return true
    }
    const task = call.taskId
    if (!task || !this.tasks.has(task)) return false
    const parts = text.split(/\n\[output\](?:\n|$)/)
    if (parts.length > 2 || (call.name === 'TaskOutput' && parts.length !== 2)) return false
    const header = parts[0]
    if (!/^Wall time: [^\n]+\n/u.test(header)) return false
    // Description and command may be multiline; ambiguous critical fields
    // are not evidence of success (they may be command text).
    function unique(field: string) {
      const prefix = field + ': '
      const lines = header.split('\n').filter((line) => line.startsWith(prefix))
      // A fake output separator embedded in a command must not hide critical metadata.
      const all = text.split('\n').filter((line) => line.startsWith(prefix))
      return lines.length === 1 && all.length === 1 ? lines[0].slice(prefix.length) : undefined
    }
    if (unique('task_id') !== task || unique('kind') !== 'process') return false
    const status = unique('status')
    if (
      call.name === 'TaskOutput' &&
      !error &&
      unique('retrieval_status') === 'success' &&
      status === 'completed' &&
      unique('exit_code') === '0'
    ) {
      this.tasks.delete(task)
    } else if (status && /^(completed|failed|timed_out|killed|lost|cancelled)$/u.test(status)) {
      this.tasks.set(task, 'failed')
    }
    return false
  }

  get unverified() {
    return this.tasks.size
  }
  get failed() {
    return [...this.tasks.values()].filter((status) => status === 'failed').length
  }
  reason() {
    return this.failed
      ? 'Kimi Code CLI: фоновая команда не завершилась успешно; результат проверки не подтверждён.'
      : 'Kimi Code CLI: осталась фоновая команда без подтверждённого завершения. Выполните проверку конечной командой с остановкой таймеров.'
  }
}
