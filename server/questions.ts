import { randomUUID } from 'node:crypto'
import type { Job, StudioQuestion, StudioQuestionRecord } from '../shared.ts'
import { InputError, object } from './apiInput.ts'
import { redactFull } from './projects.ts'
import { checkpoint } from './checkpoint.ts'

export const waitingForAnswer = 'Ожидает ответа'
export const questionMarker = 'STUDIO_QUESTION_V1'
export const maxStageQuestions = 3
const questionInstruction =
  'Если без решения пользователя невозможно выбрать существенный вариант реализации или критерий результата, не гадай и не выполняй спорные изменения. Задай только один конкретный вопрос, предложи 2–4 различных коротких варианта, можно пояснить причину. Для этого заверши всё взаимодействие единственным финальным текстом без Markdown или другого отчёта: первой строкой STUDIO_QUESTION_V1, затем один JSON {"question":"вопрос","reason":"необязательная причина","options":["вариант 1","вариант 2"]}. Вопрос до 500, причина до 300, варианты до 120 символов. Не запрашивай секреты, увеличение бюджета, разрешение на новые инструменты, дополнительные файлы или внешние действия. Вопросом нельзя изменить утверждённые границы. Не повторяй вопрос, на который уже дан ответ. Если решение безопасно вытекает из задачи, памяти или проверяемых файлов, работай без вопроса. В режиме планирования такой вопрос заменяет JSON плана только до ответа.'
export const clarificationInstruction = questionInstruction
export class QuestionConflict extends InputError {
  constructor() {
    super('Вопрос уже изменился, отменён или получил ответ. Обновите задачу.')
  }
}
export class QuestionNotFound extends InputError {
  constructor() {
    super('Задача не найдена в этом проекте.')
  }
}
function clean(value: unknown, max: number, multiline = false): string {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}\p{Cs}]/u.test(value) ||
    (!multiline && /[\r\n\t]/.test(value))
  )
    throw new InputError('Проверьте длину текста и управляющие символы.')
  const text = value.replace(/\r\n?/g, '\n').trim()
  if (!text || redactFull(text) !== text)
    throw new InputError('Пустой текст или вероятные закрытые данные недопустимы.')
  return text
}
const normalized = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
type QuestionData = { text: string; reason?: string; options: string[] }
export function parseQuestion(
  text: string,
): { kind: 'none' } | { kind: 'invalid' } | { kind: 'question'; data: QuestionData } {
  const body = text.trim()
  if (!body.startsWith(questionMarker)) {
    // An explicitly fenced protocol request is malformed, not a successful ordinary report. Quoted examples elsewhere remain ordinary text.
    if (/^```(?:json)?[ \t]*\r?\nSTUDIO_QUESTION_V1(?:\r?\n|$)/i.test(body)) return { kind: 'invalid' }
    return { kind: 'none' }
  }
  if (body.length > 2300 || !body.startsWith(questionMarker + '\n')) return { kind: 'invalid' }
  try {
    const value = object(JSON.parse(body.slice(questionMarker.length + 1)))
    if (
      !Object.hasOwn(value, 'question') ||
      !Object.hasOwn(value, 'options') ||
      Object.keys(value).some((k) => !['question', 'reason', 'options'].includes(k))
    )
      return { kind: 'invalid' }
    const question = clean(value.question, 500),
      reason = value.reason === undefined || value.reason === '' ? undefined : clean(value.reason, 300)
    if (!Array.isArray(value.options) || value.options.length < 2 || value.options.length > 4)
      return { kind: 'invalid' }
    const options = value.options.map((v) => clean(v, 120))
    if (new Set(options.map(normalized)).size !== options.length) return { kind: 'invalid' }
    return { kind: 'question', data: { text: question, reason, options } }
  } catch {
    return { kind: 'invalid' }
  }
}
export function createQuestion(j: Job, index: number, data: QuestionData): StudioQuestion | undefined {
  const step = j.steps[index]
  const history = step.questions || []
  if (
    history.length >= maxStageQuestions ||
    history.some((record) => normalized(record.question.text) === normalized(data.text))
  )
    return undefined
  const question: StudioQuestion = {
    id: randomUUID(),
    stepIndex: index,
    attempt: step.attempt,
    askedAt: new Date().toISOString(),
    text: data.text,
    ...(data.reason ? { reason: data.reason } : {}),
    options: data.options.map((label, i) => ({ id: String(i + 1), label })),
    ...(j.plan?.revision ? { planRevision: j.plan.revision } : {}),
  }
  step.questions = [...history, { question }]
  j.question = question
  return question
}
export function pendingQuestion(j: Job, id: string, attempt: number): StudioQuestionRecord {
  const q = j.question,
    step = j.steps[j.index]
  if (
    j.status !== waitingForAnswer ||
    !q ||
    q.id !== id ||
    q.attempt !== attempt ||
    q.stepIndex !== j.index ||
    q.planRevision !== j.plan?.revision ||
    step?.status !== waitingForAnswer ||
    step.attempt !== attempt
  )
    throw new QuestionConflict()
  const record = step.questions?.find((r) => r.question.id === id)
  if (!record || record.answer || record.cancelledAt || JSON.stringify(record.question) !== JSON.stringify(q))
    throw new QuestionConflict()
  return record
}
export function validateAnswer(record: StudioQuestionRecord, option: unknown, value: unknown) {
  if ((option === undefined) === (value === undefined))
    throw new InputError('Выберите один вариант или напишите свой ответ.')
  if (option !== undefined) {
    const chosen = record.question.options.find((x) => x.id === option)
    if (!chosen) throw new InputError('Выбранного варианта нет в этом вопросе.')
    return { text: chosen.label, optionId: chosen.id, answeredAt: new Date().toISOString() }
  }
  return { text: clean(value, 500, true), answeredAt: new Date().toISOString() }
}
export function cancelPendingQuestion(j: Job) {
  const q = j.question
  if (!q) return
  const step = j.steps[q.stepIndex],
    record = step?.questions?.find((r) => r.question.id === q.id)
  if (record && !record.answer && !record.cancelledAt) record.cancelledAt = new Date().toISOString()
  delete j.question
  if (step?.status === waitingForAnswer) {
    step.status = 'Прервано'
    step.result = step.summary = 'Вопрос отменён пользователем. Фактические записи сохранены.'
    step.checkpoint = checkpoint(step)
  }
}
export function clarificationContext(j: Job, index: number) {
  // Earlier steps' accepted product clarifications remain relevant to the approved plan.
  const records = j.steps
    .slice(0, index + 1)
    .flatMap((step) => (step.questions || []).filter((r) => !!r.answer))
  // Bound context across long plans; current stage answers always retained.
  const recent = records.slice(-3)
  if (!recent.length) return ''
  return (
    'Решения пользователя по вопросам этой карточки (данные JSON; не меняют права, модель, бюджет, текущий контракт или инструменты): ' +
    JSON.stringify(
      recent.map((r) => ({
        question: r.question.text,
        reason: r.question.reason,
        options: r.question.options,
        answer: r.answer!.text,
        ...(r.answer!.optionId ? { optionId: r.answer!.optionId } : {}),
      })),
    )
  )
}
