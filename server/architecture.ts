import { Lang, parse } from '@ast-grep/napi'
import { localFiles } from './localFiles.ts'

export const reviewLines = 300
export const reviewChars = 12000

export function reviewModules(root: string, files: string[]) {
  const inspector = localFiles(root, false)
  const notes: string[] = []
  for (const file of files.slice(0, 20)) {
    try {
      notes.push(...architectureNotes(file, inspector.read(file)))
    } catch {
      // Removed files and excluded paths have no readable current source to analyse.
    }
  }
  return notes
}
export const moduleGuide =
  'Один модуль — одна ответственность. Ориентир 100–200 строк и 4–8 тыс. символов. Свыше 300 строк или 12 тыс. символов оцени выделение модуля, для функций свыше 50 и классов свыше 250 строк — разделение обязанностей. Сохраняй публичные контракты. Не дроби связную логику только ради размера.'

// Advisory thresholds. A repair to an existing large source must remain possible.
export function architectureNotes(file: string, source: string): string[] {
  if (
    !/\.(?:[cm]?[jt]sx?|css|scss|html|py|go|rs|java|cs|php|rb|vue|svelte|sql|swift|kt|c|h|cpp|hpp)$/i.test(
      file,
    )
  )
    return []
  const lines = (source.match(/\n/g)?.length || 0) + Number(!source.endsWith('\n'))
  const notes: string[] = []
  if (lines > reviewLines || source.length > reviewChars)
    notes.push(
      'Проверьте разделение модуля · ' + file + ' · ' + lines + ' строк, ' + source.length + ' символов',
    )
  if (lines <= 50 || source.length > 200000 || !/\.[cm]?[jt]sx?$/i.test(file)) return notes
  const lang = /\.tsx$/i.test(file) ? Lang.Tsx : /\.[cm]?ts$/i.test(file) ? Lang.TypeScript : Lang.JavaScript
  const tree = parse(lang, source).root()
  for (const [kinds, limit, label] of [
    [
      ['class_declaration', 'class', ...(lang === Lang.JavaScript ? [] : ['abstract_class_declaration'])],
      250,
      'Класс',
    ],
    [
      [
        'function_declaration',
        'generator_function_declaration',
        'function_expression',
        'method_definition',
        'arrow_function',
      ],
      50,
      'Функция',
    ],
  ] as const) {
    const nodes = tree.findAll({ rule: { any: kinds.map((kind) => ({ kind })) } })
    for (const node of nodes) {
      const { start, end } = node.range()
      const size = end.line - start.line + 1
      if (size > limit) {
        notes.push(
          label +
            ' · ' +
            file +
            ' · строка ' +
            (start.line + 1) +
            ' · ' +
            size +
            ' строк. Проверьте разделение обязанностей.',
        )
        break
      }
    }
  }
  return notes
}
