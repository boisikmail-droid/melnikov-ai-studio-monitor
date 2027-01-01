// The planner's first directive is data, never a native permission pattern.
// Do not extract an arbitrary path from prose or silently repair malformed names.
const targetError = () =>
  Error(
    'OpenCode Qwen: укажите один точный относительный путь в первой строке «Файл: src/example.ts», затем поручение с новой строки.',
  )

function sentenceTail(value: string) {
  // Compatibility with already approved plans: a period followed by real
  // instruction prose. A second bare filename/list is not an instruction.
  if (/(?:^|[ \t.;])(?:Файл|File):[ \t]*\S/iu.test(value)) return false
  const word = value.match(/^\.[ \t]+([\p{L}][\p{L}\p{N}-]{1,})(?:[:,])?[ \t]+\S/u)?.[1]
  return !!word && !/^(?:and|or|или|либо|также|файл|file)$/iu.test(word)
}

export function plannedTargetFile(assignment: unknown) {
  if (typeof assignment !== 'string') throw targetError()
  const lines = assignment.split(/\r?\n/)
  const line = lines[0].match(/^Файл:[ \t]*([^\r\n]+)$/iu)?.[1]
  if (!line || lines.slice(1).some((part) => /^\s*Файл:/iu.test(part))) throw targetError()
  let candidate: string
  const closing: Record<string, string> = { '"': '"', "'": "'", '`': '`', '«': '»' }
  if (Object.hasOwn(closing, line[0])) {
    const end = line.indexOf(closing[line[0]], 1)
    if (end < 0) throw targetError()
    candidate = line.slice(1, end)
    const tail = line.slice(end + 1)
    if (tail && !/^[ \t]+$/.test(tail) && !sentenceTail(tail)) throw targetError()
  } else {
    const boundary = line.match(/^(\S+?)(\.[ \t]+\S.*)$/u)
    if (boundary) {
      if (!sentenceTail(boundary[2])) throw targetError()
      candidate = boundary[1]
    } else candidate = line
    if (/\s/u.test(candidate)) throw targetError()
  }
  return canonicalPlannedFile(candidate)
}

export function canonicalPlannedFile(candidate: string) {
  // Reject absolute/drive-relative/UNC, ADS, pattern metacharacters, empty
  // components, traversal, trailing dots/spaces and Windows device names.
  // projectPath subsequently checks the real path and protected-file policy.
  if (!candidate || candidate.length > 1000 || /[\x00-\x1f\x7f]/u.test(candidate)) throw targetError()
  let file = candidate.replaceAll('\\', '/')
  if (file.startsWith('./')) file = file.slice(2)
  const parts = file.split('/')
  if (
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        !/^[\p{L}\p{N}_.@ -]+$/u.test(part) ||
        /^[ ]|[. ]$/u.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part),
    )
  )
    throw targetError()
  return file
}
