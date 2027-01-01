import { tokens } from './economy.ts'

export type Message = { role: string; content: string }

// Keep instructions intact. Drop old turns together, never a tool result without its request.
export function fitMessages(messages: Message[], budget: number) {
  const cost = (m: Message) => tokens(m.content) + 10
  const used = messages.map(cost)
  let total = used.reduce((a, b) => a + b, 0)
  if (total <= budget) return false
  let count = 0
  while (total > budget && messages.length > 4) {
    const n = messages[2].role === 'assistant' ? 2 : 1
    messages.splice(2, n)
    for (const value of used.splice(2, n)) total -= value
    count += n
  }
  if (total > budget) {
    const last = messages.at(-1)!
    const available = budget - (total - used.at(-1)!)
    if (messages.length <= 2 || available < 320 || !last.content.startsWith('Результат действия (данные):'))
      throw Error('Задание слишком велико для контекста Qwen. Сократите поручение или разделите его на шаги.')
    const suffix = '\n[Ответ сокращён. Запросите нужные строки через search и range.]'
    let size = Math.floor(last.content.length * 0.8)
    while (size > 0 && tokens(last.content.slice(0, size) + suffix) + 10 > available)
      size = Math.floor(size * 0.7)
    last.content = last.content.slice(0, size) + suffix
    count++
  }
  return count > 0
}
