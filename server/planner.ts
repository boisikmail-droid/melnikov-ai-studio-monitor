import type { Job, Stage, StudioRole } from '../shared.ts'
import { redact } from './projects.ts'
import { checkpointText } from './checkpoint.ts'

export function planPrompt(pool: StudioRole[], mode?: 'ECO' | 'STANDARD' | 'MAX', finalReview?: boolean) {
  return [
    'Если в каталоге есть именные агенты, укажи их точный id вместе с префиксом. Для простой правки не добавляй отдельное планирование.',
    'Сейчас только изучи проект в режиме чтения и составь план. Ничего не реализуй. Учитывай содержимое папки и критерии пользователя.',
    'Выбери минимально достаточную команду из каталога. Не выдавай полномочия. Повторяй роль только для разных результатов. Для реализации предусмотрены запись и проверка результата. Если подходящих ролей нет, начни с БЛОКИРОВКА и поясни причину.',
    'Верни только JSON без Markdown вида {"summary":"Что обнаружено и как решаем","steps":[{"role":"идентификатор из каталога","task":"конкретное поручение и проверяемый результат","after":[]}]}',
    'От 1 до 8 шагов. Нумерация с 1. after — массив номеров более ранних шагов, от которых зависит результат.',
    finalReview
      ? 'Студия добавит одну финальную приёмку. Включай отдельную проверку только для нового доказательства, например прогона тестов.'
      : '',
    mode === 'ECO'
      ? 'Режим ECO: для локальной правки хватит одного исполнителя. Отдельную проверку добавляй только если без неё нельзя подтвердить результат.'
      : mode === 'MAX'
        ? 'Режим MAX: для изменения предусмотри реализацию, независимую проверку и ревью.'
        : 'Режим STANDARD: оставь реализацию и проверку, не добавляй роли без отдельной причины.',
    'Каталог: ' +
      JSON.stringify(
        pool.map(({ id, name, write, instruction }) => ({
          id,
          name,
          write,
          instruction: instruction.slice(0, 400),
        })),
      ),
  ]
    .filter(Boolean)
    .join('\n')
}

export function parsePlan(raw: string, pool: StudioRole[]) {
  const fail = () => {
    throw Error('План не прошёл проверку. Уточните задание и запросите план заново.')
  }
  let data
  try {
    data = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    )
  } catch {
    return fail()
  }
  if (
    !data ||
    typeof data.summary !== 'string' ||
    !data.summary.trim() ||
    data.summary.length > 1800 ||
    !Array.isArray(data.steps) ||
    !data.steps.length ||
    data.steps.length > 8
  )
    return fail()
  const steps: Stage[] = data.steps.map((item: any, i: number) => {
    const role = pool.find((r) => r.id === item?.role)
    if (
      !role ||
      typeof item.task !== 'string' ||
      !item.task.trim() ||
      item.task.length > 1600 ||
      !Array.isArray(item.after) ||
      item.after.length > i ||
      new Set(item.after).size !== item.after.length ||
      item.after.some((n: number) => !Number.isInteger(n) || n < 1 || n > i)
    )
      return fail()
    return {
      ...role,
      assignment: redact(item.task.trim()),
      after: item.after,
      status: 'В очереди',
      attempt: 0,
    }
  })
  return { summary: redact(data.summary.trim()), steps }
}

// Writes are barriers even if the proposed plan omits dependencies.
export function nextBatch(j: Job, limit: number) {
  if (!j.plan?.approved) return [j.index]
  const ready: number[] = []
  for (let i = 1; i < j.steps.length; i++) {
    const s = j.steps[i]
    if (s.status === 'Завершён') continue
    if (s.write) return ready.length ? ready : [i]
    if (s.after!.every((n) => j.steps[n].status === 'Завершён')) ready.push(i)
    if (ready.length >= limit) break
  }
  return ready
}

export function reportFor(j: Job) {
  return j.steps
    .slice(1)
    .map(
      (s, i) =>
        i +
        1 +
        '. ' +
        s.name +
        ' — ' +
        (s.assignment || 'Финальная приёмка') +
        '\n' +
        checkpointText(s, 1200),
    )
    .join('\n\n')
}
