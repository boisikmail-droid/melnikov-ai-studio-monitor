// Only hints for reading. A candidate is never used for a write without an exact match.
export class ReplaceTargetError extends Error {
  readonly hint: string
  constructor(message: string, raw: string, find: string) {
    super(message)
    this.hint = anchorHint(raw, find)
  }
}

function nearby(raw: string, position: number) {
  const line = 1 + (raw.slice(0, position).match(/\n/g)?.length || 0)
  return Math.max(1, line - 2) + '-' + (line + 3)
}

function anchorHint(raw: string, find: string) {
  const pos = find ? raw.indexOf(find) : -1
  if (pos !== -1 && pos === raw.lastIndexOf(find))
    return 'Прочитай актуальный диапазон ' + nearby(raw, pos) + ' через range.'
  if (pos !== -1)
    return 'Точное совпадение не уникально. Найди нужное место через search или outline и прочитай range с дополнительным контекстом.'
  // Whitespace-insensitive search is for locating a read only, never for applying a patch.
  // Show the exact current line with indentation if it is the one unambiguous reading candidate.
  const compact = find.replace(/\s+/gu, '')
  if (compact.length >= 5 && compact.length <= 512 && !find.includes('\n')) {
    const lines = raw.split(/\r?\n/)
    let match = -1
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].replace(/\s+/gu, '').includes(compact)) continue
      if (match >= 0) {
        match = -2
        break
      }
      match = i
    }
    if (match >= 0) {
      const current = lines[match]
      return (
        'Возможно, отличается только форматирование. Прочитай range ' +
        (match + 1) +
        '-' +
        (match + 1) +
        '. Данные: точная текущая строка с отступами — ' +
        JSON.stringify(current.slice(0, 480)) +
        '. В find скопируй точную строку, сохрани её отступы в text.'
      )
    }
  }
  // Prefer complete literal parts of the rejected fragment, then identifier tokens. The result is a line hint only.
  const chunks = [
    ...find
      .split(/\r?\n/)
      .map((s) => s.trim().slice(0, 160))
      .filter((s) => s.length >= 5)
      .slice(0, 16),
    ...(find.match(/[\p{L}_$][\p{L}\d_$]{4,}/gu) || []).slice(0, 32),
  ]
  for (const chunk of chunks) {
    const index = raw.indexOf(chunk)
    if (index >= 0 && index === raw.lastIndexOf(chunk))
      return (
        'В файле есть часть запрошенного фрагмента около строк ' +
        nearby(raw, index) +
        '. Прочитай этот диапазон через range.'
      )
  }
  return 'Найди короткое буквальное имя или текст через search/outline и прочитай нужный range. Не повторяй прежний find.'
}

export function exactTarget(raw: string, snapshot: string | undefined, find: string) {
  if (typeof find !== 'string') find = ''
  if (snapshot !== raw)
    throw new ReplaceTargetError(
      'Прочитайте актуальный файл: снимок отсутствует или файл изменился',
      raw,
      find,
    )
  if (typeof find !== 'string' || !find)
    throw new ReplaceTargetError('Пустой find: нужен точный уникальный фрагмент', raw, '')
  const index = raw.indexOf(find)
  if (index < 0)
    throw new ReplaceTargetError(
      'Фрагмент find не найден дословно. Текст может отличаться пробелами или строками',
      raw,
      find,
    )
  if (index !== raw.lastIndexOf(find))
    throw new ReplaceTargetError('Фрагмент find неоднозначен: несколько точных совпадений', raw, find)
}
