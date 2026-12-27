import type { Job, Stage } from '../shared.ts'

export type Edit = { file: string; find: string; text: string }

export function allowedAction(edit: Edit, action: string, path: string, find: string, text: string) {
  if (path !== edit.file) return false
  return action === 'read' || (action === 'replace' && find === edit.find && text === edit.text)
}

// An explicit whole-line contract keeps arbitrary prose out of the shortcut.
export function parseEdit(query: string): Edit | undefined {
  const match =
    /^В файле ([\p{L}\d_./-]{1,210}) замени строку «([^«»\r\n]{1,200})» на «([^«»\r\n]{1,200})»\.?$/iu.exec(
      query,
    )
  if (!match) return
  const [, file, find, text] = match
  if (!find.trim() || !text.trim() || find === text || file.split('/').some((s) => !s || s.startsWith('.')))
    return
  return { file, find, text }
}

export function requestedEdit(job: Job, step: Stage) {
  if (
    job.mode !== 'ECO' ||
    job.plan ||
    job.note ||
    step.assignment ||
    !step.write ||
    job.steps.length !== 1 ||
    !['dev', 'fullstack'].includes(step.roleId || step.id) ||
    (job.title !== 'Одна правка' && !job.description.startsWith(job.title))
  )
    return
  return parseEdit(job.description)
}

export function expectedEdit(before: string, edit: Edit) {
  const { find, text } = edit
  const lines = before.split(/\r?\n/)
  if (!lines.includes(find) && lines.filter((line) => line === text).length === 1) return before
  if (!lines.includes(find) || before.indexOf(find) !== before.lastIndexOf(find) || lines.includes(text))
    throw Error('Нет однозначной замены строки. Уточните исходный текст.')
  return before.replace(find, () => text)
}
