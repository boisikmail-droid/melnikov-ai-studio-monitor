import type { Job, StudioQuestion } from '../shared.ts'
export const waitingStatus = 'Ожидает ответа'
export const answerLimit = 500
export const waitingForAnswer = (j: Pick<Job, 'status'>) => j.status === waitingStatus
export const projectWaiting = (jobs: Job[], project: string, except?: string) =>
  jobs.find((j) => j.project === project && j.id !== except && waitingForAnswer(j))
export type AnswerDraft = {
  questionId: string
  mode: '' | 'option' | 'text'
  optionId: string
  optionLabel: string
  text: string
}
export const emptyAnswer = (questionId = ''): AnswerDraft => ({
  questionId,
  mode: '',
  optionId: '',
  optionLabel: '',
  text: '',
})
export const draftHasAnswer = (d: AnswerDraft) => !!((d.mode === 'option' && d.optionId) || d.text.trim())
export function answerInput(
  q: StudioQuestion,
  d: AnswerDraft,
): { optionId: string } | { text: string } | undefined {
  if (d.questionId !== q.id) return
  if (d.mode === 'option' && q.options.some((o) => o.id === d.optionId)) return { optionId: d.optionId }
  if (d.mode === 'text') {
    const text = d.text.trim()
    if (
      text &&
      d.text.length <= answerLimit &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}\p{Cs}]/u.test(d.text)
    )
      return { text }
  }
}
export function questionAnswerText(q: StudioQuestion, d: AnswerDraft) {
  const input = answerInput(q, d)
  return input && 'optionId' in input ? q.options.find((o) => o.id === input.optionId)?.label : input?.text
}
export function questionAnswerPayload(job: Job, draft: AnswerDraft) {
  const q = job.question
  if (!waitingForAnswer(job) || !q) return
  const input = answerInput(q, draft)
  if (!input) return
  return {
    action: 'answerQuestion',
    id: job.id,
    project: job.project,
    questionId: q.id,
    attempt: q.attempt,
    ...input,
    confirm: true,
  }
}
