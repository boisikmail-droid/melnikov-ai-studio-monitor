// Имитация Kimi Code CLI для тестов: печатает canned stream-json.
// Режим чтения определяется по флагу --agent-file, который передаёт адаптер.
const args = process.argv.slice(2)
const readonly = args.includes('--agent-file')
const emit = (obj) => console.log(JSON.stringify(obj))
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
