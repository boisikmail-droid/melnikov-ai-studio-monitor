import type { ProjectMemory, ProjectMemorySections, ProjectMemorySummary } from '../shared.ts'

export const memoryFields = [
  {
    key: 'architecture',
    label: 'Архитектура и структура',
    placeholder: 'Например: модули приложения, границы ответственности, где находится код.',
  },
  {
    key: 'stack',
    label: 'Стек и проверки',
    placeholder: 'Языки, библиотеки, команды проверки, особенности запуска.',
  },
  {
    key: 'conventions',
    label: 'Соглашения по коду',
    placeholder: 'Стиль, именование, интерфейсы, правила изменения файлов.',
  },
  {
    key: 'decisions',
    label: 'Принятые решения',
    placeholder: 'Что уже выбрали и почему; какие варианты не нужно повторно предлагать.',
  },
  {
    key: 'pitfalls',
    label: 'Известные ошибки и ограничения',
    placeholder: 'Проверенные причины ошибок, ограничения среды, как не повторять старые сбои.',
  },
] as const
export const memorySectionLimit = 1600
export const memoryTotalLimit = 4800
export const emptyMemory = (): ProjectMemorySections => ({
  architecture: '',
  stack: '',
  conventions: '',
  decisions: '',
  pitfalls: '',
})
export const memoryChars = (sections: ProjectMemorySections) =>
  memoryFields.reduce((n, f) => n + sections[f.key].length, 0)
export const sameMemory = (a: ProjectMemorySections, b: ProjectMemorySections) =>
  memoryFields.every((f) => a[f.key] === b[f.key])
export const memoryRevision = (m?: ProjectMemorySummary | null) => m?.revision || null
export function memoryValidation(s: ProjectMemorySections) {
  if (memoryFields.some((f) => s[f.key].length > memorySectionLimit))
    return 'Раздел не может быть длиннее 1600 символов.'
  if (memoryChars(s) > memoryTotalLimit) return 'Общая память не может быть длиннее 4800 символов.'
  if (
    memoryFields.some((f) =>
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}\p{Cs}]/u.test(s[f.key]),
    )
  )
    return 'Уберите управляющие символы.'
  return ''
}
export function readMemoryResponse(value: unknown): ProjectMemory | null {
  if (!value || typeof value !== 'object' || !('memory' in value))
    throw Error('Некорректный ответ памяти проекта.')
  const record = (value as { memory: unknown }).memory
  if (record === null) return null
  if (!record || typeof record !== 'object') throw Error('Некорректная запись памяти.')
  const m = record as Partial<ProjectMemory>
  if (
    typeof m.revision !== 'string' ||
    !m.revision ||
    m.revision.length > 128 ||
    typeof m.updated !== 'string' ||
    !Number.isFinite(Date.parse(m.updated)) ||
    !Number.isInteger(m.chars) ||
    m.chars! < 0 ||
    m.chars! > memoryTotalLimit ||
    !m.sections ||
    memoryFields.some((f) => typeof m.sections?.[f.key] !== 'string')
  )
    throw Error('Некорректная запись памяти проекта.')
  if (memoryValidation(m.sections) || memoryChars(m.sections) !== m.chars)
    throw Error('Размер памяти не совпадает с сохранённой записью.')
  return m as ProjectMemory
}
export const memoryVersion = (m?: ProjectMemorySummary | null) =>
  m?.revision ? m.revision.slice(0, 12) : '—'
export const memoryInfo = (m?: ProjectMemorySummary | null) =>
  m
    ? 'Версия ' + memoryVersion(m) + ' · ' + m.chars.toLocaleString('ru-RU') + ' символов'
    : 'Память ещё не сохранена'
