import fs from 'node:fs'
const args = process.argv.slice(2)
if (process.env.MOCK_OPENCODE_TRACE)
  fs.appendFileSync(
    process.env.MOCK_OPENCODE_TRACE,
    (args.includes('--version')
      ? 'version'
      : args.includes('debug') && args.includes('config')
        ? 'config'
        : args.includes('debug') && args.includes('agents')
          ? 'agents'
          : args.includes('auth')
            ? 'auth'
            : args.includes('models')
              ? 'models'
              : args.includes('run')
                ? 'run'
                : 'other') + '\n',
  )
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}')
const model = config.model
const emit = (v) => console.log(JSON.stringify(v))
if (args.includes('--version')) console.log('opencode v2.7.0')
else if (args.includes('debug') && args.includes('config'))
  emit([
    { type: 'document', info: { policies: process.env.MOCK_OPENCODE_BAD_POLICY ? [] : config.policies } },
  ])
else if (args.includes('debug') && args.includes('agents'))
  emit(Object.entries(config.agents).map(([id, a]) => ({ id, permissions: a.permissions })))
else if (args.includes('auth') && args.includes('list')) {
  if (!model) {
    emit([
      { id: 'openai', connections: [{ type: 'credential', method: 'oauth' }] },
      { id: 'kimi-code-plan-global', connections: [{ type: 'credential', method: 'key' }] },
    ])
    process.exit(0)
  }
  const provider = model.split('/')[0]
  const method = provider === 'openai' ? 'oauth' : 'key'
  emit([
    {
      id: provider,
      connections: [
        { type: 'credential', method: process.env.MOCK_OPENCODE_BAD_AUTH ? 'key' : method },
        ...(process.env.MOCK_OPENCODE_AMBIGUOUS ? [{ type: 'credential', method: 'key' }] : []),
      ],
    },
  ])
} else if (args.includes('models'))
  console.log(
    process.env.MOCK_OPENCODE_MISSING
      ? 'unavailable/not-this-model'
      : model ||
          'openai/gpt-6.3-astra\nopenai/alternate\nkimi-code-plan-global/kimi-for-coding\nollama/qwen3.5:9b-opencode16k\nopenrouter/paid-fallback',
  )
else if (args.includes('run')) {
  if (process.env.OPENAI_API_KEY || process.env.KIMI_API_KEY) throw Error('secret fallback')
  if (
    args.includes('--server') ||
    args.includes('--continue') ||
    args.includes('--session') ||
    args.includes('--fork') ||
    !args.includes('--standalone') ||
    !args.includes('--archived') ||
    !args.includes('--title') ||
    args[args.indexOf('--model') + 1] !== model
  )
    throw Error('unsafe args')
  let prompt = ''
  for await (const c of process.stdin) prompt += c
  const agent = args[args.indexOf('--agent') + 1]
  if (!config.agents[agent]) throw Error('wrong agent')
  // Test-only trace for synthetic project fixtures. Never enabled in production.
  if (process.env.MOCK_OPENCODE_MEMORY_TRACE)
    fs.appendFileSync(
      process.env.MOCK_OPENCODE_MEMORY_TRACE,
      JSON.stringify({
        prompt,
        pid: process.pid,
        agent,
        model,
        policies: config.policies,
        permissions: config.agents[agent].permissions,
      }) + '\n',
    )
  const sessionID = prompt.includes('[oc-question') ? 'ses_fixture_question_' + process.pid : 'ses_fixture'
  let n = 0
  const event = (type, part = {}) => emit({ type, sessionID, part: { id: 'part-' + ++n, ...part } })
  const step = () => event('step_start', { type: 'step-start' })
  const finish = (reason) =>
    event('step_finish', {
      type: 'step-finish',
      reason,
      tokens: { input: 100, output: 7, reasoning: 3, cache: { read: 20, write: 0 } },
    })
  const text = (t) => event('text', { type: 'text', text: t })
  const tool = (name, state) => event('tool_use', { type: 'tool', tool: name, state })
  if (!process.env.MOCK_OPENCODE_NO_PID) fs.writeFileSync('oc-pid.txt', String(process.pid))
  const ask = (question = 'Какой режим выбрать?', options = ['Светлый', 'Тёмный']) =>
    'STUDIO_QUESTION_V1\n' + JSON.stringify({ question, reason: 'Есть два допустимых варианта.', options })
  const clarificationLine = prompt
    .split('\n')
    .find((line) => line.startsWith('Решения пользователя по вопросам этой карточки'))
  const answers = clarificationLine
    ? JSON.parse(clarificationLine.slice(clarificationLine.indexOf(': ') + 2))
    : []
  const writeFixture = (content) => {
    if (!agent.includes('writer')) throw Error('write not allowed')
    const present = fs.existsSync('app.js')
    fs.writeFileSync('app.js', content)
    tool('write', {
      status: 'completed',
      input: { path: 'app.js' },
      metadata: { metadata: { files: [{ file: 'app.js', status: present ? 'modified' : 'added' }] } },
    })
  }
  const finishPlan = () => {
    text(
      JSON.stringify({
        summary: 'Plan fixture',
        steps: [{ role: 'WORKER', task: 'Файл: app.js\n[oc-write]', after: [] }],
      }).replace('WORKER', prompt.match(/worker-id: (agent:[\w-]+)/)?.[1] || 'missing'),
    )
    finish('stop')
  }
  // Match native initial auth failure: the first event is the typed error (no tool/turn/usage).
  const m68AuthMarker =
    prompt.includes('[oc-m68-timeout-once]') && agent.includes('reader')
      ? '[oc-m68-timeout-once]'
      : prompt.includes('[oc-m68-writer-timeout]') && agent.includes('writer') && model.startsWith('openai/')
        ? '[oc-m68-writer-timeout]'
        : undefined
  if (
    m68AuthMarker &&
    process.env.MOCK_OPENCODE_MEMORY_TRACE &&
    fs
      .readFileSync(process.env.MOCK_OPENCODE_MEMORY_TRACE, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((e) => e.prompt.includes(m68AuthMarker) && e.model === model && e.agent === agent).length === 1
  ) {
    emit({
      type: 'error',
      sessionID,
      error: { type: 'provider.auth', message: "Operation timed out after '30s'" },
    })
    process.exit(1)
  }
  step()
  if (prompt.includes('[oc-m71-cycle]') && agent.includes('reader')) {
    const catalog = JSON.parse(
      (prompt.split('\n').find((line) => line.startsWith('Каталог: ')) || '').slice('Каталог: '.length),
    )
    const worker = catalog.find((r) => r.write)
    if (!worker) throw Error('M71 no selected developer in planner catalog')
    text(
      JSON.stringify({
        summary: 'M71 independent acceptance plan',
        steps: [
          {
            phase: 'Product',
            contract: 'Start button changes status',
            role: worker.id,
            task: 'Файл: app.js\n[oc-m71-cycle] Исправь продукт по контракту.',
            after: [],
          },
        ],
      }),
    )
    finish('stop')
  } else if (prompt.includes('[oc-m71-cycle]')) {
    if (!agent.includes('writer')) throw Error('M71 tester or developer writer required')
    const author = prompt.includes('Специальный режим независимого автора')
    const write = (target, content) => {
      const present = fs.existsSync(target)
      fs.writeFileSync(target, content)
      tool('write', {
        status: 'completed',
        input: { path: target },
        metadata: { metadata: { files: [{ file: target, status: present ? 'modified' : 'added' }] } },
      })
    }
    if (author) {
      fs.mkdirSync('tests', { recursive: true })
      write(
        'tests/studio-acceptance.json',
        JSON.stringify(
          {
            version: 1,
            profile: 'html-js-v1',
            entry: 'index.html',
            cases: [
              {
                id: 'start',
                steps: [
                  { action: 'expectVisible', selector: '#start' },
                  { action: 'click', selector: '#start' },
                  { action: 'expectText', selector: '#status', text: 'Game started' },
                ],
              },
            ],
          },
          null,
          2,
        ) + '\n',
      )
      text('Декларативный тест создан: Start, затем проверка текста статуса.')
    } else {
      const current = fs.readFileSync('app.js', 'utf8')
      const desired = prompt.includes('[oc-m71-repeat]')
        ? current.includes('Still wrong')
          ? 'Another wrong'
          : 'Still wrong'
        : current.includes('Still wrong')
          ? 'Game started'
          : 'Still wrong'
      write(
        'app.js',
        'document.querySelector("#start").addEventListener("click",()=>{document.querySelector("#status").textContent=' +
          JSON.stringify(desired) +
          '})\n',
      )
      text('Изменён только app.js. Готов к проверке.')
    }
    finish('stop')
  } else if (prompt.includes('[oc-question-malformed]')) {
    text('STUDIO_QUESTION_V1\n{"question":"Broken"}')
    finish('stop')
  } else if (prompt.includes('[oc-question-secret]')) {
    text(ask('api_key=SECRET_VALUE_M62'))
    finish('stop')
  } else if (prompt.includes('[oc-question-length]')) {
    text(ask())
    finish('length')
  } else if (prompt.includes('[oc-question-error]')) {
    text(ask())
    finish('stop')
    process.exitCode = 1
  } else if (prompt.includes('[oc-question-nofinal]')) {
    text(ask())
    finish('tool-calls')
  } else if (prompt.includes('[oc-question-tool]')) {
    tool('read', { status: 'completed', input: { path: 'note.txt' }, output: ask() })
    finish('tool-calls')
    step()
    text('Проверено')
    finish('stop')
  } else if (prompt.includes('[oc-question-native]')) {
    tool('question', { status: 'completed', input: { questions: ['Choose'] } })
    text(ask())
    finish('stop')
  } else if (prompt.includes('[oc-question-quoted]')) {
    text('Пример формата: ' + ask())
    finish('stop')
  } else if (prompt.includes('[oc-question-failed-write]')) {
    tool('write', { status: 'error', input: { path: 'app.js' } })
    finish('tool-calls')
    step()
    text(ask())
    finish('stop')
  } else if (prompt.includes('[oc-question-syntax]')) {
    writeFixture('const x = ;\n')
    finish('tool-calls')
    step()
    text(ask())
    finish('stop')
  } else if (prompt.includes('[oc-question-repeat]')) {
    text(ask())
    finish('stop')
  } else if (prompt.includes('[oc-question-many]')) {
    text(ask('Выберите режим ' + (answers.length + 1) + '?'))
    finish('stop')
  } else if (prompt.includes('[oc-question-plan]') && agent.includes('reader')) {
    if (!answers.length) {
      text(ask())
      finish('stop')
    } else finishPlan()
  } else if (prompt.includes('[oc-question]') || prompt.includes('[oc-question-partial]')) {
    if (!answers.length) {
      if (prompt.includes('[oc-question-partial]')) {
        writeFixture('export const answer = 1;\n')
        finish('tool-calls')
        step()
      }
      text(ask())
      finish('stop')
    } else if (agent.includes('writer')) {
      writeFixture('export const answer = 42;\n')
      finish('tool-calls')
      step()
      text('Готово')
      finish('stop')
    } else {
      text('Проверено')
      finish('stop')
    }
  } else if (prompt.includes('[oc-m67-live]')) {
    const note = fs.readFileSync('note.txt', 'utf8')
    tool('read', { status: 'completed', input: { path: 'note.txt' }, output: note })
    setInterval(() => {}, 1000)
  } else if (prompt.includes('[oc-hang]')) {
    setInterval(() => {}, 1000)
  } else if (prompt.includes('[oc-recovered-length]')) {
    finish('length')
    step()
    text('Проверено')
    finish('stop')
  } else if (prompt.includes('[oc-auth-expired]')) {
    emit({
      type: 'error',
      sessionID,
      error: {
        type: 'provider.auth',
        message: 'This ChatGPT sign-in has expired or was revoked. Connect again.',
      },
    })
    process.exitCode = 1
  } else if (prompt.includes('[oc-auth-timeout]')) {
    emit({
      type: 'error',
      sessionID,
      error: { type: 'provider.auth', message: "Operation timed out after '30s'" },
    })
    process.exitCode = 1
  } else if (prompt.includes('[oc-raw-error]')) {
    emit({ type: 'error', sessionID, error: { type: 'other', message: 'PRIVATE TOKEN ERROR' } })
  } else if (prompt.includes('[oc-output-nolf]')) {
    finish('length')
    process.stdout.write(
      JSON.stringify({
        type: 'error',
        sessionID,
        error: {
          type: 'output-limit',
          message: 'Response still truncated after two output token limit continuations',
        },
      }),
    )
    process.exitCode = 1
  } else if (prompt.includes('[oc-output-limit]')) {
    fs.writeFileSync('app.js', 'export const answer = 42;\n')
    tool('write', {
      status: 'completed',
      input: { path: 'app.js' },
      metadata: { metadata: { files: [{ file: 'app.js', status: 'added' }] } },
    })
    finish('tool-calls')
    for (let i = 0; i < 3; i++) {
      step()
      finish('length')
    }
    emit({
      type: 'error',
      sessionID,
      error: {
        type: 'output-limit',
        message: 'Response still truncated after two output token limit continuations',
        data: { raw: 'DO-NOT-LOG' },
      },
    })
  } else if (prompt.includes('[oc-partial-usage]')) {
    finish('tool-calls')
    step()
    text('Проверено')
    event('step_finish', { type: 'step-finish', reason: 'stop' })
  } else if (prompt.includes('[oc-unknown-usage]')) {
    text('Проверено')
    event('step_finish', { type: 'step-finish', reason: 'stop' })
  } else if (prompt.includes('[oc-nofinal]')) {
    text('candidate answer')
    finish('tool-calls')
  } else if (prompt.includes('[oc-badtool]')) {
    tool('opencode_worktree_remove', { status: 'error', input: { directory: 'other', force: true } })
    text('fake success')
    finish('stop')
  } else if (prompt.includes('[oc-writefail]')) {
    tool('write', { status: 'error', input: { path: 'app.js' } })
    text('fake success')
    finish('stop')
  } else if (prompt.includes('[oc-badpath]')) {
    tool('read', { status: 'error', input: { path: '../private.txt' } })
    text('fake success')
    finish('stop')
  } else if (prompt.includes('[oc-m68-target]')) {
    // Synthetic replay of historical one-line planner assignments, no network/inference.
    const historical = [
      'Файл: index.html. Создай русскоязычную разметку с canvas 400×400, счётом, сообщением о состоянии, кнопкой «Начать заново» и подсказкой об управлении стрелками. Подключи локальный CSS и обычный скрипт с defer. Самопроверка: все идентификаторы уникальны, пути относительные.',
      'Файл: style.css. Оформи поле, счёт, статус и кнопку; сохрани читаемый контраст и видимый фокус кнопки. Ограничь ширину поля доступным пространством без искажения пропорций. Сверь селекторы с index.html.',
      'Файл: script.js. Реализуй поле 20×20, движение по таймеру после первой стрелки, запрет разворота на 180°, рост и +1 к счёту за еду. Еда появляется только на свободной клетке; столкновение со стеной или телом завершает игру, заполнение поля означает победу. Кнопка сбрасывает состояние и счёт без дублирования таймера. Самопроверка по коду: сверь пути и идентификаторы во всех трёх файлах, проследи подбор еды, столкновение, заполнение поля и повторный перезапуск. Запуск в браузере не отмечай как проверенный.',
    ]
    if (agent.includes('reader')) {
      const role = prompt.match(/worker-id: (agent:[\w-]+)/)?.[1] || 'missing'
      const invalid = prompt.match(/\[oc-m68-invalid:(traversal|absolute|multiple)\]/)?.[1]
      const task = {
        traversal: 'Файл: ../outside.js. Создай файл.',
        absolute: 'Файл: C:/outside.js. Создай файл.',
        multiple: 'Файл: index.html, style.css. Создай файлы.',
      }[invalid]
      const cloud = prompt.match(/cloud-worker-id: (agent:[\w-]+)/)?.[1]
      const tasks = task
        ? [task]
        : prompt.includes('[oc-m68-writer-timeout]')
          ? ['Файл: app.js\nСоздай файл.', 'Файл: result.js\nСоздай второй файл.']
          : prompt.includes('[oc-m68-standalone]')
            ? ['Файл: app.js\nСоздай файл.']
            : historical
      text(
        JSON.stringify({
          summary: 'Synthetic M68 plan',
          steps: tasks.map((task, i) => ({
            role: i === 1 && cloud ? cloud : role,
            task,
            after: Array.from({ length: i }, (_, j) => j + 1),
          })),
        }),
      )
      finish('stop')
    } else {
      const expected = prompt.match(
        /Выполни только свой этап утверждённого плана: Файл: (index\.html|style\.css|script\.js|app\.js|result\.js)(?=\.|\r?\n|$)/,
      )?.[1]
      const write = config.agents[agent].permissions.filter(
        (p) => p.action === 'edit' && p.effect === 'allow',
      )
      const policy = config.policies.filter(
        (p) => p.action === 'tool.use' && p.effect === 'allow' && p.resource.startsWith('edit:'),
      )
      const allowed = model.startsWith('ollama/') ? expected : '*'
      if (
        !expected ||
        (model.startsWith('openai/') && expected !== 'result.js') ||
        write.length !== 1 ||
        write[0].resource !== allowed ||
        policy.length !== 1 ||
        policy[0].resource !== 'edit:' + allowed
      )
        throw Error('M68 fixture requires one exact scoped path, never a broad edit permission')
      const body = {
        'index.html':
          '<!doctype html><link rel="stylesheet" href="style.css"><canvas id="board"></canvas><script src="script.js" defer></script>\n',
        'style.css': 'canvas { display: block; }\n',
        'script.js': 'const board = document.getElementById("board");\n',
        'app.js': 'export const answer = 42;\n',
        'result.js': 'export const result = 68;\n',
      }[expected]
      const present = fs.existsSync(expected)
      fs.writeFileSync(expected, body)
      tool('write', {
        status: 'completed',
        input: { path: expected },
        metadata: { metadata: { files: [{ file: expected, status: present ? 'modified' : 'added' }] } },
      })
      finish('tool-calls')
      step()
      text('Готово')
      finish('stop')
    }
  } else if (prompt.includes('[oc-plan]') && agent.includes('reader')) {
    text(
      JSON.stringify({
        summary: 'Plan fixture',
        steps: [{ role: 'WORKER', task: 'Файл: app.js\n[oc-write]', after: [] }],
      }).replace('WORKER', prompt.match(/worker-id: (agent:[\w-]+)/)?.[1] || 'missing'),
    )
    finish('stop')
  } else if (prompt.includes('[oc-m67-log]')) {
    if (!agent.includes('writer')) throw Error('write not allowed')
    writeFixture('export const m67 = 67;\n')
    finish('tool-calls')
    step()
    for (let i = 1; i <= 70; i++) text('M67 публичное событие ' + String(i).padStart(2, '0'))
    finish('stop')
  } else if (prompt.includes('[oc-m64-symbol]')) {
    if (!agent.includes('writer')) throw Error('write not allowed')
    writeFixture('export function m64GraphAfter(n) { return n+1 }\n')
    finish('tool-calls')
    step()
    text('Готово')
    finish('stop')
  } else if (prompt.includes('[oc-write]')) {
    if (!agent.includes('writer')) throw Error('write not allowed')
    fs.writeFileSync('app.js', 'export const answer = 42;\n')
    tool('write', {
      status: 'completed',
      input: { path: 'app.js' },
      metadata: { metadata: { files: [{ file: 'app.js', status: 'added' }] } },
    })
    finish('tool-calls')
    step()
    text('Готово')
    finish('stop')
  } else {
    tool('read', { status: 'completed', input: { path: 'note.txt' }, output: 'read result' })
    finish('tool-calls')
    step()
    text('Проверено')
    finish('stop')
  }
}
