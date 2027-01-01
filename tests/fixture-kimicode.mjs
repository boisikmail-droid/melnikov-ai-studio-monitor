// Имитация Kimi Code CLI для тестов: печатает canned stream-json.
// Режим чтения определяется по флагу --agent-file, который передаёт адаптер.
const args = process.argv.slice(2)
const readonly = args.includes('--agent-file')
const emit = (obj) => console.log(JSON.stringify(obj))
const prompt = args[args.indexOf('-p') + 1] || ''
if (prompt.includes('[mock-kimi-')) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync('fixture-pid.txt', String(process.pid))
  emit({ role: 'meta', type: 'system.version', version: '0.0.0-test' })
  let number = 0
  function grep(path, pattern, result, reverseKeys = false, text = undefined) {
    const id = 'tool_' + ++number
    const params = reverseKeys ? { pattern, path } : { path, pattern }
    emit({
      role: 'assistant',
      content: text,
      tool_calls: [{ type: 'function', id, function: { name: 'Grep', arguments: JSON.stringify(params) } }],
    })
    emit({ role: 'tool', tool_call_id: id, content: result })
  }
  if (prompt.includes('[mock-kimi-write-complete]') && !readonly) {
    const { mkdirSync } = await import('node:fs')
    mkdirSync('folder', { recursive: true })
    writeFileSync('folder/note.txt', 'verified fixture')
    emit({
      role: 'assistant',
      tool_calls: [
        {
          type: 'function',
          id: 'write-1',
          function: { name: 'Write', arguments: JSON.stringify({ path: 'folder/note.txt' }) },
        },
      ],
    })
    emit({ role: 'tool', tool_call_id: 'write-1', content: 'Wrote file' })
    emit({ role: 'assistant', content: 'Изменение выполнено' })
  } else if (prompt.includes('[mock-kimi-repeat]')) {
    for (let i = 0; i < 4; i++) {
      grep('js', 'same-private-pattern', 'same-result', i % 2 === 1, 'Проверяю')
      grep('js', 'other-' + i, 'another')
    }
    setInterval(() => {}, 1000)
  } else if (prompt.includes('[mock-kimi-cap]')) {
    for (let i = 0; i < 100; i++) grep('js', 'unique-' + i, 'result-' + i, false, 'Ещё проверяю')
    setInterval(() => {}, 1000)
  } else if (prompt.includes('[mock-kimi-diverse]')) {
    for (let i = 0; i < 30; i++) grep('js', 'different-' + i, 'result-' + i)
    // Same query with different result is not a repeated result; 3 identical pairs remain allowed.
    for (let i = 0; i < 4; i++) grep('js', 'same-with-different-results', 'changed-' + i, i % 2 === 0)
    for (let i = 0; i < 3; i++) grep('js', 'same-exact', 'same-result', i % 2 === 0)
    emit({ role: 'assistant', content: 'Финальная проверка завершена' })
  } else if (prompt.includes('[mock-kimi-no-final]')) {
    grep('js', 'pending', 'result', false, 'Я ещё проверяю...')
  } else if (prompt.includes('[mock-kimi-background-')) {
    if (readonly) throw Error('background fixture must be writable')
    const kind = /\[mock-kimi-background-([^\]]+)\]/.exec(prompt)[1]
    const task = 'bash-private-test-id'
    const marker = [
      'task_id: ' + task,
      'pid: 12345',
      'description: Bash: node -e "\nconst timers = [];\ntry { check(); } finally { cleanup(); }\n"',
      'status: running',
      'automatic_notification: true',
      'next_step: The task now runs in the background.',
      'next_step: Use TaskStop only if the task must be cancelled.',
      'human_shell_hint: The task is visible in the background-task panel.',
    ].join('\n')
    function call(name, args, id, result) {
      emit({
        role: 'assistant',
        tool_calls: [{ type: 'function', id, function: { name, arguments: JSON.stringify(args) } }],
      })
      if (result !== undefined) emit({ role: 'tool', tool_call_id: id, content: result })
    }
    const finish = () => emit({ role: 'assistant', content: 'Проверка завершена' })
    const terminal = () => emit({ role: 'meta', type: 'session.resume_hint', session_id: 'fixture-test' })
    if (kind === 'foreground') {
      call('Bash', { command: 'npm test', timeout: 120 }, 'bash-1')
      // The parent clocks the long wait virtually while this fixture waits for a signal file.
      const { existsSync } = await import('node:fs')
      while (!existsSync('finish-foreground.flag')) await new Promise((r) => setTimeout(r, 10))
      emit({ role: 'tool', tool_call_id: 'bash-1', content: 'tests passed', exit_code: 0 })
      finish()
      terminal()
    } else if (kind === 'ordinary') {
      call('Bash', { command: 'npm test' }, 'bash-1', 'ordinary output\n' + marker)
      finish()
    } else if (kind === 'native-ceiling') {
      finish()
      process.stderr.write('Warning: print turn wait ceil')
      await new Promise((r) => setTimeout(r, 10))
      process.stderr.write('ing reached (15s), finishing\n')
    } else {
      call(
        'Bash',
        { command: 'npm test' },
        'bash-1',
        kind === 'running'
          ? JSON.stringify([{ type: 'text', text: marker + '\n\nforeground_output:\ninitial PASS' }])
          : marker,
      )
      if (['confirmed', 'wrong-id', 'failed', 'ambiguous', 'fake-output', 'markerless'].includes(kind)) {
        const id = kind === 'wrong-id' ? 'different-task' : task
        call(
          'TaskOutput',
          { task_id: task },
          'task-output-1',
          [
            'Wall time: 20.1 seconds',
            'retrieval_status: success',
            'task_id: ' + id,
            ...(kind === 'fake-output'
              ? [
                  'description: malicious-looking multiline command',
                  'kind: process',
                  'status: completed',
                  'exit_code: 0',
                  '[output]',
                ]
              : []),
            'status: ' + (['failed', 'ambiguous', 'fake-output'].includes(kind) ? 'failed' : 'completed'),
            'kind: process',
            ...(kind === 'ambiguous' ? ['command: node -e "', 'status: completed', 'exit_code: 0', '"'] : []),
            'exit_code: ' + (['failed', 'ambiguous', 'fake-output'].includes(kind) ? '1' : '0'),
            ...(kind === 'markerless' ? [] : ['[output]', 'tests finished']),
          ].join('\n'),
        )
      }
      finish()
      if (kind === 'terminal-hang') {
        terminal()
        writeFileSync('terminal.flag', 'yes')
        setInterval(() => {}, 1000)
      } else if (kind === 'candidate-hang') {
        const { existsSync } = await import('node:fs')
        while (!existsSync('finish-foreground.flag')) await new Promise((r) => setTimeout(r, 10))
        call(
          'TaskOutput',
          { task_id: task },
          'task-output-2',
          'Wall time: 20 seconds\nretrieval_status: success\ntask_id: ' +
            task +
            '\nstatus: completed\nkind: process\nexit_code: 0\n[output]\ntests passed',
        )
        finish()
        terminal()
      }
    }
    writeFileSync(
      'background-env.json',
      JSON.stringify({
        ceiling: process.env.KIMI_CODE_BACKGROUND_PRINT_WAIT_CEILING_S,
        mode: process.env.KIMI_CODE_BACKGROUND_PRINT_BACKGROUND_MODE,
        bashTimeout: process.env.KIMI_CODE_BACKGROUND_BASH_TASK_TIMEOUT_S,
      }),
    )
  } else if (prompt.includes('[mock-kimi-timer]')) setInterval(() => {}, 1000)
} else {
  emit({ role: 'meta', type: 'system.version', version: '0.0.0-test' })
  emit({
    role: 'assistant',
    tool_calls: [
      {
        type: 'function',
        id: 'tool_1',
        function: {
          name: readonly ? 'Read' : 'Write',
          arguments: JSON.stringify({ path: 'folder/note.txt' }),
        },
      },
    ],
  })
  emit({
    role: 'tool',
    tool_call_id: 'tool_1',
    content: readonly ? '1\tтекст' : 'Wrote 5 bytes',
  })
  emit({
    role: 'assistant',
    content: readonly
      ? 'Прочитал файл и проверил содержимое.'
      : 'Создал файл folder/note.txt и проверил результат.',
  })
  emit({ role: 'meta', type: 'session.resume_hint', session_id: 'session_test' })
}
